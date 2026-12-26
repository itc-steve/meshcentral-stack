import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP, SocketAddress } from 'node:net';
import { z } from 'zod';
import { privateFile } from './profile.js';

export function address(value) {
  if (!value || value.includes('%')) return;
  if (isIP(value) === 4) return value;
  if (isIP(value) === 6) return new SocketAddress({ address: value, family: 'ipv6' }).address.replace(/^::ffff:(?=\d+\.)/, '');
}

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const clientsFile = z.strictObject({
  role: z.enum(['reader', 'operator', 'cleanup']),
  origin: z.string().refine(s => { try { return s.startsWith('https://') && new URL(s).origin === s; } catch { return false; } }),
  proxy: z.ipv4(),
  clients: z.array(z.strictObject({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/), sha256, certSha256: sha256,
  })).min(1).max(64),
});

export function policy(role, dir) {
  const p = clientsFile.parse(JSON.parse(privateFile('clients.json', dir)));
  if (p.role !== role || ['id', 'sha256', 'certSha256'].some(k => new Set(p.clients.map(c => c[k])).size !== p.clients.length)) {
    throw new Error('Invalid client policy');
  }
  for (const c of p.clients) c.digest = Buffer.from(c.sha256, 'hex');
  return p;
}

// Rolling windows, never fixed minute boundaries. Only configured clients own quota arrays.
function take(times, now, count, window = 60000) {
  while (times.length && times[0] <= now - window) times.shift();
  if (times.length >= count) return times[0] + window - now;
  times.push(now);
  return 0;
}

export function admission({ role, clients }) {
  const sources = new Map(), operations = new Map();
  const quotas = new Map(clients.map(c => [c.id, { http: [], burst: [], calls: [], writes: [], files: [] }]));
  const started = Date.now();
  let sweep = 0;
  return {
    authenticate(ip, authorization, certSha256, now = Date.now()) {
      if (!sha256.safeParse(certSha256).success) return { status: 403 };
      if (now >= sweep) {
        for (const [key, row] of sources) if (row.expires <= now) sources.delete(key);
        sweep = now + 1000;
      }
      const row = sources.get(ip);
      if (row?.ban > now) return { status: 429, wait: row.ban - now };
      const token = /^Bearer ((?:reader|operator|cleanup)\.[a-f0-9]{64})$/.exec(authorization)?.[1];
      let client;
      if (token?.startsWith(role + '.')) {
        const digest = createHash('sha256').update(token).digest();
        for (const c of clients) if (timingSafeEqual(c.digest, digest) && c.certSha256 === certSha256) client = c.id;
      }
      if (!client) {
        if (!row && sources.size >= 4096) return { status: 429, wait: 1000 };
        const times = row?.times ?? [];
        take(times, now, 5);
        const ban = times.length === 5 ? now + 600000 : 0;
        sources.set(ip, { times, ban, expires: ban || now + 60000 });
        return ban ? { status: 429, wait: 600000, event: 'banned', count: 5 } :
          { status: 401, event: times.length === 1 ? 'unauthorized' : undefined };
      }
      // Allow the SDK handshake and optional GET in addition to the tool budget.
      const wait = take(quotas.get(client).http, now, 300);
      return wait ? { status: 429, wait } : { client };
    },
    call(client, name, operation, now = Date.now()) {
      const q = quotas.get(client);
      const removal = name === 'mesh_delete_devices', command = name === 'mesh_run_command' || name === 'mesh_screenshot';
      const write = command || removal || name === 'mesh_set_clipboard';
      if (write) {
        const match = /^(\d{13})\.([0-9a-f-]{36})$/.exec(operation);
        if (!match || !z.uuidv4().safeParse(match[2]).success) return { status: 400 };
        const timestamp = Number(match[1]);
        if (timestamp < started || timestamp <= now - 60000 || timestamp > now + 5000) return { status: 409 };
        for (const [id, until] of operations) if (until <= now) operations.delete(id);
        if (operations.has(match[2])) return { status: 409 };
        if (operations.size >= 4096) return { status: 429, wait: 1000 };
      }
      const wait = take(q.burst, now, 10, 1000) || take(q.calls, now, role === 'reader' ? 60 : role === 'operator' ? 30 : 10)
        || ((command || removal) && take(q.writes, now, command ? 6 : 2))
        || (name.startsWith('mesh_file_') && take(q.files, now, 6));
      if (wait) return { status: 429, wait };
      if (write) operations.set(operation.slice(14), now + 65000);
      return {};
    },
  };
}
