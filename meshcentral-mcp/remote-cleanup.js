import { registerControl } from './src/control.js';
import { configuredSite, scopeId } from './src/profile.js';

// Keep the existing reader's scope hash unchanged, and never load an operator key here.
export function cleanupSite(dir) {
  const reader = configuredSite(dir);
  const cleanup = configuredSite(new URL('cleanup/', reader.dir));
  if (reader.operatorGroups || reader.targets.length || reader.cleanupGroups.length || cleanup.targets.length ||
      scopeId(cleanup) !== scopeId({ ...reader, cleanupGroups: reader.groups })) {
    throw new Error('Cleanup scope differs from approved inventory. Check both pinned profiles.');
  }
  return { ...cleanup, dir: reader.dir };
}

export default function remoteCleanup(pi) {
  registerControl(pi, cleanupSite(), true);
}
