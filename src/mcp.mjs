import { once } from 'node:events';
import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { TOOLS, runTool } from './tools.mjs';
import { UserInputError } from './workspace.mjs';

const SERVER_NAME = 'io.github.any1tan/mt940-camt053-mcp';
const SERVER_VERSION = '1.0.0';
const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 8 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateToolArgs(schema, args) {
  if (!plainObject(args)) return { ok: false, error: 'arguments must be a JSON object' };
  const required = schema.required || [];
  for (const key of required) {
    if (!Object.hasOwn(args, key)) return { ok: false, error: 'Missing required field: ' + key };
  }
  const properties = schema.properties || {};
  for (const [key, value] of Object.entries(args)) {
    const field = properties[key];
    if (!field) {
      if (schema.additionalProperties === false) return { ok: false, error: 'Unexpected field: ' + key };
      continue;
    }
    if (field.type === 'string') {
      if (typeof value !== 'string') return { ok: false, error: key + ' must be a string' };
      if (field.maxLength !== undefined && value.length > field.maxLength) return { ok: false, error: key + ' is too long' };
      if (field.enum && !field.enum.includes(value)) return { ok: false, error: key + ' must be one of: ' + field.enum.join(', ') };
    } else if (field.type === 'boolean' && typeof value !== 'boolean') {
      return { ok: false, error: key + ' must be a boolean' };
    }
  }
  return { ok: true, value: args };
}

function rpcError(code, message) {
  return { error: { code, message } };
}

export function createJsonRpcHandler({ name = SERVER_NAME, version = SERVER_VERSION, tools = TOOLS, toolRunner = runTool, requireInitialized = true } = {}) {
  let state = requireInitialized ? 'new' : 'ready';
  return async function dispatch(message, options = {}) {
    if (!plainObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
      ('id' in message && message.id !== null && typeof message.id !== 'string' && !Number.isSafeInteger(message.id))) {
      return { jsonrpc: '2.0', id: null, ...rpcError(-32600, 'Invalid Request') };
    }
    const id = message.id;
    const method = message.method;
    const params = message.params === undefined ? {} : message.params;
    if (id === undefined) {
      if (method === 'notifications/initialized' && (state === 'negotiated' || options.stateless)) state = 'ready';
      return undefined;
    }
    if (!plainObject(params)) return { jsonrpc: '2.0', id, ...rpcError(-32602, 'Invalid params') };
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'initialize') {
      if ((!options.stateless && state !== 'new') || typeof params.protocolVersion !== 'string' ||
        !plainObject(params.capabilities) || !plainObject(params.clientInfo) ||
        typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string') {
        return { jsonrpc: '2.0', id, ...rpcError(-32602, 'Invalid initialize parameters') };
      }
      if (!options.stateless) state = 'negotiated';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: SUPPORTED_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name, version },
        },
      };
    }
    if (!options.stateless && state !== 'ready') {
      return { jsonrpc: '2.0', id, ...rpcError(-32002, 'Initialize the session first') };
    }
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools } };
    if (method !== 'tools/call') return { jsonrpc: '2.0', id, ...rpcError(-32601, 'Method not found') };
    const tool = tools.find(item => item.name === params.name);
    if (!tool) return { jsonrpc: '2.0', id, ...rpcError(-32602, 'Unknown tool: ' + String(params.name)) };
    const checked = validateToolArgs(tool.inputSchema, params.arguments ?? {});
    if (!checked.ok) return { jsonrpc: '2.0', id, ...rpcError(-32602, checked.error) };
    try {
      const result = await toolRunner(tool.name, checked.value, options.context || {});
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result } };
    } catch (error) {
      const messageText = error instanceof UserInputError ? error.message : 'Input could not be processed. Check the tool schema and workspace permissions.';
      return { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: messageText }] } };
    }
  };
}

function frameFromBuffer(buffer) {
  if (!buffer.length) return null;
  const prefix = buffer.subarray(0, Math.min(buffer.length, 32)).toString('ascii').toLowerCase();
  if (prefix.startsWith('content-length:')) {
    const boundary = buffer.indexOf('\r\n\r\n');
    if (boundary < 0) return buffer.length > 1024 ? { error: true } : null;
    if (boundary > 1024) return { error: true };
    const header = /^Content-Length:[ \t]*(\d+)(?:\r\nContent-Type:[^\r\n]+)?$/i.exec(buffer.subarray(0, boundary).toString('ascii'));
    if (!header || Number(header[1]) > MAX_BODY) return { error: true };
    const length = Number(header[1]);
    const start = boundary + 4;
    if (buffer.length < start + length) return null;
    return { body: buffer.subarray(start, start + length), used: start + length, framed: true };
  }
  const newline = buffer.indexOf(10);
  if (newline < 0) return buffer.length > MAX_BODY ? { error: true } : null;
  if (newline > MAX_BODY) return { error: true };
  return { body: buffer.subarray(0, newline), used: newline + 1, framed: false };
}

async function writeRpc(output, reply, framed) {
  if (!reply) return;
  const json = JSON.stringify(reply);
  const payload = framed
    ? 'Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json
    : json + '\n';
  if (!output.write(payload)) await once(output, 'drain');
}

export async function serveStdio({ input = process.stdin, output = process.stdout, name = SERVER_NAME, version = SERVER_VERSION, tools = TOOLS, toolRunner = runTool, context = {} } = {}) {
  const dispatch = createJsonRpcHandler({ name, version, tools, toolRunner, requireInitialized: true });
  let buffer = Buffer.alloc(0);
  for await (const chunk of input) {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length) {
      const frame = frameFromBuffer(buffer);
      if (!frame) break;
      if (frame.error) {
        await writeRpc(output, { jsonrpc: '2.0', id: null, ...rpcError(-32700, 'Invalid or oversized frame') }, false);
        return;
      }
      buffer = buffer.subarray(frame.used);
      if (!frame.framed && !frame.body.toString('utf8').trim()) continue;
      let reply;
      try {
        const message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame.body));
        reply = await dispatch(message, { context });
      } catch {
        reply = { jsonrpc: '2.0', id: null, ...rpcError(-32700, 'Parse error') };
      }
      await writeRpc(output, reply, frame.framed);
    }
  }
  if (buffer.length) await writeRpc(output, { jsonrpc: '2.0', id: null, ...rpcError(-32700, 'Incomplete message') }, false);
}

function tokenMatches(expected, authorization) {
  if (!expected) return true;
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return false;
  const provided = Buffer.from(authorization.slice(7));
  const target = Buffer.from(expected);
  return provided.length === target.length && timingSafeEqual(provided, target);
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_BODY) throw new UserInputError('Request body exceeds 8 MB.', 'payload_too_large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new UserInputError('Invalid JSON request body.', 'invalid_json');
  }
}

export async function startHttpServer(options = {}) {
  const host = options.host || '127.0.0.1';
  const port = Number.isInteger(options.port) ? options.port : 0;
  const token = options.token || process.env.ANY1TAN_API_TOKEN || '';
  if (!LOOPBACK_HOSTS.has(host) && (!options.allowRemote || !token)) {
    throw new UserInputError('Refusing a non-loopback bind without both allowRemote and a non-empty token.', 'unsafe_bind');
  }
  const tools = options.tools || TOOLS;
  const toolRunner = options.toolRunner || runTool;
  const dispatch = createJsonRpcHandler({
    name: options.name || SERVER_NAME,
    version: options.version || SERVER_VERSION,
    tools,
    toolRunner,
    requireInitialized: false,
  });
  let calls = 0;
  const hits = new Map();
  const rateLimit = Number.isInteger(options.rateLimitPerMinute) ? options.rateLimitPerMinute : 120;
  const server = http.createServer(async (request, response) => {
    const pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname;
    const method = (request.method || 'GET').toUpperCase();
    if (method === 'GET' && pathname === '/health') {
      sendJson(response, 200, { ok: true, name: options.name || SERVER_NAME, version: options.version || SERVER_VERSION, tools: tools.length, calls });
      return;
    }
    if (!tokenMatches(token, request.headers.authorization)) {
      sendJson(response, 401, { ok: false, error: 'unauthorized', message: 'A valid Bearer token is required.' });
      return;
    }
    const key = request.socket.remoteAddress || 'local';
    const now = Date.now();
    const recent = (hits.get(key) || []).filter(stamp => stamp > now - 60_000);
    if (recent.length >= rateLimit) {
      sendJson(response, 429, { ok: false, error: 'rate_limited' });
      return;
    }
    recent.push(now);
    hits.set(key, recent);
    if (method === 'GET' && pathname === '/api/v1/tools') {
      sendJson(response, 200, { tools });
      return;
    }
    if (method === 'POST' && pathname === '/mcp') {
      try {
        const body = await readJson(request);
        calls += 1;
        const reply = await dispatch(body, { stateless: true, context: { workspaceRoot: options.workspaceRoot } });
        if (reply === undefined) {
          response.writeHead(202, { 'cache-control': 'no-store' });
          response.end();
        } else sendJson(response, 200, reply);
      } catch (error) {
        const status = error?.code === 'payload_too_large' ? 413 : 400;
        sendJson(response, status, { jsonrpc: '2.0', id: null, error: { code: -32700, message: error.message || 'Request could not be parsed.' } });
      }
      return;
    }
    sendJson(response, 404, { ok: false, error: 'not_found' });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const actualPort = address && typeof address === 'object' ? address.port : port;
  const ready = {
    event: 'ready',
    name: options.name || SERVER_NAME,
    version: options.version || SERVER_VERSION,
    host,
    port: actualPort,
    url: 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + actualPort,
    mcp: 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + actualPort + '/mcp',
    authRequired: Boolean(token),
  };
  process.stderr.write(JSON.stringify(ready) + '\n');
  return { server, ready };
}

export { SERVER_NAME, SERVER_VERSION };
