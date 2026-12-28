import { lstatSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import remoteOperator from '../meshcentral-mcp/remote-operator.js';
import { piProfile } from '../meshcentral-mcp/src/profile.js';

export default function meshcentral(pi) {
  const dir = piProfile();
  if (!lstatSync(dir, { throwIfNoEntry: false })) {
    pi.on('session_start', (_, ctx) => {
      if (ctx.hasUI) ctx.ui.notify('MeshCentral inactive: enroll this workstation, then restart Pi.', 'info');
    });
    return;
  }
  remoteOperator(pi, dir);
  const launcher = fileURLToPath(new URL('../meshcentral-mcp/start.sh', import.meta.url));
  pi.registerMcpServer('meshcentral', { command: '/bin/sh', args: [launcher, '--pi'], exposure: 'direct' });
}
