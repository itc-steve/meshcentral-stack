import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { address, admission, policy } from './admission.js';
import { cleanup } from './cleanup.js';
import { controlTools } from './control.js';
import { inventory } from './inventory.js';
import { configuredSite, loadKey, scopeId } from './profile.js';
import { toolTimeouts } from './remote-client.js';

const maxBody = 32768;
const methods = new Set(['initialize', 'notifications/initialized', 'ping', 'tools/list', 'tools/call']);

function roleTools(role, access) {
  if (role === 'reader') return inventory;
  const tools = controlTools(access, true);
  if (role === 'cleanup') tools.set('mesh_preview_deletion', {
    description: 'Resolve reviewed offline IDs for display before interactive approval. Does not delete.',
    inputSchema: cleanup.inputSchema, annotations: { readOnlyHint: true },
    async run(args, { signal }) {
      try {
        const rows = await cleanup.preview(args, signal, access);
        return { content: [{ type: 'text', text: JSON.stringify(rows) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error.message }] };
      }
    },
  });
  return tools;
}

export function backend(role, dir = new URL('file:///run/secrets/'), log = row => console.log(JSON.stringify(row))) {
  const config = policy(role, dir);
  const site = configuredSite(dir);
  if ((role === 'operator' && !site.targets.length && !site.operatorGroups) || (role !== 'operator' && site.operatorGroups) ||
      (role === 'cleanup' && !site.cleanupGroups.length)) {
    throw new Error('Missing role scope');
  }
  const key = loadKey(site, 'mesh.json');
  key();
  const access = { site, relayTiles: role === 'operator', [role === 'reader' ? 'reader' : role + 'Key']: key };
  const tools = roleTools(role, access);
  const gate = admission(config);
  const active = new Set();
  let pending = 0, failures = 0, lastThrottle = 0;
  const host = new URL(config.origin).host;
  const scope = scopeId(site);
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 10000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    function reject(status, wait) {
      if (res.headersSent || res.destroyed) return;
      if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
      if (status === 405) res.setHeader('Allow', 'POST');
      if (wait) res.setHeader('Retry-After', Math.max(1, Math.ceil(wait / 1000)));
      if (!req.complete) res.setHeader('Connection', 'close');
      res.writeHead(status).end();
    }
    const h = req.headers;
    const ip = address(h['x-forwarded-for']);
    if (address(req.socket.remoteAddress) !== config.proxy || !ip || ip === config.proxy ||
        h['x-forwarded-proto'] !== 'https' || h.host !== host || (h.origin !== undefined && h.origin !== config.origin) ||
        ['authorization', 'host', 'origin', 'x-forwarded-for', 'x-forwarded-proto', 'x-mcp-cert'].some(k => req.headersDistinct[k]?.length > 1)) {
      return reject(403);
    }
    if (req.url !== `/mcp/${role}`) return reject(404);
    const auth = gate.authenticate(ip, h.authorization, h['x-mcp-cert']);
    const audit = (action, outcome, count = 1) => log({ time: new Date().toISOString(), role, ip, client: auth.client, action, outcome, count });
    if (auth.event) audit('auth', auth.event, auth.count);
    if (auth.status) return reject(auth.status, auth.wait);
    if (h['x-mcp-scope'] !== undefined && h['x-mcp-scope'] !== scope) return reject(403);
    if (req.method !== 'POST') return reject(405);
    if (h['content-encoding'] || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type'])) return reject(415);
    if (Number(h['content-length']) > maxBody) return reject(413);
    if (pending >= 8) return reject(429, 1);
    pending++;
    let lock, mcp;
    const disconnected = new AbortController();
    res.once('close', () => disconnected.abort());
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBody) return reject(413);
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
      catch { return reject(400); }
      if (body?.jsonrpc !== '2.0' || !methods.has(body.method) ||
          (body.method === 'notifications/initialized' ? body.id !== undefined :
            !(Number.isSafeInteger(body.id) || (typeof body.id === 'string' && body.id.length <= 128)))) return reject(400);
      if (body.method === 'tools/call') {
        const name = body.params?.name;
        const tool = tools.get(name);
        if (!tool) return reject(403);
        const args = body.params.arguments === undefined ? {} : body.params.arguments;
        if (!tool.inputSchema.safeParse(args).success) return reject(400);
        if ((site.operatorGroups || ['mesh_run_command', 'mesh_screenshot', 'mesh_set_clipboard', 'mesh_delete_devices'].includes(name)) &&
            h['x-mcp-scope'] !== scope) return reject(400);
        if (failures >= 2) return reject(503);
        const target = name === 'mesh_screenshot' ? 'screen' : name === 'mesh_run_command' ? args.nodeid : name === 'mesh_delete_devices' ? 'cleanup' : undefined;
        if (target && active.has(target)) return reject(429, 1);
        const { status, wait } = gate.call(auth.client, name, h['idempotency-key']);
        if (status) {
          if (Date.now() >= lastThrottle + 1000) { audit(name, status === 429 ? 'throttled' : 'rejected'); lastThrottle = Date.now(); }
          return reject(status, wait);
        }
        res.setTimeout(toolTimeouts(name).http);
        if (target) { lock = target; active.add(lock); }
      }
      if (disconnected.signal.aborted) return;
      // Stateless transport: authenticate each request, never share session state or headers.
      mcp = new McpServer({ name: `meshcentral-${role}`, version: '1.0.0' });
      for (const [name, { inputSchema, description, annotations, run }] of tools) {
        mcp.registerTool(name, { inputSchema, description, annotations }, async (args, extra) => {
          const signal = AbortSignal.any([extra.signal, disconnected.signal]);
          signal.throwIfAborted();
          const result = await run(args, { signal }, access);
          if (result.isError && /^(?:No deletion staged\. )?mcp-\w+ \([\w.-]+\) — AUTH:/.test(result.content[0]?.text)) {
            if (++failures === 2) audit('upstream', 'blocked');
          } else if (!result.isError && failures < 2) failures = 0;
          audit(name, result.isError ? 'failed' : 'ok');
          return result;
        });
      }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      reject(500);
    } finally {
      if (lock) active.delete(lock);
      pending--;
      await mcp?.close().catch(() => {});
    }
  });
  server.maxConnections = 48;
  server.setTimeout(toolTimeouts().http, socket => socket.destroy());
  return server;
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3 || process.getuid() === 0) throw new Error();
    const server = backend(process.argv[2]);
    server.on('error', () => { console.error('MCP listener failed. Check the private bridge and port.'); process.exitCode = 1; });
    server.listen(8080, '0.0.0.0');
    process.once('SIGTERM', () => server.close());
  } catch {
    console.error('MCP startup refused. Check non-root UID, role, private policy, client verifiers and MeshCentral token.');
    process.exitCode = 1;
  }
}
