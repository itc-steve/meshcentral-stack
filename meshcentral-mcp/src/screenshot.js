import fs from 'node:fs';
import { withRelay } from './lab-session.js';

// One-frame bounds. Pixels are only ever decoded inside the offline sandboxed Chromium on the workstation.
const MAX_TILE = 4096;
const MAX_SERIAL = 6 * 1024 * 1024;
const MAX_PIXELS = 12_000_000; // Same bound frame() enforces; also the maximum area of a single tile.
const MAX_DIM = 65535;
const MAX_TOTAL_AREA = 48_000_000; // Cumulative tile pixels, overlap accounted for (4x the frame maximum).
const MAX_FRAGMENTS = 4096; // Relay messages per KVM frame, bounding fragment-drip streams.

// MeshAgent protocol 2: a screen-size message followed by independently compressed tiles.
export async function frame(next) {
  let data = await next();
  if (data.length < 4 || data[0] === 123) return; // Short notifications and relay metadata are not KVM headers.
  let size = data.readUInt16BE(2);
  if (data.readUInt16BE() === 27) {
    if (size !== 8 || data.length < 8) throw new Error('Invalid KVM size');
    size = data.readUInt32BE(4);
    data = data.subarray(8);
  }
  if (size < 4 || size > 8 * 1024 * 1024) throw new Error('Invalid KVM size');
  const chunks = [data];
  let fragments = 1;
  for (let n = data.length; n < size;) {
    if (++fragments > MAX_FRAGMENTS) throw new Error('Too many fragments');
    const part = await next();
    if (!part.length) throw new Error('Empty KVM fragment');
    chunks.push(part);
    n += part.length;
  }
  data = Buffer.concat(chunks, size);
  const type = data.readUInt16BE();
  if (type !== 7 && type !== 3) return;
  if (type === 7 ? size !== 8 : size <= 8) throw new Error('Invalid KVM size');
  const x = data.readUInt16BE(4), y = data.readUInt16BE(6);
  if (type === 7) {
    if (!x || !y || x * y > MAX_PIXELS) throw new Error('Invalid screen size');
    return { width: x, height: y };
  }
  return { x, y, tile: data.subarray(8).toString('base64') };
}

// Header-only dimension probe; it never decodes pixels (MeshCentral's mcrec.js does the same via image-size).
export function imageSize(buf) {
  if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2; // JPEG: scan segments to the first SOF marker.
    while (i + 1 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      if (marker === 0xff) { i += 1; continue; }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xd8) { i += 2; continue; }
      if (marker === 0xd9 || marker === 0xda) return null; // EOI or SOS before any SOF.
      if (i + 4 > buf.length) return null;
      const len = buf.readUInt16BE(i + 2);
      if (len < 2 || i + 2 + len > buf.length) return null;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (i + 9 > buf.length) return null;
        return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
    return null;
  }
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a &&
      buf.readUInt32BE(12) === 0x49484452) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }; // PNG IHDR.
  }
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d && buf.readUInt32LE(14) >= 40) {
    const width = buf.readInt32LE(18), height = Math.abs(buf.readInt32LE(22)); // BMP DIB header.
    if (width > 0 && height > 0) return { width, height };
  }
  return null;
}

// Assemble exactly one full frame: a screen-size message, then tiles until an incremental single-byte
// coverage map (bounded by frame pixels) shows every pixel. Keeps reading past the first partial tile;
// rejects rather than returning a hole. Exported for isolated tests.
export async function collectFrame(next) {
  const tiles = [];
  let size, covered, bytes, tileArea = 0, coveredCount = 0, messages = 0;
  for (;;) {
    if (++messages > 100_000) throw new Error('Frame stream too long');
    const msg = await frame(next);
    if (!msg) continue; // Relay metadata, tile copy or other non-pixel messages.
    if (msg.width !== undefined) {
      // Windows can announce the primary display, refresh it, then report virtual bounds before the first tile.
      if (tiles.length) throw new Error('Frame restart');
      size = msg;
      continue;
    }
    if (!size) throw new Error('Missing screen size');
    if (!tiles.length) {
      covered = new Uint8Array(size.width * size.height);
      bytes = JSON.stringify({ ...size, tiles }).length;
    }
    if (tiles.length >= MAX_TILE) throw new Error('Too many tiles');
    const img = imageSize(Buffer.from(msg.tile, 'base64'));
    if (!img) throw new Error('Unsupported tile image');
    if (img.width < 1 || img.height < 1 || img.width > MAX_DIM || img.height > MAX_DIM ||
        img.width * img.height > MAX_PIXELS) throw new Error('Tile too large');
    if (msg.x >= size.width || msg.y >= size.height) throw new Error('Tile outside frame');
    const tile = { x: msg.x, y: msg.y, w: img.width, h: img.height, data: msg.tile };
    bytes += JSON.stringify(tile).length + (tiles.length ? 1 : 0);
    if (bytes > MAX_SERIAL) throw new Error('Frame too large');
    tiles.push(tile);
    tileArea += img.width * img.height;
    if (tileArea > MAX_TOTAL_AREA) throw new Error('Too much tile area');
    const x1 = Math.min(size.width, msg.x + img.width), y1 = Math.min(size.height, msg.y + img.height);
    for (let yy = msg.y; yy < y1; yy++) {
      const row = yy * size.width;
      for (let xx = msg.x; xx < x1; xx++) {
        if (!covered[row + xx]) { covered[row + xx] = 1; coveredCount++; }
      }
    }
    if (coveredCount === covered.length) return { ...size, tiles };
  }
}

// Backend: view-only protocol 2 relay (never desktop input), one frame as bounded JSON. No Chromium needed.
export async function captureTiles(session) {
  return withRelay(session, 2, ({ next }) => collectFrame(next));
}

const plainKeys = (obj, keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));

// Strict single-frame validation before any browser work: shape, per-tile and cumulative bounds,
// canonical base64 and aggregate size. Mirrors the capture-side caps.
function validatePayload(payload) {
  if (!plainKeys(payload, ['width', 'height', 'tiles'])) throw new Error('Invalid frame');
  const { width, height, tiles } = payload;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > MAX_DIM || height > MAX_DIM || width * height > MAX_PIXELS) throw new Error('Invalid frame size');
  if (!Array.isArray(tiles) || !tiles.length || tiles.length > MAX_TILE) throw new Error('Invalid tile list');
  let tileArea = 0;
  for (const tile of tiles) {
    if (!plainKeys(tile, ['x', 'y', 'w', 'h', 'data'])) throw new Error('Invalid tile');
    const { x, y, w, h, data } = tile;
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(w) || !Number.isInteger(h) ||
        x < 0 || y < 0 || x >= width || y >= height) throw new Error('Invalid tile');
    if (w < 1 || h < 1 || w > MAX_DIM || h > MAX_DIM || w * h > MAX_PIXELS) throw new Error('Invalid tile');
    tileArea += w * h;
    if (tileArea > MAX_TOTAL_AREA) throw new Error('Too much tile area');
    if (typeof data !== 'string' || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) ||
        Buffer.from(data, 'base64').toString('base64') !== data) throw new Error('Invalid tile data');
  }
  if (Buffer.byteLength(JSON.stringify(payload)) > MAX_SERIAL) throw new Error('Frame too large');
  for (const { data, w, h } of tiles) {
    const header = imageSize(Buffer.from(data, 'base64'));
    if (header?.width !== w || header.height !== h) throw new Error('Tile dimensions disagree');
  }
}

// Decode only pixels, offline, with the Chromium sandbox. Never load the interactive desktop client.
const CHROMIUM = {
  executablePath: process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/lib/chromium/chromium',
  env: { PATH: '/usr/bin:/bin' },
  chromiumSandbox: true, timeout: 6000,
  args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
};

export function hasDecoder() {
  try {
    fs.accessSync(CHROMIUM.executablePath, fs.constants.X_OK);
    return fs.statSync(CHROMIUM.executablePath).isFile();
  } catch { return false; }
}

// Workstation: validate one full frame, then render it only in the offline sandboxed Chromium. Base64 JPEG out.
export async function decodeTiles(payload, signal) {
  signal.throwIfAborted();
  validatePayload(payload);
  // Imported lazily so a scratch backend that only captures never needs playwright installed.
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch(CHROMIUM);
  const close = () => browser.close().catch(() => {});
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', close, { once: true });
    const page = await browser.newPage({ offline: true });
    return await page.evaluate(async ({ width, height, tiles }) => {
      const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
      for (const { x, y, w, h, data } of tiles) {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)]));
        if (bitmap.width !== w || bitmap.height !== h) { bitmap.close(); throw new Error('Tile dimensions disagree'); }
        ctx.drawImage(bitmap, x, y);
        bitmap.close();
      }
      // The canvas starts transparent, so any hole or transparent pixel fails the opaque coverage scan.
      const { data: pixels } = ctx.getImageData(0, 0, width, height);
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 255) throw new Error('Incomplete frame coverage');
      const blob = await ctx.canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
      if (blob.size > 2_500_000) throw new Error('Screen too large');
      return new Uint8Array(await blob.arrayBuffer()).toBase64();
    }, payload);
  } finally {
    signal.removeEventListener('abort', close);
    await close();
  }
}

// Direct variant: the same split path, capture on the backend session and decode locally.
export async function screenshot(session) {
  if (!hasDecoder()) throw new Error('Missing screenshot decoder');
  return decodeTiles(await captureTiles(session), session.signal);
}