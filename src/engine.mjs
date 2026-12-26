import { createHash } from 'node:crypto';

const MAX_INPUT_BYTES = 8 * 1024 * 1024;

export class StatementParseError extends Error {
  constructor(message, code = 'invalid_statement') {
    super(message);
    this.name = 'StatementParseError';
    this.code = code;
  }
}

function parseAmountCents(value, label = 'amount') {
  let raw = String(value ?? '').trim().replace(/\s+/g, '');
  if (!raw) throw new StatementParseError('Missing ' + label + '.', 'invalid_amount');
  let sign = 1n;
  if (raw[0] === '-' || raw[0] === '+') {
    if (raw[0] === '-') sign = -1n;
    raw = raw.slice(1);
  }
  if (!/^[0-9.,]+$/.test(raw)) {
    throw new StatementParseError('Invalid ' + label + ' format.', 'invalid_amount');
  }
  const comma = raw.lastIndexOf(',');
  const dot = raw.lastIndexOf('.');
  const separatorIndex = Math.max(comma, dot);
  let whole = raw;
  let fraction = '';
  if (separatorIndex >= 0) {
    const decimalSeparator = raw[separatorIndex];
    whole = raw.slice(0, separatorIndex).replace(/[.,]/g, '');
    fraction = raw.slice(separatorIndex + 1);
    if (!whole || !fraction || !/^\d+$/.test(whole) || !/^\d+$/.test(fraction)) {
      throw new StatementParseError('Invalid ' + label + ' format.', 'invalid_amount');
    }
    if (fraction.length > 2) {
      throw new StatementParseError(label + ' has more than two decimal places; refusing to round.', 'unsupported_precision');
    }
    const otherSeparator = decimalSeparator === ',' ? '.' : ',';
    const integerPart = raw.slice(0, separatorIndex);
    if (integerPart.includes(decimalSeparator) && !integerPart.includes(otherSeparator)) {
      throw new StatementParseError('Ambiguous ' + label + ' format.', 'invalid_amount');
    }
  } else if (!/^\d+$/.test(whole)) {
    throw new StatementParseError('Invalid ' + label + ' format.', 'invalid_amount');
  }
  const paddedFraction = (fraction + '00').slice(0, 2);
  return sign * (BigInt(whole) * 100n + BigInt(paddedFraction));
}

function formatCents(value) {
  const cents = typeof value === 'bigint' ? value : BigInt(value);
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const text = (absolute / 100n).toString() + '.' + (absolute % 100n).toString().padStart(2, '0');
  return negative ? '-' + text : text;
}

function yearFromTwoDigits(yy) {
  const value = Number(yy);
  return value <= 69 ? 2000 + value : 1900 + value;
}

function mtDate(yyMMdd) {
  if (!/^\d{6}$/.test(yyMMdd)) throw new StatementParseError('Invalid MT940 date.', 'invalid_date');
  return String(yearFromTwoDigits(yyMMdd.slice(0, 2))) + '-' + yyMMdd.slice(2, 4) + '-' + yyMMdd.slice(4, 6);
}

function mtValueDate(mmdd, bookingDate) {
  if (!mmdd) return null;
  if (!/^\d{4}$/.test(mmdd)) throw new StatementParseError('Invalid MT940 value date.', 'invalid_date');
  const bookingYear = Number(bookingDate.slice(0, 4));
  const bookingMonth = Number(bookingDate.slice(5, 7));
  const valueMonth = Number(mmdd.slice(0, 2));
  let year = bookingYear;
  if (bookingMonth === 12 && valueMonth === 1) year += 1;
  else if (bookingMonth === 1 && valueMonth === 12) year -= 1;
  return String(year) + '-' + mmdd.slice(0, 2) + '-' + mmdd.slice(2, 4);
}

function signedByIndicator(cents, indicator) {
  const credit = indicator === 'C' || indicator === 'RC' || indicator === 'CR';
  return credit ? cents : -cents;
}

function parseBalance(value, tag, defaultCurrency) {
  const match = /^([CD])(\d{6})([A-Z]{3})?([0-9]+(?:[.,][0-9]+)?)$/.exec(String(value).trim());
  if (!match) throw new StatementParseError('Invalid :' + tag + ': balance record.', 'invalid_balance');
  const unsigned = parseAmountCents(match[4], 'balance');
  const signed = match[1] === 'C' ? unsigned : -unsigned;
  return {
    tag,
    date: mtDate(match[2]),
    currency: match[3] || defaultCurrency || null,
    amountCents: signed.toString(),
    amount: formatCents(signed),
    indicator: match[1],
  };
}

function tokenizeMt940(source) {
  const statements = [];
  let statement = null;
  let currentRecord = null;
  for (const line of String(source).replace(/\r\n?/g, '\n').split('\n')) {
    const match = /^:(\d{2}[A-Z]?):(.*)$/.exec(line);
    if (match) {
      if (match[1] === '20') {
        if (statement) statements.push(statement);
        statement = { records: [] };
      } else if (!statement) {
        statement = { records: [] };
      }
      currentRecord = { tag: match[1], value: match[2] };
      statement.records.push(currentRecord);
    } else if (currentRecord && line.length) {
      currentRecord.value += '\n' + line;
    }
  }
  if (statement) statements.push(statement);
  return statements;
}

function parse86(raw) {
  const value = String(raw || '').replace(/\r\n?/g, '\n').trim();
  const subfields = {};
  const subfieldMatches = [...value.matchAll(/\?([2][0-9])/g)];
  for (let i = 0; i < subfieldMatches.length; i += 1) {
    const current = subfieldMatches[i];
    const start = current.index + current[0].length;
    const end = i + 1 < subfieldMatches.length ? subfieldMatches[i + 1].index : value.length;
    subfields[current[1]] = value.slice(start, end).trim();
  }
  const structuredTags = {};
  const structuredMatches = [...value.matchAll(/(?:^|\/)([A-Z][A-Z0-9]{1,7})\//g)];
  for (let i = 0; i < structuredMatches.length; i += 1) {
    const current = structuredMatches[i];
    const valueStart = current.index + current[0].length;
    const next = structuredMatches[i + 1];
    const valueEnd = next ? next.index : value.length;
    const fieldValue = value.slice(valueStart, valueEnd).replace(/\?[2][0-9][\s\S]*$/, '').trim();
    if (!Object.hasOwn(structuredTags, current[1])) structuredTags[current[1]] = fieldValue;
    else structuredTags[current[1]] += ' ' + fieldValue;
  }
  const plain = value.replace(/\?[2][0-9]/g, ' ').replace(/\/[A-Z][A-Z0-9]{1,7}\//g, ' ').replace(/\s+/g, ' ').trim();
  const remittance = structuredTags.SVWZ || subfields['20'] || subfields['21'] || plain || value;
  const counterparty = subfields['21'] || subfields['22'] || subfields['23'] || '';
  return {
    raw86: value,
    structuredTags,
    subfields,
    endToEndId: structuredTags.EREF || null,
    iban: structuredTags.IBAN || null,
    bic: structuredTags.BIC || null,
    remittance,
    counterparty,
  };
}

function parseMt940Transaction(value, statementYear) {
  const text = String(value).replace(/\r\n?/g, '\n').split('\n')[0].trim();
  const match = /^(\d{6})(\d{4})?(RC|RD|CR|DR|C|D)([0-9]+(?:[.,][0-9]+)?)(.*)$/.exec(text);
  if (!match) throw new StatementParseError('Could not parse MT940 :61: entry: ' + text.slice(0, 32), 'invalid_transaction');
  const bookingDate = mtDate(match[1]);
  const valueDate = match[2] ? mtValueDate(match[2], bookingDate) : null;
  const marker = match[3];
  const reversal = marker.length === 2;
  let direction;
  let reversalOf = null;
  if (marker === 'RC' || marker === 'CR') {
    direction = 'debit';
    reversalOf = 'credit';
  } else if (marker === 'RD' || marker === 'DR') {
    direction = 'credit';
    reversalOf = 'debit';
  } else {
    direction = marker === 'C' ? 'credit' : 'debit';
  }
  const amountCents = parseAmountCents(match[4], 'transaction amount');
  let tail = match[5].trim();
  let transactionType = null;
  const typeMatch = /^([A-Z][A-Z0-9]{3})(.*)$/.exec(tail);
  if (typeMatch && /^[NFP][A-Z0-9]{3}$/.test(typeMatch[1])) {
    transactionType = typeMatch[1];
    tail = typeMatch[2].trim();
  }
  const referenceSplit = tail.indexOf('//');
  const customerReference = (referenceSplit >= 0 ? tail.slice(0, referenceSplit) : tail).trim() || null;
  const bankReference = referenceSplit >= 0 ? tail.slice(referenceSplit + 2).trim() || null : null;
  const signedCents = direction === 'credit' ? amountCents : -amountCents;
  return {
    bookingDate,
    valueDate,
    direction,
    reversal,
    reversalOf,
    transactionType,
    amountCents: amountCents.toString(),
    amount: formatCents(amountCents),
    impactCents: signedCents.toString(),
    customerReference,
    bankReference,
    reference: customerReference || bankReference || null,
    endToEndId: null,
    remittance: '',
    description: '',
    counterparty: '',
    sepaTags: {},
    subfields: {},
    raw86: '',
    source: 'mt940',
    sourceStatementYear: statementYear,
  };
}

function parseMt940Block(block, index) {
  const records = block.records;
  const first = tag => records.find(record => record.tag === tag)?.value ?? null;
  const all = tag => records.filter(record => record.tag === tag);
  const openingRecord = records.find(record => record.tag === '60F' || record.tag === '60M');
  const closeRecord = [...records].reverse().find(record => record.tag === '62F' || record.tag === '62M');
  const availableRecord = [...records].reverse().find(record => record.tag === '64');
  const openingBalance = openingRecord ? parseBalance(openingRecord.value, openingRecord.tag) : null;
  const closingBalance = closeRecord ? parseBalance(closeRecord.value, closeRecord.tag, openingBalance?.currency) : null;
  const availableBalance = availableRecord ? parseBalance(availableRecord.value, availableRecord.tag, openingBalance?.currency) : null;
  const accountValue = first('25');
  const account = accountValue ? accountValue.trim().split(/\r?\n/)[0] : null;
  const currency = openingBalance?.currency || closingBalance?.currency || null;
  const transactions = [];
  for (let i = 0; i < records.length; i += 1) {
    if (records[i].tag !== '61') continue;
    const transaction = parseMt940Transaction(records[i].value, openingBalance?.date?.slice(0, 4) || null);
    transaction.currency = currency;
    for (let j = i + 1; j < records.length && records[j].tag !== '61'; j += 1) {
      if (records[j].tag === '86') {
        const parsed86 = parse86(records[j].value);
        transaction.sepaTags = parsed86.structuredTags;
        transaction.subfields = parsed86.subfields;
        transaction.raw86 = parsed86.raw86;
        transaction.endToEndId = parsed86.endToEndId;
        transaction.remittance = parsed86.remittance;
        transaction.description = parsed86.remittance;
        transaction.counterparty = parsed86.counterparty;
        transaction.iban = parsed86.iban;
        transaction.bic = parsed86.bic;
      }
    }
    transactions.push(transaction);
  }
  return {
    statementId: first('20')?.trim() || 'statement-' + String(index + 1),
    sequence: first('28C')?.trim() || null,
    accountNumber: account,
    iban: account && /^[A-Z]{2}/i.test(account) ? account : null,
    currency: currency || transactions[0]?.currency || null,
    openingBalance,
    closingBalance,
    availableBalance,
    fromDate: openingBalance?.date || null,
    toDate: closingBalance?.date || null,
    transactions,
    sourceFormat: 'mt940',
  };
}

function localName(name) {
  return String(name || '').split(':').pop();
}

function decodeXmlText(value) {
  return String(value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, number) => String.fromCodePoint(parseInt(number, 10)));
}

function parseXmlTree(source) {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) {
    throw new StatementParseError('DTD and entity declarations are not accepted.', 'unsafe_xml');
  }
  const document = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [document];
  const tokenPattern = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<[^>]+>|[^<]+/g;
  let token;
  while ((token = tokenPattern.exec(source)) !== null) {
    const part = token[0];
    if (part.startsWith('<!--') || part.startsWith('<?')) continue;
    if (part.startsWith('<![CDATA[')) {
      stack[stack.length - 1].text += part.slice(9, -3);
      continue;
    }
    if (part.startsWith('</')) {
      const name = part.slice(2, -1).trim();
      if (stack.length < 2 || stack[stack.length - 1].name !== name) {
        throw new StatementParseError('Malformed XML closing element.', 'invalid_xml');
      }
      stack.pop();
      continue;
    }
    if (part.startsWith('<!')) throw new StatementParseError('Unsupported XML declaration.', 'unsafe_xml');
    if (part.startsWith('<')) {
      const selfClosing = /\/\s*>$/.test(part);
      const inner = part.slice(1, selfClosing ? part.lastIndexOf('/') : -1).trim();
      const nameMatch = /^([^\s/>]+)/.exec(inner);
      if (!nameMatch) throw new StatementParseError('Malformed XML element.', 'invalid_xml');
      const attrs = {};
      const attrText = inner.slice(nameMatch[0].length);
      const attrPattern = /([^\s=]+)\s*=\s*("[^"]*"|'[^']*')/g;
      let attr;
      while ((attr = attrPattern.exec(attrText)) !== null) {
        attrs[attr[1]] = decodeXmlText(attr[2].slice(1, -1));
      }
      const node = { name: nameMatch[1], attrs, children: [], text: '' };
      stack[stack.length - 1].children.push(node);
      if (!selfClosing) stack.push(node);
      continue;
    }
    stack[stack.length - 1].text += decodeXmlText(part);
  }
  if (stack.length !== 1) throw new StatementParseError('Unclosed XML element.', 'invalid_xml');
  return document;
}

function child(node, wanted) {
  return node?.children?.find(item => localName(item.name) === wanted) || null;
}

function children(node, wanted) {
  return (node?.children || []).filter(item => localName(item.name) === wanted);
}

function descendants(node, wanted, output = []) {
  for (const item of node?.children || []) {
    if (localName(item.name) === wanted) output.push(item);
    descendants(item, wanted, output);
  }
  return output;
}

function textContent(node) {
  if (!node) return '';
  return String(node.text || '') + (node.children || []).map(textContent).join('');
}

function nodeText(node, wanted) {
  return textContent(child(node, wanted)).trim() || null;
}

function nodeDate(node, wanted) {
  const dateNode = child(node, wanted);
  if (!dateNode) return null;
  const raw = textContent(dateNode).trim();
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
  return match ? match[1] : null;
}

function parseCamtBalance(balanceNode) {
  const typeNode = child(child(balanceNode, 'Tp'), 'CdOrPrtry');
  const type = nodeText(typeNode, 'Cd') || nodeText(child(balanceNode, 'Tp'), 'Cd') || null;
  const amountNode = child(balanceNode, 'Amt');
  if (!amountNode) return null;
  const amount = parseAmountCents(textContent(amountNode).trim(), 'CAMT balance');
  const indicator = nodeText(balanceNode, 'CdtDbtInd') || 'CRDT';
  const signed = indicator === 'DBIT' ? -amount : amount;
  const date = nodeDate(balanceNode, 'Dt') || nodeDate(balanceNode, 'DtTm');
  return {
    type,
    date,
    currency: amountNode.attrs.Ccy || null,
    amountCents: signed.toString(),
    amount: formatCents(signed),
    indicator,
  };
}

function firstText(node, name) {
  const found = descendants(node, name)[0];
  return found ? textContent(found).trim() || null : null;
}

function parseCamtStatement(stmtNode, index) {
  const accountNode = child(stmtNode, 'Acct');
  const accountId = child(accountNode, 'Id');
  const iban = nodeText(accountId, 'IBAN');
  const accountNumber = iban || nodeText(child(accountId, 'Othr'), 'Id');
  const balances = children(stmtNode, 'Bal').map(parseCamtBalance).filter(Boolean);
  const openingBalance = balances.find(balance => balance.type === 'OPBD') || null;
  const closingBalance = balances.find(balance => balance.type === 'CLBD') || null;
  const availableBalance = balances.find(balance => balance.type === 'OPAV' || balance.type === 'CLAV') || null;
  const entries = [];
  for (const entryNode of children(stmtNode, 'Ntry')) {
    const amountNode = child(entryNode, 'Amt');
    if (!amountNode) continue;
    const amountCents = parseAmountCents(textContent(amountNode).trim(), 'CAMT entry amount');
    const indicator = nodeText(entryNode, 'CdtDbtInd') || 'CRDT';
    const direction = indicator === 'DBIT' ? 'debit' : 'credit';
    const impactCents = direction === 'credit' ? amountCents : -amountCents;
    const details = descendants(entryNode, 'TxDtls');
    const references = details.map(item => firstText(item, 'EndToEndId')).filter(Boolean);
    const remittanceParts = details.flatMap(item => descendants(item, 'Ustrd').map(textContent)).map(value => value.trim()).filter(Boolean);
    const debtorNames = details.map(item => {
      const debtor = descendants(item, 'Dbtr')[0];
      return firstText(debtor, 'Nm');
    }).filter(Boolean);
    const creditorNames = details.map(item => {
      const creditor = descendants(item, 'Cdtr')[0];
      return firstText(creditor, 'Nm');
    }).filter(Boolean);
    const reversal = nodeText(entryNode, 'RvslInd') === 'true' || nodeText(entryNode, 'RvslInd') === 'true'.toUpperCase();
    const bankReference = nodeText(entryNode, 'AcctSvcrRef') || nodeText(entryNode, 'NtryRef');
    const bookingDate = nodeDate(entryNode, 'BookgDt');
    const valueDate = nodeDate(entryNode, 'ValDt');
    const remittance = [...new Set(remittanceParts)].join(' | ');
    const tx = {
      bookingDate,
      valueDate,
      direction,
      reversal,
      reversalOf: null,
      transactionType: firstText(entryNode, 'Cd') || null,
      amountCents: amountCents.toString(),
      amount: formatCents(amountCents),
      impactCents: impactCents.toString(),
      customerReference: references[0] || null,
      bankReference,
      reference: references[0] || bankReference || null,
      endToEndId: references[0] || null,
      references: [...new Set(references)],
      remittance,
      description: remittance || firstText(entryNode, 'AddtlNtryInf') || '',
      counterparty: direction === 'credit' ? (debtorNames[0] || '') : (creditorNames[0] || ''),
      debtorName: debtorNames[0] || null,
      creditorName: creditorNames[0] || null,
      currency: amountNode.attrs.Ccy || openingBalance?.currency || null,
      source: 'camt.053',
    };
    entries.push(tx);
  }
  const transactionDates = entries.map(entry => entry.bookingDate).filter(Boolean).sort();
  return {
    statementId: nodeText(stmtNode, 'Id') || 'statement-' + String(index + 1),
    sequence: nodeText(stmtNode, 'ElctrncSeqNb') || nodeText(stmtNode, 'LglSeqNb') || null,
    accountNumber,
    iban,
    currency: openingBalance?.currency || closingBalance?.currency || entries[0]?.currency || null,
    openingBalance,
    closingBalance,
    availableBalance,
    fromDate: openingBalance?.date || transactionDates[0] || null,
    toDate: closingBalance?.date || transactionDates.at(-1) || null,
    transactions: entries,
    sourceFormat: 'camt.053',
  };
}

function maskIdentifier(value) {
  if (value === null || value === undefined || value === '') return value;
  const text = String(value);
  const compact = text.replace(/\s+/g, '');
  if (compact.length <= 4) return '*'.repeat(compact.length);
  if (/^[A-Z]{2}\d{2}[A-Z0-9]+$/i.test(compact)) {
    return compact.slice(0, 2) + '*'.repeat(Math.max(0, compact.length - 6)) + compact.slice(-4);
  }
  return '*'.repeat(Math.max(1, compact.length - 4)) + compact.slice(-4);
}

function redactString(text) {
  return String(text).replace(/\b([A-Z]{2}\d{2})[A-Z0-9]{8,30}\b/gi, match => maskIdentifier(match));
}

function redactIdentifiers(value, key = '') {
  if (Array.isArray(value)) return value.map(item => redactIdentifiers(item, key));
  if (value && typeof value === 'object') {
    const result = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      if (/(?:iban|account(?:number|id)?|acctid)/i.test(childKey) && childValue) {
        result[childKey] = maskIdentifier(childValue);
      } else {
        result[childKey] = redactIdentifiers(childValue, childKey);
      }
    }
    return result;
  }
  return typeof value === 'string' ? redactString(value) : value;
}

export function parseStatement(source, options = {}) {
  if (typeof source !== 'string') throw new StatementParseError('Statement input must be text.', 'invalid_input');
  if (Buffer.byteLength(source, 'utf8') > MAX_INPUT_BYTES) {
    throw new StatementParseError('Statement input exceeds 8 MB.', 'input_too_large');
  }
  const requestedFormat = options.format || 'auto';
  const format = requestedFormat === 'auto'
    ? (/^\s*</.test(source) ? 'camt.053' : 'mt940')
    : requestedFormat;
  let statements;
  if (format === 'mt940') {
    statements = tokenizeMt940(source).map(parseMt940Block);
  } else if (format === 'camt.053' || format === 'camt053' || format === 'xml') {
    const tree = parseXmlTree(source);
    const statementNodes = descendants(tree, 'Stmt');
    if (!statementNodes.length) throw new StatementParseError('No camt.053 Stmt element found.', 'invalid_statement');
    statements = statementNodes.map(parseCamtStatement);
  } else {
    throw new StatementParseError('Unsupported statement format: ' + format, 'unsupported_format');
  }
  if (!statements.length) throw new StatementParseError('No statement blocks found.', 'invalid_statement');
  const parsed = {
    schemaVersion: '1.0',
    sourceFormat: format === 'mt940' ? 'mt940' : 'camt.053',
    statementCount: statements.length,
    statements,
  };
  return options.maskIdentifiers === false ? parsed : redactIdentifiers(parsed);
}

function signedTransactionCents(transaction) {
  if (transaction.impactCents !== undefined && transaction.impactCents !== null) return BigInt(transaction.impactCents);
  const amount = BigInt(transaction.amountCents || '0');
  return transaction.direction === 'debit' ? -amount : amount;
}

function utcDayDifference(from, to) {
  const start = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  return Number.isFinite(start) && Number.isFinite(end) ? Math.round((end - start) / 86400000) : 0;
}

export function verifyStatementBalances(parsed) {
  if (!parsed || !Array.isArray(parsed.statements)) {
    throw new StatementParseError('Expected parsed statement data.', 'invalid_input');
  }
  const statementAudits = parsed.statements.map((statement, index) => {
    if (!statement.openingBalance || !statement.closingBalance) {
      return {
        statementId: statement.statementId || 'statement-' + String(index + 1),
        checked: false,
        balanced: null,
        reason: !statement.openingBalance ? 'opening_balance_missing' : 'closing_balance_missing',
        differenceCents: null,
        openingCents: statement.openingBalance?.amountCents ?? null,
        transactionNetCents: null,
        closingCents: statement.closingBalance?.amountCents ?? null,
      };
    }
    const opening = BigInt(statement.openingBalance.amountCents);
    const closing = BigInt(statement.closingBalance.amountCents);
    const transactionNet = (statement.transactions || []).reduce((sum, transaction) => sum + signedTransactionCents(transaction), 0n);
    const difference = opening + transactionNet - closing;
    return {
      statementId: statement.statementId || 'statement-' + String(index + 1),
      checked: true,
      balanced: difference === 0n,
      differenceCents: difference.toString(),
      openingCents: opening.toString(),
      transactionNetCents: transactionNet.toString(),
      expectedClosingCents: (opening + transactionNet).toString(),
      closingCents: closing.toString(),
    };
  });
  const referenceMap = new Map();
  for (const statement of parsed.statements) {
    for (const transaction of statement.transactions || []) {
      const refs = [...new Set([
        transaction.endToEndId,
        transaction.customerReference,
        transaction.bankReference,
        ...(transaction.references || []),
      ].filter(value => typeof value === 'string' && value.trim()))];
      for (const reference of refs) {
        const key = reference.trim().toUpperCase();
        if (!referenceMap.has(key)) referenceMap.set(key, []);
        referenceMap.get(key).push({ statementId: statement.statementId, bookingDate: transaction.bookingDate || null });
      }
    }
  }
  const duplicateReferences = [...referenceMap.entries()]
    .filter(([, occurrences]) => occurrences.length > 1)
    .map(([reference, occurrences]) => ({ reference, occurrences }));
  const dates = [...new Set(parsed.statements.flatMap(statement => (statement.transactions || []).map(tx => tx.bookingDate).filter(Boolean)))].sort();
  const dateGaps = [];
  for (let i = 1; i < dates.length; i += 1) {
    const days = utcDayDifference(dates[i - 1], dates[i]);
    if (days > 1) dateGaps.push({ from: dates[i - 1], to: dates[i], missingCalendarDays: days - 1, note: 'Potential gap; weekends and bank holidays may be normal.' });
  }
  return {
    ok: statementAudits.every(audit => audit.balanced !== false),
    statements: statementAudits,
    duplicateReferences,
    dateGaps,
    summary: {
      checkedStatements: statementAudits.filter(audit => audit.checked).length,
      uncheckableStatements: statementAudits.filter(audit => !audit.checked).length,
      mismatchedStatements: statementAudits.filter(audit => audit.balanced === false).length,
      duplicateReferenceCount: duplicateReferences.length,
      potentialDateGapCount: dateGaps.length,
    },
  };
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function toCsv(parsed) {
  const header = [
    'statement_id', 'account', 'currency', 'booking_date', 'value_date', 'direction', 'reversal',
    'amount', 'amount_cents', 'transaction_type', 'customer_reference', 'bank_reference',
    'end_to_end_id', 'counterparty', 'remittance',
  ];
  const rows = [header];
  for (const statement of parsed.statements || []) {
    for (const transaction of statement.transactions || []) {
      rows.push([
        statement.statementId,
        statement.accountNumber || '',
        transaction.currency || statement.currency || '',
        transaction.bookingDate || '',
        transaction.valueDate || '',
        transaction.direction,
        transaction.reversal ? 'true' : 'false',
        formatCents(signedTransactionCents(transaction)),
        signedTransactionCents(transaction).toString(),
        transaction.transactionType || '',
        transaction.customerReference || '',
        transaction.bankReference || '',
        transaction.endToEndId || '',
        transaction.counterparty || '',
        transaction.remittance || '',
      ]);
    }
  }
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function xmlEscape(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function ofxDate(value) {
  return value ? value.replace(/-/g, '') + '120000' : '20261226000000';
}

function fitId(statement, transaction) {
  const stable = [
    statement.accountNumber || '',
    statement.statementId || '',
    transaction.bookingDate || '',
    transaction.valueDate || '',
    signedTransactionCents(transaction).toString(),
    transaction.endToEndId || '',
    transaction.customerReference || '',
    transaction.bankReference || '',
    transaction.description || transaction.remittance || '',
  ].join('|');
  return createHashHex(stable).slice(0, 32).toUpperCase();
}

function createHashHex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function toQbo(parsed) {
  const allTransactions = (parsed.statements || []).flatMap(statement =>
    (statement.transactions || []).map(transaction => ({ statement, transaction })),
  );
  const firstStatement = parsed.statements?.[0] || {};
  const transactions = allTransactions.map(({ statement, transaction }) => {
    const signed = signedTransactionCents(transaction);
    const type = signed < 0n ? 'DEBIT' : 'CREDIT';
    const name = transaction.counterparty || transaction.description || transaction.remittance || transaction.endToEndId || 'Bank transaction';
    return [
      '<STMTTRN>',
      '<TRNTYPE>' + type + '</TRNTYPE>',
      '<DTPOSTED>' + ofxDate(transaction.bookingDate) + '</DTPOSTED>',
      '<TRNAMT>' + formatCents(signed) + '</TRNAMT>',
      '<FITID>' + fitId(statement, transaction) + '</FITID>',
      '<NAME>' + xmlEscape(name.slice(0, 32)) + '</NAME>',
      transaction.description || transaction.remittance ? '<MEMO>' + xmlEscape(transaction.description || transaction.remittance) + '</MEMO>' : '',
      '</STMTTRN>',
    ].join('');
  }).join('');
  const currency = firstStatement.currency || 'EUR';
  const account = firstStatement.accountNumber || 'REDACTED';
  const firstDate = [...allTransactions].map(item => item.transaction.bookingDate).filter(Boolean).sort()[0] || firstStatement.fromDate;
  const lastDate = [...allTransactions].map(item => item.transaction.bookingDate).filter(Boolean).sort().at(-1) || firstStatement.toDate;
  const opening = firstStatement.openingBalance ? formatCents(firstStatement.openingBalance.amountCents) : '0.00';
  const closing = firstStatement.closingBalance ? formatCents(firstStatement.closingBalance.amountCents) : '0.00';
  const statementDate = ofxDate(lastDate);
  return [
    '<?xml version=\"1.0\" encoding=\"UTF-8\"?>',
    '<?OFX OFXHEADER=\"200\" VERSION=\"220\" SECURITY=\"NONE\" OLDFILEUID=\"NONE\" NEWFILEUID=\"' + createHashHex(JSON.stringify(parsed)).slice(0, 32).toUpperCase() + '\"?>',
    '<OFX>',
    '<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0</CODE><SEVERITY>INFO</SEVERITY></STATUS><DTSERVER>' + statementDate + '</DTSERVER><LANGUAGE>ENG</LANGUAGE><FI><ORG>Any1Tan</ORG><FID>00000</FID></FI></SONRS></SIGNONMSGSRSV1>',
    '<BANKMSGSRSV1><STMTTRNRS><TRNUID>1</TRNUID><STATUS><CODE>0</CODE><SEVERITY>INFO</SEVERITY></STATUS><STMTRS>',
    '<CURDEF>' + xmlEscape(currency) + '</CURDEF>',
    '<BANKACCTFROM><BANKID>000000</BANKID><ACCTID>' + xmlEscape(account) + '</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM>',
    '<BANKTRANLIST><DTSTART>' + ofxDate(firstDate) + '</DTSTART><DTEND>' + ofxDate(lastDate) + '</DTEND>' + transactions + '</BANKTRANLIST>',
    '<LEDGERBAL><BALAMT>' + closing + '</BALAMT><DTASOF>' + statementDate + '</DTASOF></LEDGERBAL>',
    '<AVAILBAL><BALAMT>' + closing + '</BALAMT><DTASOF>' + statementDate + '</DTASOF></AVAILBAL>',
    '</STMTRS></STMTTRNRS></BANKMSGSRSV1>',
    '</OFX>',
    '',
  ].join('');
}

export function inspectSepa86Tags(source, options = {}) {
  if (typeof source !== 'string') throw new StatementParseError('Input must be text.', 'invalid_input');
  const blocks = tokenizeMt940(source);
  const fields = blocks.flatMap(block => block.records.filter(record => record.tag === '86').map(record => parse86(record.value)));
  const result = fields.length ? fields : [parse86(source)];
  return options.maskIdentifiers === false ? result : redactIdentifiers(result);
}
