import { z } from 'zod';
import { nodeId } from './devices.js';

const times = z.record(nodeId, z.int().positive().max(8640000000000000));

function osFamily(value) {
  if (typeof value !== 'string' || !value.trim()) return 'unknown';
  if (/\bwindows\b/i.test(value)) return 'windows';
  if (/\b(mac ?os(?: x)?|darwin|os x)\b/i.test(value)) return 'macOS';
  if (/\b(linux|ubuntu|debian|centos|fedora|rhel|rocky|suse|opensuse|alpine|raspbian)\b/i.test(value)) return 'linux';
  return 'other';
}

function counts() {
  return { total: 0, agentConnected: 0, otherConnected: 0, offline: 0, offlineStale30Days: 0, offlineUnknownHistory: 0 };
}

export function fleetStats(rows, nodes, groupIds, history) {
  const last = times.parse(history.lastconnects);
  const cutoff = Date.now() - 30 * 86400000;
  const totals = counts();
  const groups = Object.fromEntries(groupIds.map(id => [id, counts()]));
  const os = { windows: 0, macOS: 0, linux: 0, other: 0, unknown: 0 };
  // devices() strips osdesc from normal listings; never return raw OS strings.
  for (const list of Object.values(nodes)) {
    for (const node of list) os[osFamily(node.osdesc)]++;
  }
  for (const { _id, meshid, conn } of rows) {
    for (const stats of [totals, groups[meshid]]) {
      stats.total++;
      if (conn & 1) stats.agentConnected++;
      else if (conn) stats.otherConnected++;
      else {
        stats.offline++;
        if (!last[_id]) stats.offlineUnknownHistory++;
        else if (last[_id] <= cutoff) stats.offlineStale30Days++;
      }
    }
  }
  // MeshCentral 1.3.3 silently ignores serverstats without siteadmin & 21.
  const server = { available: false, reason: 'Requires site administrator rights', cpu: null, memory: null, uptime: null };
  return { totals, groups, os, server };
}
