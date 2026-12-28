import { fileURLToPath } from 'node:url';
import remoteOperator from '../meshcentral-mcp/remote-operator.js';
import { piProfile } from '../meshcentral-mcp/src/profile.js';

export default function meshcentral(pi) {
  remoteOperator(pi, piProfile());
  const launcher = fileURLToPath(new URL('../meshcentral-mcp/start.sh', import.meta.url));
  pi.registerMcpServer('meshcentral', { command: '/bin/sh', args: [launcher, '--pi'], exposure: 'direct' });
}
