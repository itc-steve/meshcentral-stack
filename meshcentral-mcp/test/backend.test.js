import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { address, admission, policy } from '../src/admission.js';
import { backend } from '../src/backend.js';
import { scopeId } from '../src/profile.js';
import { inventory } from '../src/inventory.js';
import { cleanup } from '../src/cleanup.js';

const ip = '192.0.2.25';
const certSha256 = 'c'.repeat(64);
const group = 'mesh//' + 'g'.repeat(64);
const site = { origin: 'https://mesh.test', groups: [group], cleanupGroups: [group], targets: [] };
const secret = role => role + '.' + randomBytes(32).toString('hex');
const digest = key => createHash('sha256').update(key).digest();
const bearer = key => ['Bearer', key].join(' ');
const op = (now = Date.now()) => `${now}.${randomUUID()}`;

test('five failures in a sliding minute ban only that source for ten minutes, without extending', () => {
  const key = secret('reader');
  const gate = admission({ role: 'reader', clients: [{ id: 'one', certSha256, digest: digest(key) }] });
  assert.equal(address('::ffff:c000:219'), ip);
  assert.equal(address('2001:0DB8:0000::1'), '2001:db8::1');
  for (const bad of [undefined, '::%eth0', '127.0.0.1:1', ip + ', ' + ip]) assert.equal(address(bad), undefined);
  const attempt = (at, value, source = ip) => gate.authenticate(source, value, certSha256, at);
  assert.equal(attempt(0).status, 401);
  for (let i = 0; i < 4; i++) assert.equal(attempt(60000 + i).status, 401);
  assert.equal(attempt(60003, bearer(key)).client, 'one');
  assert.equal(attempt(60004, bearer(secret('reader'))).wait, 600000);
  assert.equal(attempt(60100, bearer(key), '192.0.2.26').client, 'one');
  assert.equal(attempt(660003, bearer(key), address('::ffff:192.0.2.25')).wait, 1);
  assert.equal(attempt(660004, bearer(key)).client, 'one');
});

test('per-client burst, rolling minute, command, file and deletion quotas; write freshness and replay', () => {
  for (const [role, name, max] of [['operator', 'mesh_run_command', 6], ['operator', 'mesh_screenshot', 6], ['cleanup', 'mesh_delete_devices', 2],
    ['operator', 'mesh_file_read', 6], ['cleanup', 'mesh_preview_deletion', 10], ['reader', 'mesh_list_groups', 60]]) {
    const gate = admission({ role, clients: [{ id: 'a' }, { id: 'b' }] });
    const now = Date.now();
    for (let i = 0; i < max; ++i) {
      const at = now + i * 500;
      assert.equal(gate.call('a', name, op(at), at).status, undefined);
    }
    assert.equal(gate.call('a', name, op(now), now + 30001).wait, 29999);
    assert.equal(gate.call('b', name, op(now), now + 30001).status, undefined);
    assert.equal(gate.call('a', name, op(now + 60000), now + 60000).status, undefined);
  }
  const gate = admission({ role: 'operator', clients: [{ id: 'a' }] });
  const now = Date.now();
  const call = id => gate.call('a', 'mesh_set_clipboard', id, now);
  for (const bad of [undefined, 'x', 'true']) assert.equal(call(bad).status, 400);
  for (const stale of [op(now - 60000), op(now + 5001)]) assert.equal(call(stale).status, 409);
  const id = op(now);
  assert.equal(call(id).status, undefined);
  assert.equal(call(id).status, 409);
  assert.equal(gate.call('a', 'mesh_screenshot', undefined, now).status, 400);
  assert.equal(gate.call('a', 'mesh_screenshot', id, now).status, 409);
  for (let i = 1; i < 10; i++) assert.equal(call(op(now)).status, undefined);
  assert.equal(call(op(now)).wait, 1000);
});

async function fixture(t, role = 'reader') {
  const root = mkdtempSync(join(tmpdir(), 'mcp-backend-'));
  const dir = pathToFileURL(root + '/');
  t.after(() => rmSync(root, { recursive: true }));
  const save = (file, value) => writeFileSync(new URL(file, dir), JSON.stringify(value), { mode: 0o600 });
  const key = secret(role);
  const config = { role, proxy: '127.0.0.1', origin: 'https://mcp.test', clients: [{ id: 'fixture', certSha256, sha256: digest(key).toString('hex') }] };
  save('server.json', site);
  save('clients.json', config);
  save('mesh.json', { origin: site.origin, tokenUser: '~t:fixture', tokenPass: randomUUID(), expire: 0 });
  const audit = [];
  const server = backend(role, dir, row => audit.push(row));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = `http://127.0.0.1:${server.address().port}/mcp/${role}`;
  async function post(body, extra = {}) {
    const req = request(url, { method: 'POST', signal: AbortSignal.timeout(5000), headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream', host: 'mcp.test', 'x-mcp-cert': certSha256,
      'x-forwarded-for': ip, 'x-forwarded-proto': 'https', authorization: bearer(key), ...extra,
    } });
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
    const [res] = await once(req, 'response');
    res.resume();
    await once(res, 'end');
    return { status: res.statusCode, retry: res.headers['retry-after'] };
  }
  return { post, key, audit, dir, save, config };
}
const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const tool = (name, args) => ({ ...list, method: 'tools/call', params: { name, arguments: args } });

test('HTTP trust boundary: exact proxy metadata, strict requests, startup-only keys and safe rejection', async t => {
  const { post, config, save, dir, key, audit } = await fixture(t);
  assert.equal((await post(list)).status, 200);
  for (const headers of [{ host: 'other.test' }, { origin: 'https://evil.test' }, { 'x-forwarded-for': config.proxy },
    { 'x-forwarded-for': 'unknown' }, { 'x-forwarded-for': ip + ', 198.51.100.7' }, { 'x-forwarded-proto': 'http' },
    { 'x-mcp-scope': 'wrong' }]) assert.equal((await post(list, headers)).status, 403);
  for (const bad of ['{', [list], { ...list, id: null }, tool('mesh_list_devices', { limit: 101 })]) assert.equal((await post(bad)).status, 400);
  assert.equal((await post('x'.repeat(32769))).status, 413);
  assert.equal((await post(tool('mesh_run_command', {}))).status, 403);
  const replacement = secret('reader');
  config.clients[0].sha256 = digest(replacement).toString('hex');
  save('clients.json', config);
  assert.equal((await post(list, { authorization: bearer(replacement) })).status, 401);
  assert.equal((await post(list)).status, 200);
  assert.throws(() => policy('operator', dir));
  save('clients.json', { ...config, clients: [...config.clients, ...config.clients] });
  assert.throws(() => policy('reader', dir));
  for (let i = 0; i < 3; i++) assert.equal((await post(list, { authorization: '' })).status, 401);
  assert.equal((await post(list, { authorization: 'invalid' })).retry, '600');
  assert.equal((await post(list)).status, 429);
  assert.equal(audit.at(-1).outcome, 'banned');
  assert.ok(!JSON.stringify(audit).includes(key));
});

test('mTLS fingerprint is mandatory, unambiguous and bound to the same client as the role key', async t => {
  const { post, config, save, dir, audit } = await fixture(t);
  for (const value of ['', 'invalid', certSha256.toUpperCase(), [certSha256, certSha256]]) {
    assert.equal((await post(list, { 'x-mcp-cert': value })).status, 403);
  }
  assert.equal((await post(list, { 'x-mcp-cert': 'd'.repeat(64) })).status, 401);
  assert.equal((await post(list)).status, 200);
  assert.ok(!JSON.stringify(audit).includes(certSha256));
  const [client] = config.clients;
  save('clients.json', { ...config, clients: [{ ...client, certSha256: undefined }] });
  assert.throws(() => policy('reader', dir));
  save('clients.json', { ...config, clients: [client, { ...client, id: 'other', sha256: 'a'.repeat(64) }] });
  assert.throws(() => policy('reader', dir));
});

test('HTTP: only one cleanup batch in flight, replay blocked, quotas enforced and no request details logged', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const dispatch = t.mock.method(cleanup, 'run', async () => {
    started.resolve(); await finish.promise;
    return { content: [{ type: 'text', text: 'private result' }] };
  });
  const { post, audit } = await fixture(t, 'cleanup');
  const body = tool('mesh_delete_devices', { reviewIds: ['a'.repeat(32)] });
  const headers = { 'x-mcp-scope': scopeId(site), 'idempotency-key': op() };
  assert.equal((await post(body)).status, 400);
  const first = post(body, headers);
  await Promise.race([started.promise, first.then(() => assert.fail('not dispatched'))]);
  assert.equal((await post(body, { ...headers, 'idempotency-key': op() })).status, 429);
  finish.resolve();
  assert.equal((await first).status, 200);
  assert.equal((await post(body, headers)).status, 409);
  assert.equal((await post(body, { ...headers, 'idempotency-key': op() })).status, 200);
  assert.equal((await post(body, { ...headers, 'idempotency-key': op() })).status, 429);
  assert.equal(dispatch.mock.callCount(), 2);
  assert.doesNotMatch(JSON.stringify(audit), /private result|aaaaaaaaaa|reviewIds/);
});

test('upstream authentication failures suspend only the affected backend, never ban a client IP', async t => {
  const { post, audit } = await fixture(t);
  const dispatch = t.mock.method(inventory.get('mesh_server_info'), 'run', async () => ({ isError: true,
    content: [{ type: 'text', text: 'mcp-reader (mcp-token.json) — AUTH: Login rejected.' }] }));
  const body = tool('mesh_server_info', {});
  for (const status of [200, 200, 503]) assert.equal((await post(body)).status, status);
  assert.equal(dispatch.mock.callCount(), 2);
  assert.equal((await post(list)).status, 200);
  assert.ok(audit.some(e => e.action === 'upstream' && e.outcome === 'blocked'));
});
