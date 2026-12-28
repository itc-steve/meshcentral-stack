import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { piProfile } from './profile.js';
import { nativeReview } from './native-review.js';

const askSource = join(homedir(), '.pi/agent/extensions/meshcentral-approval.ts');
const herdSource = join(homedir(), '.pi/agent/git/github.com/itc-steve/pi-herdr-jev/index.ts');
function route(pi, site) {
  const asks = pi.getAllTools().filter(t => t.name === 'ask_user');
  if (!asks.length) return 'native';
  if (asks.length !== 1 || !pi.getActiveTools().includes('ask_user')) return;
  const source = asks[0].sourceInfo;
  if (source?.path === askSource && site?.dir?.href !== piProfile().href) return askSource;
  if (source?.path === herdSource && source.scope === 'user' && source.origin === 'package' &&
      source.source === 'git:github.com/itc-steve/pi-herdr-jev@v0.0.6') return herdSource;
}

function live(p, ctx) {
  const message = ctx.sessionManager.getLeafEntry()?.message;
  const calls = message?.role === 'assistant' && message.content.filter(part => part.type === 'toolCall');
  return p.id && calls?.length === 1 && calls[0].id === p.id && calls[0].name === p.request.name;
}
const text = value => ({ content: [{ type: 'text', text: value }], details: undefined });
const denied = () => ({ ...text('Not approved. No command or deletion sent. No screenshot taken.'), isError: true });
const recipient = ctx => `${ctx.model?.provider}/${ctx.model?.id}`;
const visible = value => JSON.stringify(value).replace(/[^\x20-\x7e]/g,
  ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));

// Bind only top-level ask_user calls on the live branch, not nested ctx.executeTool calls.
export function approvals(pi, execute, site) {
  let pending, generation = 0;
  function begin(ctx, id, signal) {
    return { id, signal, generation, route: route(pi, site), model: recipient(ctx), provider: ctx.model?.provider,
      session: ctx.sessionManager.getSessionId() };
  }
  const clear = () => {
    generation++;
    pending?.cancel.abort();
    pending = undefined;
  };
  for (const event of ['agent_settled', 'session_shutdown', 'session_tree', 'model_select', 'input']) pi.on(event, clear);

  function valid(p, ctx) {
    return p.generation === generation && ctx.mode === 'tui' && ctx.hasUI && ctx.model?.id && !ctx.signal?.aborted &&
      !p.cancel.signal.aborted && p.model === recipient(ctx) && p.session === ctx.sessionManager.getSessionId() &&
      p.provider === ctx.model.provider && p.route && p.route === route(pi, site);
  }

  pi.on('tool_call', (event, ctx) => {
    const p = pending;
    if (event.parentToolCallId && ['mesh_run_command', 'mesh_screenshot', 'mesh_delete_devices'].includes(event.toolName)) {
      clear();
      return { block: true, reason: 'Use a top-level MeshCentral call.' };
    }
    const ticket = event.toolName === 'ask_user' && event.input.questions?.[0]?.header;
    if (!/^MeshCentral [0-9a-f-]{36}$/.test(ticket)) {
      clear();
      return;
    }
    if (!p || p.route === 'native' || ticket !== p.ticket || event.parentToolCallId || p.call || p.consumed || !valid(p, ctx)) {
      clear();
      return { block: true, reason: 'Invalid or cancelled Windows approval.' };
    }
    p.call = event.toolCallId;
    // Replace all model-authored wording. Never accept an instruction, answer or target from the form.
    // UI hint only, not an authorization flag. Model JSON cannot supply a symbol.
    event.input.questions = [{ ...structuredClone(p.question), [Symbol.for('meshcentral.commandApproval')]: true,
      [Symbol.for('pi-herdr-jev.commandApproval')]: true }];
  });

  pi.on('tool_result', async (event, ctx) => {
    const p = pending;
    if (!p?.call || event.toolName !== 'ask_user' || event.toolCallId !== p.call) return;
    const result = event.details;
    const q = result?.questions?.[0];
    const answer = result?.answers?.[0];
    // Require the actual, unanswered ask on this branch, with no sibling tool calls.
    const message = ctx.sessionManager.getLeafEntry()?.message;
    const calls = message?.role === 'assistant' && message.content.filter(part => part.type === 'toolCall');
    const approved = !p.consumed && !event.parentToolCallId && !event.isError && valid(p, ctx) &&
      calls?.length === 1 && calls[0].name === 'ask_user' && calls[0].id === p.call &&
      calls[0].arguments?.questions?.[0]?.header === p.ticket &&
      result?.cancelled === false && !result.message && result.questions?.length === 1 &&
      q?.id === 'question-1' && q.header === p.question.header && q.prompt === p.question.prompt &&
      q.tab === p.question.tab && q.allowSkip === false && !q.multiSelect &&
      q.options?.length === 2 && p.question.options.every(({ label, description }, i) =>
        q.options[i]?.label === label && q.options[i]?.description === description && !q.options[i]?.preview) &&
      result.answers?.length === 1 && answer?.id === q.id && answer.kind === 'single' && answer.option === 'Approve once';
    p.consumed = true;
    p.call = undefined;
    if (!approved) { clear(); return denied(); }
    try {
      const signal = AbortSignal.any([p.cancel.signal, ctx.signal].filter(Boolean));
      // Preserve ask_user's own details for the renderer.
      return await execute(p.request, signal);
    } finally { if (pending === p) clear(); }
  });

  async function native(p, ctx) {
    const signal = AbortSignal.any([p.cancel.signal, p.signal, ctx.signal].filter(Boolean));
    try {
      if (await nativeReview(ctx.ui, p.question, signal) !== true || signal.aborted || pending !== p || !valid(p, ctx) || !live(p, ctx)) return denied();
      return await execute(p.request, signal);
    } finally { if (pending === p) clear(); }
  }

  function prepare(request, ctx, binding, targets, preflight) {
    if (pending) return { ...text('Resolve the outstanding approval first.'), isError: true };
    const p = { ...binding, cancel: new AbortController(), ticket: `MeshCentral ${randomUUID()}`, request: structuredClone(request) };
    if (!p.route) return { ...text('Approval blocked. Check for an inactive or untrusted ask_user provider. No action sent.'), isError: true };
    if (p.signal?.aborted || !valid(p, ctx) || !live(p, ctx)) return denied();
    const args = p.request.arguments;
    let header, prompt, warning;
    if (p.request.name === 'mesh_delete_devices') {
      if (!targets?.length || targets.length !== args.reviewIds.length || targets.some((d, i) => d.reviewId !== args.reviewIds[i])) return denied();
      header = `Delete ${targets.length} offline device ${targets.length === 1 ? 'record' : 'records'} · MeshCentral`;
      prompt = `Server: ${site.origin}\n` + targets.map(d =>
        `Group: ${d.meshid} | ${d._id} | Mesh: ${visible(d.name)} | Computer: ${visible(d.computerName)} | Last connect: ${d.lastConnect ?? 'unknown'}`).join('\n');
      warning = 'Permanently removes records, notes, history and device access links. Does not uninstall agents.';
      if (targets.some(d => site.targets ? site.targets.some(t => t.nodeid === d._id) : d.name === 'Win11-Lab')) {
        warning += ' Removing a pinned device breaks pinned operator access.';
      }
    } else if (p.request.name === 'mesh_run_command' || p.request.name === 'mesh_screenshot') {
      const target = site?.operatorGroups?.includes(args.meshid) ? { nodeid: args.nodeid, meshid: args.meshid, name: args.label }
        : site?.targets?.find(t => t.nodeid === args.nodeid);
      if (site?.targets && !target) return denied();
      const scope = target ? `Server: ${site.origin}\nGroup: ${target.meshid}\nDevice: ${target.nodeid} | Mesh: ${visible(target.name)}\n` : '';
      if (p.request.name === 'mesh_screenshot') {
        header = `Screenshot · ${target ? 'MeshCentral' : 'Win11-Lab'}`;
        prompt = scope + 'Capture one view-only desktop image. No mouse or keyboard input.';
        warning = 'May capture sensitive information. Image returned to Pi and retained in session history.';
      } else {
        const shell = args.shell === 'cmd' ? 'CMD' : 'PowerShell';
        if (shell === 'PowerShell' && !preflight) return denied();
        header = `${shell} · ${target ? 'MeshCentral' : 'Win11-Lab'} · SYSTEM:`;
        const review = shell === 'CMD' ? 'CMD: UNCHECKED. No PowerShell syntax or safety analysis.' : preflight;
        prompt = `${review}\n${scope}Command:\n` + args.command.replace(/\r\n?/g, '\n').replaceAll('\t', '⇥   ');
        // Distinguish literal whitespace markers and line endings even on a collapsed approval card.
        if (p.route === 'native') prompt = `${review}\n${scope}Exact command (JSON): ${visible(args.command)}`;
        else if (/[\r\n\t⇥↵]/u.test(args.command)) prompt += `\nExact command (JSON): ${visible(args.command)}`;
        warning = 'MeshAgent service (expected SYSTEM): full machine access. Command logged.';
      }
    } else return denied();
    const description = `${warning} Output to ${visible(p.model)} (may be hosted).`;
    if (prompt.length + description.length > 11000) return denied();
    p.question = { header, tab: 'MeshCentral', prompt, allowSkip: false,
      options: [{ label: 'Deny', description: 'Do not run.' }, { label: 'Approve once', description }] };
    pending = p;
    if (p.route === 'native') return native(p, ctx);
    const form = { questions: [{ header: p.ticket, tab: 'MeshCentral', allowSkip: false, options: [{ label: 'Cancel' }, { label: 'Dismiss' }] }] };
    return text(`Pending only. Call ask_user now as the only top-level tool call in your next response with exactly ${JSON.stringify(form)}. Pi will show the exact operation and return its result. Do not repeat the original request.`);
  }
  return { begin, prepare };
}
