import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { devices, nameMismatches, oldestOffline } from '../src/devices.js';
import discovery from '../meshcentral-discovery.js';

const names = ['mesh_list_devices', 'mesh_list_groups', 'mesh_server_info'];

const launcher = import.meta.dirname + '/../start.sh';
const win11 = process.env.MESH_LAB_TEST === 'win11';

test('Pi discovery reports only active MeshCentral tools and preserves unrelated results', () => {
  const active = names.map(name => 'mcp__meshcentral__' + name);
  let search;
  discovery({ on(event, hook) { assert.equal(event, 'tool_result'); search = hook; }, getActiveTools: () => active });
  const event = { toolName: 'tool_search', input: { query: 'MeshCentral' }, content: [{ type: 'text', text: 'No matching tools found.' }] };
  const answer = search(event).content[0].text;
  for (const name of active) assert.ok(answer.includes(name));
  assert.doesNotMatch(answer, /No matching|delete_devices|mesh_run_command|mesh_device_status/);
  for (const change of [{ input: { query: 'other' } }, { isError: true }, { toolName: 'bash' }, { parentToolCallId: 'nested' }]) {
    assert.equal(search({ ...event, ...change }), undefined);
  }
  active.push('mesh_delete_devices', 'mesh_device_status', 'mesh_run_command', 'mesh_screenshot');
  assert.match(search(event).content[0].text, /mesh_run_command, mesh_screenshot.*interactive approval.*mesh_delete_devices.*only if given a ticket/);
  active.push('ask_user');
  const original = { type: 'text', text: 'Loaded another tool.' };
  const result = search({ ...event, input: { query: 'mcp__meshcentral__' }, content: [original], structuredContent: { ok: true } });
  assert.match(result.content[0].text, /top-level mesh_delete_devices.*ask_user/);
  assert.match(result.content[0].text, /mesh_device_status, mesh_run_command, mesh_screenshot.*authorized nodeid/);
  assert.doesNotMatch(result.content[0].text, /mesh_get_clipboard|__mesh_run_command/);
  assert.match(search({ ...event, input: { query: 'mesh_device_status' } }).content[0].text, /top-level operator/);
  assert.equal(result.content[1], original);
  assert.deepEqual(result.structuredContent, { ok: true });
  active.length = 0;
  assert.equal(search(event), undefined);
});

test('launcher refuses endpoint overrides', () => {
  for (const args of [['--url', 'https://invalid.invalid'], ['--win11', '../.local']]) {
    assert.equal(spawnSync('/bin/sh', [launcher, ...args], { timeout: 3000 }).status, 2);
  }
});

test('stdio exposes only the three local inventory operations', async t => {
  const client = new Client({ name: 'local-check', version: '1' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: '/bin/sh', args: win11 ? [launcher, '--win11'] : [launcher],
    env: { PATH: '/nonexistent', NODE_OPTIONS: '--invalid-option', MESH_SERVER_URL: 'https://invalid.invalid/', MESH_INSECURE_TLS: 'true' },
  }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), names);
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint));
  const { inputSchema: schema, description } = tools.find(t => t.name === 'mesh_list_devices');
  assert.match(description, /oldest_offline.*top-level Pi tool mesh_delete_devices \(no MCP prefix\)/);
  assert.doesNotMatch(description, /__mesh_delete_devices/);
  assert.deepEqual(schema.properties.view.enum, ['oldest_offline', 'name_mismatches', 'stats']);
  assert.equal(schema.properties.search.maxLength, 128);
  assert.match(description, /lastReportedUsers/);
  for (const key of ['user', 'userContains', 'offset']) assert.ok(schema.properties[key]);
  assert.equal(schema.additionalProperties, false);
  for (const args of [{ view: 'delete' }, { limit: 0 }, { limit: 101 }, { confirm: true }]) {
    const result = await client.callTool({ name: 'mesh_list_devices', arguments: args });
    assert.ok(result.isError);
    assert.match(result.content[0].text, /invalid/i);
  }
  for (const name of ['mesh_file_upload', 'mesh_run_command', 'mesh_get_clipboard', 'mesh_delete_group', 'mesh_delete_devices']) {
    const result = await client.callTool({ name, arguments: {} });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /not found/i);
  }
  if (!win11 && !['1', 'synthetic'].includes(process.env.MESH_LAB_TEST)) return;
  const errorCode = result => result.content[0]?.text?.match(/— ([A-Z_]+):/)?.[1] ?? 'unknown';
  let groupId;
  for (const name of ['mesh_server_info', 'mesh_list_groups', 'mesh_list_devices']) {
    const result = await client.callTool({ name, arguments: {} });
    assert.ok(!result.isError, `${name} failed: ${errorCode(result)}`);
    const data = JSON.parse(result.content[0].text);
    if (name === 'mesh_server_info') {
      assert.deepEqual(Object.keys(data).sort(), ['name', 'port', 'serverTime']);
      assert.equal(data.port, 9443);
    } else {
      assert.ok(Array.isArray(data));
      if (process.env.MESH_LAB_TEST === 'synthetic') assert.equal(data.length, 0);
      if (win11 && name === 'mesh_list_groups') {
        assert.ok(data.length === 1 && data[0].name === 'Windows 11 Lab', 'Expected only the test group');
        groupId = data[0]._id;
        assert.ok(groupId?.startsWith('mesh//'));
      }
      if (win11 && name === 'mesh_list_devices') {
        assert.ok(data.every(d => d.meshid === groupId && Number.isInteger(d.conn)), 'Missing group or connection state');
      }
      console.log(`${name}: ${data.length} visible`);
    }
  }
  for (const view of ['oldest_offline', 'name_mismatches']) {
    const result = await client.callTool({ name: 'mesh_list_devices', arguments: { view, limit: 1 } });
    assert.ok(!result.isError, `${view} failed: ${errorCode(result)}`);
    const rows = JSON.parse(result.content[0].text);
    assert.ok(rows.length <= 1 && rows.every(row => view === 'oldest_offline' ? row.conn === 0 && row.reviewId : row.reason));
  }
});

const group = 'mesh//' + 'g'.repeat(64);
const node = (letter, conn) => ({ _id: 'node//' + letter.repeat(64), name: letter, rname: 'Host', conn, links: {}, ip: 'private' });

test('offline review ranks known dates first, excludes all connections and discloses only selected fields', t => {
  const now = Date.UTC(2026, 11, 1);
  t.mock.timers.enable({ apis: ['Date'], now });
  const rows = devices({ nodes: { [group]: [node('a'), node('b', 0), node('c'), node('d', 1), node('e', 2), node('f', 3)] } });
  const [a, b, c] = rows;
  const lastconnects = { [a._id]: now - 86400000, [c._id]: now - 864000000 };
  const review = oldestOffline(rows, { lastconnects });
  assert.deepEqual(review.map(d => [d.name, d.daysSinceLastConnect]), [['c', 10], ['a', 1], ['b', null]]);
  assert.equal(review[0].lastConnect, '2026-11-21T00:00:00.000Z');
  assert.equal(review[2].lastConnect, null);
  assert.deepEqual(b, { _id: node('b')._id, name: 'b', computerName: 'Host', meshid: group, conn: 0 });
  t.mock.timers.tick(86400000);
  assert.equal(oldestOffline(rows, { lastconnects })[0].reviewId, review[0].reviewId);
  const reordered = Object.fromEntries(Object.entries(c).reverse());
  assert.equal(oldestOffline([reordered], { lastconnects })[0].reviewId, review[0].reviewId);
  assert.throws(() => oldestOffline(rows, {}));
  assert.throws(() => devices({ nodes: {}, limit: 5 }));
  assert.throws(() => devices({ nodes: { [group]: [node('a', null)] } }));
  assert.throws(() => devices({ nodes: { [group]: [node('a'), node('a')] } }));
});

test('label suggestions prefer specific names on either side, flag ties and skip missing or equivalent names', () => {
  const pairs = [[' HQ ', 'hq'], ['Office', null], ['Office', ' '], ['Lobby', 'DESKTOP-X123456'],
    ['LAPTOP-ABCDE12', 'Sales-04'], ['HQ - FIN-01', 'FIN-01'], ['Shop', 'Garage'], ['PC', 'Laptop']];
  const rows = nameMismatches(pairs.map(([name, computerName]) => ({ name, computerName })));
  assert.deepEqual(rows.map(row => row.preferredLabel), ['Lobby', 'Sales-04', 'HQ - FIN-01', null, null]);
  assert.ok(rows.every(row => row.reason && row.name && row.computerName));
});
