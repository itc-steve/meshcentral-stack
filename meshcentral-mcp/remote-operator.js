import { cleanupSite } from './remote-cleanup.js';
import { registerControl } from './src/control.js';
import { configuredSite } from './src/profile.js';

// Only an explicit operator policy can grant access; reader pins alone never do.
export function operatorSite(cleanup) {
  const operator = configuredSite(new URL('operator/', cleanup.dir));
  if (operator.operatorGroups) {
    if (operator.origin !== cleanup.origin || JSON.stringify(operator.operatorGroups) !== JSON.stringify(cleanup.groups)) {
      throw new Error('Operator scope differs from approved inventory groups.');
    }
  } else if (operator.origin !== cleanup.origin || operator.cleanupGroups.length || !operator.targets.length ||
      operator.groups.some(id => !cleanup.groups.includes(id) || !operator.targets.some(t => t.meshid === id))) {
    throw new Error('Operator scope must contain only pinned devices and their approved inventory groups.');
  }
  return { ...operator, dir: cleanup.dir };
}

export default function remoteOperator(pi, dir) {
  const cleanup = cleanupSite(dir);
  const operator = operatorSite(cleanup);
  // One approval queue sees both sets of pins. Each HTTP client signs in with its own policy.
  registerControl(pi, { ...cleanup, targets: operator.targets, operatorGroups: operator.operatorGroups }, true, { operator, cleanup });
}
