import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import extension from '../../extensions/meshcentral.js';
import { cleanupSite } from '../remote-cleanup.js';
import { operatorSite } from '../remote-operator.js';
import { controlTools } from '../src/control.js';
import { cleanup } from '../src/cleanup.js';
import { devices, oldestOffline } from '../src/devices.js';
import { scopedSession } from '../src/lab-session.js';
import { request } from '../src/mesh-client.js';
import { clientIdentity, configuredSite, lab, loadKey, privateFile } from '../src/profile.js';
import { mcpFetch, remoteCall } from '../src/remote-client.js';

const groups = ['a', 'b'].map(c => 'mesh//' + c.repeat(64));
const targets = groups.map((meshid, i) => ({ meshid, nodeid: 'node//' + String(i).repeat(64), name: 'Desk' }));
const pins = { groups, targets, cleanupGroups: [groups[1]] };
function files(t) {
  const root = mkdtempSync(join(tmpdir(), 'mesh-profile-'));
  t.after(() => rmSync(root, { recursive: true }));
  const dir = pathToFileURL(root + '/');
  const save = (name, data) => writeFileSync(new URL(name, dir), JSON.stringify(data), { mode: 0o600 });
  return { root, dir, save };
}

test('Pi starts without MeshCentral before enrollment but rejects a partial profile', t => {
  const { root } = files(t);
  const home = process.env.HOME;
  t.after(() => { if (home === undefined) delete process.env.HOME; else process.env.HOME = home; });
  process.env.HOME = root;
  const hooks = {};
  const pi = { on(name, fn) { hooks[name] = fn; } };
  extension(pi);
  assert.deepEqual(Object.keys(hooks), ['session_start']);
  hooks.session_start({}, { hasUI: false });
  const notices = [];
  hooks.session_start({}, { hasUI: true, ui: { notify: text => notices.push(text) } });
  assert.match(notices[0], /MeshCentral inactive: enroll/);
  mkdirSync(join(root, '.pi/agent/meshcentral'), { recursive: true });
  assert.throws(() => extension(pi), /Invalid private MeshCentral server.json/);
});

test('configured profile fails closed on unsafe origins, ambiguous pins and mismatched or linked token files', t => {
  const { dir, save } = files(t);
  const origin = 'https://example.invalid';
  for (const change of [{ origin: 'http://example.invalid' }, { origin: origin + '/path' }, { origin: lab.origin },
    { origin: 'https://user@example.invalid' }, { groups: [] }, { groups: [groups[0], groups[0]] },
    { groups: [groups[1]] }, { targets: [targets[0], targets[0]] }, { cleanupGroups: ['mesh//' + 'x'.repeat(64)] },
    { insecure: true }]) {
    save('server.json', { origin, ...pins, ...change });
    assert.throws(() => configuredSite(dir), /Invalid private/);
  }
  save('server.json', { origin, groups });
  const site = configuredSite(dir);
  assert.deepEqual([site.targets, site.cleanupGroups], [[], []]);
  const file = 'mcp-token.json';
  const key = { tokenUser: '~t:fake', tokenPass: 'fixture', expire: 0 };
  for (const wrong of [undefined, 'https://other.invalid']) {
    save(file, { ...key, origin: wrong });
    assert.throws(loadKey(site, file), /Invalid login/);
  }
  save(file, { ...key, origin });
  assert.throws(loadKey({ ...lab, dir }, file), /Invalid login/);
  symlinkSync(file, new URL('link.json', dir));
  assert.throws(loadKey(site, 'link.json'), /Invalid login/);
});

test('cleanup-only registration rejects changed reader pins and operator access', t => {
  const { dir, save } = files(t);
  const origin = 'https://mesh.test';
  mkdirSync(new URL('cleanup/', dir));
  save('server.json', { origin, groups });
  const policy = { origin, groups, cleanupGroups: groups };
  save('cleanup/server.json', policy);
  assert.deepEqual(cleanupSite(dir), { ...policy, targets: [], dir });
  assert.deepEqual(configuredSite(dir).cleanupGroups, []);
  for (const change of [{ origin: 'https://else.test' }, { targets }, { cleanupGroups: groups.slice(1) }]) {
    save('cleanup/server.json', { ...policy, ...change });
    assert.throws(() => cleanupSite(dir), /Cleanup scope/);
  }
  save('cleanup/server.json', policy);
  save('server.json', { origin, groups: [...groups, 'mesh//' + 'c'.repeat(64)] });
  assert.throws(() => cleanupSite(dir), /Cleanup scope/);
});

test('fleet policy is explicit, cannot mix scopes, and must mirror approved reader groups', t => {
  const { dir, save } = files(t);
  const origin = 'https://mesh.test';
  for (const role of ['cleanup', 'operator']) mkdirSync(new URL(role + '/', dir));
  save('server.json', { origin, groups });
  save('cleanup/server.json', { origin, groups, cleanupGroups: groups });
  const cleanup = cleanupSite(dir);
  for (const change of [{ targets }, { cleanupGroups: groups }, { operatorGroups: [] }, { operatorGroups: groups.slice(1) },
    { groups: groups.slice(1), operatorGroups: groups.slice(1) }, { origin: 'https://other.test' }]) {
    save('operator/server.json', { origin, groups, operatorGroups: groups, ...change });
    assert.throws(() => operatorSite(cleanup));
  }
  save('operator/server.json', { origin, groups, operatorGroups: groups });
  assert.deepEqual(operatorSite(cleanup).operatorGroups, groups);
  save('server.json', { origin, groups, operatorGroups: groups });
  assert.throws(() => cleanupSite(dir));
});

test('pilot limits operator pins to individually selected devices in approved groups', t => {
  const { dir, save } = files(t);
  const origin = 'https://mesh.test';
  for (const role of ['cleanup', 'operator']) mkdirSync(new URL(role + '/', dir));
  save('server.json', { origin, groups });
  save('cleanup/server.json', { origin, groups, cleanupGroups: groups });
  const cleanup = cleanupSite(dir);
  const policy = { origin, groups: [groups[1]], targets: [targets[1]] };
  assert.throws(() => operatorSite(cleanup));
  const foreign = 'mesh//' + 'z'.repeat(64);
  for (const change of [{ origin: 'https://other.test' }, { targets: [] }, { groups }, { cleanupGroups: [groups[1]] },
    { groups: [foreign], targets: [{ ...targets[1], meshid: foreign }] }]) {
    save('operator/server.json', { ...policy, ...change });
    assert.throws(() => operatorSite(cleanup), /Operator scope/);
  }
  save('operator/server.json', policy);
  assert.deepEqual(operatorSite(cleanup), { ...policy, dir, cleanupGroups: [] });
  save('operator/server.json', { origin, groups, targets });
  assert.deepEqual(operatorSite(cleanup).targets, targets);
  assert.deepEqual(cleanupSite(dir), cleanup);
  assert.deepEqual(configuredSite(dir).targets, []);
});

test('workstation staging is exclusive, role-limited and refuses mismatched or insecure key files', t => {
  const { root, dir, save } = files(t);
  const options = { cwd: root, stdio: 'ignore' };
  const prepare = () => execFileSync(process.execPath, [join(import.meta.dirname, '../prepare-client.js')], options);
  const origin = 'https://mcp.example.invalid';
  const enrollment = { origin, id: 'one', roles: ['reader'] };
  const path = file => new URL(file, dir);
  save('enrollment.json', enrollment);
  assert.throws(prepare);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-noenc',
    '-subj', '/CN=test', '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'extendedKeyUsage=clientAuth',
    '-days', '1', '-keyout', 'client.key', '-out', 'client.crt'], options);
  chmodSync(path('client.crt'), 0o600);
  for (const change of [{ origin: 'http://invalid.test' }, { roles: ['reader', 'reader'] }, { roles: ['admin'] }]) {
    save('enrollment.json', { ...enrollment, ...change });
    assert.throws(prepare);
    assert.ok(!existsSync(path('reader-client.json')));
  }
  save('enrollment.json', enrollment);
  prepare();
  const original = privateFile('reader-client.json', dir);
  const records = JSON.parse(privateFile('verifiers.json', dir));
  assert.deepEqual(Object.keys(records), ['reader']);
  assert.deepEqual(Object.keys(records.reader).sort(), ['certSha256', 'id', 'sha256']);
  assert.equal(records.reader.certSha256, clientIdentity(dir).certSha256);
  assert.ok(!existsSync(path('operator-client.json')) && !existsSync(path('cleanup-client.json')));
  assert.throws(prepare);
  assert.ok(original === privateFile('reader-client.json', dir));
  const reader = () => remoteCall({ dir, origin: 'https://mesh.example.invalid', ...pins }, 'reader');
  assert.equal(typeof reader(), 'function');
  chmodSync(path('client.key'), 0o644);
  assert.throws(reader, /client\.key/);
  chmodSync(path('client.key'), 0o600);
  writeFileSync(path('client.key'), '');
  assert.throws(reader, /client\.key/);
  execFileSync('openssl', ['genpkey', '-algorithm', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-out', 'client.key'], options);
  assert.throws(reader, /client\.key/);
});

test('loopback TLS: reader WSS, pinned Windows operator actions and cleanup preview', { timeout: 10000 }, async t => {
  const { root, dir, save } = files(t);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-noenc',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-days', '1', '-keyout', 'key', '-out', 'cert'],
  { cwd: root, stdio: 'ignore' });
  const cert = readFileSync(new URL('cert', dir), 'utf8');
  const server = createServer({ cert, key: readFileSync(new URL('key', dir)) }, async (req, res) => {
    if (req.url === '/mcp/reader') return res.writeHead(307, { location: '/not-allowed' }).end();
    assert.equal(req.url, '/login');
    let body = '';
    for await (const chunk of req) body += chunk;
    const form = new URLSearchParams(body);
    const role = form.get('username').slice(3);
    assert.ok(['operator', 'cleanup'].includes(role));
    assert.equal(form.get('password'), 'first');
    res.writeHead(200, { 'set-cookie': `xid=${role}; Secure` }).end();
  });
  const wss = new WebSocketServer({ server });
  const roots = getCACertificates();
  t.after(() => {
    setDefaultCACertificates(roots);
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
  });
  const nodes = Object.fromEntries(targets.map(t => [t.meshid, [{ _id: t.nodeid, name: t.name }]]));
  const cleanupNodes = { [groups[1]]: nodes[groups[1]] };
  const seen = [], commands = [], desktopInput = [];
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC';
  let operatorIds = targets.map(t => t.nodeid);
  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'https://localhost');
    if (url.pathname === '/meshrelay.ashx') {
      assert.equal(url.searchParams.get('nodeid'), targets[1].nodeid);
      if (url.searchParams.get('p') === '2') {
        ws.send('c');
        ws.on('message', (raw, binary) => {
          desktopInput.push([String(raw), binary]);
          if (desktopInput.length !== 1) return;
          ws.send(JSON.stringify({ ctrlChannel: '102938', type: 'metadata' }));
          ws.send(Buffer.of(0));
          const size = Buffer.from('0007000800010001', 'hex');
          ws.send(size);
          ws.send(size);
          ws.send(Buffer.from('0003004d00000000', 'hex'));
          ws.send(JSON.stringify({ ctrlChannel: '102938', type: 'ping' }));
          ws.send(Buffer.from(pixel, 'base64'));
        });
        return;
      }
      assert.equal(url.searchParams.get('p'), '5');
      ws.send('c');
      ws.on('message', raw => {
        if (String(raw) === '5') return;
        const message = JSON.parse(raw);
        if (message.action === 'ls') {
          assert.equal(message.path, 'C:\\');
          return ws.send(JSON.stringify({ reqid: message.reqid, dir: [{ n: 'test.txt', t: 3, s: 2 }] }));
        }
        assert.equal(message.action, 'download');
        if (message.sub === 'start') {
          assert.equal(message.path, 'C:\\test.txt');
          return ws.send(JSON.stringify({ action: 'download', sub: 'start', id: message.id }));
        }
        assert.equal(message.sub, 'startack');
        ws.send(Buffer.from('010000016f6b', 'hex'));
      });
      return;
    }
    assert.equal(req.url, '/control.ashx');
    const role = req.headers.cookie?.slice(4) ?? 'reader';
    seen.push(role);
    if (role === 'reader') assert.equal(req.headers['x-meshauth'], ['~t:reader', 'first'].map(s => Buffer.from(s).toString('base64')).join(','));
    const [ids, rights] = role === 'operator' ? [operatorIds, 131080] : role === 'cleanup' ? [pins.cleanupGroups, 32768] : [groups, 0];
    const links = Object.fromEntries(ids.map(id => [id, { rights }]));
    ws.send(JSON.stringify({ action: 'userinfo', userinfo: { _id: 'user//mcp-' + role, siteadmin: role === 'reader' ? 0 : 192, links } }));
    ws.on('message', raw => {
      const msg = JSON.parse(raw);
      const { action, type, tag, nodeid } = msg;
      if (action === 'authcookie') return ws.send(JSON.stringify({ action, cookie: 'fixture', rcookie: 'fixture' }));
      if (action === 'runcommands') {
        commands.push(msg);
        return ws.send(JSON.stringify({ action: 'msg', type: action, nodeid: targets[1].nodeid, responseid: msg.responseid, result: 'fixture' }));
      }
      if (action === 'msg') {
        assert.equal(role, 'operator');
        assert.equal(nodeid, targets[1].nodeid);
        if (type === 'tunnel') {
          assert.equal(msg.desktopviewonly, true);
          return;
        }
        assert.ok(['getclip', 'setclip'].includes(type));
        if (type === 'setclip') assert.equal(msg.data, 'test');
        return ws.send(JSON.stringify({ action, type, tag, nodeid, data: 'fixture', success: true }));
      }
      if (action === 'lastconnect' || action === 'powertimeline') {
        assert.equal(role, 'operator');
        return ws.send(JSON.stringify({ action, nodeid }));
      }
      assert.ok(['nodes', 'lastconnects'].includes(action));
      ws.send(JSON.stringify({ action, tag, nodes: role === 'cleanup' ? cleanupNodes : nodes, lastconnects: {} }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `https://127.0.0.1:${server.address().port}`;
  save('server.json', { origin, ...pins });
  const site = configuredSite(dir);
  function snapshot(role) {
    const file = role === 'reader' ? 'mcp-token.json' : role + '.json';
    const key = { origin, tokenUser: '~t:' + role, tokenPass: 'first', expire: 0 };
    save(file, key);
    const get = loadKey(site, file);
    save(file, { ...key, tokenPass: 'second' });
    assert.equal(loadKey(site, file)().tokenPass, 'second');
    return get;
  }
  const reader = snapshot('reader')();
  const query = () => request(reader.tokenUser, reader.tokenPass, { action: 'nodes' }, site);
  await assert.rejects(query(), error => error.code === 'DEPTH_ZERO_SELF_SIGNED_CERT');
  const endpoint = new URL('/mcp/reader', origin);
  const send = mcpFetch(endpoint, undefined, AbortSignal.timeout(3000));
  const post = { method: 'POST', body: '{}' };
  await assert.rejects(send(endpoint, post), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  setDefaultCACertificates([cert]);
  await assert.rejects(send(endpoint, post), /redirect refused/);
  await assert.rejects(send(new URL('/another', origin), post), /Unexpected MCP endpoint/);
  const rows = devices(await query(), groups);
  const signal = AbortSignal.timeout(3000);
  assert.equal(await scopedSession(signal, snapshot('operator')(), s => s.node._id, site, targets[1].nodeid), targets[1].nodeid);
  const reviewIds = oldestOffline(rows, { lastconnects: {} }, origin).filter(row => row.meshid === groups[1]).map(row => row.reviewId);
  const preview = await cleanup.preview({ reviewIds }, signal, { site, cleanupKey: snapshot('cleanup') });
  assert.equal(preview[0]._id, targets[1].nodeid);
  assert.deepEqual(seen, ['reader', 'operator', 'cleanup']);

  const access = { site, operatorKey: snapshot('operator') };
  const tools = controlTools(access, true);
  const node = nodes[groups[1]][0];
  const call = (name, args = {}) => tools.get(name).run({ nodeid: node._id, ...args }, { signal }, access);
  node.users = ['DESK\\Alex'];
  const status = JSON.parse((await call('mesh_device_status')).content[0].text);
  assert.equal(status.online, false);
  assert.deepEqual(status.lastReportedUsers, [{ account: 'DESK\\Alex', upn: null }]);
  node.conn = 1;
  for (const [mtype, id] of [[3, 4], [2, 6], [2, 2], [2, undefined]]) {
    Object.assign(node, { mtype, agent: { id } });
    const result = await call('mesh_run_command', { shell: 'cmd', command: 'ver' });
    assert.ok(result.isError);
    assert.match(result.content[0].text, /TARGET:.*Windows MeshAgent service/);
    assert.doesNotMatch(result.content[0].text, /may have run/);
  }
  assert.equal(commands.length, 0);
  const result = async (name, args) => JSON.parse((await call(name, args)).content[0].text);
  for (const id of [3, 4, 43]) {
    node.agent.id = id;
    assert.deepEqual(await result('mesh_get_clipboard'), { text: 'fixture' });
  }
  assert.ok((await result('mesh_set_clipboard', { text: 'test' })).acknowledged);
  assert.equal((await result('mesh_file_list', { path: 'C:\\' })).entries[0].name, 'test.txt');
  assert.equal((await result('mesh_file_read', { path: 'C:\\test.txt' })).preview, 'ok');
  assert.equal((await result('mesh_run_command', { shell: 'cmd', command: 'ver' })).output, 'fixture');
  assert.equal(commands.length, 1);
  assert.deepEqual(commands[0].nodeids, [targets[1].nodeid]);
  assert.equal(commands[0].runAsUser, 0);
  const fleet = { ...site, targets: [], operatorGroups: groups, cleanupGroups: [] };
  const op = { ...access, site: fleet };
  const ps = controlTools(op, true).get('mesh_run_command');
  const args = { nodeid: node._id, label: node.name, meshid: groups[1], shell: 'powershell', command: 'Write-Output 1' };
  const run = change => ps.run(ps.inputSchema.parse({ ...args, ...change }), { signal }, op);
  assert.ok((await run()).isError); // Still has direct links.
  operatorIds = [...groups, targets[1].nodeid];
  assert.ok((await run()).isError);
  operatorIds = groups;
  assert.ok((await run({ label: 'changed' })).isError);
  assert.ok((await run({ meshid: groups[0] })).isError);
  assert.equal(commands.length, 1);
  nodes[groups[0]].push({ _id: 'node//' + 'x'.repeat(64), name: node.name });
  assert.equal(JSON.parse((await run()).content[0].text).output, 'fixture');
  assert.deepEqual(commands[1].nodeids, [node._id]);
  assert.equal(commands[1].type, 2);

  const screen = controlTools(op, true).get('mesh_screenshot');
  const target = { nodeid: node._id, label: node.name, meshid: groups[1] };
  const reply = await screen.run(screen.inputSchema.parse(target), { signal }, { ...op, relayTiles: true });
  assert.deepEqual(desktopInput, [['2', false]]);
  assert.ok(!reply.isError, reply.content[0].text);
  assert.deepEqual(JSON.parse(reply.content[0].text), {
    width: 1, height: 1, tiles: [{ x: 0, y: 0, w: 1, h: 1, data: pixel }],
  });
});
