import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { checkMetadata } from './ps-metadata.js';

const root = join(homedir(), '.local/share/meshcentral-preflight');
const analyzer = join(root, 'PSScriptAnalyzer/1.25.0');
const runtime = join(root, 'powershell/7.7.1');
const profiles = {
  'Server 2012': ['3.0', 'win-8_x64_6.2.9200.0_3.0'],
  'Server 2012 R2': ['4.0', 'win-8_x64_6.3.9600.0_4.0'],
  'Server 2016': ['5.1', 'win-8_x64_10.0.14393.0_5.1.14393.2791'],
  'Server 2019': ['5.1', 'win-8_x64_10.0.17763.0_5.1.17763.316'],
  'Windows 10': ['5.1', 'win-48_x64_10.0.17763.0_5.1.17763.316'],
};

// Select a built-in baseline, never a path or a PowerShell argument supplied by the device.
function baseline(os) {
  if (/Server\s+2012\s*R2/i.test(os)) return 'Server 2012 R2';
  if (/Server\s+2012/i.test(os)) return 'Server 2012';
  if (/Server\s+(2019|2022|2025)/i.test(os)) return 'Server 2019';
  if (/Windows\s+1[01]\b/i.test(os)) return 'Windows 10';
  if (/Server\s+200[38]|Windows\s+(7|Vista|XP)\b/i.test(os)) throw new Error('No supported Windows PowerShell profile for this OS.');
  return 'Server 2016';
}

const message = z.string().regex(/^[\x20-\x7e]{1,300}$/);
const name = z.string().regex(/^[A-Za-z][A-Za-z0-9.-]{0,100}$/);
const commands = z.array(z.strictObject({
  name, piped: z.boolean(), values: z.int().nonnegative(),
  parameters: z.array(z.strictObject({ name, hasArgument: z.boolean(), inline: z.boolean() })),
}));
const report = z.union([
  z.strictObject({ risk: z.enum(['LOW', 'MEDIUM', 'HIGH']), warnings: z.array(message).max(12), commands }),
  z.strictObject({ denied: message, commands: z.unknown().optional() }),
]);

async function analyze(command, version, signal) {
  const flags = ['-NoLogo', '-NoProfile', '-NonInteractive', '-File'];
  const files = ['preflight.ps1', 'ps-parse.ps1', 'ps-safety.ps1'];
  const source = fileURLToPath(new URL('.', import.meta.url));
  const local = existsSync(join(runtime, 'pwsh'));
  if (process.platform === 'darwin') {
    const dir = local ? runtime : '/usr/local/microsoft/powershell/7';
    const pwsh = join(dir, 'pwsh');
    const scratch = mkdtempSync('/private/tmp/mesh-preflight-');
    try {
      return await check(command, signal, '/usr/bin/sandbox-exec', [
        '-D', `RUNTIME=${dir}`, '-D', `PWSH=${pwsh}`,
        '-D', `SCRATCH=${scratch}`, '-D', `ANALYZER=${analyzer}`, '-D', `SOURCE=${source.slice(0, -1)}`,
        ...['ENTRY', 'PARSER', 'SAFETY'].flatMap((key, i) => ['-D', `${key}=${source}${files[i]}`]),
        '-f', source + 'preflight.sb', pwsh, ...flags,
        source + 'preflight.ps1', version, join(analyzer, 'PSScriptAnalyzer.psd1'),
      ], scratch);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }
  const dir = local ? runtime : existsSync('/usr/lib/powershell-7/pwsh') ? '/usr/lib/powershell-7' : '/opt/microsoft/powershell/7';
  return check(command, signal, '/usr/bin/bwrap', [
    '--unshare-all', '--unshare-user', '--disable-userns', '--new-session', '--die-with-parent',
    // Debian/Ubuntu keep the x86-64 loader in a separate lib64 directory.
    '--ro-bind', '/usr/lib', '/usr/lib', '--symlink', 'usr/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
    '--dev', '/dev', '--proc', '/proc', '--symlink', '/dev/null', '/etc/passwd', '--tmpfs', '/tmp', '--chdir', '/tmp',
    '--ro-bind', analyzer, '/analyzer',
    ...files.flatMap(file => ['--ro-bind', source + file, `/check/${file}`]),
    '--ro-bind', dir, '/pwsh',
    '--', '/pwsh/pwsh', ...flags, '/check/preflight.ps1', version, '/analyzer/PSScriptAnalyzer.psd1',
  ], '/tmp');
}

async function check(command, signal, binary, args, scratch) {
  const running = promisify(execFile)(binary, args, { signal, timeout: 12000, killSignal: 'SIGKILL', maxBuffer: 65536, cwd: scratch,
    env: { HOME: scratch, TMPDIR: scratch, LANG: 'C.UTF-8', POWERSHELL_TELEMETRY_OPTOUT: '1', POWERSHELL_UPDATECHECK: 'Off', DOTNET_EnableDiagnostics: '0' } });
  running.child.stdin?.on('error', () => running.child.kill('SIGKILL')).end(command);
  const { stdout, stderr } = await running;
  if (stderr) throw new Error();
  return report.parse(JSON.parse(stdout));
}

export async function powerShellPreflight(command, os, signal) {
  signal?.throwIfAborted();
  // MeshAgent streams statements separately to Windows PowerShell with a machine-dependent code page.
  if (!command.trim() || /[^\t\x20-\x7e]/.test(command)) throw new Error('Use a single nonempty ASCII line for Windows PowerShell.');
  const label = baseline(os), [version, id] = profiles[label];
  let result;
  try { result = await analyze(command, version, signal); }
  catch {
    signal?.throwIfAborted();
    const sandbox = process.platform === 'darwin' ? 'sandbox-exec' : 'bubblewrap';
    throw new Error(`Local PowerShell validator failed. Check ${sandbox}, pwsh and PSScriptAnalyzer 1.25.0.`);
  }
  signal?.throwIfAborted();
  // Prefer a specific typo correction to the safety policy's generic unsupported-command denial.
  if (!result.denied || (/^(Unsupported command|Use full literal)/.test(result.denied) && commands.safeParse(result.commands).success)) {
    checkMetadata(join(analyzer, 'compatibility_profiles', `${id}_x64_4.0.30319.42000_framework.json`), result.commands);
  }
  if (result.denied) throw new Error(result.denied);
  return [`PowerShell preflight: ${result.risk} risk | ${label} / PS ${version} profile`,
    'Static syntax, command and named parameter checks passed. Not executed.', ...result.warnings].join('\n');
}
