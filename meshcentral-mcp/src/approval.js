import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Only a separately installed, trusted approval provider may supply the decision.
const askSource = join(homedir(), '.pi/agent/extensions/meshcentral-approval.ts');
const text = value => ({ content: [{ type: 'text', text: value }], details: undefined });
const denied = () => ({ ...text('Not approved. No command or deletion sent. No screenshot taken.'), isError: true });
const recipient = ctx => `${ctx.model?.provider}/${ctx.model?.id}`;
const visible = value => JSON.stringify(value).replace(/[^\x20-\x7e]/g,
  ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));

// Bind only top-level ask_user calls on the live branch, not nested ctx.executeTool calls.
export function approvals(pi, execute, site) {
  let pending;
  const clear = () => {
    pending?.cancel.abort();
    pending = undefined;
  };
  for (const event of ['agent_settled', 'session_shutdown', 'session_tree', 'model_select', 'input']) pi.on(event, clear);

  function valid(p, ctx) {
    return ctx.mode === 'tui' && ctx.hasUI && ctx.model?.id && !ctx.signal?.aborted &&
      !p.cancel.signal.aborted && p.model === recipient(ctx) && p.session === ctx.sessionManager.getSessionId() &&
      pi.getAllTools().find(t => t.name === 'ask_user')?.sourceInfo?.path === askSource;
  }

  pi.on('tool_call', (event, ctx) => {
    const p = pending;
    const ticket = event.toolName === 'ask_user' && event.input.questions?.[0]?.header;
    if (!/^MeshCentral [0-9a-f-]{36}$/.test(ticket)) {
      if (p) clear();
      return;
    }
    if (!p || ticket !== p.ticket || event.parentToolCallId || p.call || p.consumed || !valid(p, ctx)) {
      clear();
      return { block: true, reason: 'Invalid or cancelled Windows approval.' };
    }
    p.call = event.toolCallId;
    // Replace all model-authored wording. Never accept an instruction, answer or target from the form.
    // UI hint only, not an authorization flag. Model JSON cannot supply a symbol.
    event.input.questions = [{ ...structuredClone(p.question), [Symbol.for('meshcentral.commandApproval')]: true }];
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

  return (request, ctx, targets) => {
    if (pending) return { ...text('Resolve the outstanding approval first.'), isError: true };
    const p = { cancel: new AbortController(), model: recipient(ctx), session: ctx.sessionManager.getSessionId(),
      ticket: `MeshCentral ${randomUUID()}`, request: structuredClone(request) };
    if (!valid(p, ctx)) return denied();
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
        header = `${shell} · ${target ? 'MeshCentral' : 'Win11-Lab'} · SYSTEM:`;
        prompt = (scope ? scope + 'Command:\n' : '') + args.command.replace(/\r\n?/g, '\n').replaceAll('\t', '⇥   ');
        // Distinguish literal whitespace markers and line endings even on a collapsed approval card.
        if (/[\r\n\t⇥↵]/u.test(args.command)) prompt += `\nExact command (JSON): ${visible(args.command)}`;
        warning = 'MeshAgent service (expected SYSTEM): full machine access. Command logged.';
      }
    } else return denied();
    const description = `${warning} Output to ${visible(p.model)} (may be hosted).`;
    if (prompt.length + description.length > 11000) return denied();
    p.question = { header, tab: 'MeshCentral', prompt, allowSkip: false,
      options: [{ label: 'Deny', description: 'Do not run.' }, { label: 'Approve once', description }] };
    pending = p;
    const form = { questions: [{ header: p.ticket, tab: 'MeshCentral', allowSkip: false, options: [{ label: 'Cancel' }, { label: 'Dismiss' }] }] };
    return text(`Pending only. Call ask_user now as the only top-level tool call in your next response with exactly ${JSON.stringify(form)}. Pi will show the exact operation and return its result. Do not repeat the original request.`);
  };
}
