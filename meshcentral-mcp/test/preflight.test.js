import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { powerShellPreflight } from '../src/preflight.js';

// End-to-end regression tests for the MeshAgent PowerShell preflight display
// contract: risk level, Windows profile label, warnings, or a rejecting Error.
// Synthetic inputs only — no live systems, device names, credentials or VMs.
// Each analyzer-backed case spawns at most one isolated pwsh process; the
// matrix stays within 19 analyzer calls (guard tests spawn none).

const OS_2016 = 'Microsoft Windows Server 2016 Standard';
const OS_2012_R2 = 'Microsoft Windows Server 2012 R2 Datacenter';
const OS_2012 = 'Microsoft Windows Server 2012 Foundation';

function header(risk, label, psVersion) {
  return `PowerShell preflight: ${risk} risk | ${label} / PS ${psVersion} profile`;
}

test('benign sentinel resolves LOW and reports static evaluation only', async () => {
  const out = await powerShellPreflight('Write-Output preflight-sentinel', OS_2016);
  const lines = out.split('\n');
  assert.equal(lines[0], header('LOW', 'Server 2016', '5.1'));
  assert.equal(lines[1], 'Static syntax, command and named parameter checks passed. Not executed.');
  assert.equal(lines.length, 2); // no warnings for a sentinel
});

test('live smoke-test shape parses as benign diagnostics', async () => {
  const out = await powerShellPreflight('$PSVersionTable.PSVersion; Get-Service -Name EventLog | Select-Object Name,Status', OS_2016);
  const lines = out.split('\n');
  assert.equal(lines[0], header('LOW', 'Server 2016', '5.1'));
  assert.equal(lines.length, 2);
});

test('Get-NetAdapter diagnostic stays LOW without warnings', async () => {
  const out = await powerShellPreflight('Get-NetAdapter -Name Ethernet', OS_2016);
  assert.equal(out.split('\n')[0], header('LOW', 'Server 2016', '5.1'));
  assert.equal(out.split('\n').length, 2);
});

test('service restart edit is HIGH with a service warning', async () => {
  const out = await powerShellPreflight('Get-Service -Name Spooler | Restart-Service', OS_2016);
  assert.equal(out.split('\n')[0], header('HIGH', 'Server 2016', '5.1'));
  assert.match(out, /Stopping or restarting services can interrupt access/);
});

test('adapter disable with -Confirm:$false is HIGH with network and confirmation warnings', async () => {
  const out = await powerShellPreflight('Disable-NetAdapter -Name Ethernet -Confirm:$false', OS_2016);
  assert.match(out, /^PowerShell preflight: HIGH risk \|/);
  assert.match(out, /Network, firewall or DNS changes may disconnect MeshAgent/);
  assert.match(out, /Confirmation is suppressed/);
});

test('reboot command is HIGH with a disconnect warning', async () => {
  const out = await powerShellPreflight('Restart-Computer', OS_2016);
  assert.match(out, /^PowerShell preflight: HIGH risk \|/);
  assert.match(out, /Reboot or shutdown will disconnect the device/);
});

test('HKCU paths raise the SYSTEM profile warning (HIGH)', async () => {
  const out = await powerShellPreflight('Get-Item HKCU:\\Software', OS_2016);
  assert.match(out, /^PowerShell preflight: HIGH risk \|/);
  assert.match(out, /Current-user paths and settings refer to SYSTEM, not the desktop user/);
});

test('machine-wide HKLM paths stay MEDIUM without the user-profile warning', async () => {
  const out = await powerShellPreflight('Get-Item HKLM:\\SYSTEM\\CurrentControlSet\\Services', OS_2016);
  assert.match(out, /^PowerShell preflight: MEDIUM risk \|/);
  assert.doesNotMatch(out, /Current-user paths/);
});

test('Set-Content write is flagged HIGH as data only; no file is created', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-preflight-sentinel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, 'sentinel.txt');
  const out = await powerShellPreflight(`Set-Content -Path '${target}' -Value sentinel`, OS_2016);
  assert.equal(out.split('\n')[0], header('HIGH', 'Server 2016', '5.1'));
  assert.match(out, /may overwrite existing data/);
  assert.equal(existsSync(target), false); // parsed as data, never executed
});

test('profile labels map for Server 2016, 2012 R2 and 2012', async () => {
  const r2 = await powerShellPreflight('Get-Service -Name Spooler', OS_2012_R2);
  assert.match(r2, /^PowerShell preflight: LOW risk \| Server 2012 R2 \/ PS 4\.0 profile/);
  const s2016 = await powerShellPreflight('Get-Service -Name Spooler', OS_2016);
  assert.match(s2016, /^PowerShell preflight: LOW risk \| Server 2016 \/ PS 5\.1 profile/);
  const s2012 = await powerShellPreflight('Get-Service -Name Spooler', OS_2012);
  assert.match(s2012, /^PowerShell preflight: LOW risk \| Server 2012 \/ PS 3\.0 profile/);
});

test('Server 2019 profile label with combined Write-Output diagnostic', async () => {
  const out = await powerShellPreflight('Write-Output "PS $($PSVersionTable.PSVersion)"; Get-Service -Name EventLog | Select-Object Name,Status', 'Microsoft Windows Server 2019 Standard');
  const lines = out.split('\n');
  assert.equal(lines[0], header('LOW', 'Server 2019', '5.1'));
  assert.equal(lines.length, 2);
});

test('unclosed quote rejects with a syntax error and never echoes the payload', async () => {
  const err = await powerShellPreflight("Get-Service -Name 'Spooler", OS_2016).then(() => null, e => e);
  assert.ok(err instanceof Error);
  assert.match(err.message, /^Syntax error at \d+:\d+:/);
  assert.doesNotMatch(err.message, /Spooler/); // payload must not be echoed
});

test('named parameter typo rejects with the specific did-you-mean correction', async () => {
  await assert.rejects(powerShellPreflight('Get-Service -Nmae Spooler', OS_2016),
    /parameter 'Nmae' of command 'Get-Service' is not known.*did you mean 'Name'/s);
});

test('command typo rejects with the metadata correction, not the generic denial', async () => {
  await assert.rejects(powerShellPreflight('Get-Servce -Name Spooler', OS_2016),
    /command 'Get-Servce' is not known in this profile \(did you mean 'Get-Service'/);
});

test('PowerShell 7-only syntax is refused for the Windows PowerShell target', async () => {
  // ?? is PS 7.0+ only; the compatibility rule must flag it for the 5.1 target.
  await assert.rejects(powerShellPreflight("$PSVersionTable.PSVersion ?? 'unknown'", OS_2016),
    /PSUseCompatibleSyntax/);
});

test('invocation operator is rejected', async () => {
  await assert.rejects(powerShellPreflight('& Get-Service -Name Spooler', OS_2016),
    /literal cmdlet names without aliases, paths, module prefixes or invocation operators/);
});

test('destructive disk operations are blocked with inspection guidance', async () => {
  await assert.rejects(powerShellPreflight('Clear-Disk -Number 0', OS_2016),
    /Destructive disk operations are blocked/);
});

test('empty and non-ASCII commands are rejected before any analysis', async () => {
  for (const bad of ['', '   ', 'Get-Service –Name Spooler']) {
    await assert.rejects(powerShellPreflight(bad, OS_2016), /single nonempty ASCII line/);
  }
});

test('unsupported OS families are rejected', async () => {
  for (const os of ['Windows 7 Professional', 'Windows Server 2008 R2', 'Windows Vista', 'Windows XP']) {
    await assert.rejects(powerShellPreflight('Get-Service -Name Spooler', os),
      /No supported Windows PowerShell profile/);
  }
});

test('an aborted signal rejects with AbortError without invoking the validator', async () => {
  const controller = new AbortController();
  controller.abort();
  const err = await powerShellPreflight('Get-Service -Name Spooler', OS_2016, controller.signal)
    .then(() => null, e => e);
  assert.ok(err instanceof Error);
  assert.equal(err.name, 'AbortError');
});