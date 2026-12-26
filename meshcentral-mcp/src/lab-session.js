import { randomUUID } from 'node:crypto';
import { on } from 'node:events';
import { devices, groupId, nodeId } from './devices.js';
import { exactLinks, lab, tls } from './profile.js';
import { request } from 'node:https';
import WebSocket from 'ws';

export function checkOperator(user, ids) {
  if (user?._id !== 'user//mcp-operator' || user.siteadmin !== 192 || !exactLinks(user, ids, 131080)) {
    throw new Error('Operator scope changed');
  }
}

// One connection per operation. No reconnects or automatic retries.
function socket(site, path, signal, headers = {}) {
  signal.throwIfAborted();
  const ws = new WebSocket(site.origin.replace(/^https:/, 'wss:') + '/' + path, {
    headers, ...tls(site),
    perMessageDeflate: false, followRedirects: false, maxPayload: path.startsWith('meshrelay.ashx?browser=1&p=2&') ? 5 * 1024 * 1024 : 1024 * 1024,
  });
  ws.on('error', () => {});
  const messages = on(ws, 'message', { close: ['close'], signal, highWaterMark: 8, lowWaterMark: 2 });
  async function next(binaryOnly = false) {
    for (;;) {
      const { value, done } = await messages.next();
      if (done) throw new Error('Disconnected');
      if (!binaryOnly || value[1]) return value[0]; // Text metadata can arrive between binary tile fragments.
    }
  }
  function send(data) {
    signal.throwIfAborted();
    if (ws.readyState !== WebSocket.OPEN) throw new Error('Disconnected');
    ws.send(Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data));
  }
  async function receive(test) {
    for (;;) {
      const msg = JSON.parse(await next());
      if (msg.action === 'close') throw new Error('Disconnected');
      if (test(msg)) return msg;
    }
  }
  return { send, next, receive, close: () => ws.terminate() };
}

// Use the same short-lived HTTPS session as the official web client, never a URL credential.
function login(site, username, password, signal) {
  const { origin } = site;
  return new Promise((resolve, reject) => {
    const req = request(origin + '/login', {
      method: 'POST', ...tls(site), signal,
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
    }, res => {
      res.resume();
      const cookies = (res.headers['set-cookie'] ?? []).map(c => c.split(';')[0]);
      if (res.statusCode !== 200 || !cookies.some(c => c.startsWith('xid='))) return reject(new Error('Login failed'));
      resolve(cookies);
    });
    req.on('error', reject);
    req.end(new URLSearchParams({ action: 'login', username, password }).toString());
  });
}

export async function controlSession(site, signal, { tokenUser, tokenPass }, run) {
  signal.throwIfAborted();
  const cookies = await login(site, tokenUser, tokenPass, signal);
  const client = socket(site, 'control.ashx', signal, { Cookie: cookies.join('; '), Origin: site.origin });
  try {
    const { userinfo } = await client.receive(m => m.action === 'userinfo');
    return await run(client, userinfo);
  } finally { client.close(); }
}

export function operatorNode(response, targets, target, operatorGroups) {
  const rows = devices(response, operatorGroups ?? targets.map(t => t.meshid));
  if (operatorGroups) {
    const row = rows.find(r => r._id === target.nodeid);
    if (!row || row.meshid !== target.meshid || row.name !== target.name) throw new Error('Unexpected device');
    return response.nodes[row.meshid].find(n => n._id === target.nodeid);
  }
  const pins = new Map(targets.map(t => [t.nodeid, t]));
  if (rows.length !== pins.size || rows.some(row => {
    const pin = pins.get(row._id);
    return pin?.meshid !== row.meshid || pin.name !== row.name;
  })) throw new Error('Unexpected device');
  return response.nodes[target.meshid].find(node => node._id === target.nodeid);
}

export async function scopedSession(signal, key, run, site = lab, selected) {
  const targets = site.targets ?? [{ nodeid: key.nodeid, meshid: key.meshid, name: 'Win11-Lab' }];
  const target = site.operatorGroups ? selected : site.targets ? targets.find(t => t.nodeid === selected) : targets[0];
  if (!nodeId.safeParse(target?.nodeid).success || !groupId.safeParse(target.meshid).success ||
      (site.operatorGroups && !site.operatorGroups.includes(target.meshid))) throw new Error('Invalid target');
  return controlSession(site, signal, key, async (client, userinfo) => {
    checkOperator(userinfo, site.operatorGroups ?? targets.map(t => t.nodeid));
    client.send({ action: 'nodes' });
    const node = operatorNode(await client.receive(m => m.action === 'nodes'), targets, target, site.operatorGroups);
    signal.throwIfAborted();
    return run({ ...client, node, nodeid: target.nodeid, site, signal });
  });
}

export async function withRelay({ send, receive, signal, nodeid, site }, protocol, run) {
  if (protocol !== 2 && protocol !== 5) throw new Error('Unexpected protocol');
  send({ action: 'authcookie' });
  const { cookie, rcookie } = await receive(m => m.action === 'authcookie');
  if (!cookie || !rcookie) throw new Error('No session');
  const query = `p=${protocol}&nodeid=${nodeid}&id=${randomUUID()}`;
  send({ action: 'msg', type: 'tunnel', nodeid, usage: 1, desktopviewonly: true,
    value: `*/meshrelay.ashx?${query}&rauth=${rcookie}` });
  const channel = socket(site, `meshrelay.ashx?browser=1&${query}&auth=${cookie}`, signal);
  try {
    if (!['c', 'cr'].includes(String(await channel.next()))) throw new Error('Relay refused');
    channel.send(String(protocol));
    // The desktop decoder can only consume frames. No input, clipboard or KVM control packets.
    return await run(protocol === 2 ? { next: () => channel.next(true) } : channel);
  } finally { channel.close(); }
}

const states = ['Unknown', 'On', 'Sleep S1', 'Sleep S2', 'Sleep S3', 'Hibernate', 'Soft off', 'Present', 'Off'];
export const power = code => states[code] ?? 'Unknown';
export function timeline(raw) {
  if (!Array.isArray(raw) || !raw.length) return [];
  if (raw.length % 2 !== 1 || !raw.every(Number.isFinite)) throw new Error('Bad timeline');
  // 1.3.3 encodes regular events as seconds + deltas, but its current-state fallback uses milliseconds.
  if (raw.length === 3 && raw[1] > 1e11 && raw[0] === raw[2]) return [];
  const events = [];
  let ms = 0;
  for (let i = 1; i < raw.length; i += 2) {
    ms += Math.round(raw[i] * 1000);
    if (i >= raw.length - 100) events.push({ at: new Date(ms).toISOString(), from: power(raw[i - 1]), to: power(raw[i + 1]) });
  }
  return events;
}
