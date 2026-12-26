import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { devices, groupId, oldestOffline } from './devices.js';
import { controlSession } from './lab-session.js';
import { exactLinks } from './profile.js';
import { diagnosis, failure } from './errors.js';

export function checkCleanup(user, groups) {
  if (!groups.every(id => groupId.safeParse(id).success) || user?._id !== 'user//mcp-cleanup' || user.siteadmin !== 192 ||
      !exactLinks(user, groups, 32768)) {
    throw new Error('Cleanup scope changed');
  }
}

function withCleanup({ site, cleanupKey }, signal, run) {
  const key = cleanupKey();
  const groups = site.cleanupGroups ?? [key.meshid];
  if (key.expire > Date.now() + 86400000) throw new Error('Expected a one-day token');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20000)].filter(Boolean));
  return controlSession(site, deadline, key, (client, user) => {
    checkCleanup(user, groups);
    return run({ ...client, groups, origin: site.origin });
  });
}

async function query({ send, receive }, action) {
  const tag = randomUUID();
  send({ action, tag });
  return receive(m => m.action === action && m.tag === tag);
}

async function inventory(session) {
  const response = await query(session, 'nodes');
  const rows = devices(response, session.groups);
  // A different nonempty group cannot prove visibility of the group that lost its last node.
  if (session.groups.some(id => !response.nodes[id]?.length)) {
    const { meshes } = await query(session, 'meshes');
    if (!Array.isArray(meshes) || meshes.length !== session.groups.length ||
        !session.groups.every(id => meshes.some(m => m._id === id))) throw new Error('Group no longer visible');
  }
  return rows;
}

async function select(session, reviewIds) {
  const rows = await inventory(session);
  // Both connect and disconnect advance lastconnects, even when conn has already returned to zero.
  const offline = oldestOffline(rows, await query(session, 'lastconnects'), session.origin);
  return reviewIds.map(id => {
    const row = offline.find(row => row.reviewId === id);
    if (!row) throw new Error('Review changed');
    return row;
  });
}

export async function deleteReviewed(session, reviewIds) {
  const results = reviewIds.map(reviewId => ({ reviewId, status: 'not sent' }));
  try {
    const selected = await select(session, reviewIds);
    for (const [i, row] of selected.entries()) {
      if (i) await select(session, [row.reviewId]);
      // MeshCentral replies once per device without its ID. Correlate and verify each separately.
      const responseid = randomUUID();
      results[i].status = 'unverified';
      session.send({ action: 'removedevices', nodeids: [row._id], responseid });
      const reply = await session.receive(m => m.action === 'removedevices' && m.responseid === responseid);
      if (reply.result === 'Denied') {
        results[i].status = 'denied';
        results[i].reason = 'DENIED: Check group removal rights.';
        break;
      }
      if (reply.result !== 'ok' || (await inventory(session)).some(d => d._id === row._id)) {
        results[i].reason = 'UNVERIFIED: Removal not confirmed by reply and fresh inventory.';
        break;
      }
      results[i].status = 'deleted';
    }
  } catch (error) {
    const stopped = results.find(row => row.status !== 'deleted');
    if (stopped) stopped.reason = diagnosis(error);
  }
  return results;
}

export const cleanup = {
  description: 'Permanently delete selected offline MeshCentral records and history, not the agent. Only after the user reviews mesh_list_devices(view: oldest_offline) and specifies which rows to remove. Never select by name, age or position alone.',
  inputSchema: z.strictObject({
    reviewIds: z.array(z.string().regex(/^[0-9a-f]{32}$/)).min(1).max(10).refine(ids => new Set(ids).size === ids.length),
  }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  async preview({ reviewIds }, signal, access) {
    try { return await withCleanup(access, signal, session => select(session, reviewIds)); }
    catch (error) { throw new Error(`No deletion staged. mcp-cleanup (cleanup.json) — ${diagnosis(error)}`); }
  },
  async run({ reviewIds }, { signal }, access) {
    try {
      const results = await withCleanup(access, signal, session => deleteReviewed(session, reviewIds));
      const isError = results.some(row => row.status !== 'deleted');
      const warning = isError ? 'Stopped. Check current inventory before any new request; do not retry automatically.' : undefined;
      return { isError, content: [{ type: 'text', text: JSON.stringify({ results, warning }) }] };
    } catch (error) {
      return failure('mcp-cleanup (cleanup.json)', error);
    }
  },
};
