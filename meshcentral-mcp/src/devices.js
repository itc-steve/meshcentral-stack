import { createHash } from 'node:crypto';
import { z } from 'zod';

export const groupId = z.string().regex(/^mesh\/\/[a-zA-Z0-9@$]{64}$/);
export const nodeId = z.string().regex(/^node\/\/[a-zA-Z0-9@$]{64}$/);
const groups = z.record(groupId, z.array(z.object({
  _id: nodeId, name: z.string(), rname: z.string().nullish(), conn: z.int().nonnegative().default(0),
})));
const times = z.record(nodeId, z.int().positive());

export function devices({ nodes, limit, skip, filter }, allowedGroups) {
  // A partial inventory cannot establish oldest-first order or verify removal.
  if (limit || skip || filter) throw new Error('Partial inventory');
  if (allowedGroups && Object.keys(nodes).some(id => !allowedGroups.includes(id))) throw new Error('Unexpected group');
  const rows = Object.entries(groups.parse(nodes)).flatMap(([meshid, list]) =>
    list.map(({ _id, name, rname, conn }) => ({ _id, name, meshid, conn, computerName: rname ?? null })));
  if (new Set(rows.map(row => row._id)).size !== rows.length) throw new Error('Duplicate device');
  return rows;
}

export function oldestOffline(rows, { lastconnects }, origin) {
  const last = times.parse(lastconnects);
  const now = Date.now();
  return rows.filter(row => row.conn === 0)
    .sort((a, b) => (last[a._id] ?? Infinity) - (last[b._id] ?? Infinity) || a._id.localeCompare(b._id))
    .map(row => {
      const ms = last[row._id];
      const lastConnect = ms ? new Date(ms).toISOString() : null;
      // Schema validation can reorder keys between the backend and the approval UI.
      const { _id, name, meshid, conn, computerName } = row;
      const snapshot = { _id, name, meshid, conn, computerName };
      const reviewId = createHash('sha256').update(JSON.stringify([origin, snapshot, lastConnect])).digest('hex').slice(0, 32);
      return { ...row, lastConnect, daysSinceLastConnect: ms ? Math.floor((now - ms) / 86400000) : null, reviewId };
    });
}

const generic = /^(?:unknown|localhost|computer|pc|desktop|laptop|(?:desktop|laptop)-[a-z0-9]{7}|win-[a-z0-9]{11})$/i;
export function nameMismatches(rows) {
  return rows.flatMap(row => {
    const mesh = row.name.trim().toLowerCase();
    const computer = row.computerName?.trim().toLowerCase();
    if (!mesh || !computer || mesh === computer) return [];
    let preferredLabel = null, reason = 'Review both labels; no clear preference.';
    if (generic.test(mesh) !== generic.test(computer)) {
      preferredLabel = generic.test(mesh) ? row.computerName : row.name;
      reason = 'The other label looks generic or automatically generated.';
    } else if (!generic.test(mesh) && (mesh.includes(computer) || computer.includes(mesh))) {
      preferredLabel = mesh.length > computer.length ? row.name : row.computerName;
      reason = 'Includes the other label with additional context.';
    }
    return [{ ...row, preferredLabel, reason }];
  });
}
