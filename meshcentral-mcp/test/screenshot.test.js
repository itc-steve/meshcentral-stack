import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import { deflateSync, crc32 } from 'node:zlib';
import { controlTools } from '../src/control.js';
import { captureTiles, collectFrame, decodeTiles, frame, hasDecoder, imageSize, screenshot } from '../src/screenshot.js';

// Synthetic fixtures only: no device, no network, no real screen data.
const chromiumTest = { skip: hasDecoder() ? false : 'sandboxed Chromium unavailable' };

const sizeMsg = (width, height) => {
  const b = Buffer.alloc(8);
  b.writeUInt16BE(7); b.writeUInt16BE(8, 2); b.writeUInt16BE(width, 4); b.writeUInt16BE(height, 6);
  return b;
};
const tileMsg = (x, y, img) => {
  const b = Buffer.alloc(8);
  b.writeUInt16BE(3); b.writeUInt16BE(8 + img.length, 2); b.writeUInt16BE(x, 4); b.writeUInt16BE(y, 6);
  return Buffer.concat([b, img]);
};
const stream = (...messages) => {
  const queue = [...messages];
  return async () => {
    if (!queue.length) throw new Error('Disconnected');
    return queue.shift();
  };
};

// Header-only JPEG (valid for the dimension probe, not for pixel decoding).
const jpegHeader = (width, height) => Buffer.concat([
  Buffer.from([0xff, 0xd8]),
  Buffer.from([0xff, 0xe0, 0x00, 0x10]),
  Buffer.from('JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x01', 'latin1'),
  Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff,
    3, 1, 0x22, 0x00, 2, 0x11, 1, 3, 0x11, 1]),
  Buffer.from([0xff, 0xd9]),
]);

// Real decodable opaque RGB PNGs, generated deterministically with Node zlib.
const pngChunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 8 + data.length);
  return out;
};
const pngTile = (width, height, fill = 0x30) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, fill)]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
};
// PNG with oversized declared dimensions but minimal data: header-only, for capture-side bound tests.
const fakePng = (width, height) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(Buffer.from([0]))), pngChunk('IEND', Buffer.alloc(0)),
  ]);
};
// Loopback site whose relay channel cannot open: deterministic rejection without any network.
const deadSession = () => ({
  send: () => {},
  receive: async () => ({ action: 'authcookie', cookie: 'c', rcookie: 'r' }),
  signal: new AbortController().signal,
  nodeid: 'node//' + 'a'.repeat(64),
  site: { origin: 'https://127.0.0.1:1', groups: [] },
});

test('existing frame and screenshot exports keep working', () => {
  assert.equal(typeof frame, 'function');
  assert.equal(typeof screenshot, 'function');
});

test('imageSize reads JPEG, PNG and BMP headers without decoding pixels', () => {
  assert.deepEqual(imageSize(jpegHeader(640, 480)), { width: 640, height: 480 });
  assert.deepEqual(imageSize(pngTile(3, 2)), { width: 3, height: 2 });
  const bmp = Buffer.alloc(30);
  bmp.write('BM'); bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(17, 18); bmp.writeInt32LE(-5, 22);
  assert.deepEqual(imageSize(bmp), { width: 17, height: 5 });
  for (const junk of [Buffer.alloc(0), Buffer.from([0xff, 0xd8]), Buffer.from('not an image'),
    jpegHeader(4, 4).subarray(0, 10), pngTile(2, 2).subarray(0, 20),
    Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08]),
    Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0x01, 0x02])]) {
    assert.equal(imageSize(junk), null);
  }
});

test('collectFrame assembles one full frame and never stops at the first partial tile', async () => {
  const png = pngTile(1, 1), data = png.toString('base64');
  const payload = await collectFrame(stream(sizeMsg(2, 2), tileMsg(0, 0, png), tileMsg(1, 0, png),
    tileMsg(0, 1, png), tileMsg(1, 1, png)));
  assert.deepEqual(payload, { width: 2, height: 2, tiles: [
    { x: 0, y: 0, w: 1, h: 1, data }, { x: 1, y: 0, w: 1, h: 1, data },
    { x: 0, y: 1, w: 1, h: 1, data }, { x: 1, y: 1, w: 1, h: 1, data }] });
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), payload); // JSON-serializable for transport.
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= 6 * 1024 * 1024);
});

test('collectFrame rejects holes, early stream end and repeated packets that never cover', async () => {
  const png = pngTile(1, 1);
  // Stream ends while the frame still has a hole: no partial success.
  await assert.rejects(collectFrame(stream(sizeMsg(2, 2), tileMsg(0, 0, png))), /Disconnected/);
  // Repeated tiles inflate area past the screen total but leave holes: still never "complete".
  await assert.rejects(collectFrame(stream(sizeMsg(2, 2), ...Array.from({ length: 5 }, () => tileMsg(0, 0, png)))),
    /Disconnected/);
  // Repeated packets are bounded by the tile count cap, not by a false success.
  const many = [sizeMsg(100, 100)];
  for (let i = 0; i < 4097; i++) many.push(tileMsg(0, 0, png));
  await assert.rejects(collectFrame(stream(...many)), /Too many tiles/);
});

test('collectFrame skips non-pixel messages, accepts jumbo fragments, rejects malformed frames', async () => {
  const png = pngTile(1, 1);
  await assert.rejects(collectFrame(stream(tileMsg(0, 0, png), sizeMsg(2, 2))), /Missing screen size/);
  await assert.rejects(collectFrame(stream(sizeMsg(2, 2), tileMsg(0, 0, png), sizeMsg(1, 1))), /Frame restart/);
  await assert.rejects(collectFrame(stream(sizeMsg(2, 2), sizeMsg(4000, 4000))), /Invalid screen size/);
  await assert.rejects(collectFrame(stream(Buffer.from('0007000400010001', 'hex'))), /Invalid KVM size/);
  await assert.rejects(collectFrame(stream(Buffer.from('001b0008', 'hex'))), /Invalid KVM size/);
  await assert.rejects(collectFrame(stream(sizeMsg(1, 1), Buffer.from('001b0008ffffffff', 'hex'))), /Invalid KVM size/);
  await assert.rejects(collectFrame(stream(sizeMsg(1, 1), tileMsg(0, 0, Buffer.from('junk')))), /Unsupported tile image/);
  await assert.rejects(collectFrame(stream(sizeMsg(2, 2), tileMsg(2, 0, png))), /Tile outside frame/);
  // Relay metadata and unknown message types are skipped; a fragmented jumbo tile still assembles.
  const msg = tileMsg(0, 0, png);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(msg.length);
  const payload = await collectFrame(stream(Buffer.from('{}'), Buffer.from([0, 5, 0, 8, 0, 0, 0, 0]), sizeMsg(1, 1),
    Buffer.concat([Buffer.from([0x00, 0x1b, 0x00, 0x08]), len, msg.subarray(0, 6)]), msg.subarray(6)));
  assert.deepEqual(payload, { width: 1, height: 1, tiles: [{ x: 0, y: 0, w: 1, h: 1, data: png.toString('base64') }] });
});

test('Windows startup uses the last pre-tile display size and clips padded jumbo rectangles', async () => {
  const png = pngTile(32, 32);
  const tile = tileMsg(1, 0, png);
  tile.writeUInt16BE(0, 2);
  const jumbo = Buffer.from('001b000800000000', 'hex');
  jumbo.writeUInt32BE(tile.length, 4);
  const payload = await collectFrame(stream(sizeMsg(1, 1), Buffer.from('0052000e00000000000000010001', 'hex'),
    sizeMsg(1, 1), sizeMsg(2, 1), tileMsg(0, 0, pngTile(1, 1)),
    Buffer.concat([jumbo, tile, Buffer.alloc((8 - tile.length % 8) % 8, 0xff)])));
  assert.deepEqual([payload.width, payload.height, payload.tiles.length], [2, 1, 2]);
  assert.equal(payload.tiles[1].data, png.toString('base64'));
});

test('collectFrame rejects frames whose serialized payload exceeds 6 MiB', async () => {
  // Non-jumbo tile messages cap at 65535 bytes, so overflow is aggregated across many tiles.
  const img = Buffer.concat([jpegHeader(1, 1), Buffer.alloc(65519 - jpegHeader(1, 1).length, 0x41)]);
  const msgs = [sizeMsg(2, 2)];
  for (let i = 0; i < 96; i++) msgs.push(tileMsg(0, 0, img));
  await assert.rejects(collectFrame(stream(...msgs)), /Frame too large/);
});

test('collectFrame bounds runaway metadata streams', async () => {
  let calls = 0;
  await assert.rejects(collectFrame(async () => { calls++; return Buffer.from('{}'); }), /Frame stream too long/);
  assert.ok(calls > 99_000);
});

test('captureTiles drives the view-only protocol 2 relay and surfaces disconnects', async () => {
  await assert.rejects(captureTiles(deadSession()), /ECONNREFUSED|Disconnected|Relay refused/);
});

test('missing local decoder prevents even requesting remote pixels', async t => {
  t.mock.method(fs, 'accessSync', () => { throw new Error('missing'); });
  const screen = controlTools({ site: {}, operatorRPC: () => assert.fail('requested pixels') }, true).get('mesh_screenshot');
  const reply = await screen.run({}, { signal: new AbortController().signal });
  assert.ok(reply.isError);
  assert.match(reply.content[0].text, /No capture requested/);
  await assert.rejects(screenshot(deadSession()), /Missing screenshot decoder/);
});

test('screenshot delegates to the capture/decode split and rejects when the relay cannot open', chromiumTest, async () => {
  await assert.rejects(screenshot(deadSession()), /ECONNREFUSED|Disconnected|Relay refused/);
});

test('frame bounds fragment count per KVM message', async () => {
  const msg = Buffer.alloc(5000);
  msg.writeUInt16BE(3); msg.writeUInt16BE(5000, 2); // type 3 tile, size 5000, x=0 y=0
  const parts = [msg.subarray(0, 8)];
  for (let i = 8; i < msg.length; i++) parts.push(msg.subarray(i, i + 1));
  let i = 0;
  await assert.rejects(frame(async () => parts[i++]), /Too many fragments/);
  const full = await frame(stream(msg)); // One delivery still assembles.
  assert.deepEqual([full.x, full.y], [0, 0]);
});

test('collectFrame caps tile dimensions, tile area and cumulative area', async () => {
  // Per-tile dimension and area caps are enforced right after header validation, before any decode.
  await assert.rejects(collectFrame(stream(sizeMsg(10, 10), tileMsg(0, 0, fakePng(65536, 1)))), /Tile too large/);
  await assert.rejects(collectFrame(stream(sizeMsg(10, 10), tileMsg(0, 0, fakePng(4000, 4000)))), /Tile too large/);
  // Cumulative cap: six overlapping 9M-pixel tiles at (5,5) never cover the 10x10 frame, so the
  // cumulative 48M bound must fire instead of the coverage map.
  const many = [sizeMsg(10, 10)];
  for (let i = 0; i < 6; i++) many.push(tileMsg(5, 5, fakePng(3000, 3000)));
  await assert.rejects(collectFrame(stream(...many)), /Too much tile area/);
});

test('backend capture path never imports playwright at module load', async () => {
  const src = await readFile(new URL('../src/screenshot.js', import.meta.url), 'utf8');
  assert.ok(!/^import[^\n]*playwright-core/m.test(src), 'no static playwright import');
  assert.match(src, /await import\('playwright-core'\)/);
});

test('decodeTiles strictly validates a single frame before any browser work', async () => {
  const signal = new AbortController().signal;
  const png = pngTile(1, 1).toString('base64');
  const good = { width: 1, height: 1, tiles: [{ x: 0, y: 0, w: 1, h: 1, data: png }] };
  const tile = good.tiles[0];
  const cases = [
    ['null payload', null, /Invalid frame/],
    ['array payload', [], /Invalid frame/],
    ['string payload', 'x', /Invalid frame/],
    ['missing tiles key', { width: 1, height: 1 }, /Invalid frame/],
    ['extra payload key', { ...good, note: 1 }, /Invalid frame/],
    ['zero width', { ...good, width: 0 }, /Invalid frame size/],
    ['oversized dimension', { ...good, width: 65536 }, /Invalid frame size/],
    ['fractional height', { ...good, height: 1.5 }, /Invalid frame size/],
    ['pixel overflow', { width: 4000, height: 4000, tiles: [tile] }, /Invalid frame size/],
    ['empty tiles', { ...good, tiles: [] }, /Invalid tile list/],
    ['too many tiles', { ...good, tiles: Array.from({ length: 4097 }, () => tile) }, /Invalid tile list/],
    ['extra tile key', { ...good, tiles: [{ ...tile, z: 1 }] }, /Invalid tile/],
    ['missing tile key', { ...good, tiles: [{ x: 0, y: 0, w: 1, h: 1 }] }, /Invalid tile/],
    ['negative x', { ...good, tiles: [{ ...tile, x: -1 }] }, /Invalid tile/],
    ['origin outside frame', { ...good, tiles: [{ ...tile, x: 1 }] }, /Invalid tile/],
    ['origin below frame', { ...good, tiles: [{ ...tile, y: 1 }] }, /Invalid tile/],
    ['zero width tile', { ...good, tiles: [{ ...tile, w: 0 }] }, /Invalid tile/],
    ['negative height tile', { ...good, tiles: [{ ...tile, h: -2 }] }, /Invalid tile/],
    ['fractional x', { ...good, tiles: [{ ...tile, x: 0.5 }] }, /Invalid tile/],
    ['tile dimension overflow', { ...good, tiles: [{ ...tile, w: 65536 }] }, /Invalid tile/],
    ['tile area overflow', { ...good, tiles: [{ ...tile, w: 4000, h: 4000 }] }, /Invalid tile/],
    ['cumulative tile area overflow', { width: 10, height: 10,
      tiles: Array.from({ length: 6 }, () => ({ x: 0, y: 0, w: 3000, h: 3000, data: png })) }, /Too much tile area/],
    ['non-string data', { ...good, tiles: [{ ...tile, data: 5 }] }, /Invalid tile data/],
    ['empty data', { ...good, tiles: [{ ...tile, data: '' }] }, /Invalid tile data/],
    ['illegal base64 characters', { ...good, tiles: [{ ...tile, data: '!!!!' }] }, /Invalid tile data/],
    ['unpadded base64', { ...good, tiles: [{ ...tile, data: 'AAA' }] }, /Invalid tile data/],
    ['non-canonical base64', { ...good, tiles: [{ ...tile, data: 'AB==' }] }, /Invalid tile data/],
    ['serialized overflow', { ...good, tiles: [{ ...tile, data: 'A'.repeat(6 * 1024 * 1024) }] }, /Frame too large/],
  ];
  for (const [name, payload, expected] of cases) {
    await assert.rejects(decodeTiles(payload, signal), expected, name);
  }
});

test('decodeTiles reclaims resources on cancellation without launching Chromium', async () => {
  const controller = new AbortController();
  controller.abort();
  const good = { width: 1, height: 1, tiles: [{ x: 0, y: 0, w: 1, h: 1, data: pngTile(1, 1).toString('base64') }] };
  await assert.rejects(decodeTiles(good, controller.signal), { name: 'AbortError' });
});

test('decodeTiles renders only complete opaque frames to base64 JPEG', chromiumTest, async () => {
  const signal = new AbortController().signal;
  const png = pngTile(1, 1).toString('base64');
  const tile = (x, y) => ({ x, y, w: 1, h: 1, data: png });
  // Allowed output: a complete 2x2 frame becomes a base64 JPEG.
  const out = await decodeTiles({ width: 2, height: 2, tiles: [tile(0, 0), tile(1, 0), tile(0, 1), tile(1, 1)] }, signal);
  const buf = Buffer.from(out, 'base64');
  assert.equal(buf[0], 0xff);
  assert.equal(buf[1], 0xd8);
  assert.ok(buf.length > 100 && buf.length <= 2_500_000);
  // A hole is rejected: the canvas starts transparent, so undrawn pixels fail the opaque scan.
  await assert.rejects(decodeTiles({ width: 2, height: 2, tiles: [tile(0, 0)] }, signal), /Incomplete frame coverage/);
  // Declared tile dimensions must match the decoded image.
  await assert.rejects(decodeTiles({ width: 2, height: 2, tiles: [{ x: 0, y: 0, w: 2, h: 2, data: png }] }, signal),
    /Tile dimensions disagree/);
  // Repeated tiles are idempotent: duplicates plus full coverage still yield allowed output.
  const repeated = await decodeTiles({ width: 2, height: 2, tiles: [tile(0, 0), tile(0, 0), tile(1, 0), tile(0, 1), tile(1, 1)] }, signal);
  assert.equal(Buffer.from(repeated, 'base64')[1], 0xd8);
});

test('collectFrame payload decodes end-to-end through a JSON transport boundary', chromiumTest, async () => {
  const payload = await collectFrame(stream(sizeMsg(2, 1), tileMsg(0, 0, pngTile(2, 1))));
  assert.deepEqual(payload, { width: 2, height: 1, tiles: [{ x: 0, y: 0, w: 2, h: 1, data: pngTile(2, 1).toString('base64') }] });
  const args = { nodeid: 'node//' + 'a'.repeat(64), meshid: 'mesh//' + 'b'.repeat(64), label: 'Desk' };
  const site = { operatorGroups: [args.meshid], targets: [] };
  const operatorRPC = async (name, request) => {
    assert.equal(name, 'mesh_screenshot');
    assert.deepEqual(request, args);
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
  };
  const screen = controlTools({ site, operatorRPC }, true).get('mesh_screenshot');
  const result = await screen.run(screen.inputSchema.parse(args), { signal: AbortSignal.timeout(5000) });
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0].type, 'image');
  assert.equal(result.content[0].mimeType, 'image/jpeg');
  const buf = Buffer.from(result.content[0].data, 'base64');
  assert.equal(buf[0], 0xff);
  assert.equal(buf[1], 0xd8);
});