// Run offline in a new private staging directory on the enrolling workstation.
import { createHash, randomBytes } from 'node:crypto';
import { statSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { clientIdentity, privateFile } from './src/profile.js';

try {
  const dir = pathToFileURL(process.cwd() + '/');
  const stat = statSync(dir);
  if (process.argv.length !== 2 || stat.uid !== process.getuid() || stat.mode & 0o077) throw new Error();
  const { origin, id, roles } = z.strictObject({
    origin: z.string().refine(s => s.startsWith('https://') && new URL(s).origin === s),
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/),
    roles: z.array(z.enum(['reader', 'operator', 'cleanup'])).min(1).max(3),
  }).parse(JSON.parse(privateFile('enrollment.json', dir)));
  if (new Set(roles).size !== roles.length) throw new Error();
  const { certSha256 } = clientIdentity(dir);
  const save = (name, data) => writeFileSync(name, JSON.stringify(data) + '\n', { mode: 0o600, flag: 'wx' });
  const verifiers = {};
  for (const role of roles) {
    const key = role + '.' + randomBytes(32).toString('hex');
    save(`${role}-client.json`, { origin, key });
    verifiers[role] = { id, certSha256, sha256: createHash('sha256').update(key).digest('hex') };
  }
  save('verifiers.json', verifiers);
  console.log('Prepared. Only verifiers.json goes to the backend administrator.');
} catch {
  console.error('Preparation stopped. Check private staging directory, enrollment.json, client.crt, client.key and existing files. Do not use partial output.');
  process.exitCode = 1;
}
