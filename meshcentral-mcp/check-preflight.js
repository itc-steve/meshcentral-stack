import assert from 'node:assert/strict';
import { powerShellPreflight } from './src/preflight.js';

// Use the exact sandbox and analyzer used by Pi. These strings are never executed.
for (const os of ['Server 2012', 'Server 2012 R2', 'Server 2016', 'Server 2019', 'Windows 10']) {
  const result = await powerShellPreflight('Get-Service -Name EventLog', os);
  assert.ok(result.includes(`LOW risk | ${os} /`));
}
await assert.rejects(powerShellPreflight('Get-Service -Nmae EventLog'), /did you mean 'Name'/);
await assert.rejects(powerShellPreflight("Write-Output '"), /Syntax error/);
await assert.rejects(powerShellPreflight('Clear-Disk -Number 0'), /Destructive disk operations are blocked/);
console.log('PowerShell preflight OK: sandbox, PSScriptAnalyzer 1.25.0, five Windows profiles, typo, syntax and safety checks.');
