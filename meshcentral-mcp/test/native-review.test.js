import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { cleanup } from '../src/cleanup.js';
import { registerControl } from '../src/control.js';

const target = { nodeid: 'node//' + 'A'.repeat(64), meshid: 'mesh//' + 'B'.repeat(64), label: 'Fixture\nDesk' };
const provider = { name: 'ask_user', sourceInfo: { path: homedir() + '/.pi/agent/git/github.com/itc-steve/pi-herdr-jev/index.ts',
  source: 'git:github.com/itc-steve/pi-herdr-jev@v0.0.6', scope: 'user', origin: 'package' } };

async function fixture(t) {
  const hooks = {}, tools = {}, sent = [], asks = [];
  const pi = { on: (name, fn) => (hooks[name] ??= []).push(fn), registerTool: tool => { tools[tool.name] = tool; },
    getAllTools: () => asks, getActiveTools: () => asks.map(a => a.name) };
  const message = { role: 'assistant', content: [] };
  const ctx = { mode: 'tui', hasUI: true, model: { provider: 'sglang', id: 'local' }, ui: {},
    sessionManager: { getSessionId: () => 'test', getLeafEntry: () => ({ message }) } };
  t.mock.method(Client.prototype, 'callTool', async request => {
    if (request.name === 'mesh_device_status') {
      ctx.onStatus?.();
      return { content: [{ type: 'text', text: JSON.stringify({ name: target.label, online: true, windowsService: true }) }] };
    }
    sent.push(request);
    return { content: [{ type: 'text', text: 'mock result' }] };
  });
  const groups = [target.meshid];
  registerControl(pi, { origin: 'https://fixture.invalid', dir: new URL('./missing/', import.meta.url), groups, operatorGroups: groups, targets: [], cleanupGroups: groups });
  t.after(async () => { for (const fn of hooks.session_shutdown) await fn(); });
  await hooks.session_start[0]({}, ctx);
  const abort = new AbortController();
  async function call(name, args, sibling = false) {
    message.content = [{ type: 'toolCall', id: 'one', name, arguments: structuredClone(args) }];
    if (sibling) message.content.push({ type: 'toolCall', id: 'two', name: 'other' });
    hooks.tool_call[0]({ toolName: name, toolCallId: 'one', input: args }, ctx);
    return tools[name].execute('one', args, abort.signal, undefined, ctx);
  }
  return { ctx, hooks, asks, pi, message, sent, call, abort };
}

function review(factory, options, action) {
  assert.equal(options.blocked.kind, 'permission');
  assert.doesNotMatch(options.blocked.message, /Fixture|secret/);
  let result;
  const view = factory({ terminal: { rows: 14 }, requestRender() {} }, { fg: (_, text) => text },
    { matches: (key, binding) => binding === 'tui.select.' + key }, answer => { result ??= answer; });
  const pages = [];
  for (let n = 0; n < 100; n++) {
    const rows = view.render(38);
    assert.ok(rows.length <= 14 && rows.every(line => line.length <= 38));
    pages.push(...rows.slice(1, -2));
    if (rows.at(-1).includes('select Approve')) break;
    view.handleInput('a');
    assert.equal(view.render(38).at(-1), 'Enter: deny');
    view.handleInput('down');
    view.handleInput('down'); // A burst must not skip a page before the next render.
  }
  action(view, pages.join(''));
  view.dispose();
  return result;
}

test('no package: narrow native review shows the full bound command; only explicit approval dispatches once', async t => {
  const { ctx, sent, call } = await fixture(t);
  const command = 'x'.repeat(2040) + '\r\n\tFINAL';
  for (const choice of ['cancel', 'confirm', 'burst', 'approve']) {
    const args = { ...target, shell: 'cmd', command };
    ctx.ui.custom = (factory, options) => review(factory, options, (view, body) => {
      for (const field of ['CMD: UNCHECKED', 'SYSTEM', 'fixture.invalid', target.meshid, target.nodeid, JSON.stringify(target.label), JSON.stringify(command), 'sglang/local']) assert.ok(body.includes(field));
      args.command = 'changed';
      if (choice === 'approve' || choice === 'burst') view.handleInput('a');
      if (choice === 'approve') assert.match(view.render(38).at(-1), /APPROVE ONCE/);
      view.handleInput(choice === 'cancel' ? 'cancel' : 'confirm');
    });
    const result = await call('mesh_run_command', args);
    assert.equal(Boolean(result.isError), choice !== 'approve');
  }
  assert.deepEqual(sent, [{ name: 'mesh_run_command', arguments: { ...target, shell: 'cmd', command } }]);
});

test('native PowerShell review shows risk and binds the checked command; rejection never opens review', async t => {
  const { ctx, sent, call } = await fixture(t);
  const args = { ...target, shell: 'powershell', command: 'Get-Service -Name EventLog' };
  ctx.ui.custom = () => assert.fail('unexpected approval');
  await assert.rejects(call('mesh_run_command', { ...args, command: 'Get-Servcie' }), /Nothing staged.*Get-Service/);
  assert.deepEqual(sent, []);
  const command = args.command;
  ctx.ui.custom = (factory, options) => review(factory, options, (view, body) => {
    assert.match(body, /PowerShell preflight: LOW risk/);
    assert.ok(body.includes('Exact command (JSON): ' + JSON.stringify(command)));
    args.command = 'changed';
    view.handleInput('a');
    assert.match(view.render(38).at(-1), /APPROVE ONCE/);
    view.handleInput('confirm');
  });
  await call('mesh_run_command', args);
  assert.deepEqual(sent, [{ name: 'mesh_run_command', arguments: { ...target, shell: 'powershell', command } }]);
});

test('native deletion review includes every offline row, not just the first page', async t => {
  const { ctx, sent, call, hooks } = await fixture(t);
  const reviewIds = Array.from({ length: 10 }, (_, i) => String(i).repeat(32));
  t.mock.method(cleanup, 'preview', async () => reviewIds.map((reviewId, i) => ({ reviewId, _id: `node-${i}`, meshid: target.meshid, name: `Desk-${i}`, computerName: null })));
  ctx.ui.custom = (factory, options) => review(factory, options, (view, body) => {
    for (let i = 0; i < 10; i++) assert.ok(body.includes(`Desk-${i}`));
    assert.match(body, /Permanently removes/);
    view.handleInput('confirm');
  });
  assert.ok((await call('mesh_delete_devices', { reviewIds })).isError);
  ctx.ui.custom = () => assert.fail('review after cancellation');
  cleanup.preview.mock.mockImplementation(async () => { hooks.input[0](); return reviewIds.map(reviewId => ({ reviewId })); });
  assert.ok((await call('mesh_delete_devices', { reviewIds })).isError);
  assert.deepEqual(sent, []);
});

test('no fallback for untrusted, inactive, duplicate or changed providers; no stale or nested native approval', async t => {
  const { pi, ctx, asks, message, hooks, sent, call, abort } = await fixture(t);
  const name = 'mesh_screenshot';
  assert.ok(hooks.tool_call[0]({ toolName: name, parentToolCallId: 'parent' }, ctx).block);
  ctx.ui.custom = () => assert.fail('unexpected dialog');
  for (const sources of [[{ name: 'ask_user' }], [provider, provider], [provider]]) {
    asks.splice(0, asks.length, ...sources);
    if (sources[0] === provider && sources.length === 1) pi.getActiveTools = () => [];
    assert.ok((await call(name, target)).isError);
  }
  pi.getActiveTools = () => ['ask_user'];
  assert.ok((await call(name, target, true)).isError);
  asks.length = 0;
  assert.ok((await call(name, target, true)).isError);
  ctx.onStatus = () => hooks.input[0]();
  assert.ok((await call(name, target)).isError);
  ctx.onStatus = () => { ctx.model.provider = 'other'; };
  assert.ok((await call(name, target)).isError);
  ctx.onStatus = undefined;
  for (const change of [() => asks.push(provider), () => { message.content[0].id = 'other'; }, () => hooks.session_tree[0](),
    () => { ctx.model.id = 'changed'; }, () => { ctx.sessionManager.getSessionId = () => 'other'; }, () => abort.abort()]) {
    asks.length = 0;
    ctx.ui.custom = () => { change(); return true; };
    assert.ok((await call(name, target)).isError);
  }
  assert.deepEqual(sent, []);
});
