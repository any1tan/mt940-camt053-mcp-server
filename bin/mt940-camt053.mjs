#!/usr/bin/env node
import path from 'node:path';
import { inspectSepa86Tags, parseStatement, toCsv, toQbo, verifyStatementBalances } from '../src/engine.mjs';
import { startHttpServer, serveStdio } from '../src/mcp.mjs';
import { readWorkspaceText, resolveWorkspaceRoot, writeWorkspaceText } from '../src/workspace.mjs';

const HELP = [
  'mt940-camt053 - local MT940 / CAMT.053 parsing, reconciliation, CSV and QBO export',
  '',
  'Usage:',
  '  mt940-camt053 parse <input> [--format auto|mt940|camt.053] [--workspace DIR] [--unmasked]',
  '  mt940-camt053 verify <input> [--format auto|mt940|camt.053] [--workspace DIR]',
  '  mt940-camt053 inspect <input> [--workspace DIR] [--unmasked]',
  '  mt940-camt053 convert <csv|qbo> <input> --out <relative-path> [--workspace DIR] [--overwrite] [--unmasked]',
  '  mt940-camt053 mcp [--workspace DIR]',
  '  mt940-camt053 serve [--host 127.0.0.1] [--port 0] [--token TOKEN] [--allow-remote] [--workspace DIR]',
  '',
  'Paths are relative to MCP_WORKSPACE_ROOT, --workspace, or the current directory.',
  'Identifier masking is on by default. Use --unmasked only for local trusted workflows.',
].join('\n');

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--unmasked') flags.unmasked = true;
    else if (value === '--overwrite') flags.overwrite = true;
    else if (value === '--allow-remote') flags.allowRemote = true;
    else if (value.startsWith('--')) {
      const key = value.slice(2);
      if (!['format', 'workspace', 'out', 'host', 'port', 'token'].includes(key)) throw new Error('Unknown option: ' + value);
      const next = argv[++i];
      if (!next || next.startsWith('--')) throw new Error('Missing value for ' + value);
      flags[key] = next;
    } else positionals.push(value);
  }
  return { positionals, flags };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [command, ...rest] = args.positionals;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    process.stdout.write(HELP + '\n');
    return;
  }
  const root = args.flags.workspace ? path.resolve(args.flags.workspace) : undefined;
  const workspaceRoot = await resolveWorkspaceRoot({ root, cliMode: !['mcp', 'serve'].includes(command) });
  const context = { workspaceRoot, cliMode: true };
  const maskIdentifiers = !args.flags.unmasked;
  if (command === 'mcp') {
    await serveStdio({ context });
    return;
  }
  if (command === 'serve') {
    const port = args.flags.port === undefined ? 0 : Number(args.flags.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be an integer from 0 to 65535');
    const server = await startHttpServer({
      host: args.flags.host || '127.0.0.1',
      port,
      token: args.flags.token,
      allowRemote: args.flags.allowRemote,
      workspaceRoot,
    });
    const stop = () => server.server.close(() => process.exit(0));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    await new Promise(() => {});
    return;
  }
  const format = args.flags.format || 'auto';
  const input = command === 'convert' ? rest[1] : rest[0];
  if (!input) throw new Error('An input file is required.');
  const source = (await readWorkspaceText(input, { root: workspaceRoot, cliMode: true })).text;
  if (command === 'parse') {
    process.stdout.write(JSON.stringify(parseStatement(source, { format, maskIdentifiers }), null, 2) + '\n');
    return;
  }
  if (command === 'verify') {
    const parsed = parseStatement(source, { format, maskIdentifiers });
    const report = verifyStatementBalances(parsed);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (!report.ok) process.exitCode = 1;
    return;
  }
  if (command === 'inspect') {
    process.stdout.write(JSON.stringify(inspectSepa86Tags(source, { maskIdentifiers }), null, 2) + '\n');
    return;
  }
  if (command === 'convert') {
    const exportFormat = rest[0];
    if (!['csv', 'qbo'].includes(exportFormat)) throw new Error('Export format must be csv or qbo.');
    if (!args.flags.out) throw new Error('convert requires --out <relative-path>.');
    const parsed = parseStatement(source, { format, maskIdentifiers });
    const output = exportFormat === 'csv' ? toCsv(parsed) : toQbo(parsed);
    const receipt = await writeWorkspaceText(args.flags.out, output, { root: workspaceRoot, cliMode: true, overwrite: args.flags.overwrite });
    process.stdout.write(JSON.stringify({ format: exportFormat, ...receipt }, null, 2) + '\n');
    return;
  }
  throw new Error('Unknown command: ' + command);
}

main().catch(error => {
  process.stderr.write('mt940-camt053: ' + (error?.message || String(error)) + '\n');
  process.exitCode = 2;
});
