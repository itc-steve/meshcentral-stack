import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import url from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { powerShellPreflight } from '../src/preflight.js';

// Simulate launcher selection only. No Apple runtime or PowerShell process is started.
const local = join(homedir(), '.local/share/meshcentral-preflight/powershell/7.7.1');
for (const [platform, dir] of [
  ['darwin', local], ['darwin', '/usr/local/microsoft/powershell/7'],
  ['linux', local], ['linux', '/usr/lib/powershell-7'], ['linux', '/opt/microsoft/powershell/7'],
]) {
  test(`${platform} ${dir === local ? 'local' : dir} uses sandbox, stdin and private scratch; never retries`, async t => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    const { execFile } = childProcess;
    t.after(() => {
      Object.defineProperty(process, 'platform', original);
      childProcess.execFile = execFile;
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    Object.defineProperty(process, 'platform', { value: platform });
    const mac = platform === 'darwin';
    const scratch = mac ? '/private/tmp/mesh-preflight-fixture' : '/tmp';
    const source = '/fixture with spaces/src/';
    t.mock.method(url, 'fileURLToPath', () => source);
    t.mock.method(fs, 'existsSync', path => path === dir + '/pwsh' || dir === local);
    const mkdir = t.mock.method(fs, 'mkdtempSync', () => scratch);
    const remove = t.mock.method(fs, 'rmSync', () => {});
    const stdin = { on() { return this; }, end: t.mock.fn() };
    const run = t.mock.fn(() => Object.assign(Promise.resolve({ stdout: 'invalid', stderr: '' }), { child: { stdin } }));
    childProcess.execFile = Object.assign(() => assert.fail('unexpected process'), { [promisify.custom]: run });
    syncBuiltinESMExports();
    const command = 'Write-Output SyntheticOnly';
    await assert.rejects(powerShellPreflight(command), mac ? /sandbox-exec/ : /bubblewrap/);
    assert.equal(run.mock.callCount(), 1);
    const [binary, args, options] = run.mock.calls[0].arguments;
    if (mac) {
      assert.equal(binary, '/usr/bin/sandbox-exec');
      assert.ok(args[args.indexOf('-f') + 1].endsWith('/preflight.sb'));
      assert.ok(args.includes(`RUNTIME=${dir}`) && args.includes(`PWSH=${dir}/pwsh`));
      assert.equal(args[args.indexOf('-f') + 2], dir + '/pwsh');
      assert.equal(mkdir.mock.calls[0].arguments[0], '/private/tmp/mesh-preflight-');
      assert.equal(remove.mock.calls[0].arguments[0], scratch);
    } else {
      assert.equal(binary, '/usr/bin/bwrap');
      assert.ok(args.includes('--unshare-all'));
      const i = args.indexOf(dir);
      assert.deepEqual(args.slice(i - 1, i + 2), ['--ro-bind', dir, '/pwsh']);
      assert.equal(args[args.indexOf('--') + 1], '/pwsh/pwsh');
    }
    assert.ok(args.includes(source + 'preflight.ps1'));
    assert.ok(args.includes('-NoProfile') && args.includes('-NonInteractive'));
    assert.ok(!JSON.stringify([args, options]).includes(command));
    assert.deepEqual(stdin.end.mock.calls[0].arguments, [command]);
    assert.equal(options.cwd, scratch);
    assert.equal(options.env.HOME, scratch);
    assert.deepEqual(Object.keys(options.env).sort(), ['DOTNET_EnableDiagnostics', 'HOME', 'LANG', 'POWERSHELL_TELEMETRY_OPTOUT', 'POWERSHELL_UPDATECHECK', 'TMPDIR']);
  });
}
