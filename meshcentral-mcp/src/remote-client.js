import { randomUUID } from 'node:crypto';
import { request } from 'node:https';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { clientIdentity, privateFile, scopeId } from './profile.js';
import { failure } from './errors.js';

// Allow HTTP setup and both MCP clients time to return the operator's result, including a timeout.
export function toolTimeouts(name) {
  return name === 'mesh_run_command'
    ? { control: 120000, http: 135000, sdk: 140000 }
    : { control: 20000, http: 35000 };
}

// Node fetch has no client certificate option. Scope this TLS context to one stateless MCP endpoint.
export function mcpFetch(endpoint, secureContext, deadline, maxBytes = 1024 * 1024) {
  return async (url, { method, headers, body, signal }) => {
    if (String(url) !== endpoint.href) throw new Error('Unexpected MCP endpoint');
    if (method === 'GET') return new Response(null, { status: 405 }); // SDK's optional SSE stream
    if (method !== 'POST' || typeof body !== 'string') throw new Error('Unexpected MCP request');
    const res = await new Promise((resolve, reject) => {
      request(endpoint, { agent: false, secureContext, rejectUnauthorized: true, method,
        headers: Object.fromEntries(new Headers(headers)), signal: AbortSignal.any([deadline, signal].filter(Boolean)),
      }, resolve).on('error', reject).end(body);
    });
    const status = res.statusCode;
    if (status >= 300 && status < 400) { res.destroy(); throw new Error('MCP redirect refused'); }
    const chunks = [];
    let size = 0;
    for await (const chunk of res) {
      size += chunk.length;
      if (size > maxBytes) throw new Error('Result too long');
      chunks.push(chunk);
    }
    return new Response(size ? Buffer.concat(chunks) : null, { status, headers: res.headers });
  };
}

// Only the trusted Pi adapter gets a privileged key. Never derive endpoints from a model request.
export function remoteCall(site, role) {
  let endpoint, headers;
  try {
    const { origin, key } = z.strictObject({ origin: z.string(), key: z.string() })
      .parse(JSON.parse(privateFile(`${role}-client.json`, site.dir)));
    endpoint = new URL(`/mcp/${role}`, origin);
    if (endpoint.protocol !== 'https:' || endpoint.origin !== origin || origin === site.origin ||
        !key.startsWith(role + '.') || !/^(reader|operator|cleanup)\.[a-f0-9]{64}$/.test(key)) throw new Error();
    headers = { authorization: `Bearer ${key}`, 'x-mcp-scope': scopeId(site) };
  } catch { throw new Error(`Check private ${role}-client.json, HTTPS endpoint and client key.`); }
  const { secureContext } = clientIdentity(site.dir);
  return async (name, args, signal) => {
    const client = new Client({ name: 'pi-meshcentral', version: '1.0.0' });
    const { http, sdk } = toolTimeouts(name);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(http)].filter(Boolean));
    try {
      deadline.throwIfAborted();
      const transport = new StreamableHTTPClientTransport(endpoint, {
        requestInit: { redirect: 'error', headers: { ...headers, 'idempotency-key': `${Date.now()}.${randomUUID()}` } },
        fetch: mcpFetch(endpoint, secureContext, deadline, name === 'mesh_screenshot' ? 7 * 1024 * 1024 : undefined),
      });
      await client.connect(transport);
      deadline.throwIfAborted();
      return await client.callTool({ name, arguments: args }, undefined, { signal: deadline, timeout: sdk });
    } catch (error) {
      const message = new Map([[401, 'Check the role key and its workstation certificate binding.'], [403, 'Check role, policy pins and proxy.'],
        [409, 'Duplicate or stale write. Check actual state and clock synchronization.'],
        [429, 'Rate limited or temporarily blocked. Wait before making a new request.'],
        [503, 'Upstream login suspended. Check the role token and restart that backend.']]).get(error.code);
      if (message) return { isError: true, content: [{ type: 'text', text: `MCP ${error.code}: ${message}` }] };
      return failure(`Remote MCP ${role}`, error, role !== 'reader' && name !== 'mesh_preview_deletion');
    } finally { await client.close().catch(() => {}); }
  };
}
