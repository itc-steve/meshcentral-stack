import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { lab, loadKey } from '../src/profile.js';
import { diagnosis, failure } from '../src/errors.js';

const secret = 'sensitive fixture';

test('missing, malformed, insecure and expired token files fail locally with distinct safe diagnostics', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-keys-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = pathToFileURL(join(dir, 'test.json'));
  const load = () => loadKey(lab, file);
  const rejects = code => assert.throws(load(), error => diagnosis(error).startsWith(code + ':'));
  const missing = load();
  rejects('TOKEN_MISSING');
  writeFileSync(file, secret, { mode: 0o600 });
  rejects('TOKEN_INVALID');
  const save = expire => writeFileSync(file, JSON.stringify({ tokenUser: '~t:fixture', tokenPass: secret, expire }));
  for (const invalid of [-1, '0', null, false, undefined, 0.1]) {
    save(invalid);
    rejects('TOKEN_INVALID');
  }
  save(0);
  const permanent = load();
  assert.throws(missing, /Missing login token/);
  save(Date.now() + 5000);
  rejects('TOKEN_EXPIRED');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  save(Date.now() + 60000);
  const active = load();
  assert.equal(active().tokenUser, '~t:fixture');
  assert.throws(() => active(125000), /Expired login token/);
  assert.equal(permanent(125000).expire, 0);
  t.mock.timers.tick(61000);
  assert.throws(active, /Expired login token/);
  assert.equal(permanent().expire, 0);
  chmodSync(file, 0o644);
  rejects('TOKEN_INVALID');
});

test('Pi receives actionable fixed text, never a raw exception, path or command', () => {
  for (const [error, code] of [[new Error(secret), 'UNVERIFIED'], [new Error('Offline'), 'OFFLINE'],
    [new Error('Login failed'), 'AUTH'], [new Error('Operator scope changed'), 'SCOPE'],
    [new Error('Frame restart'), 'SCREEN_RESIZED'], [new Error('Invalid KVM size'), 'SCREEN_PROTOCOL'],
    [new Error('Invalid screen size'), 'SCREEN_SIZE'], [new Error('No session'), 'RELAY'],
    [{ code: 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH' }, 'TOO_LARGE'],
    [{ code: 'CERT_HAS_EXPIRED' }, 'TLS'], [{ code: 'ECONNREFUSED' }, 'UNREACHABLE'],
    [{ name: 'AbortError', cause: { name: 'TimeoutError' } }, 'TIMEOUT']]) {
    const result = failure('mcp-operator', Object.assign(error, { path: secret, command: secret }), true);
    assert.ok(result.isError);
    assert.ok(result.content[0].text.startsWith(`mcp-operator — ${code}:`));
    assert.match(result.content[0].text, /may have run/);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  assert.doesNotMatch(failure('mcp-reader', new Error('Login failed')).content[0].text, /may have run/);
});
