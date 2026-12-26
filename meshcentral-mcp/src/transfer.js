import { randomUUID, createHash } from 'node:crypto';
import { constants, openSync, closeSync, readFileSync, fstatSync, lstatSync, writeFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { withRelay } from './lab-session.js';

const limit = 16 * 1024 * 1024;
const reserved = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
export const basenameOK = s => /^[a-zA-Z0-9_][a-zA-Z0-9_. ()-]{0,127}$/.test(s) && !/[. ]$/.test(s) && !reserved.test(s);
export function guestPathOK(s) {
  return /^C:\\/i.test(s) && (s.length === 3 || s.slice(3).split('\\').every(part =>
    /^[a-zA-Z0-9_ .()-]+$/.test(part) && !/[. ]$/.test(part) && !reserved.test(part)));
}

function localFile(exchange, name) {
  const dir = lstatSync(exchange);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077) || !basenameOK(name)) throw new Error('Invalid transfer directory or name');
  return new URL(name, exchange);
}

function staged(exchange, name) {
  const fd = openSync(localFile(exchange, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.size > limit) throw new Error('Invalid upload');
    const bytes = readFileSync(fd);
    if (bytes.length !== stat.size) throw new Error('File changed');
    return bytes;
  } finally { closeSync(fd); }
}

export function summary(bytes) {
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

// Use MeshCentral's authenticated Files channel, not a shell or a host filesystem tunnel.
export async function transfer(session, { path, action, name }) {
  if (!guestPathOK(path)) throw new Error('Invalid guest path');
  const exchange = new URL('transfers/', session.site.dir);
  const bytes = action === 'upload' ? staged(exchange, name) : null;
  const id = randomUUID();
  return withRelay(session, 5, async channel => {
    async function list(dir) {
      channel.send({ action: 'ls', path: dir, reqid: id });
      const reply = await channel.receive(m => m.reqid === id);
      if (!Array.isArray(reply.dir)) throw new Error('Directory unavailable');
      return reply.dir;
    }
    if (action === 'list') {
      const items = await list(path);
      return { total: items.length, entries: items.slice(0, 200).map(({ n, t, s }) => ({ name: n, directory: t === 2, bytes: s })) };
    }
    const dir = win32.dirname(path), filename = win32.basename(path);
    if (!filename) throw new Error('Expected a file');
    if (action === 'upload') {
      // shortcut: protocol 5 lacks exclusive create, require an atomic guest helper before supporting concurrent writers.
      if ((await list(dir)).some(f => f.n.toLowerCase() === filename.toLowerCase())) throw new Error('Already exists');
      async function ack(expected) {
        const reply = await channel.receive(m => m.reqid === id || m.action === 'uploaderror');
        if (reply.action !== expected) throw new Error('Upload interrupted');
      }
      channel.send({ action: 'upload', path: dir, name: filename, size: bytes.length, reqid: id });
      await ack('uploadstart');
      for (let i = 0; i < bytes.length; i += 16380) {
        channel.send(Buffer.concat([Buffer.of(0), bytes.subarray(i, i + 16380)]));
        await ack('uploadack');
      }
      channel.send({ action: 'uploaddone', reqid: id });
      await ack('uploaddone');
      return summary(bytes);
    }
    channel.send({ action: 'download', sub: 'start', path, id });
    const start = await channel.receive(m => m.id === id && m.action === 'download');
    if (start.sub !== 'start') throw new Error('Download unavailable');
    const chunks = [];
    let size = 0;
    for (;;) {
      channel.send({ action: 'download', sub: chunks.length ? 'ack' : 'startack', id, ack: 1 });
      const block = await channel.next();
      const type = block.readUInt32BE(0);
      size += block.length - 4;
      if (size > limit || block.length > 16384 || (type === 0x01000000 ? block.length !== 16384 : type !== 0x01000001)) throw new Error('Invalid download');
      chunks.push(block.subarray(4));
      if (type === 0x01000001) break;
    }
    const data = Buffer.concat(chunks);
    if (action === 'read') return { ...summary(data), preview: new TextDecoder('utf-8', { fatal: true }).decode(data).slice(0, 10000) };
    if (action !== 'download' || !basenameOK(name)) throw new Error('Invalid target');
    session.signal.throwIfAborted();
    writeFileSync(localFile(exchange, name), data, { flag: 'wx', mode: 0o600 });
    return { name, ...summary(data) };
  });
}
