import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkMetadata } from '../src/ps-metadata.js';

const dir = join(homedir(), '.local/share/meshcentral-preflight/PSScriptAnalyzer/1.25.0/compatibility_profiles');
const profiles = [
  ['Server 2019 / PS 5.1', 'win-8_x64_10.0.17763.0_5.1.17763.316_x64_4.0.30319.42000_framework.json'],
  ['Server 2016 / PS 5.1', 'win-8_x64_10.0.14393.0_5.1.14393.2791_x64_4.0.30319.42000_framework.json'],
  ['Server 2012 R2 / PS 4.0', 'win-8_x64_6.3.9600.0_4.0_x64_4.0.30319.42000_framework.json'],
  ['Server 2012 / PS 3.0', 'win-8_x64_6.2.9200.0_3.0_x64_4.0.30319.42000_framework.json']
];

for (const [label, file] of profiles) {
  const path = join(dir, file);
  test(`${label}: valid examples pass; aliases, unknown names, duplicates, missing values and bad sets fail`, { skip: existsSync(path) ? false : `profile not installed: ${file}` }, () => {
    assert.equal(checkMetadata(path, [
      { name: 'Get-Service', parameters: [{ name: 'Name', hasArgument: true }] },
      { name: 'GET-NETADAPTER', parameters: [{ name: 'name', hasArgument: true }] },
      { name: 'DISABLE-NetAdapter', parameters: [{ name: 'ifAlias', hasArgument: true }, { name: 'Confirm', hasArgument: true }] },
      { name: 'Write-Output', parameters: [] },
      { name: 'Get-CimInstance', parameters: [{ name: 'ClassName', hasArgument: true }] },
      { name: 'Select-Object', parameters: [] },
      { name: 'whoami', parameters: [] },
      { name: 'WHOAMI.EXE', parameters: [{ name: 'x', hasArgument: true }] },
      { name: 'Get-Service', parameters: [{ name: 'Verbose', hasArgument: false }] }
    ]), undefined);
    checkMetadata(path, []);
    checkMetadata(path, [{ name: 'Restart-Service', piped: true, values: 0, parameters: [] }]);
    for (const name of ['Restart-Service', 'Get-Content']) {
      assert.throws(() => checkMetadata(path, [{ name, piped: false, values: 0, parameters: [] }]), /requires/);
    }
    assert.throws(() => checkMetadata(path, [{ name: 'Set-Content', piped: false, values: 1,
      parameters: [{ name: 'Path', hasArgument: true, inline: false }] }]), /requires -Value/);
    const rejects = [
      [[{ name: 'rm', parameters: [] }], /alias for 'Remove-Item'/],
      [[{ name: 'Get-Servce', parameters: [] }], /did you mean 'Get-Service'/],
      [[{ name: 'Get-Service', parameters: [{ name: 'Nmae', hasArgument: true }] }], /did you mean 'Name'/],
      [[{ name: 'Get-Service', parameters: [{ name: 'Name', hasArgument: true }, { name: 'ServiceName', hasArgument: true }] }], /duplicate/],
      [[{ name: 'Get-Service', parameters: [{ name: 'Name', hasArgument: false }] }], /requires a value/],
      [[{ name: 'Get-CimInstance', parameters: [{ name: 'ClassName', hasArgument: true }, { name: 'Query', hasArgument: true }] }], /incompatible parameter sets/]
    ];
    for (const [cmds, pattern] of rejects) assert.throws(() => checkMetadata(path, cmds), pattern);
    // Only whoami among native tools: any other native exe must be rejected.
    const native = Object.keys(JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')).Runtime.NativeCommands ?? {}).find(n => !/^whoami(\.exe)?$/i.test(n));
    assert.ok(native, 'expected a non-whoami native command in the profile');
    assert.throws(() => checkMetadata(path, [{ name: native, parameters: [] }]), /not known/);
  });
}

test('malformed or missing profiles are rejected even for an empty command list, without leaking paths', t => {
  const d = mkdtempSync(join(tmpdir(), 'ps-meta-'));
  t.after(() => rmSync(d, { recursive: true }));
  const broken = join(d, 'broken.json');
  writeFileSync(broken, '{not json');
  for (const file of [broken, join(d, 'absent.json')]) {
    assert.throws(() => checkMetadata(file, []), error => !error.message.includes(file.slice(file.lastIndexOf('/') + 1)));
  }
});