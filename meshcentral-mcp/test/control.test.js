import assert from 'node:assert/strict';
import test from 'node:test';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import win11, { commandRequest, registerControl } from '../src/control.js';
import { checkOperator, operatorNode, timeline } from '../src/lab-session.js';
import { basenameOK, guestPathOK, summary } from '../src/transfer.js';
import { frame } from '../src/screenshot.js';
import { approvals } from '../src/approval.js';
import { piProfile } from '../src/profile.js';
import { cleanup } from '../src/cleanup.js';
import { toolTimeouts } from '../src/remote-client.js';

test('reject broad rights, wrong identities and extra links', () => {
  const user = { _id: 'user//mcp-operator', siteadmin: 192, links: { one: { rights: 131080 } } };
  checkOperator(user, ['one']);
  assert.throws(() => checkOperator(user, ['two']));
  assert.throws(() => checkOperator(user, ['one', 'two']));
  checkOperator({ ...user, links: { ...user.links, two: { rights: 131080 } } }, ['one', 'two']);
  for (const change of [{ _id: 'user//local-admin' }, { siteadmin: 0xffffffff },
    { links: { one: { rights: 0xffffffff } } }, { links: { ...user.links, two: { rights: 0 } } }]) {
    assert.throws(() => checkOperator({ ...user, ...change }, ['one']));
  }
});

test('only commands get a longer operator session and room to return the result', () => {
  const { control, http, sdk } = toolTimeouts('mesh_run_command');
  assert.equal(control, 120000);
  assert.ok(control < http && http < sdk);
  for (const name of ['mesh_device_status', 'mesh_screenshot', 'mesh_list_devices', 'mesh_delete_devices']) {
    assert.deepEqual(toolTimeouts(name), { control: 20000, http: 35000 });
  }
});

test('both shells request the agent account and a correlated reply for one node', () => {
  for (const [shell, type] of [['cmd', 1], ['powershell', 2]]) {
    const { responseid, ...request } = commandRequest('lab', { shell, command: 'whoami /user' });
    assert.ok(responseid);
    assert.deepEqual(request, { action: 'runcommands', nodeids: ['lab'], type, runAsUser: 0, cmds: 'whoami /user', reply: true });
  }
});

test('power deltas use seconds and exclude fabricated current-state events', () => {
  assert.deepEqual(timeline([0, 100, 1, 2.5, 8])[1], { at: '1970-01-01T00:01:42.500Z', from: 'On', to: 'Off' });
  assert.deepEqual(timeline([1, Date.now(), 1]), []);
  assert.throws(() => timeline([0, 1]));
});

test('file arguments cannot select a host path, alternate stream or UNC path', () => {
  for (const value of ['../foo', '..', 'CON.txt', 'x:y', 'file.', 'a/b', '/etc/hosts', 'a\\b', '%2f']) assert.ok(!basenameOK(value));
  for (const value of ['C:relative', 'C:\\..\\data', 'C:\\a:b', 'C:\\nul', '\\\\server\\file', 'C:/bad', 'D:\\foo']) assert.ok(!guestPathOK(value));
  assert.ok(guestPathOK('C:\\Users\\Public\\hello (1).txt') && basenameOK('hello (1).txt'));
  assert.equal(summary(Buffer.from('abc')).sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('view-only decoder handles fragmented jumbo tiles and rejects unbounded screens', async () => {
  assert.deepEqual(await frame(() => Buffer.from('0007000804000300', 'hex')), { width: 1024, height: 768 });
  const chunks = ['001b00080000000900030000', '0001000203'];
  assert.deepEqual(await frame(() => Buffer.from(chunks.shift(), 'hex')), { x: 1, y: 2, tile: 'Aw==' });
  await assert.rejects(frame(() => Buffer.from('00070008ffffffff', 'hex')));
  await assert.rejects(frame(() => Buffer.from('001b0008ffffffff', 'hex')));
});

function fixture() {
  const hooks = {}, tools = [];
  const pi = {
    on: (name, handler) => (hooks[name] ??= []).push(handler),
    registerTool: tool => tools.push({ ...tool, execute(id, ...args) {
      ctx.sessionManager.getLeafEntry = () => leaf(id, tool.name);
      return tool.execute(id, ...args);
    } }),
    getActiveTools: () => ['ask_user'],
    getAllTools: () => [{ name: 'ask_user', sourceInfo: { path: homedir() + '/.pi/agent/extensions/meshcentral-approval.ts' } }],
  };
  const leaf = (id, name) => ({ message: { role: 'assistant', content: [{ type: 'toolCall', id, name }] } });
  const sessionManager = { getSessionId: () => 'test', getLeafEntry: () => leaf('id', 'mesh_run_command') };
  const ctx = { mode: 'tui', hasUI: true, model: { provider: 'local', id: 'test' }, sessionManager };
  return { pi, ctx, hooks, tools };
}

test('real in-process MCP: only interactive Pi gets the strict operator tools', async t => {
  const { pi, ctx, hooks, tools } = fixture();
  win11(pi);
  t.after(async () => { for (const fn of hooks.session_shutdown) await fn(); });
  for (const mode of ['rpc', 'print', 'json']) await hooks.session_start[0]({}, { ...ctx, mode });
  assert.equal(tools.length, 0);
  await hooks.session_start[0]({}, ctx);
  assert.ok(tools.every(tool => tool.exposure === 'model-only' && tool.executionMode === 'sequential'));
  assert.deepEqual(tools.map(t => t.name).sort(), ['mesh_delete_devices', 'mesh_device_status', 'mesh_file_download', 'mesh_file_list',
    'mesh_file_read', 'mesh_file_upload', 'mesh_get_clipboard', 'mesh_run_command', 'mesh_screenshot', 'mesh_set_clipboard']);
  for (const [name, field] of [['mesh_run_command', 'command'], ['mesh_set_clipboard', 'text']]) {
    const tool = tools.find(t => t.name === name);
    assert.deepEqual(tool.parameters.properties[field], { type: 'string', minLength: 1, maxLength: 2048 });
    for (const value of ['a\x00b', 'a\u202eb']) {
      const args = field === 'command' ? { shell: 'cmd', command: value } : { text: value };
      await assert.rejects(tool.execute('id', args, undefined, undefined, ctx), /invalid/i);
    }
  }
  for (const [name, args] of [['mesh_screenshot', { nodeid: 'other' }], ['mesh_screenshot', { click: true }],
    ['mesh_run_command', { command: 'x', shell: 'cmd', runAsUser: 0 }],
    ['mesh_run_command', { command: 'x\u009by', shell: 'cmd' }],
    ['mesh_run_command', { command: 'x\u2028y', shell: 'powershell' }],
    ['mesh_run_command', { command: 'x', shell: 'bash' }],
    ['mesh_run_command', { command: 'Get-Service', shell: 'powershell', preflight: 'LOW' }],
    ['mesh_run_command', { command: 'x', shell: 'powershell', runAsUser: 2 }], ['mesh_file_upload', { path: 'C:\\x', name: '../x' }]]) {
    await assert.rejects(tools.find(t => t.name === name).execute('id', args, undefined, undefined, ctx), /invalid/i);
  }
  const cmd = tools.find(t => t.name === 'mesh_run_command');
  for (const providers of [[], [{ name: 'ask_user', sourceInfo: { path: '/tmp/untrusted.ts' } }]]) {
    pi.getAllTools = () => providers;
    const denied = await cmd.execute('id', { shell: 'cmd', command: 'ver' }, undefined, undefined, ctx);
    assert.ok(denied.isError);
  }
});

test('Ovis approval requires the pinned user package, not a lookalike ask_user', () => {
  const { pi, ctx, hooks } = fixture();
  const source = { path: homedir() + '/.pi/agent/git/github.com/itc-steve/pi-herdr-jev/index.ts',
    source: 'git:github.com/itc-steve/pi-herdr-jev@v0.0.6', scope: 'user', origin: 'package' };
  const { begin, prepare } = approvals(pi, () => assert.fail('no answer'), { dir: piProfile() });
  const stage = request => prepare(request, ctx, begin(ctx, 'id'));
  const request = { name: 'mesh_run_command', arguments: { shell: 'cmd', command: 'ver' } };
  assert.ok(stage(request).isError, 'the manual provider cannot approve the Git profile');
  for (const change of [{ scope: 'project' }, { source: 'local' }, { origin: 'top-level' }, { path: '/tmp/index.ts' }]) {
    pi.getAllTools = () => [{ name: 'ask_user', sourceInfo: { ...source, ...change } }];
    assert.ok(stage(request).isError);
  }
  pi.getAllTools = () => [{ name: 'ask_user', sourceInfo: source }];
  const input = JSON.parse(stage(request).content[0].text.match(/\{"questions":.*\}/)[0]);
  hooks.tool_call[0]({ toolCallId: 'one', toolName: 'ask_user', input }, ctx);
  assert.equal(input.questions[0][Symbol.for('pi-herdr-jev.commandApproval')], true);
});

test('configured cleanup corrects only the missing reader-prefixed name without dispatch', async t => {
  const { pi, ctx, hooks, tools } = fixture();
  const groups = ['mesh//' + 'g'.repeat(64)];
  registerControl(pi, { origin: 'https://test.invalid', dir: new URL('./missing/', import.meta.url), groups, targets: [], cleanupGroups: groups });
  t.after(async () => { for (const fn of hooks.session_shutdown) await fn(); });
  await hooks.session_start[0]({}, { ...ctx, hasUI: false });
  assert.equal(tools.length, 0);
  await hooks.session_start[0]({}, ctx);
  assert.deepEqual(tools.map(tool => tool.name), ['mesh_delete_devices']);
  const [tool] = tools;
  assert.equal(tool.exposure, 'model-only');
  assert.notEqual(tool.defaultActive, false);
  assert.match(tool.promptGuidelines.join(' '), /mcp__meshcentral__mesh_list_devices.*oldest_offline.*\bmesh_delete_devices\b.*ask_user/);
  const missing = 'mcp__meshcentral__mesh_delete_devices';
  const loadout = { declared: tools };
  assert.match(tool.directCallError(missing, loadout), /read-only.*\bmesh_delete_devices\b.*without an MCP prefix/);
  assert.equal(tool.directCallError(missing, { declared: [{ name: missing }] }), undefined);
  for (const name of [tool.name, 'mcp__other__mesh_delete_devices', 'mesh_run_command']) {
    assert.equal(tool.directCallError(name, loadout), undefined);
  }
});

test('deletion requires exact, one-time approval of fresh server targets, never a model flag', async t => {
  const { pi, ctx, hooks, tools } = fixture();
  const reviewIds = ['1'.repeat(32), '2'.repeat(32)];
  const sent = [];
  t.mock.method(cleanup, 'preview', async () => reviewIds.map((reviewId, i) => ({ reviewId, _id: `node-${i}`,
    name: i ? 'Win11-Lab' : 'Desk\n\u202e', computerName: `PC-${i}`, meshid: 'lab', lastConnect: i ? null : '2025-02-01T00:00:00.000Z' })));
  t.mock.method(Client.prototype, 'callTool', async request => { sent.push(request); return { content: [] }; });
  win11(pi);
  t.after(async () => { for (const fn of hooks.session_shutdown) await fn(); });
  await hooks.session_start[0]({}, ctx);
  const tool = tools.find(t => t.name === 'mesh_delete_devices');
  assert.ok(tool.annotations.destructiveHint && !tool.annotations.readOnlyHint);
  assert.match(tool.description, /ask_user/);
  for (const args of [{ reviewIds, confirm: true }, { reviewIds: [] }, { reviewIds: ['*'] },
    { reviewIds: [...reviewIds, ...reviewIds] }, { nodeids: ['node-0'] }, { reviewIds: reviewIds.slice(1), force: true }]) {
    await assert.rejects(tool.execute('id', args, undefined, undefined, ctx), /invalid/i);
  }
  assert.equal(cleanup.preview.mock.callCount(), 0);
  for (const mode of ['deny', 'tamper', 'approve']) {
    const args = { reviewIds: [...reviewIds] };
    const staged = await tool.execute('id', args, undefined, undefined, ctx);
    args.reviewIds.pop();
    assert.equal(sent.length, 0);
    const input = JSON.parse(staged.content[0].text.match(/\{"questions":.*\}/)[0]);
    const call = { type: 'toolCall', name: 'ask_user', id: mode, arguments: structuredClone(input) };
    ctx.sessionManager.getLeafEntry = () => ({ message: { role: 'assistant', content: [call] } });
    const event = { toolCallId: mode, toolName: 'ask_user', input };
    hooks.tool_call[0](event, ctx);
    const q = { ...input.questions[0], id: 'question-1' };
    assert.match(q.header, /Delete 2 offline/);
    assert.match(q.prompt, /lab.*node-0.*Desk\\n\\u202e.*PC-0.*2025-02-01.*node-1.*PC-1.*unknown/s);
    assert.match(q.options[1].description, /Permanently.*history.*breaks pinned operator access/);
    if (mode === 'tamper') q.prompt = 'Different devices';
    const answer = { kind: 'single', id: q.id, option: mode === 'deny' ? 'Deny' : 'Approve once' };
    event.details = { questions: [q], answers: [answer], cancelled: false };
    await hooks.tool_result[0](event, ctx);
    await hooks.tool_result[0](event, ctx);
  }
  assert.deepEqual(sent, [{ name: 'mesh_delete_devices', arguments: { reviewIds } }]);
});

test('commands and screenshots stage; other non-approval tools dispatch with the caller signal', async t => {
  const { pi, ctx, hooks, tools } = fixture();
  const signal = new AbortController().signal;
  const sent = [];
  t.mock.method(Client.prototype, 'callTool', async (request, _schema, options) => {
    assert.equal(options.signal, signal);
    assert.equal(options.timeout, undefined);
    sent.push(request);
    return { content: [{ type: 'text', text: 'fixture' }] };
  });
  win11(pi);
  t.after(async () => { for (const fn of hooks.session_shutdown) await fn(); });
  await hooks.session_start[0]({}, ctx);
  const cmd = tools.find(t => t.name === 'mesh_run_command');
  const stage = (shell, command) => cmd.execute('id', { shell, command }, signal, undefined, ctx);
  for (const wrapper of ['PowerShell.exe -Command Get-Service', 'p^w"sh" -Command Get-Service']) {
    await assert.rejects(stage('cmd', wrapper), /directly for preflight/);
  }
  await assert.rejects(stage('powershell', 'Get-Servcie'), /Nothing staged.*Get-Service/);
  await assert.rejects(stage('powershell', 'Clear-Disk -Number 2'), /Nothing staged.*disk/i);
  for (const shell of ['cmd', 'powershell']) {
    const result = await stage(shell, 'whoami');
    assert.match(result.content[0].text, /ask_user/);
    assert.match(cmd.description, /ask_user/);
    hooks.agent_settled[0]();
  }
  const screen = tools.find(t => t.name === 'mesh_screenshot');
  assert.match((await screen.execute('id', {}, signal, undefined, ctx)).content[0].text, /ask_user/);
  hooks.agent_settled[0]();
  assert.deepEqual(sent, []);
  pi.getAllTools = () => [];
  for (const tool of tools.filter(t => t !== cmd && t !== screen && t.name !== 'mesh_delete_devices')) {
    const args = {};
    if (tool.name.startsWith('mesh_file_')) args.path = 'C:\\fixture';
    if (/load$/.test(tool.name)) args.name = 'fixture';
    if (tool.name === 'mesh_set_clipboard') args.text = 'fixture';
    assert.doesNotMatch(tool.description, /ask_user/);
    await assert.rejects(tool.execute('id', args, signal, undefined, { ...ctx, hasUI: false }), /interactive/i);
    const result = await tool.execute('id', args, signal, undefined, ctx);
    assert.equal(result.content[0].text, 'fixture');
    assert.deepEqual(sent.at(-1), { name: tool.name, arguments: args });
  }
  assert.equal(sent.length, 7);
});

test('a missing analyzer blocks locally without revealing paths or command text', () => {
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { powerShellPreflight } from './src/preflight.js';
    await assert.rejects(powerShellPreflight('Write-Output FixtureSecret'), error => {
      assert.match(error.message, /validator failed/);
      assert.doesNotMatch(error.message, /FixtureSecret|missing-home/);
      return true;
    });
  `], { cwd: new URL('../', import.meta.url), env: { HOME: '/missing-home' }, timeout: 16000 });
});

test('fleet approval checks the live target, separates captures from commands and consumes one ticket', async t => {
  const { pi, ctx, hooks, tools } = fixture();
  const target = { nodeid: 'node//' + 'a'.repeat(64), meshid: 'mesh//' + 'b'.repeat(64), label: 'Desk\n1' };
  const groups = [target.meshid], sent = [];
  let online = false;
  t.mock.method(Client.prototype, 'callTool', async request => {
    if (request.name === 'mesh_device_status') {
      assert.deepEqual(request.arguments, target);
      return { content: [{ type: 'text', text: JSON.stringify({ name: target.label, online, windowsService: true, os: 'Windows Server 2012 R2 Standard' }) }] };
    }
    sent.push(request);
    return { content: [{ type: 'image', mimeType: 'image/jpeg', data: 'fixture' }] };
  });
  registerControl(pi, { origin: 'https://test.invalid', dir: new URL('./missing/', import.meta.url), groups, operatorGroups: groups, targets: [], cleanupGroups: [] });
  t.after(async () => { for (const fn of hooks.session_shutdown) await fn(); });
  await hooks.session_start[0]({}, ctx);
  const stage = (name, data) => tools.find(t => t.name === name).execute('id', data, undefined, undefined, ctx);
  for (const data of [{ ...target, label: undefined }, { ...target, meshid: 'mesh//' + 'x'.repeat(64) }, { ...target, click: true }]) {
    await assert.rejects(stage('mesh_screenshot', data), /Invalid/);
  }
  await assert.rejects(stage('mesh_screenshot', target), /Refresh/);
  online = true;
  const original = { ...target, shell: 'powershell', command: 'Get-Service -Name EventLog | Select-Object Name,Status' };
  for (const [name, option] of [['mesh_run_command', 'Deny'], ['mesh_run_command', 'altered'], ['mesh_run_command', 'Approve once'], ['mesh_screenshot', 'Deny'], ['mesh_screenshot', 'Approve once']]) {
    const cmd = name === 'mesh_run_command';
    const data = cmd ? { ...original } : { ...target };
    const staged = await stage(name, data);
    data.label = 'changed';
    if (cmd) data.command = 'changed';
    assert.equal(sent.length, cmd ? 0 : 1);
    const input = JSON.parse(staged.content[0].text.match(/\{"questions":.*\}/)[0]);
    const call = { type: 'toolCall', name: 'ask_user', id: name, arguments: structuredClone(input) };
    ctx.sessionManager.getLeafEntry = () => ({ message: { role: 'assistant', content: [call] } });
    const event = { toolCallId: name, toolName: 'ask_user', input };
    hooks.tool_call[0](event, ctx);
    const q = { ...input.questions[0], id: 'question-1' };
    assert.match(q.header, cmd ? /PowerShell/ : /Screenshot/);
    assert.match(q.prompt, cmd ? /PowerShell preflight: LOW.*Server 2012 R2 \/ PS 4\.0/ : /view-only/);
    if (cmd) assert.ok(q.prompt.endsWith('Command:\n' + original.command));
    for (const value of [target.meshid, target.nodeid, JSON.stringify(target.label)]) assert.ok(q.prompt.includes(value));
    if (option === 'altered') q.prompt = q.prompt.replace('LOW', 'other');
    event.details = { questions: [q], answers: [{ id: q.id, kind: 'single', option: option === 'altered' ? 'Approve once' : option }], cancelled: false };
    const result = await hooks.tool_result[0](event, ctx);
    if (option === 'Approve once') assert.equal(result.content[0].type, 'image');
    else assert.ok(result.isError);
    await hooks.tool_result[0](event, ctx);
  }
  assert.deepEqual(sent, [{ name: 'mesh_run_command', arguments: original }, { name: 'mesh_screenshot', arguments: target }]);
});

test('configured commands require an exact target, show server and pins, and bind the approved ID', async t => {
  const { pi, ctx, hooks, tools } = fixture();
  const sent = [];
  t.mock.method(Client.prototype, 'callTool', async (request, _schema, options) => {
    assert.equal(options.timeout, toolTimeouts('mesh_run_command').sdk);
    sent.push(request);
    return { content: [] };
  });
  const targets = ['a', 'b'].map(ch => ({ nodeid: 'node//' + ch.repeat(64), meshid: 'mesh//' + ch.repeat(64), name: 'Desk' }));
  const [a, b] = targets;
  const site = { origin: 'https://test.invalid', dir: new URL('./missing/', import.meta.url), groups: targets.map(t => t.meshid), targets, cleanupGroups: [] };
  registerControl(pi, site);
  t.after(async () => { for (const fn of hooks.session_shutdown) await fn(); });
  await hooks.session_start[0]({}, ctx);
  assert.equal(tools.length, 9);
  for (const tool of tools) {
    assert.ok(tool.parameters.required.includes('nodeid'));
    assert.ok(tool.directCallError('mcp__meshcentral__' + tool.name, { declared: tools }).includes(`Call ${tool.name} as a top-level Pi tool`));
  }
  const cmd = tools.find(t => t.name === 'mesh_run_command');
  const args = { shell: 'cmd', command: 'ver' };
  for (const nodeid of [undefined, 'node//' + 'x'.repeat(64)]) {
    await assert.rejects(cmd.execute('id', { ...args, nodeid }, undefined, undefined, ctx), /invalid/i);
  }
  args.nodeid = b.nodeid;
  const staged = await cmd.execute('id', args, undefined, undefined, ctx);
  args.nodeid = a.nodeid;
  const input = JSON.parse(staged.content[0].text.match(/\{"questions":.*\}/)[0]);
  const call = { type: 'toolCall', name: 'ask_user', id: 'bound', arguments: structuredClone(input) };
  ctx.sessionManager.getLeafEntry = () => ({ message: { role: 'assistant', content: [call] } });
  const event = { toolCallId: 'bound', toolName: 'ask_user', input };
  hooks.tool_call[0](event, ctx);
  const q = { ...input.questions[0], id: 'question-1' };
  for (const value of [site.origin, b.meshid, b.nodeid, b.name, 'ver']) assert.ok(q.prompt.includes(value));
  event.details = { questions: [q], answers: [{ id: q.id, kind: 'single', option: 'Approve once' }], cancelled: false };
  await hooks.tool_result[0](event, ctx);
  assert.equal(sent[0].arguments.nodeid, b.nodeid);
  const nodes = Object.fromEntries(targets.map(t => [t.meshid, [{ _id: t.nodeid, name: t.name }]]));
  assert.equal(operatorNode({ nodes }, targets, b)._id, b.nodeid);
  assert.throws(() => operatorNode({ nodes, limit: 1 }, targets, b));
  nodes[b.meshid][0].name = 'renamed';
  assert.throws(() => operatorNode({ nodes }, targets, b));
  nodes[a.meshid].push(...nodes[b.meshid]);
  delete nodes[b.meshid];
  assert.throws(() => operatorNode({ nodes }, targets, b));
});

test('only the bound top-level question and one exact human choice can dispatch', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  for (const mode of ['deny', 'free text', 'cancel', 'wrong id', 'altered', 'model switch', 'nested', 'abort', 'note',
    'session_shutdown', 'agent_settled', 'session_tree', 'other session', 'branch', 'sibling', 'intervening tool', 'model_select',
    'input', 'cmd', 'powershell']) {
    const { pi, ctx, hooks } = fixture();
    const sent = [];
    const { begin, prepare } = approvals(pi, async request => { sent.push(request); return { content: [] }; });
    const shell = mode === 'powershell' ? 'powershell' : 'cmd';
    const command = 'echo "C:\\Program Files"\r\n\techo done';
    const request = { name: 'mesh_run_command', arguments: { command, shell } };
    const binding = begin(ctx, 'id');
    if (shell === 'powershell') assert.ok(prepare(request, ctx, binding).isError);
    const result = prepare(request, ctx, binding, undefined, shell === 'powershell' ? 'PowerShell preflight: HIGH risk' : undefined);
    request.arguments.command = 'changed';
    const input = JSON.parse(result.content[0].text.match(/\{"questions":.*\}/)[0]);
    const ticket = structuredClone(input);
    const call = { type: 'toolCall', name: 'ask_user', id: 'call', arguments: ticket };
    t.mock.timers.tick(180000);
    const content = mode === 'sibling' ? [call, { type: 'toolCall', name: 'bash' }] : [call];
    ctx.sessionManager.getLeafEntry = () => mode === 'branch' ? undefined : { message: { role: 'assistant', content } };
    input.questions[0].prompt = 'misleading';
    const event = { toolCallId: 'call', toolName: 'ask_user', input };
    if (mode === 'nested') event.parentToolCallId = 'nested';
    const block = hooks.tool_call[0](event, ctx);
    if (mode === 'nested') { assert.ok(block.block); continue; }
    const q = { ...input.questions[0], id: 'question-1' };
    assert.equal(q[Symbol.for('meshcentral.commandApproval')], true);
    assert.equal(q.header, `${shell === 'cmd' ? 'CMD' : 'PowerShell'} · Win11-Lab · SYSTEM:`);
    assert.match(q.prompt, shell === 'cmd' ? /^CMD: UNCHECKED/ : /^PowerShell preflight: HIGH risk/);
    assert.ok(q.prompt.endsWith('Command:\necho "C:\\Program Files"\n⇥   echo done\nExact command (JSON): ' + JSON.stringify(command)));
    assert.match(q.options[1].description, /MeshAgent service .*SYSTEM.*full machine access.*logged.*local\/test/);
    assert.doesNotMatch(JSON.stringify(q), /expir|changed|misleading/i);
    t.mock.timers.tick(86400000);
    assert.ok(prepare(request, ctx).isError);
    const answer = { kind: 'single', id: q.id, option: 'Approve once' };
    if (mode === 'deny') answer.option = 'Deny';
    if (mode === 'free text') answer.kind = 'custom';
    if (mode === 'wrong id') event.toolCallId = 'other';
    if (mode === 'altered') q.prompt = 'echo something else';
    if (mode === 'model switch') ctx.model.id = 'other';
    if (mode === 'abort') ctx.signal = AbortSignal.abort();
    if (mode === 'other session') ctx.sessionManager.getSessionId = () => 'different';
    if (mode === 'intervening tool') hooks.tool_call[0]({ toolName: 'bash' }, ctx);
    if (hooks[mode]) hooks[mode][0]();
    event.details = { questions: [q], answers: [answer], cancelled: mode === 'cancel', message: mode === 'note' ? 'wait' : undefined };
    await hooks.tool_result[0](event, ctx);
    await hooks.tool_result[0](event, ctx);
    assert.ok(hooks.tool_call[0]({ ...event, input: ticket }, ctx).block);
    assert.deepEqual(sent, mode === shell ? [{ name: 'mesh_run_command', arguments: { shell, command } }] : [], mode);
  }
});
