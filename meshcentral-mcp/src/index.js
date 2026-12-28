#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { configuredSite, lab, loadKey, piProfile } from './profile.js';
import { inventory } from './inventory.js';
import { remoteCall } from './remote-client.js';

const flag = process.argv[2];
if (process.argv.length > 3 || (flag !== undefined && !['--win11', '--configured', '--remote', '--pi'].includes(flag))) throw new Error('Invalid MeshCentral profile');
const viaBackend = flag === '--remote' || flag === '--pi';
const site = flag === '--configured' || viaBackend ? configuredSite(flag === '--pi' ? piProfile() : undefined) : lab;
const remote = viaBackend ? remoteCall(site, 'reader') : null;
const access = remote ? null : { site, reader: loadKey(site, 'mcp-token.json') };
const server = new McpServer({ name: site.groups ? 'meshcentral-configured' : 'meshcentral-local', version: '1.0.0' });
const scope = site.groups ? 'Configured MeshCentral' : 'Local MeshCentral';
for (const [name, { run, description, ...config }] of inventory) {
  server.registerTool(name, { ...config, description: `${scope}: ${description}` }, (args, extra) =>
    remote ? remote(name, args, extra.signal) : run(args, extra, access));
}
await server.connect(new StdioServerTransport());
