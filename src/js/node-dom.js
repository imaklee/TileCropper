// Node DOM: node cards, property controls, isometric thumbnails and the paint-mask canvas.
import { DEFS, KINDS, KCOL } from './config.js';
import { G, getNode } from './graph.js';
import { hooks } from './hooks.js';
import { t } from './i18n.js';

const $ = function (id) { return document.getElementById(id); };

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

export const RT = {}; // Runtime DOM references per node id.

export function isoGeom() { return { cw: 22, ch: 11 }; }

export function isoCenter(x, y) {
  const g = isoGeom();
  return [g.cw * 2.5 + (x - y) * g.cw / 2, g.ch / 2 + (x + y) * g.ch / 2];
}

export function drawIso(cv, colorOf, hoverIdx) {
  const g = isoGeom(), dpr = 2, W = g.cw * 5, H = g.ch * 5;
  if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px'; }
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, H);
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
    const p = isoCenter(x, y), cx = p[0], cy = p[1], hw = g.cw / 2 - 0.6, hh = g.ch / 2 - 0.3;
    c.beginPath();
    c.moveTo(cx, cy - hh); c.lineTo(cx + hw, cy); c.lineTo(cx, cy + hh); c.lineTo(cx - hw, cy); c.closePath();
    c.fillStyle = colorOf(y * 5 + x);
    c.fill();
    if (hoverIdx === y * 5 + x) { c.strokeStyle = 'rgba(217,221,229,.85)'; c.lineWidth = 1.4; c.stroke(); }
  }
}

/** Wraps a select in a 28px box with a 12px Tabler chevron-down icon. */
export function selWrap(select) {
  const w = el('span', 'selwrap');
  w.appendChild(select);
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '12'); svg.setAttribute('height', '12');
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('class', 'chev'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('data-icon', 'tabler:chevron-down');
  const p = document.createElementNS(NS, 'path'); p.setAttribute('d', 'M6 9l6 6l6 -6');
  svg.appendChild(p); w.appendChild(svg);
  return w;
}

export function isoHit(cv, e) {
  const g = isoGeom(), r = cv.getBoundingClientRect();
  const px = (e.clientX - r.left) * (g.cw * 5 / r.width), py = (e.clientY - r.top) * (g.ch * 5 / r.height);
  const u = (px - g.cw * 2.5) / (g.cw / 2), v = (py - g.ch / 2) / (g.ch / 2);
  const x = Math.round((u + v) / 2), y = Math.round((v - u) / 2);
  if (x < 0 || x > 4 || y < 0 || y > 4) return -1;
  return y * 5 + x;
}

export function paintRange(r) {
  r.style.setProperty('--p', ((r.value - r.min) / (r.max - r.min) * 100) + '%');
}

export function titleOf(n) {
  return n.type === 'terrain' ? t('地形 · %s', t(KINDS[n.data.kind])) : t(DEFS[n.type].title);
}

export function prow(label, ctl) {
  const r = el('div', 'prow');
  if (label) r.appendChild(el('span', 'pl2', label));
  const c = el('div', 'ctl');
  c.appendChild(ctl.length ? ctl[0] : ctl);
  if (ctl.length > 1) for (let i = 1; i < ctl.length; i++) c.appendChild(ctl[i]);
  r.appendChild(c);
  return r;
}

export function buildProp(n, rt, body, p) {
  const d = n.data;
  if (p.t === 'select') {
    const s = el('select');
    p.opts.forEach(function (o, i) { s.add(new Option(t(o), i)); });
    s.value = d[p.k];
    s.addEventListener('change', function () {
      d[p.k] = +s.value;
      if (n.type === 'terrain' && p.k === 'kind') {
        d.color = KCOL[d.kind];
        rt.inputs.color.value = d.color;
        rt.dot.style.background = d.color;
        rt.title.textContent = titleOf(n);
      }
      hooks.markDirty();
      hooks.commit();
    });
    rt.inputs[p.k] = s;
    body.appendChild(prow(t(p.label), [selWrap(s)]));
  } else if (p.t === 'color') {
    const c = el('input'); c.type = 'color'; c.value = d[p.k];
    c.addEventListener('input', function () { d[p.k] = c.value; if (rt.dot) rt.dot.style.background = c.value; hooks.markDirty(); });
    c.addEventListener('change', function () { hooks.commit(); });
    rt.inputs[p.k] = c;
    body.appendChild(prow(t(p.label), [c]));
  } else if (p.t === 'range') {
    const r = el('input'); r.type = 'range'; r.min = p.min; r.max = p.max; r.step = p.step; r.value = d[p.k];
    const v = el('span', 'val', (+d[p.k]).toFixed(p.dec));
    paintRange(r);
    r.addEventListener('input', function () { d[p.k] = parseFloat(r.value); v.textContent = (+r.value).toFixed(p.dec); paintRange(r); hooks.markDirty(); });
    r.addEventListener('change', function () { hooks.commit(); });
    rt.inputs[p.k] = r;
    body.appendChild(prow(t(p.label), [r, v]));
  } else if (p.t === 'check') {
    const lab = el('label', 'chk'), cb = el('input'); cb.type = 'checkbox'; cb.checked = !!d[p.k];
    lab.appendChild(cb); lab.appendChild(el('span', 'box'));
    cb.addEventListener('change', function () { d[p.k] = cb.checked ? 1 : 0; hooks.markDirty(); hooks.commit(); });
    body.appendChild(prow(t(p.label), [lab]));
  } else if (p.t === 'seed') {
    const num = el('input'); num.type = 'number'; num.step = 1; num.value = d.seed;
    const dice = el('button', 'nbtn');
    dice.dataset.act = 'seed';
    dice.title = t('随机种子'); dice.setAttribute('aria-label', t('随机种子'));
    dice.style.flex = 'none'; dice.style.padding = '0 6px';
    dice.innerHTML = '<svg data-icon="tabler:dice-5" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3m0 2a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z"/><circle cx="8.5" cy="8.5" r=".5" fill="currentColor"/><circle cx="15.5" cy="8.5" r=".5" fill="currentColor"/><circle cx="15.5" cy="15.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="15.5" r=".5" fill="currentColor"/><circle cx="12" cy="12" r=".5" fill="currentColor"/></svg>';
    num.addEventListener('change', function () { d.seed = Math.floor(+num.value || 0); num.value = d.seed; hooks.markDirty(); hooks.commit(); });
    dice.addEventListener('click', function () { d.seed = Math.floor(Math.random() * 9999); num.value = d.seed; hooks.markDirty(); hooks.commit(); });
    body.appendChild(prow(t(p.label), [num, dice]));
  } else if (p.t === 'paint') {
    const wrap = el('div', 'thumbwrap'), cv = el('canvas', 'iso paint');
    wrap.appendChild(cv); body.appendChild(wrap);
    rt.thumb = cv; rt.paint = true;
    let painting = false, val = 1, hover = -1;
    function redraw() { drawIso(cv, function (i) { return d.cells[i] ? '#C08A95' : '#2B2E36'; }, hover); }
    rt.redraw = redraw;
    cv.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      const i = isoHit(cv, e); if (i < 0) return;
      painting = true; val = d.cells[i] ? 0 : 1; d.cells[i] = val;
      try { cv.setPointerCapture(e.pointerId); } catch (x) {}
      redraw(); hooks.markDirty(); e.stopPropagation();
    });
    cv.addEventListener('pointermove', function (e) {
      const i = isoHit(cv, e);
      if (painting && i >= 0 && d.cells[i] !== val) { d.cells[i] = val; hooks.markDirty(); }
      if (i !== hover || painting) { hover = i; redraw(); }
    });
    cv.addEventListener('pointerleave', function () { hover = -1; redraw(); });
    cv.addEventListener('pointerup', function () { if (painting) { painting = false; hooks.commit(); } });
    const btns = el('div', 'nbtns');
    [['清空', function () { for (let i = 0; i < 25; i++) d.cells[i] = 0; }, ' danger'],
     ['填满', function () { for (let i = 0; i < 25; i++) d.cells[i] = 1; }, ''],
     ['反相', function () { for (let i = 0; i < 25; i++) d.cells[i] ^= 1; }, '']].forEach(function (b) {
      const bt = el('button', 'nbtn' + b[2], t(b[0]));
      bt.addEventListener('click', function () { b[1](); redraw(); hooks.markDirty(); hooks.commit(); });
      btns.appendChild(bt);
    });
    body.appendChild(btns);
  } else if (p.t === 'buttons') {
    const row = el('div', 'nbtns');
    p.list.forEach(function (b) {
      const bt = el('button', 'nbtn' + (b.pri ? ' pri' : ''), t(b.label));
      bt.dataset.act = b.act;
      bt.addEventListener('click', function () { hooks.exportNode(b.act, n); });
      row.appendChild(bt);
    });
    body.appendChild(row);
  } else if (p.t === 'note') {
    rt.note = el('div', 'nnote', t('背景透明；使用已连接的过渡与质感。'));
    body.appendChild(rt.note);
  }
}

export function buildNode(n) {
  const def = DEFS[n.type], rt = { inputs: {}, pins: {} };
  const node = el('div', 'node cat-' + def.cat);
  node.dataset.id = n.id;
  node.style.width = def.w + 'px';
  node.style.left = n.x + 'px'; node.style.top = n.y + 'px';
  rt.el = node;

  const head = el('div', 'nh');
  // Every node header has a 6px category dot; terrain nodes override it with their own color.
  rt.dot = el('span', 'dot');
  if (n.type === 'terrain') rt.dot.style.background = n.data.color;
  head.appendChild(rt.dot);
  rt.title = el('span', 'nt', titleOf(n));
  head.appendChild(rt.title);
  // Warning icon: Tabler alert-triangle (14px, 1.5 stroke) instead of colored emoji.
  rt.warn = el('span', 'warn');
  rt.warn.innerHTML = '<svg data-icon="tabler:alert-triangle" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4"/><path d="M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0z"/><path d="M12 16h.01"/></svg>';
  rt.warn.hidden = true;
  head.appendChild(rt.warn);
  node.appendChild(head);

  // Pin rows.
  const np = el('div', 'np' + (def.outs.length && def.ins.length ? '' : ' one'));
  const colIn = el('div'), colOut = el('div');
  def.ins.forEach(function (p) {
    const row = el('div', 'pin-row in');
    const dot = el('span', 'pin t-' + p.type);
    dot.dataset.pin = p.id; dot.dataset.dir = 'in'; dot.dataset.type = p.type;
    row.appendChild(dot); row.appendChild(el('span', '', t(p.label)));
    colIn.appendChild(row); rt.pins['in:' + p.id] = dot;
  });
  def.outs.forEach(function (p) {
    const row = el('div', 'pin-row out');
    const dot = el('span', 'pin t-' + p.type);
    dot.dataset.pin = p.id; dot.dataset.dir = 'out'; dot.dataset.type = p.type;
    row.appendChild(el('span', '', t(p.label))); row.appendChild(dot);
    colOut.appendChild(row); rt.pins['out:' + p.id] = dot;
  });
  if (def.ins.length) np.appendChild(colIn);
  if (def.outs.length) np.appendChild(colOut);
  if (def.ins.length || def.outs.length) node.appendChild(np);

  // Properties and thumbnail.
  const body = el('div', 'nb');
  def.props.forEach(function (p) { buildProp(n, rt, body, p); });
  if (def.thumb) {
    const tw = el('div', 'thumbwrap'), cv = el('canvas', 'iso');
    tw.appendChild(cv); body.appendChild(tw); rt.thumb = cv;
  }
  node.appendChild(body);
  $('nodes').appendChild(node);
  RT[n.id] = rt;
  return node;
}

export function refreshPins() {
  const on = {};
  G.links.forEach(function (l) { on['out:' + l.a + ':' + l.ap] = 1; on['in:' + l.b + ':' + l.bp] = 1; });
  G.nodes.forEach(function (n) {
    const rt = RT[n.id]; if (!rt) return;
    Object.keys(rt.pins).forEach(function (k) {
      const parts = k.split(':');
      rt.pins[k].classList.toggle('on', !!on[parts[0] + ':' + n.id + ':' + parts[1]]);
    });
  });
}

/** Refreshes node warnings and thumbnails after evaluation. */
export function updateNodeVisuals(C) {
  G.nodes.forEach(function (n) {
    const rt = RT[n.id]; if (!rt) return;
    const w = C.warns[n.id];
    rt.warn.hidden = !w; rt.warn.title = w ? w.join('\n') : '';
    if (rt.thumb) {
      const v = C.cache[n.id];
      if (rt.paint) rt.redraw();
      else if (DEFS[n.type].thumb === 'mask') drawIso(rt.thumb, function (i) { return v && v[i] ? '#C08A95' : '#2B2E36'; });
      else drawIso(rt.thumb, function (i) {
        const id = v ? v[i] : -1, t2 = id >= 0 ? getNode(id) : null;
        return t2 ? t2.data.color : '#23262D';
      });
    }
  });
}
