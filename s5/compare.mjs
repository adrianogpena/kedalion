// compare(test, reference): the layout-break list of one theme and width. Both come from probe.js.
export function compare(t, ref) {
  const breaks = [];
  if (t.colours.checked < 20 || t.colours.bad.length) breaks.push({ kind: 'colour', checked: t.colours.checked, bad: t.colours.bad.slice(0, 5) });
  if (!t.containers.ok) breaks.push({ kind: 'container-query', got: t.containers });
  for (const k of ['dialog', 'popoverBelow', 'popoverFlipped']) if (!t[k].ok) breaks.push({ kind: k, got: t[k], reference: ref?.[k] });
  if (!ref) return { breaks, drift: null };

  if (t.layout.pageOverflow > Math.max(1, ref.layout.pageOverflow + 1)) breaks.push({ kind: 'page-overflow', by: t.layout.pageOverflow, reference: ref.layout.pageOverflow });
  const known = new Map(ref.layout.overflow.map((o) => [o.path, o.by]));
  const textCut = [];
  for (const o of t.layout.overflow) {
    if (known.has(o.path)) continue;
    if (o.ellipsis) textCut.push(o);
    else breaks.push({ kind: 'overflow', ...o });
  }
  const drift = [];
  let missing = 0;
  for (const [path, r] of Object.entries(ref.layout.boxes)) {
    const b = t.layout.boxes[path];
    if (!b) { missing++; if (r.w > 0 && r.h > 0) breaks.push({ kind: 'missing', path, reference: r }); continue; }
    if (r.w > 0 && r.h > 0 && (b.w === 0 || b.h === 0)) breaks.push({ kind: 'collapsed', path, got: b, reference: r });
    const dx = Math.abs(b.x - r.x), dw = Math.abs(b.w - r.w), dh = Math.abs(b.h - r.h);
    if (dx > 24 || dw > 24 || dh > 24) drift.push({ path, dx: Math.round(dx), dw: Math.round(dw), dh: Math.round(dh) });
  }
  drift.sort((a, b) => b.dx + b.dw + b.dh - (a.dx + a.dw + a.dh));
  return { breaks, textCut, boxes: Object.keys(ref.layout.boxes).length, missing, drift: drift.slice(0, 25), driftCount: drift.length };
}
