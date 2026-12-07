// In-page probe, shared by Playwright (S5) and the WKWebView window (S2): nocturneProbe(theme) -> JSON.
(() => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const round = (n) => Math.round(n * 10) / 10;
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height) }; };

  const FEATURES = {
    lightDark: () => CSS.supports('color', 'light-dark(red,blue)'),
    oklch: () => CSS.supports('color', 'oklch(.5 .1 200)'),
    container: () => CSS.supports('container-type', 'inline-size'),
    has: () => CSS.supports('selector(:has(a))'),
    popover: () => 'popover' in HTMLElement.prototype,
    positionArea: () => CSS.supports('position-area', 'block-end'),
    positionTry: () => CSS.supports('position-try-fallbacks', 'flip-block'),
    allowDiscrete: () => CSS.supports('transition-behavior', 'allow-discrete'),
    startingStyle: () => 'CSSStartingStyleRule' in window,
    viewTransition: () => 'startViewTransition' in document,
  };

  /** Splits light-dark(A,B) at its top-level comma. */
  function branches(value) {
    const inner = value.trim().match(/^light-dark\(([\s\S]*)\)$/)?.[1];
    if (!inner) return null;
    let depth = 0;
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === '(') depth++;
      else if (inner[i] === ')') depth--;
      else if (inner[i] === ',' && depth === 0) return [inner.slice(0, i), inner.slice(i + 1)];
    }
    return null;
  }

  async function colours(theme) {
    const css = await (await fetch('nc/tokens.css')).text();
    const tokens = [...css.matchAll(/(--[\w-]+):(light-dark\((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\))/g)];
    const a = document.body.appendChild(document.createElement('i')), b = document.body.appendChild(document.createElement('i'));
    const bad = [];
    let checked = 0;
    const seen = new Set();
    for (const [, name, value] of tokens) {
      const pair = branches(value);
      if (!pair || seen.has(name)) continue;
      seen.add(name);
      a.style.color = ''; b.style.color = '';
      a.style.color = `var(${name})`;
      b.style.color = theme === 'paper' ? pair[0] : pair[1];
      const got = getComputedStyle(a).color, want = getComputedStyle(b).color;
      checked++;
      if (got !== want) bad.push({ name, got, want });
    }
    const bg = getComputedStyle(document.body).backgroundColor;
    a.remove(); b.remove();
    return { checked, bad, bodyBackground: bg };
  }

  async function dialog() {
    document.querySelector('#b-cols').click();
    await wait(500);
    const d = document.querySelector('#dlg-cols'), r = rect(d), s = getComputedStyle(d);
    const hit = document.elementFromPoint(r.x + r.w / 2, r.y + r.h / 2);
    const outside = document.elementFromPoint(3, 3);
    const out = {
      modal: d.matches(':modal'), rect: r, opacity: s.opacity,
      offCentreX: round(Math.abs(r.x + r.w / 2 - document.documentElement.clientWidth / 2)),
      offCentreY: round(Math.abs(r.y + r.h / 2 - innerHeight / 2)),
      inside: r.x >= 0 && r.y >= 0 && r.x + r.w <= innerWidth && r.y + r.h <= innerHeight,
      onTop: d.contains(hit), pageInert: outside === d || outside === document.documentElement || outside === document.body || outside === null,
      backdrop: getComputedStyle(d, '::backdrop').opacity, bodyScrollsX: d.querySelector('.nc-dialog-body').scrollWidth - d.querySelector('.nc-dialog-body').clientWidth,
    };
    d.close();
    await wait(300);
    out.closed = !d.open && getComputedStyle(d).display === 'none';
    out.ok = out.modal && out.offCentreX <= 2 && out.offCentreY <= 2 && out.inside && out.onTop && out.pageInert && out.opacity === '1' && out.backdrop === '1' && out.bodyScrollsX <= 1 && out.closed;
    return out;
  }

  async function popover(place) {
    const btn = document.createElement('button'), menu = document.createElement('div');
    btn.className = 'nc-btn'; btn.type = 'button'; btn.textContent = 'Menu';
    btn.style.cssText = `position:fixed;left:40px;${place === 'bottom' ? 'bottom:10px' : 'top:80px'};anchor-name:--spike`;
    menu.className = 'nc-menu'; menu.id = 'spike-menu'; menu.popover = 'auto';
    menu.style.cssText = 'position-anchor:--spike';
    menu.innerHTML = ['Open', 'Rename', 'Delete'].map((t) => `<button type="button" class="nc-menu-item">${t}</button>`).join('');
    btn.setAttribute('popovertarget', menu.id);
    document.body.append(btn, menu);
    btn.click();
    if (!CSS.supports('position-area', 'block-end')) {   // the script fallback of popover-menu.js
      const r = btn.getBoundingClientRect(), m = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(4, Math.min(r.left, innerWidth - m.width - 4))}px`;
      menu.style.top = `${r.bottom + m.height > innerHeight ? r.top - m.height : r.bottom}px`;
    }
    await wait(300);
    const b = rect(btn), m = rect(menu);
    const gap = place === 'bottom' ? b.y - (m.y + m.h) : m.y - (b.y + b.h);
    const hit = document.elementFromPoint(m.x + m.w / 2, m.y + m.h / 2);
    const out = { open: menu.matches(':popover-open'), button: b, menu: m, gap: round(gap), leftDelta: round(Math.abs(m.x - b.x)), onTop: menu.contains(hit), opacity: getComputedStyle(menu).opacity };
    menu.hidePopover();
    await wait(200);
    out.closed = getComputedStyle(menu).display === 'none';
    out.ok = out.open && out.gap >= -1 && out.gap <= 12 && out.leftDelta <= 2 && out.onTop && out.opacity === '1' && out.closed;
    btn.remove(); menu.remove();
    return out;
  }

  function containers() {
    const box = document.body.appendChild(document.createElement('div'));
    box.className = 'nc-cq'; box.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden';
    box.innerHTML = '<span class="nc-hide-narrow">x</span><div class="nc-md" data-show="list"><div class="nc-md-list">a</div><div class="nc-md-detail">b</div></div>';
    const at = (w) => { box.style.width = `${w}px`; return { hide: getComputedStyle(box.firstChild).display, detail: getComputedStyle(box.querySelector('.nc-md-detail')).display }; };
    const out = { w400: at(400), w440: at(440), w700: at(700), w740: at(740) };
    box.remove();
    out.ok = out.w400.hide === 'none' && out.w440.hide !== 'none' && out.w700.detail === 'none' && out.w740.detail !== 'none';
    return out;
  }

  const path = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 5; e = e.parentElement) {
      if (e.id && !/[0-9]/.test(e.id)) {   // ids with digits can be random per load
        parts.unshift(`#${e.id}`); break; }
      const n = [...(e.parentElement?.children ?? [])].indexOf(e);
      parts.unshift(`${e.localName}${e.classList[0] ? `.${e.classList[0]}` : ''}[${n}]`);
    }
    return parts.join('>');
  };

  function layout() {
    const root = document.documentElement;
    const overflow = [], boxes = {};
    for (const el of document.querySelectorAll('.nc-shell *')) {
      if (el.closest('svg') && el.localName !== 'svg') continue;
      if (el.closest('.nc-sr')) continue;
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.display === 'contents' || s.display === 'inline') continue;
      const moving = s.overflowX !== 'visible' && el.getAnimations({ subtree: true }).length > 0;   // a clipped sliding bar is not a break
      if (!moving && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) overflow.push({ path: path(el), by: el.scrollWidth - el.clientWidth, css: s.overflowX, ellipsis: s.textOverflow === 'ellipsis' });
      if (/(^| )(nc-|mc-)/.test(el.className?.baseVal ?? el.className)) boxes[path(el)] = rect(el);
    }
    return { pageOverflow: root.scrollWidth - root.clientWidth, overflow, boxes };
  }

  window.nocturneProbe = async (theme) => {
    document.documentElement.dataset.theme = theme;
    scrollTo(0, 0); document.querySelector('.nc-main')?.scrollTo(0, 0);
    await wait(700);
    return {
      viewport: { w: innerWidth, h: innerHeight, client: document.documentElement.clientWidth },
      features: Object.fromEntries(Object.entries(FEATURES).map(([k, f]) => [k, f()])),
      colours: await colours(theme), layout: layout(), containers: containers(),
      dialog: await dialog(), popoverBelow: await popover('top'), popoverFlipped: await popover('bottom'),
    };
  };
})();
