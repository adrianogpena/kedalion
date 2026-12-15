// Runs inside the page (injected by scripts/align-check.ts, also usable by hand: paste it in the console, then
// `__kedalionAlign.scan()`). Read-only: measures the rendered DOM and never changes it, except `click` and
// `closeOverlays`, which the runner uses to open menus. `data-align-ignore` on an element (or an ancestor)
// skips it. Returns findings: { kind, off, sel, ctx, x, y }.
(() => {
  const TOL = 1.2; // px; sub-pixel layout noise stays below this
  const CONTROLS = 'button,[role=button],[role=tab],[role=menuitem],summary,select,input:not([type=hidden]):not([type=checkbox]):not([type=radio]),.nc-btn,.nc-chip,.nc-badge';
  const ROWS = 'summary,header,[class*=head],[class*=row],[class*=bar],[class*=tool],li,tr,[role=tablist],[role=toolbar]';
  const ICONS = 'svg,.nc-icon,img';

  const rect = (e) => e.getBoundingClientRect();
  const num = (v) => parseFloat(v) || 0;
  const layerOf = (e) => e.closest('[popover]:popover-open,dialog[open]');
  const ignored = (e) => !!e.closest('[data-align-ignore]');
  const shown = (e) => {
    const r = rect(e);
    if (r.width < 3 || r.height < 3 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return false;
    const cs = getComputedStyle(e);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  };
  const uncovered = (e, x, y) => {
    const t = document.elementFromPoint(x, y);
    return !!t && (e === t || e.contains(t));
  };
  const visible = (e) => {
    if (!shown(e)) return false;
    const r = rect(e);
    return uncovered(e, r.left + r.width / 2, r.top + r.height / 2);
  };
  const label = (e) => (e.getAttribute('aria-label') || e.title || e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24);
  const sel = (e) => {
    const cls = [...e.classList].slice(0, 3).join('.');
    const t = label(e);
    return e.tagName.toLowerCase() + (cls ? '.' + cls : '') + (t ? ' "' + t + '"' : '');
  };

  let ctx2d;
  const ascent = (cs) => {
    ctx2d ??= document.createElement('canvas').getContext('2d');
    ctx2d.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    return ctx2d.measureText('x').fontBoundingBoxAscent;
  };
  /** First line of the element's own text: { top, bottom, left, right, baseline } or null. */
  const firstLine = (e) => {
    const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.nodeValue.trim() ? 1 : 2) });
    const n = w.nextNode();
    if (!n) return null;
    const rg = document.createRange();
    rg.selectNodeContents(n);
    const r = rg.getClientRects()[0];
    if (!r || r.height < 2) return null;
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, baseline: r.top + ascent(getComputedStyle(n.parentElement)), font: getComputedStyle(n.parentElement) };
  };
  /** Vertical and horizontal extent of what a control shows inside it (children, or its text). */
  const content = (e) => {
    const kids = [...e.children].filter(shown);
    let top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity;
    const add = (r) => { top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom); left = Math.min(left, r.left); right = Math.max(right, r.right); };
    for (const k of kids) add(rect(k));
    const own = [...e.childNodes].find((n) => n.nodeType === 3 && n.nodeValue.trim());
    if (own) { const rg = document.createRange(); rg.selectNodeContents(own); const r = rg.getBoundingClientRect(); if (r.height) add(r); }
    return isFinite(top) ? { top, bottom, left, right } : null;
  };
  const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

  function scan() {
    const out = [];
    const push = (kind, off, el, ctx) => {
      const r = rect(el);
      out.push({ kind, off: Math.round(off * 10) / 10, sel: sel(el), ctx: ctx ?? '', x: Math.round(r.left), y: Math.round(r.top) });
    };
    const controls = [...document.querySelectorAll(CONTROLS)].filter((e) => !ignored(e) && visible(e) && rect(e).height <= 60);
    const rows = [...document.querySelectorAll(ROWS)].filter((e) => !ignored(e) && shown(e));
    const flagged = new Set();

    for (const el of controls) {
      const r = rect(el);
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2, layer = layerOf(el);

      // ROW-V: vertical center against the header/row it sits in (also catches absolutely positioned buttons)
      let best = null;
      for (const c of rows) {
        if (c === el || el.contains(c) || layerOf(c) !== layer) continue;
        const b = rect(c);
        if (b.height < 10 || b.height > 70 || b.height < r.height - 1 || cx < b.left || cx > b.right || cy < b.top - 4 || cy > b.bottom + 4) continue;
        if (!uncovered(c, b.left + 3, b.top + b.height / 2) && !c.contains(el)) continue;
        const ccs = getComputedStyle(c);
        if (!/flex|grid|table/.test(ccs.display) && b.height > (num(ccs.lineHeight) || num(ccs.fontSize) * 1.4) * 1.6) continue; // wrapped text, not one row
        if (ccs.flexDirection.startsWith('column') || (ccs.display.includes('grid') && ccs.gridTemplateRows.split(' ').length > 1)) continue; // stacked lines
        const flow = [...c.children].filter((k) => shown(k) && getComputedStyle(k).position !== 'absolute');
        if (flow.length > 1 && flow.some((k) => Math.abs(rect(k).top - rect(flow[0]).top) > rect(flow[0]).height * 0.6 + 4)) continue; // children on several lines
        if ([...c.querySelectorAll('*')].some((o) => o !== el && o.children.length === 0 && shown(o) && !o.contains(el) && !el.contains(o) && Math.abs(rect(o).top + rect(o).height / 2 - cy) > Math.max(6, r.height / 2))) continue; // other lines inside
        if (!best || b.height < best.b.height) best = { c, b };
      }
      if (best) {
        const cs = getComputedStyle(best.c);
        const d = best.b.top + best.b.height / 2 - cy - (num(cs.paddingTop) - num(cs.paddingBottom)) / 2;
        if (Math.abs(d) > TOL) { flagged.add(el); push('ROW-V', d, el, 'in ' + sel(best.c)); }
      }

      // SIB-V: controls and icons of one row share their center line
      const p = el.parentElement;
      if (p) {
        for (const s of p.children) {
          if (s === el || !(el.compareDocumentPosition(s) & 4) || !s.matches(CONTROLS + ',' + ICONS) || !shown(s) || ignored(s)) continue;
          const sr = rect(s);
          const d = sr.top + sr.height / 2 - cy;
          if (sr.height <= 60 && Math.abs(d) > TOL && Math.abs(d) < 12 && Math.abs(sr.left - r.left) < 400 && Math.abs(sr.top - r.top) < 14) push('SIB-V', d, el, 'vs ' + sel(s));
        }
      }

      // INNER-V / INNER-H: what the control shows is centered in its own box
      if (!el.matches('input,select,summary') && r.height <= 48) {
        const c = content(el);
        if (c) {
          const cs = getComputedStyle(el);
          const t = c.top - r.top - num(cs.borderTopWidth) - num(cs.paddingTop);
          const b = r.bottom - c.bottom - num(cs.borderBottomWidth) - num(cs.paddingBottom);
          if (Math.abs(t - b) > 2) push('INNER-V', (t - b) / 2, el, `content gap top ${t.toFixed(1)} / bottom ${b.toFixed(1)}`);
          const flex = cs.display.includes('flex') || cs.display.includes('grid');
          const centered = flex ? cs.justifyContent === 'center' : cs.textAlign === 'center';
          if (centered) {
            const l = c.left - r.left - num(cs.borderLeftWidth) - num(cs.paddingLeft);
            const rt = r.right - c.right - num(cs.borderRightWidth) - num(cs.paddingRight);
            if (Math.abs(l - rt) > 2) push('INNER-H', (l - rt) / 2, el, `content gap left ${l.toFixed(1)} / right ${rt.toFixed(1)}`);
          }
        }
      }
    }

    // ICON-TEXT and BASE: inside one row, an icon sits on the text's middle line, equal-size texts share a baseline
    for (const p of document.querySelectorAll('*')) {
      if (p.children.length === 0 || p.children.length > 8 || ignored(p) || !shown(p)) continue;
      const pr = rect(p);
      if (pr.height > 80 || pr.height < 8) continue;
      const kids = [...p.children].filter(shown);
      const icons = kids.filter((k) => k.matches(ICONS));
      const texts = [];
      for (const k of kids) { if (!k.matches(ICONS)) { const l = firstLine(k); if (l && !ignored(k)) texts.push({ k, l }); } }
      const ownText = [...p.childNodes].find((n) => n.nodeType === 3 && n.nodeValue.trim());
      if (ownText) { const rg = document.createRange(); rg.selectNodeContents(ownText); const r = rg.getClientRects()[0]; if (r && r.height > 2) texts.push({ k: p, l: { top: r.top, bottom: r.bottom, baseline: r.top + ascent(getComputedStyle(p)), font: getComputedStyle(p) } }); }
      if (!texts.length) continue;
      const t0 = texts[0].l;
      for (const ic of icons) {
        const ir = rect(ic);
        if (ir.height > 40 || ir.width > 40) continue;
        const d = t0.top + (t0.bottom - t0.top) / 2 - (ir.top + ir.height / 2);
        if (Math.abs(d) > 1.6 && Math.abs(ir.top - t0.top) < 30 && visible(ic)) push('ICON-TEXT', d, ic, 'vs text "' + (texts[0].k.textContent || '').trim().slice(0, 16) + '"');
      }
      for (let i = 0; i < texts.length; i++) {
        for (let j = i + 1; j < texts.length; j++) {
          const a = texts[i], b = texts[j];
          if (a.l.font.fontSize !== b.l.font.fontSize || a.l.font.fontFamily !== b.l.font.fontFamily || Math.abs(a.l.top - b.l.top) > 8) continue;
          const d = b.l.baseline - a.l.baseline;
          if (Math.abs(d) > 1.2) push('BASELINE', d, b.k, 'vs ' + sel(a.k));
        }
      }
    }

    // COLUMN: rows of one list put their controls on the same left, right or center edge
    for (const p of document.querySelectorAll('*')) {
      if (p.children.length < 3 || ignored(p)) continue;
      const rowsOf = [...p.children].filter((c) => c.className && shown(c) && c.className === p.children[0].className);
      if (rowsOf.length < 3) continue;
      const rr = rowsOf.map(rect);
      if (rr.some((r, i) => i && (r.top < rr[i - 1].bottom - 1 || Math.abs(r.width - rr[0].width) > 2))) continue;
      const per = rowsOf.map((row) => [...row.querySelectorAll(CONTROLS)].filter((e) => !ignored(e) && visible(e)));
      const n = per[0].length;
      if (!n || per.some((l) => l.length !== n)) continue;
      for (let i = 0; i < n; i++) {
        const bx = per.map((l) => rect(l[i]));
        const ml = median(bx.map((b) => b.left)), mr = median(bx.map((b) => b.right)), mc = median(bx.map((b) => b.left + b.width / 2));
        bx.forEach((b, k) => {
          const dl = b.left - ml, dr = b.right - mr, dc = b.left + b.width / 2 - mc;
          if (Math.abs(dl) > 1.5 && Math.abs(dr) > 1.5 && Math.abs(dc) > 1.5) push('COLUMN', dl, per[k][i], `row ${k + 1} of ${rowsOf.length}, control ${i + 1} off the column`);
        });
      }
    }
    const seen = new Set();
    return out.filter((f) => { const k = f.kind + f.sel + f.ctx + f.x + ',' + f.y; if (seen.has(k)) return false; seen.add(k); return true; });
  }

  const find = (text) => [...document.querySelectorAll('button,[role=button],[role=tab],[role=menuitem],summary')].find((b) => shown(b) && (b.getAttribute('aria-label') || b.title || b.textContent || '').trim().startsWith(text));
  window.__kedalionAlign = {
    scan,
    /** Clicks the visible control whose label starts with `text`; false when there is none. */
    click(text) { const b = find(text); if (!b) return false; b.click(); return true; },
    closeOverlays() {
      document.querySelectorAll('[popover]:popover-open').forEach((p) => p.hidePopover?.());
      document.querySelectorAll('dialog[open]').forEach((d) => d.close?.());
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    },
    /** Names of the Settings pages in the Settings navigation. */
    settingsPages() {
      const names = [...document.querySelectorAll('.st-page a,.st-page [role=tab],.st-page nav *')].filter((e) => e.children.length === 0 && e.textContent.trim() && shown(e)).map((e) => e.textContent.trim());
      return [...new Set(names)];
    },
    openSettingsPage(name) {
      const e = [...document.querySelectorAll('.st-page a,.st-page [role=tab],.st-page nav *')].find((x) => x.children.length === 0 && x.textContent.trim() === name);
      if (!e) return false;
      e.click();
      return true;
    },
  };
})();
