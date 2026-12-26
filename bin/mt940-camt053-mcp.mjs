#!/usr/bin/env node
import path from 'node:path';
import { startHttpServer, serveStdio } from '../src/mcp.mjs';
import { resolveWorkspaceRoot } from '../src/workspace.mjs';

function options(argv) {
  const parsed = {};
  const positionals = [];
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--allow-remote') parsed.allowRemote = true;
    else if (value.startsWith('--')) {
      const key = value.slice(2);
      if (!['workspace', 'host', 'port', 'token'].includes(key)) throw new Error('Unknown option: ' + value);
      const next = argv[++index];
      if (!next || next.startsWith('--')) throw new Error('Missing value for ' + value);
      parsed[key] = next;
    } else positionals.push(value);
  }
  return { parsed, positionals };
}

async function main() {
  const { parsed, positionals } = options(process.argv.slice(2));
  const mode = positionals[0] === 'http' || positionals[0] === '--http' ? 'http' : 'stdio';
  const workspaceRoot = await resolveWorkspaceRoot({
    root: parsed.workspace ? path.resolve(parsed.workspace) : undefined,
    cliMode: false,
  });
  const context = { workspaceRoot, cliMode: true };
  if (mode === 'stdio') {
    await serveStdio({ context });
    return;
  }
  const port = parsed.port === undefined ? 0 : Number(parsed.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be an integer from 0 to 65535');
  const instance = await startHttpServer({
    host: parsed.host || '127.0.0.1',
    port,
    token: parsed.token,
    allowRemote: parsed.allowRemote,
    workspaceRoot,
  });
  const stop = () => instance.server.close(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await new Promise(() => {});
}

main().catch(error => {
  process.stderr.write('mt940-camt053-mcp: ' + (error?.message || String(error)) + '\n');
  process.exitCode = 2;
});
