import assert from 'node:assert/strict';
import test from 'node:test';
import { inventory, listDevices } from '../src/inventory.js';

const [a, b, empty] = ['a', 'b', 'c'].map(c => 'mesh//' + c.repeat(64));
const site = { groups: [a, b, empty] };
const node = (i, conn, osdesc) => ({ _id: 'node//' + String(i).padStart(64, 'A'), name: 'private-' + i, conn, osdesc });
const schema = inventory.get('mesh_list_devices').inputSchema;

test('stats covers every pinned group and device, including empty groups, without disclosing node data', async t => {
  const now = 1800000000000;
  t.mock.timers.enable({ apis: ['Date'], now });
  const cutoff = now - 30 * 86400000;
  const nodes = {
    [a]: [node(0, 3, 'Microsoft Windows 11'), node(1, 2, 'macOS 15'), node(2, 0, 'Ubuntu 24')],
    [b]: [node(3, 0, 'private-os'), ...Array.from({ length: 100 }, (_, i) => node(i + 4, 0))],
  };
  nodes[a][0].users = ['private-account'];
  const actions = [];
  const result = await listDevices({ nodes }, site, schema.parse({ view: 'stats' }), async action => {
    actions.push(action);
    return { lastconnects: { [node(2)._id]: cutoff, [node(3)._id]: cutoff + 1 }, serverinfo: { secret: 'private' } };
  });
  assert.deepEqual(actions, ['lastconnects']);
  assert.deepEqual(result.totals, { total: 104, agentConnected: 1, otherConnected: 1, offline: 102, offlineStale30Days: 1, offlineUnknownHistory: 100 });
  assert.equal(result.groups[a].offlineStale30Days, 1);
  assert.equal(result.groups[b].offlineUnknownHistory, 100);
  assert.equal(result.groups[empty].total, 0);
  assert.deepEqual(result.os, { windows: 1, macOS: 1, linux: 1, other: 1, unknown: 100 });
  assert.equal(result.server.available, false);
  for (const key of ['cpu', 'memory', 'uptime']) assert.equal(result.server[key], null);
  assert.doesNotMatch(JSON.stringify(result), /private|node\/\/|reviewId|Windows 11/);
});

test('search filters before limiting and keeps IDs case sensitive and exact', async () => {
  const target = { ...node(101, 1, 'private-os'), name: 'Back Room', rname: 'PC-42' };
  const nodes = { [a]: [...Array.from({ length: 101 }, (_, i) => node(i, 0)), target] };
  const list = args => listDevices({ nodes }, site, schema.parse(args));
  assert.equal((await list({})).length, 100);
  for (const search of [' bACK ', 'pc-4', target._id]) {
    const rows = await list({ search, limit: 1 });
    assert.deepEqual(rows.map(row => row._id), [target._id]);
    assert.ok(!('osdesc' in rows[0]));
  }
  for (const search of [target._id.toLowerCase(), target._id.slice(0, -1)]) assert.deepEqual(await list({ search }), []);
  for (const args of [{ search: ' ' }, { search: 'x'.repeat(129) }, { view: 'stats', limit: 1 },
    ...['stats', 'oldest_offline', 'name_mismatches'].map(view => ({ view, search: 'x' }))]) {
    assert.equal(schema.safeParse(args).success, false);
  }
});

test('account lookups use the UI user column, not device labels, domains, locked users or remote sessions', async () => {
  const nodes = { [a]: [
    { ...node(0, 0), users: ['DESK\\Administrator', 'OFFICE\\Alex.S'], upnusers: ['admin@example.test', 'alex.smith@example.test'] },
    { ...node(1, 1), users: ['ALEX\\Administrator2'], upnusers: ['alex@example.test', 'administrator2@example.test'] },
    { ...node(2, 1), name: 'Administrator', users: [], upnusers: ['alex@example.test'], lusers: ['Alex'], sessionNames: { id: 'Alex' } },
    { ...node(3, 0), users: [{ name: 'Alex' }] }, node(4, 0),
  ] };
  const list = args => listDevices({ nodes }, site, schema.parse(args));
  const [row] = await list({ search: node(0)._id });
  assert.deepEqual(row.lastReportedUsers, [
    { account: 'DESK\\Administrator', upn: 'admin@example.test' }, { account: 'OFFICE\\Alex.S', upn: 'alex.smith@example.test' },
  ]);
  for (const args of [{ userContains: ' AlEx ' }, { user: 'ADMINISTRATOR' }, { user: 'office\\alex.s' }, { user: 'ALEX.SMITH@example.test' }]) {
    assert.deepEqual(await list(args), { total: 1, devices: [row], nextOffset: null });
  }
  assert.equal((await list({ user: 'Alex' })).total, 0);
  assert.equal((await list({ user: 'administrator2' })).devices[0].lastReportedUsers[0].upn, null);
  assert.equal((await list({ user: 'other\\Administrator' })).total, 0);
  assert.deepEqual((await list({ search: 'Administrator' }))[0].lastReportedUsers, []);
  for (const i of [3, 4]) assert.equal((await list({ search: node(i)._id }))[0].lastReportedUsers, null);
  assert.doesNotMatch(JSON.stringify(await list({})), /lastReportedUsers|Alex|example\.test/);
  for (const args of [{ user: ' ' }, { userContains: ' ' }, { user: 'x', userContains: 'x' }, { search: 'x', user: 'x' },
    { view: 'stats', user: 'x' }, { view: 'oldest_offline', userContains: 'x' }, { offset: 1 }, { user: 'x', offset: -1 }]) {
    assert.equal(schema.safeParse(args).success, false);
  }
});

test('account matches page across the full approved inventory and reject partial or foreign results', async () => {
  const nodes = { [a]: Array.from({ length: 101 }, (_, i) => ({ ...node(i, 0), users: ['PC\\Administrator'] })),
    [b]: [{ ...node(101, 1), users: ['administrator', 'OTHER\\Administrator'] }] };
  const list = (response, offset) => listDevices(response, site, schema.parse({ user: 'Administrator', offset }));
  const first = await list({ nodes });
  assert.equal(first.total, 102);
  assert.equal(first.nextOffset, 100);
  nodes[a].reverse();
  const next = await list({ nodes }, first.nextOffset);
  assert.equal(next.nextOffset, null);
  assert.equal(next.devices.length, 2);
  assert.equal(new Set([...first.devices, ...next.devices].map(row => row._id)).size, 102);
  await assert.rejects(list({ nodes, totalcount: 103 }), /Partial inventory/);
  await assert.rejects(list({ nodes: { ['mesh//' + 'x'.repeat(64)]: nodes[b] } }), /Unexpected group/);
});

test('stats fails closed on incomplete, denied, malformed or out-of-scope inventory/history', async () => {
  const one = node(1, 0);
  const nodes = { [a]: [one] };
  const stats = (response, history) => listDevices(response, site, { view: 'stats' }, async () => history);
  for (const response of [{ result: 'denied' }, { nodes, limit: 100 }, { nodes, totalcount: 2 },
    { nodes: { [a]: [one, one] } }, { nodes: { ['mesh//' + 'x'.repeat(64)]: [one] } }]) {
    await assert.rejects(stats(response, { lastconnects: {} }));
  }
  for (const history of [{ result: 'denied' }, { lastconnects: { [one._id]: -1 } }]) await assert.rejects(stats({ nodes }, history));
});
