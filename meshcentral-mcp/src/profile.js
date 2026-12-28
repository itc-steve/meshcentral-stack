import { createHash, X509Certificate } from 'node:crypto';
import { createSecureContext } from 'node:tls';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { groupId, nodeId } from './devices.js';

export const lab = {
  dir: new URL('../../win11/.local/', import.meta.url),
  origin: 'https://127.0.0.1:9443',
};

export function privateFile(name, dir = lab.dir) {
  const fd = openSync(new URL(name, dir), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || stat.mode & 0o077) throw new Error('Insecure credential file');
    return readFileSync(fd, 'utf8').trim();
  } finally { closeSync(fd); }
}

export function clientIdentity(dir) {
  try {
    const cert = privateFile('client.crt', dir);
    const key = privateFile('client.key', dir);
    const leaf = new X509Certificate(cert);
    const now = Date.now();
    if (!key || leaf.ca || !leaf.keyUsage?.includes('1.3.6.1.5.5.7.3.2') ||
        now < leaf.validFromDate || now >= leaf.validToDate) throw new Error();
    const secureContext = createSecureContext({ cert, key });
    return { secureContext, certSha256: createHash('sha256').update(leaf.raw).digest('hex') };
  } catch { throw new Error('Check client.crt and client.key: matching private files (0600), clientAuth and validity dates. Restart Pi/MCP.'); }
}

const groups = z.array(groupId).refine(ids => new Set(ids).size === ids.length);
const profile = z.strictObject({
  origin: z.string(),
  groups: groups.min(1),
  cleanupGroups: groups.default([]),
  operatorGroups: groups.min(1).optional(),
  targets: z.array(z.strictObject({ nodeid: nodeId, meshid: groupId, name: z.string().min(1).max(256) })).default([]),
});

// Keep credentials outside Pi's replaceable Git checkout.
export const piProfile = () => pathToFileURL(`${homedir()}/.pi/agent/meshcentral/`);

export function configuredSite(dir = new URL('../../.local/meshcentral-mcp/', import.meta.url)) {
  try {
    const site = profile.parse(JSON.parse(privateFile('server.json', dir)));
    const url = new URL(site.origin);
    if (url.protocol !== 'https:' || url.origin !== site.origin || site.origin === lab.origin ||
        site.cleanupGroups.some(id => !site.groups.includes(id)) || site.targets.some(t => !site.groups.includes(t.meshid)) ||
        new Set(site.targets.map(t => t.nodeid)).size !== site.targets.length ||
        (site.operatorGroups && (site.targets.length || site.cleanupGroups.length ||
          JSON.stringify(site.operatorGroups) !== JSON.stringify(site.groups)))) throw new Error();
    return { ...site, dir };
  } catch { throw new Error('Invalid private MeshCentral server.json. Verify HTTPS origin, allowed groups, target pins and file mode.'); }
}

// Bind workstation approval labels and targets to the same policy on the backend.
export function scopeId({ origin, groups, targets, cleanupGroups, operatorGroups }) {
  const scope = [origin, groups, targets, cleanupGroups];
  if (operatorGroups) scope.push(operatorGroups); // Preserve existing role fingerprints.
  return createHash('sha256').update(JSON.stringify(scope)).digest('hex');
}

export function tls(site) {
  return { rejectUnauthorized: true, agent: false, ca: site.groups ? undefined : readFileSync(new URL('meshc-data/root-cert-public.crt', site.dir)) };
}

// Snapshot even failures: a replacement file cannot change credentials under a pending approval.
export function loadKey(site, file) {
  let key;
  try { key = JSON.parse(privateFile(file, site.dir)); }
  catch (error) {
    const missing = error.code === 'ENOENT';
    return () => { throw new Error(missing ? 'Missing login token' : 'Invalid login token'); };
  }
  const { tokenUser, tokenPass, expire, origin } = key ?? {};
  const valid = typeof tokenUser === 'string' && tokenUser.startsWith('~t:') && tokenUser.length > 3 &&
    typeof tokenPass === 'string' && tokenPass.length > 0 && Number.isSafeInteger(expire) && expire >= 0 &&
    (site.groups ? origin === site.origin && Object.keys(key).length === 4 : origin === undefined);
  return (minValidity = 25000) => {
    if (!valid) throw new Error('Invalid login token');
    if (expire !== 0 && expire <= Date.now() + minValidity) throw new Error('Expired login token');
    return key;
  };
}

export function exactLinks(user, ids, rights) {
  return ids.length > 0 && Object.keys(user?.links ?? {}).length === ids.length &&
    ids.every(id => user.links[id]?.rights === rights);
}
