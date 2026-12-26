import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCleanup, deleteReviewed } from '../src/cleanup.js';
import { devices, oldestOffline } from '../src/devices.js';

const meshid = 'mesh//' + 'g'.repeat(64);
const other = 'mesh//' + 'z'.repeat(64);

test('cleanup requires a dedicated restricted user and exactly the pinned group removal right', () => {
  const user = { _id: 'user//mcp-cleanup', siteadmin: 192, links: { [meshid]: { rights: 32768 } } };
  checkCleanup(user, [meshid]);
  assert.throws(() => checkCleanup(user, [other]));
  assert.throws(() => checkCleanup(user, [meshid, other]));
  checkCleanup({ ...user, links: { ...user.links, [other]: { rights: 32768 } } }, [meshid, other]);
  for (const change of [{ _id: 'user//mcp-operator' }, { siteadmin: 0xffffffff },
    { links: { [meshid]: { rights: 0 } } }, { links: { [meshid]: { rights: 32776 } } },
    { links: { ...user.links, [other]: { rights: 0 } } }]) assert.throws(() => checkCleanup({ ...user, ...change }, [meshid]));
});

function fixture(mode) {
  const list = ['a', 'b', 'c'].map(ch => ({ _id: 'node//' + ch.repeat(64), name: 'same', rname: ch }));
  const multiple = mode === 'multiple' || mode === 'lost one';
  const nodes = { [meshid]: list };
  if (multiple) nodes[other] = [list.pop()];
  const lastconnects = { [list[1]._id]: Date.UTC(2025, 0, 1) };
  const reviewIds = oldestOffline(devices({ nodes }), { lastconnects }).map(row => row.reviewId);
  const writes = [];
  let reply;
  const session = {
    groups: Object.keys(nodes),
    send(command) {
      const { action, tag, responseid } = command;
      if (action === 'lastconnects') reply = { action, tag, lastconnects: { ...lastconnects } };
      else if (action === 'meshes') reply = { action, tag, meshes: Object.keys(nodes)
        .filter(id => id !== meshid || !['lost group', 'lost one'].includes(mode)).map(_id => ({ _id })) };
      else if (action === 'nodes') {
        if (mode === 'brief reconnect') lastconnects[list[1]._id]++;
        reply = { action, tag, nodes: Object.fromEntries(Object.entries(nodes).filter(([, group]) => group.length)) };
        if (writes.length && mode === 'wrong group') reply.nodes = { [other]: [] };
      } else {
        writes.push(command);
        if (mode === 'disconnect') throw new Error('Disconnected');
        reply = { action, responseid, result: mode === 'denied' ? 'Denied' : 'ok' };
        if (mode === 'wrong reply') reply.responseid = 'other';
        if (multiple || ['ok', 'reconnect', 'lost group'].includes(mode)) list.splice(list.findIndex(d => d._id === command.nodeids[0]), 1);
        if (mode === 'reconnect') list.at(-1).conn = 1;
      }
    },
    async receive(match) {
      if (!match(reply)) throw new Error('No correlated reply');
      return reply;
    },
  };
  return { session, list, lastconnects, reviewIds, writes };
}

test('only selected IDs are removed, one correlated and verified request at a time', async () => {
  const { session, list, reviewIds, writes } = fixture('ok');
  const [a, b, c] = list;
  const ids = [reviewIds[2], reviewIds[0]];
  assert.deepEqual(await deleteReviewed(session, ids), ids.map(reviewId => ({ reviewId, status: 'deleted' })));
  assert.deepEqual(list, [a]);
  assert.deepEqual(writes.map(({ responseid, ...command }) => command), [c, b].map(d => ({ action: 'removedevices', nodeids: [d._id] })));
  assert.ok(writes[0].responseid && writes[0].responseid !== writes[1].responseid);
});

test('any missing, moved, renamed, reconnected or more recently seen selection blocks the batch', async () => {
  for (const mode of ['missing', 'group', 'name', 'computer', 'online', 'last']) {
    const { session, list, lastconnects, reviewIds, writes } = fixture('ok');
    if (mode === 'missing') list.pop();
    if (mode === 'group') session.groups = [other];
    if (mode === 'name') list[2].name = 'renamed';
    if (mode === 'computer') list[2].rname = 'new';
    if (mode === 'online') list[2].conn = 1;
    if (mode === 'last') lastconnects[list[2]._id] = Date.now();
    const results = await deleteReviewed(session, reviewIds);
    assert.ok(results.every(row => row.status === 'not sent'), mode);
    assert.deepEqual(writes, [], mode);
  }
});

test('a second group cannot hide loss of visibility, and review IDs cannot cross servers', async () => {
  for (const mode of ['multiple', 'lost one']) {
    const { session, reviewIds } = fixture(mode);
    const results = await deleteReviewed(session, reviewIds.slice(0, 2));
    assert.equal(results[1].status, mode === 'multiple' ? 'deleted' : 'unverified');
  }
  const { session, reviewIds, writes } = fixture('ok');
  session.origin = 'https://different.invalid';
  assert.equal((await deleteReviewed(session, reviewIds))[0].status, 'not sent');
  assert.deepEqual(writes, []);
});

test('a brief reconnect during the nodes read invalidates an otherwise offline selection', async () => {
  const { session, reviewIds, writes } = fixture('brief reconnect');
  const [row] = await deleteReviewed(session, [reviewIds[0]]);
  assert.equal(row.status, 'not sent');
  assert.deepEqual(writes, []);
});

test('deleting the last node requires the pinned group to remain visible', async () => {
  for (const mode of ['ok', 'lost group']) {
    const { session, reviewIds, list } = fixture(mode);
    list.splice(2, 1);
    list.shift();
    const [row] = await deleteReviewed(session, [reviewIds[0]]);
    assert.equal(row.status, mode === 'ok' ? 'deleted' : 'unverified');
  }
});

test('stop after a denial, ambiguous write, failed verification or mid-batch reconnect; no retries', async () => {
  for (const mode of ['denied', 'disconnect', 'wrong reply', 'still visible', 'reconnect', 'wrong group']) {
    const { session, reviewIds, writes } = fixture(mode);
    const results = await deleteReviewed(session, [reviewIds[0], reviewIds[2]]);
    assert.equal(writes.length, 1, mode);
    assert.equal(results[0].status, mode === 'reconnect' ? 'deleted' : mode === 'denied' ? 'denied' : 'unverified', mode);
    assert.equal(results[1].status, 'not sent');
    const code = { denied: 'DENIED', disconnect: 'DISCONNECTED', reconnect: 'STALE_REVIEW', 'wrong group': 'SCOPE' }[mode];
    assert.ok(results[mode === 'reconnect' ? 1 : 0].reason.startsWith((code ?? 'UNVERIFIED') + ':'), mode);
  }
});
