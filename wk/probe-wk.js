// In-page WKWebView follow-up probe. Loaded after the unchanged s5/probe.js. wkRun(mode) -> JSON.
(() => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const round = (n) => Math.round(n * 10) / 10;
  const frame = () => Promise.race([new Promise((r) => requestAnimationFrame(r)), wait(1000).then(() => null)]);
  const post = (n, b) => fetch('/posted/' + n, { method: 'POST', body: JSON.stringify(b) });

  function stats(deltas) {
    const d = deltas.filter((x) => x != null).sort((a, b) => a - b);
    if (!d.length) return { n: 0 };
    return { n: d.length, mean: round(d.reduce((a, b) => a + b, 0) / d.length), p95: round(d[Math.floor(d.length * 0.95)]), max: round(d[d.length - 1]), stalled: deltas.length - d.length };
  }

  async function frameStats(ms) {
    const t0 = performance.now(), ts = [];
    while (performance.now() - t0 < ms) { const t = await frame(); if (t != null) ts.push(t); else break; }
    return stats(ts.slice(1).map((t, i) => t - ts[i]));
  }

  const env = async (mode) => ({
    mode, ua: navigator.userAgent, platform: navigator.platform, visibility: document.visibilityState, hasFocus: document.hasFocus(),
    dpr: devicePixelRatio, inner: [innerWidth, innerHeight], framed: window !== window.top, frames1s: await frameStats(1000),
  });

  const EXPECT = (w) => ({ hide: w > 420, detail: w > 720 });
  const WIDTHS = [400, 440, 700, 740, 700, 440, 400];

  function readBox(box, w, visible) {
    const hide = box.firstChild, detail = box.querySelector('.nc-md-detail');
    const d1 = getComputedStyle(hide).display, d2 = getComputedStyle(detail).display, r = box.getBoundingClientRect();
    const out = { w, hide: d1, detail: d2, box: [round(r.width), round(r.height)] };
    if (visible) { const h = document.elementFromPoint(5, 5); out.hit = box.contains(h); }
    const e = EXPECT(w);
    out.ok = (d1 !== 'none') === e.hide && (d2 !== 'none') === e.detail && r.width === w;
    return out;
  }

  async function container(visible, variant) {
    const box = document.body.appendChild(document.createElement('div'));
    box.className = 'nc-cq';
    box.style.cssText = `position:absolute;left:0;top:0;min-height:40px;background:Canvas;z-index:2147483647;visibility:${visible ? 'visible' : 'hidden'};width:400px`;
    box.innerHTML = '<span class="nc-hide-narrow">x</span><div class="nc-md" data-show="list"><div class="nc-md-list">a</div><div class="nc-md-detail">b</div></div>';
    await wait(600); box.offsetWidth;
    const steps = [];
    for (const w of WIDTHS.slice(1)) {
      box.style.width = `${w}px`;
      const step = { w };
      if (variant === 'sequence') {
        step.atOnce = readBox(box, w, visible);
        step.frames = await frame(); await frame();
        step.after2Frames = readBox(box, w, visible);
        await wait(500);
        step.after500 = readBox(box, w, visible);
      } else if (variant === 'late') {
        await wait(500);
        step.after500 = readBox(box, w, visible);
      } else {
        box.offsetWidth;
        step.forced = readBox(box, w, visible);
        await wait(150);
      }
      delete step.frames;
      steps.push(step);
    }
    box.remove();
    return { visible, variant, steps };
  }

  async function containers() {
    const out = [];
    for (const visible of [true, false]) for (const variant of ['sequence', 'late', 'forced']) out.push(await container(visible, variant));
    return out;
  }

  function sampleOf(el, c) {
    const s = getComputedStyle(el);
    return { display: s.display, opacity: s.opacity, anims: el.getAnimations().length, hit: el.contains(document.elementFromPoint(c.x, c.y)) };
  }

  async function poll(el, c, ms) {
    const t0 = performance.now(), samples = [], ts = [];
    let last = '', first = {};
    while (performance.now() - t0 < ms) {
      const f = await frame();
      if (f != null) ts.push(f);
      const t = round(performance.now() - t0), s = sampleOf(el, c), key = `${s.display}|${s.opacity}|${s.anims}|${s.hit}`;
      if (key !== last) { samples.push({ t, ...s }); last = key; }
      if (s.display === 'none') first.displayNone ??= t;
      if (s.opacity === '0') first.opacity0 ??= t;
      if (!s.hit) first.hitGone ??= t;
      if (s.anims === 0) first.animsEnd ??= t;
    }
    return { frames: stats(ts.slice(1).map((t, i) => t - ts[i])), first, samples, final: samples[samples.length - 1] };
  }

  const VARIANTS = {
    shipped: () => {},
    opacityOnly: (m) => { m.style.transition = 'opacity var(--dur-1) var(--ease-out)'; },
    none: (m) => { m.style.transition = 'none'; },
  };

  async function openMenu(variant, slot) {
    const btn = document.createElement('button'), menu = document.createElement('div');
    btn.className = 'nc-btn'; btn.type = 'button'; btn.textContent = 'Menu';
    btn.style.cssText = `position:fixed;left:${40 + slot * 120}px;top:80px;anchor-name:--wk${slot}`;
    menu.className = 'nc-menu'; menu.id = `wk-menu-${slot}`; menu.popover = 'auto';
    menu.style.cssText = `position-anchor:--wk${slot}`;
    VARIANTS[variant](menu);
    menu.innerHTML = ['Open', 'Rename', 'Delete'].map((t) => `<button type="button" class="nc-menu-item">${t}</button>`).join('');
    btn.setAttribute('popovertarget', menu.id);
    document.body.append(btn, menu);
    btn.click();
    await wait(300);
    const r = menu.getBoundingClientRect(), c = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    const open = { open: menu.matches(':popover-open'), opacity: getComputedStyle(menu).opacity, rect: [round(r.x), round(r.y), round(r.width), round(r.height)] };
    return { btn, menu, c, open };
  }

  async function popoverPolled() {
    const out = [];
    for (const variant of Object.keys(VARIANTS)) {
      for (let rep = 0; rep < 3; rep++) {
        const { btn, menu, c, open } = await openMenu(variant, rep);
        menu.hidePopover();
        out.push({ variant, rep, open, hidden: await poll(menu, c, 3000) });
        btn.remove(); menu.remove();
      }
    }
    return out;
  }

  async function popoverSingle() {
    const out = [];
    for (const variant of Object.keys(VARIANTS)) {
      for (const delay of [200, 1000, 3000]) {
        for (let rep = 0; rep < (variant === 'shipped' ? 3 : 1); rep++) {
          const { btn, menu, c, open } = await openMenu(variant, 0);
          menu.hidePopover();
          await wait(delay);
          out.push({ variant, delay, rep, open, read: sampleOf(menu, c) });
          btn.remove(); menu.remove();
        }
      }
    }
    return out;
  }

  async function dialogPolled() {
    const out = [];
    for (let rep = 0; rep < 3; rep++) {
      const d = document.querySelector('#dlg-cols');
      document.querySelector('#b-cols').click();
      await wait(500);
      const r = d.getBoundingClientRect(), c = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      const open = { open: d.open, opacity: getComputedStyle(d).opacity };
      d.close();
      out.push({ rep, open, hidden: await poll(d, c, 3000) });
    }
    return out;
  }

  const compactS5 = (p) => ({ viewport: p.viewport, features: p.features, coloursChecked: p.colours.checked, coloursBad: p.colours.bad.length, pageOverflow: p.layout.pageOverflow, overflow: p.layout.overflow.length, containers: p.containers, dialog: p.dialog, popoverBelow: p.popoverBelow, popoverFlipped: p.popoverFlipped });

  const stage = async (out, key, fn) => {
    const t0 = performance.now();
    try { out[key] = await fn(); } catch (e) { out[key] = { error: String(e?.stack ?? e) }; }
    out[key + 'Ms'] = Math.round(performance.now() - t0);
  };

  window.wkRun = async (mode) => {
    document.documentElement.dataset.theme = 'ink';
    const out = {};
    await stage(out, 'env', () => env(mode));
    await stage(out, 's5probe', async () => compactS5(await window.nocturneProbe('ink')));
    await stage(out, 'container', containers);
    await stage(out, 'popoverPolled', popoverPolled);
    await stage(out, 'popoverSingle', popoverSingle);
    await stage(out, 'dialogPolled', dialogPolled);
    return out;
  };

  if (new URLSearchParams(location.search).has('top')) {
    (async () => {
      await wait(1500);
      let out;
      try { out = await window.wkRun('top'); } catch (e) { out = { error: String(e?.stack ?? e) }; }
      await post('top', out);
    })();
  }
})();
