import { inspectSepa86Tags, parseStatement, toCsv, toQbo, verifyStatementBalances } from './engine.mjs';
import { UserInputError, readWorkspaceText, writeWorkspaceText } from './workspace.mjs';

const sourceProperties = {
  text: { type: 'string', maxLength: 8 * 1024 * 1024, description: 'Statement text to parse locally.' },
  inputPath: { type: 'string', description: 'Relative UTF-8 file path inside MCP_WORKSPACE_ROOT.' },
  format: { type: 'string', enum: ['auto', 'mt940', 'camt.053'], description: 'Input format; auto detects XML versus MT940.' },
  maskIdentifiers: { type: 'boolean', description: 'Mask IBAN and account identifiers in results. Defaults to true.' },
};

export const TOOLS = [
  {
    name: 'parse_bank_statement',
    description: 'Parse a local SWIFT MT940/MT942 or ISO 20022 camt.053 statement with exact integer-cent amounts and identifier masking by default.',
    inputSchema: { type: 'object', properties: sourceProperties, additionalProperties: false },
  },
  {
    name: 'verify_statement_balances',
    description: 'Audit opening balance plus signed entries against closing balance and report duplicate references and possible transaction-date gaps.',
    inputSchema: { type: 'object', properties: sourceProperties, additionalProperties: false },
  },
  {
    name: 'convert_to_qbo_or_csv',
    description: 'Convert a local statement to normalized CSV or OFX 2.2 XML Web Connect .QBO using a scoped, symlink-safe output path.',
    inputSchema: {
      type: 'object',
      properties: {
        ...sourceProperties,
        exportFormat: { type: 'string', enum: ['csv', 'qbo'] },
        outputPath: { type: 'string', description: 'Relative output path inside MCP_WORKSPACE_ROOT.' },
        overwrite: { type: 'boolean', description: 'Defaults to false; replacement must be requested explicitly.' },
      },
      required: ['exportFormat', 'outputPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_sepa_86_tags',
    description: 'Inspect MT940 :86: narrative fields, /EREF/, /SVWZ/, /IBAN/, /BIC/, and ?20 through ?29 subfields.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: 8 * 1024 * 1024, description: 'MT940 source text or raw :86: field text.' },
        field86: { type: 'string', maxLength: 65536, description: 'One raw :86: field body.' },
        inputPath: { type: 'string', description: 'Relative UTF-8 file path inside MCP_WORKSPACE_ROOT.' },
        maskIdentifiers: { type: 'boolean', description: 'Defaults to true.' },
      },
      additionalProperties: false,
    },
  },
];

function contextOptions(context) {
  return {
    root: context.workspaceRoot,
    cliMode: context.cliMode === true,
  };
}

async function getSource(args, context) {
  const textPresent = typeof args.text === 'string';
  const pathPresent = typeof args.inputPath === 'string';
  if (textPresent === pathPresent) {
    throw new UserInputError('Provide exactly one of text or inputPath.', 'invalid_input');
  }
  if (textPresent) return args.text;
  return (await readWorkspaceText(args.inputPath, contextOptions(context))).text;
}

export async function runTool(name, args, context = {}) {
  const maskIdentifiers = args.maskIdentifiers !== false;
  if (name === 'parse_bank_statement') {
    const source = await getSource(args, context);
    return parseStatement(source, { format: args.format || 'auto', maskIdentifiers });
  }
  if (name === 'verify_statement_balances') {
    const source = await getSource(args, context);
    const parsed = parseStatement(source, { format: args.format || 'auto', maskIdentifiers });
    return {
      sourceFormat: parsed.sourceFormat,
      statementCount: parsed.statementCount,
      audit: verifyStatementBalances(parsed),
    };
  }
  if (name === 'convert_to_qbo_or_csv') {
    const source = await getSource(args, context);
    const parsed = parseStatement(source, { format: args.format || 'auto', maskIdentifiers });
    const output = args.exportFormat === 'csv' ? toCsv(parsed) : toQbo(parsed);
    const receipt = await writeWorkspaceText(args.outputPath, output, {
      ...contextOptions(context),
      overwrite: args.overwrite === true,
    });
    return { format: args.exportFormat, ...receipt };
  }
  if (name === 'inspect_sepa_86_tags') {
    const provided = [typeof args.text === 'string', typeof args.field86 === 'string', typeof args.inputPath === 'string'].filter(Boolean).length;
    if (provided !== 1) throw new UserInputError('Provide exactly one of text, field86, or inputPath.', 'invalid_input');
    const source = typeof args.field86 === 'string'
      ? args.field86
      : typeof args.text === 'string'
        ? args.text
        : (await readWorkspaceText(args.inputPath, contextOptions(context))).text;
    return { fields: inspectSepa86Tags(source, { maskIdentifiers }) };
  }
  throw new UserInputError('Unknown tool: ' + String(name), 'unknown_tool');
}
