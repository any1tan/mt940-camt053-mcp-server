import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  inspectSepa86Tags,
  parseStatement,
  toCsv,
  toQbo,
  verifyStatementBalances,
} from '../src/engine.mjs';
import { startHttpServer, createJsonRpcHandler } from '../src/mcp.mjs';
import { readWorkspaceText, writeWorkspaceText } from '../src/workspace.mjs';
import { TOOLS, runTool } from '../src/tools.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(TEST_DIR, '..');
const MT940 = await readFile(path.join(PACKAGE_DIR, 'samples/sample-eur-sepa.mt940'), 'utf8');
const CAMT = await readFile(path.join(PACKAGE_DIR, 'samples/sample-iso20022-camt053.xml'), 'utf8');

async function withTempDirectory(run) {
  const directory = await mkdtemp(path.join(PACKAGE_DIR, '.test-tmp-'));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('auto-detects MT940 fixture', () => {
  const parsed = parseStatement(MT940);
  assert.equal(parsed.sourceFormat, 'mt940');
  assert.equal(parsed.statementCount, 1);
});

test('parses multiple MT940 statement blocks in one file', () => {
  const parsed = parseStatement(MT940 + '\n' + MT940.replace('DEMO-20261226-001', 'DEMO-20261226-002'));
  assert.equal(parsed.statementCount, 2);
  assert.equal(parsed.statements[1].statementId, 'DEMO-20261226-002');
});

test('reads statement identifier and sequence', () => {
  const statement = parseStatement(MT940).statements[0];
  assert.equal(statement.statementId, 'DEMO-20261226-001');
  assert.equal(statement.sequence, '001/001');
});

test('masks IBAN by default', () => {
  const parsed = parseStatement(MT940);
  assert.notEqual(parsed.statements[0].accountNumber, 'DE00000000000000000000');
  assert.match(parsed.statements[0].accountNumber, /^DE\*+0000$/);
});

test('allows explicit local unmasked parse', () => {
  const parsed = parseStatement(MT940, { maskIdentifiers: false });
  assert.equal(parsed.statements[0].accountNumber, 'DE00000000000000000000');
});

test('parses comma decimal amounts into integer cents', () => {
  const parsed = parseStatement(MT940);
  assert.equal(parsed.statements[0].transactions[0].amountCents, '24567');
});

test('parses dot decimal amounts into integer cents', () => {
  const parsed = parseStatement(MT940);
  assert.equal(parsed.statements[0].transactions[1].amountCents, '12500');
});

test('parses booking and value dates from MT :61:', () => {
  const transaction = parseStatement(MT940).statements[0].transactions[0];
  assert.equal(transaction.bookingDate, '2026-12-26');
  assert.equal(transaction.valueDate, '2026-12-26');
});

test('parses NTRF transaction type code', () => {
  assert.equal(parseStatement(MT940).statements[0].transactions[0].transactionType, 'NTRF');
});

test('parses customer and bank references', () => {
  const transaction = parseStatement(MT940).statements[0].transactions[0];
  assert.equal(transaction.customerReference, 'NONREF');
  assert.equal(transaction.bankReference, 'BANK001');
});

test('treats RC as reversal of credit with debit impact', () => {
  const transaction = parseStatement(MT940).statements[0].transactions[2];
  assert.equal(transaction.reversal, true);
  assert.equal(transaction.reversalOf, 'credit');
  assert.equal(transaction.direction, 'debit');
  assert.equal(transaction.impactCents, '-2500');
});

test('treats RD as reversal of debit with credit impact', () => {
  const source = MT940.replace(':61:2612261226RC25,00', ':61:2612261226RD25,00');
  const transaction = parseStatement(source).statements[0].transactions[2];
  assert.equal(transaction.reversal, true);
  assert.equal(transaction.reversalOf, 'debit');
  assert.equal(transaction.direction, 'credit');
  assert.equal(transaction.impactCents, '2500');
});

test('recognizes suffix reversal alias CR', () => {
  const source = MT940.replace(':61:2612261226RC25,00', ':61:2612261226CR25,00');
  assert.equal(parseStatement(source).statements[0].transactions[2].reversal, true);
});

test('reads structured EREF and SVWZ from :86:', () => {
  const transaction = parseStatement(MT940, { maskIdentifiers: false }).statements[0].transactions[0];
  assert.equal(transaction.endToEndId, 'INV-2026-117');
  assert.equal(transaction.remittance, 'Office supplies');
});

test('reads IBAN and BIC :86: tags', () => {
  const transaction = parseStatement(MT940, { maskIdentifiers: false }).statements[0].transactions[0];
  assert.equal(transaction.iban, 'DE00000000000000000000');
  assert.equal(transaction.bic, 'TESTDEFFXXX');
});

test('reads ?20 through ?22 subfields', () => {
  const fields = inspectSepa86Tags(MT940, { maskIdentifiers: false });
  assert.equal(fields[0].subfields['20'], 'SEPA CREDIT TRANSFER');
  assert.equal(fields[0].subfields['21'], 'Supplier payment');
  assert.equal(fields[0].subfields['22'], 'Invoice INV-2026-117');
});

test('MT940 fixture passes penny-exact balance audit', () => {
  const report = verifyStatementBalances(parseStatement(MT940));
  assert.equal(report.ok, true);
  assert.equal(report.statements[0].differenceCents, '0');
});

test('detects exact closing-balance mismatch in cents', () => {
  const source = MT940.replace(':62F:C261226EUR1345,67', ':62F:C261226EUR1345,68');
  const report = verifyStatementBalances(parseStatement(source));
  assert.equal(report.ok, false);
  assert.equal(report.statements[0].differenceCents, '-1');
});

test('detects duplicate references across entries', () => {
  const source = MT940.replace('/EREF/REV-001', '/EREF/INV-2026-117');
  const report = verifyStatementBalances(parseStatement(source));
  assert.equal(report.duplicateReferences.some(item => item.reference === 'INV-2026-117'), true);
});

test('reports potential calendar gaps between booking dates', () => {
  const source = MT940
    .replace(':61:2612261226D125.00', ':61:2612301230D125.00')
    .replace(':61:2612261226RC25,00', ':61:2612301230RC25,00');
  const report = verifyStatementBalances(parseStatement(source));
  assert.equal(report.dateGaps.some(item => item.from === '2026-12-26' && item.to === '2026-12-30'), true);
});

test('auto-detects camt.053 XML fixture', () => {
  const parsed = parseStatement(CAMT);
  assert.equal(parsed.sourceFormat, 'camt.053');
  assert.equal(parsed.statements[0].statementId, 'EUR-DAILY-001');
});

test('parses camt.053 OPBD and CLBD to integer cents', () => {
  const statement = parseStatement(CAMT).statements[0];
  assert.equal(statement.openingBalance.amountCents, '139567');
  assert.equal(statement.closingBalance.amountCents, '145092');
});

test('parses camt.053 entry direction, booking date, and value date', () => {
  const transactions = parseStatement(CAMT).statements[0].transactions;
  assert.equal(transactions[1].direction, 'debit');
  assert.equal(transactions[1].impactCents, '-2000');
  assert.equal(transactions[1].bookingDate, '2026-12-26');
  assert.equal(transactions[1].valueDate, '2026-12-26');
});

test('parses EndToEndId, remittance, and counterparty from TxDtls', () => {
  const transaction = parseStatement(CAMT).statements[0].transactions[0];
  assert.equal(transaction.endToEndId, 'ORDER-2026-388');
  assert.equal(transaction.remittance, 'December invoice settlement');
  assert.equal(transaction.counterparty, 'Example Customer Ltd');
});

test('camt.053 fixture passes balance audit', () => {
  assert.equal(verifyStatementBalances(parseStatement(CAMT)).ok, true);
});

test('accepts camt.053.001.02 namespace', () => {
  const source = CAMT.replace('camt.053.001.08', 'camt.053.001.02');
  assert.equal(parseStatement(source).sourceFormat, 'camt.053');
});

test('captures CAMT reversal indicator', () => {
  const source = CAMT.replace('<Sts><Cd>BOOK</Cd></Sts>', '<RvslInd>true</RvslInd><Sts><Cd>BOOK</Cd></Sts>');
  assert.equal(parseStatement(source).statements[0].transactions[0].reversal, true);
});

test('rejects DTD and entity declarations', () => {
  assert.throws(() => parseStatement('<!DOCTYPE x [<!ENTITY e SYSTEM \"file:///etc/passwd\">]><Document>&e;</Document>'), { code: 'unsafe_xml' });
});

test('rejects more than two decimal places instead of rounding', () => {
  assert.throws(() => parseStatement(CAMT.replace('75.25', '75.251')), { code: 'unsupported_precision' });
});

test('exports normalized CSV with exact signed cents', () => {
  const csv = toCsv(parseStatement(MT940));
  assert.match(csv.split('\r\n')[0], /amount_cents/);
  assert.match(csv, /-25\.00,-2500/);
});

test('exports QBO as OFX 2.2 XML', () => {
  const qbo = toQbo(parseStatement(MT940));
  assert.match(qbo, /OFXHEADER=\"200\" VERSION=\"220\"/);
  assert.match(qbo, /<STMTTRN>/);
  assert.match(qbo, /<TRNAMT>-25\.00<\/TRNAMT>/);
});

test('QBO FITID values are deterministic', () => {
  const first = toQbo(parseStatement(MT940, { maskIdentifiers: false }));
  const second = toQbo(parseStatement(MT940, { maskIdentifiers: false }));
  assert.deepEqual([...first.matchAll(/<FITID>([^<]+)<\/FITID>/g)].map(match => match[1]),
    [...second.matchAll(/<FITID>([^<]+)<\/FITID>/g)].map(match => match[1]));
});

test('CSV identifier masking preserves exact money and dates', () => {
  const csv = toCsv(parseStatement(MT940));
  assert.equal(csv.includes('DE00000000000000000000'), false);
  assert.equal(csv.includes('2026-12-26'), true);
  assert.equal(csv.includes('245.67'), true);
});

test('blocks parent traversal on read', async () => {
  await assert.rejects(readWorkspaceText('../FACTS.md', { root: PACKAGE_DIR }), { code: 'invalid_path' });
});

test('blocks symlink input paths', async () => {
  await withTempDirectory(async directory => {
    await symlink(path.join(PACKAGE_DIR, 'samples/sample-eur-sepa.mt940'), path.join(directory, 'linked.mt940'));
    await assert.rejects(readWorkspaceText('linked.mt940', { root: directory }), { code: 'symlink_blocked' });
  });
});

test('blocks accidental output overwrite by default', async () => {
  await withTempDirectory(async directory => {
    await writeFile(path.join(directory, 'out.csv'), 'old');
    await assert.rejects(writeWorkspaceText('out.csv', 'new', { root: directory }), { code: 'file_exists' });
  });
});

test('allows explicit output overwrite and returns SHA-256', async () => {
  await withTempDirectory(async directory => {
    const receipt = await writeWorkspaceText('out.csv', 'new', { root: directory, overwrite: true });
    assert.equal(receipt.bytes, 3);
    assert.match(receipt.sha256, /^[a-f0-9]{64}$/);
    assert.equal(await readFile(path.join(directory, 'out.csv'), 'utf8'), 'new');
  });
});

test('blocks output traversal', async () => {
  await withTempDirectory(async directory => {
    await assert.rejects(writeWorkspaceText('../escape.csv', 'no', { root: directory }), { code: 'invalid_path' });
  });
});

test('JSON-RPC handler initializes and lists four tools', async () => {
  const dispatch = createJsonRpcHandler();
  const initialized = await dispatch({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
  });
  assert.equal(initialized.result.serverInfo.name, 'io.github.any1tan/mt940-camt053-mcp');
  await dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const listed = await dispatch({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(listed.result.tools.length, 4);
});

test('JSON-RPC tool call returns structured parse result', async () => {
  const dispatch = createJsonRpcHandler();
  await dispatch({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
  });
  await dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const called = await dispatch({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'parse_bank_statement', arguments: { text: MT940 } },
  });
  assert.equal(called.result.structuredContent.sourceFormat, 'mt940');
});

test('stdio process completes initialize, tools/list, and tools/call roundtrips', { timeout: 10000 }, async () => {
  const script = path.join(PACKAGE_DIR, 'bin/mt940-camt053-mcp.mjs');
  const child = spawn(process.execPath, [script], {
    cwd: PACKAGE_DIR,
    env: { ...process.env, MCP_WORKSPACE_ROOT: PACKAGE_DIR },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test-client', version: '1.0.0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'parse_bank_statement', arguments: { text: MT940 } } },
  ];
  child.stdin.end(messages.map(message => JSON.stringify(message)).join('\n') + '\n');
  const exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => resolve(code));
  });
  assert.equal(exitCode, 0, stderr);
  const replies = stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(replies.length, 3);
  assert.equal(replies[0].result.serverInfo.name, 'io.github.any1tan/mt940-camt053-mcp');
  assert.equal(replies[1].result.tools.length, 4);
  assert.equal(replies[2].result.structuredContent.sourceFormat, 'mt940');
});

test('tool converter writes only under workspace and defaults to no overwrite', async () => {
  await withTempDirectory(async directory => {
    const result = await runTool('convert_to_qbo_or_csv', {
      text: MT940,
      exportFormat: 'csv',
      outputPath: 'exports/out.csv',
    }, { workspaceRoot: directory });
    assert.equal(result.format, 'csv');
    assert.equal(result.relativePath, 'exports/out.csv');
    await assert.rejects(runTool('convert_to_qbo_or_csv', {
      text: MT940,
      exportFormat: 'csv',
      outputPath: 'exports/out.csv',
    }, { workspaceRoot: directory }), { code: 'file_exists' });
  });
});

test('HTTP MCP binds locally and serves initialize plus tools/list', async () => {
  const instance = await startHttpServer({ host: '127.0.0.1', port: 0, workspaceRoot: PACKAGE_DIR });
  try {
    const response = await fetch(instance.ready.mcp, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test-http', version: '1.0' } },
      }),
    });
    const body = await response.json();
    assert.equal(body.result.serverInfo.version, '1.0.0');
  } finally {
    await new Promise(resolve => instance.server.close(resolve));
  }
});

test('refuses non-loopback HTTP without explicit remote mode and token', async () => {
  await assert.rejects(startHttpServer({ host: '0.0.0.0', port: 0 }), { code: 'unsafe_bind' });
});

test('server manifest matches required official MCP fields', async () => {
  const manifest = JSON.parse(await readFile(path.join(PACKAGE_DIR, 'server.json'), 'utf8'));
  assert.equal(manifest.$schema, 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json');
  assert.match(manifest.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  assert.ok(manifest.description.length <= 100);
  assert.equal(manifest.packages[0].version, '1.0.0');
});

test('directory submission pack covers the new package plus all five suite packages', async t => {
  const packPath = path.join(PACKAGE_DIR, 'directory-submission-pack.json');
  let raw;
  try {
    raw = await readFile(packPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      t.skip('directory-submission-pack.json is excluded from public distributions');
      return;
    }
    throw err;
  }
  const pack = JSON.parse(raw);
  assert.equal(pack.packageCount, 6);
  assert.equal(pack.externalSubmissions, 0);
  assert.equal(pack.packages.length, 6);
  for (const item of pack.packages) {
    assert.equal(item.entryPayloadPrepared, true);
    assert.equal(item.repository.verified, false);
    assert.match(item.submissionGate, /Confirm the canonical public repository URL/);
    assert.equal(Object.keys(item.entries).length, 5);
    assert.ok(item.entries.official_mcp_registry.description.length <= 100);
  }
});

test('CLI parse, verify, and conversion work end to end', async () => {
  await withTempDirectory(async directory => {
    await writeFile(path.join(directory, 'input.mt940'), MT940);
    const cli = path.join(PACKAGE_DIR, 'bin/mt940-camt053.mjs');
    const parsed = spawnSync(process.execPath, [cli, 'parse', 'input.mt940', '--workspace', directory], { encoding: 'utf8' });
    assert.equal(parsed.status, 0, parsed.stderr);
    assert.equal(JSON.parse(parsed.stdout).sourceFormat, 'mt940');
    const verified = spawnSync(process.execPath, [cli, 'verify', 'input.mt940', '--workspace', directory], { encoding: 'utf8' });
    assert.equal(verified.status, 0, verified.stderr);
    assert.equal(JSON.parse(verified.stdout).ok, true);
    const converted = spawnSync(process.execPath, [cli, 'convert', 'csv', 'input.mt940', '--out', 'output.csv', '--workspace', directory], { encoding: 'utf8' });
    assert.equal(converted.status, 0, converted.stderr);
    assert.match(await readFile(path.join(directory, 'output.csv'), 'utf8'), /amount_cents/);
  });
});

test('HTTP MCP completes tools/list and tools/call', async () => {
  const instance = await startHttpServer({ host: '127.0.0.1', port: 0, workspaceRoot: PACKAGE_DIR });
  try {
    const call = async (id, method, params = {}) => {
      const response = await fetch(instance.ready.mcp, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      });
      return response.json();
    };
    const initialized = await call(1, 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'http-client', version: '1.0' },
    });
    assert.equal(initialized.result.serverInfo.name, 'io.github.any1tan/mt940-camt053-mcp');
    const listed = await call(2, 'tools/list');
    assert.equal(listed.result.tools.length, 4);
    const called = await call(3, 'tools/call', {
      name: 'parse_bank_statement',
      arguments: { text: MT940 },
    });
    assert.equal(called.result.structuredContent.sourceFormat, 'mt940');
  } finally {
    await new Promise(resolve => instance.server.close(resolve));
  }
});
