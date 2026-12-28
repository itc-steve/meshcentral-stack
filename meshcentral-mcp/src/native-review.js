// Pi's standard selector title is not scrollable and can be echoed in terminal status.
export function nativeReview(ui, question, signal) {
  const body = [question.header, question.prompt, question.options[1].description].join('\n').replaceAll('·', '-');
  if (!ui?.custom || signal.aborted || /[^\n\x20-\x7e]/.test(body)) return false;
  return ui.custom((tui, theme, keys, done) => {
    let page = 0, pages = 0, size, rendered = false, approve = false;
    const deny = () => done(false);
    signal.addEventListener('abort', deny, { once: true });
    if (signal.aborted) deny();
    return {
      dispose() { signal.removeEventListener('abort', deny); },
      invalidate() {},
      render(width) {
        const height = tui.terminal.rows - 5;
        if (size !== `${width}:${height}`) {
          size = `${width}:${height}`;
          page = pages = 0;
          rendered = approve = false;
        }
        if (width < 36 || height < 3) return ['Enlarge terminal or Esc to deny'.slice(0, width)];
        const lines = [];
        for (const line of body.split('\n')) {
          for (let i = 0; i < Math.max(1, line.length); i += width) lines.push(line.slice(i, i + width));
        }
        pages = Math.ceil(lines.length / height);
        rendered = true;
        return [theme.fg('accent', `MeshCentral review ${page + 1}/${pages}`),
          ...lines.slice(page * height, (page + 1) * height),
          theme.fg('dim', 'Up/Down: pages   Esc: deny'),
          theme.fg('warning', page + 1 !== pages ? 'Enter: deny' : approve ? 'Enter: APPROVE ONCE' : 'Enter: deny   a: select Approve once')];
      },
      handleInput(key) {
        if (keys.matches(key, 'tui.select.cancel')) return deny();
        if (keys.matches(key, 'tui.select.confirm')) return done(rendered && approve && page + 1 === pages);
        if (!rendered) return;
        rendered = approve = false;
        if (keys.matches(key, 'tui.select.down') && page + 1 < pages) page++;
        else if (keys.matches(key, 'tui.select.up') && page) page--;
        else if (key === 'a' && page + 1 === pages) approve = true;
        tui.requestRender();
      },
    };
  }, { overlay: true, overlayOptions: { width: '94%' }, blocked: { kind: 'permission', message: 'Review MeshCentral action in Pi' } });
}
