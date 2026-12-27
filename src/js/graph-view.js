// Graph canvas: view transform (pan/zoom/fit), layered SVG wires, and editing interactions
// (node drag, marquee, wiring, keyboard) mirroring sections 6 and 7 of the prototype.
import { G, getNode, pinDef, linkTo, addNode, addLink, removeLinkById, removeNode, canLink } from './graph.js';
import { DEFS } from './config.js';
import { RT, buildNode, refreshPins } from './node-dom.js';
import { hooks } from './hooks.js';
import { undo, redo } from './history.js';

const $ = function (id) { return document.getElementById(id); };
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

export const gEl = $('graph'), worldEl = $('world'), wiresEl = $('wires'), nodesEl = $('nodes'), wireHitsEl = $('wireHits');
export const view = { x: 60, y: 40, k: 1 };

let selNodes = {}, selLink = null;
let tmpWire = null; // Wire preview while dragging: { a: {x,y}, b: {x,y}, type }
let hoverLink = null; // Highlighted wire id on hover (hit layer below nodes, visible layer above; toggled by class across both SVGs)
let spaceDown = false;
let panMode = false; // Canvas tool: false = select/marquee, true = pan

/* ======================= View: pan / zoom / fit ======================= */

export function applyView() {
  worldEl.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.k + ')';
  const s = 24 * view.k, p = view.x + 'px ' + view.y + 'px';
  // Canvas grid: fine #191B20 (24 px), coarse #1E2026 (120 px), background #15161A
  gEl.style.backgroundImage =
    'linear-gradient(#191B20 1px, transparent 1px), linear-gradient(90deg, #191B20 1px, transparent 1px),' +
    'linear-gradient(#1E2026 1px, transparent 1px), linear-gradient(90deg, #1E2026 1px, transparent 1px)';
  gEl.style.backgroundSize = s + 'px ' + s + 'px,' + s + 'px ' + s + 'px,' + (s * 5) + 'px ' + (s * 5) + 'px,' + (s * 5) + 'px ' + (s * 5) + 'px';
  gEl.style.backgroundPosition = p + ',' + p + ',' + p + ',' + p;
  $('zoomTxt').textContent = Math.round(view.k * 100) + '%';
}

export function toWorld(cx, cy) {
  const r = gEl.getBoundingClientRect();
  return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k };
}

export function zoomAt(cx, cy, f) {
  const r = gEl.getBoundingClientRect(), px = cx - r.left, py = cy - r.top;
  const nk = clamp(view.k * f, 0.25, 1.8), wx = (px - view.x) / view.k, wy = (py - view.y) / view.k;
  view.k = nk; view.x = px - wx * nk; view.y = py - wy * nk;
  applyView();
  hooks.saveView();
}

/** Zooms around the canvas center (status bar and canvas toolbar zoom buttons). */
export function zoomBy(f) {
  const r = gEl.getBoundingClientRect();
  zoomAt(r.left + r.width / 2, r.top + r.height / 2, f);
}

export function fitView() {
  if (!G.nodes.length) { view.x = 60; view.y = 40; view.k = 1; applyView(); hooks.saveView(); return; }
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  G.nodes.forEach(function (n) {
    const e = RT[n.id].el;
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x + e.offsetWidth); y1 = Math.max(y1, n.y + e.offsetHeight);
  });
  const r = gEl.getBoundingClientRect();
  // Safe margins: 40 px left/right/top and 64 px bottom so the canvas toolbar never covers nodes
  const ML = 40, MR = 40, MT = 40, MB = 64;
  const aw = Math.max(80, r.width - ML - MR), ah = Math.max(80, r.height - MT - MB);
  const k = clamp(Math.min(aw / (x1 - x0), ah / (y1 - y0)), 0.25, 1.0);
  view.k = k;
  view.x = ML + (aw - (x1 - x0) * k) / 2 - x0 * k;
  view.y = MT + (ah - (y1 - y0) * k) / 2 - y0 * k;
  applyView();
  hooks.saveView();
}

/* ======================= Wires SVG (hit layer + visible layer) ======================= */

export function pinPos(nid, key, worldRect) {
  const rt = RT[nid]; if (!rt || !rt.pins[key]) return null;
  const wr = worldRect || worldEl.getBoundingClientRect(), r = rt.pins[key].getBoundingClientRect();
  return { x: (r.left + r.width / 2 - wr.left) / view.k, y: (r.top + r.height / 2 - wr.top) / view.k };
}

export function curve(a, b) {
  const dx = Math.max(50, Math.abs(b.x - a.x) * 0.5);
  return 'M' + a.x + ' ' + a.y + ' C' + (a.x + dx) + ' ' + a.y + ' ' + (b.x - dx) + ' ' + b.y + ' ' + b.x + ' ' + b.y;
}

function setWireHover(id) {
  if (hoverLink === id) return;
  hoverLink = id;
  const prev = wiresEl.querySelector('.w.hov');
  if (prev) prev.classList.remove('hov');
  if (id != null) {
    const el = wiresEl.querySelector('.w[data-link="' + id + '"]');
    if (el) el.classList.add('hov');
  }
  // Dim other wires to .25 while hovering or selecting one (CSS: #wires.has-hl .w:not(.hov):not(.sel))
  wiresEl.classList.toggle('has-hl', hoverLink != null || selLink != null);
}
function hitLinkOf(t) { return t && t.closest ? t.closest('.hit') : null; }
wireHitsEl.addEventListener('pointerover', function (e) {
  const h = hitLinkOf(e.target);
  if (h) setWireHover(h.dataset.link);
});
wireHitsEl.addEventListener('pointerout', function (e) {
  const h = hitLinkOf(e.target), to = hitLinkOf(e.relatedTarget);
  if (h && !to) setWireHover(null);
});

export function updateWires() {
  // Read the world rect once per frame so dragging many nodes does not repeat layout reads.
  const wr = worldEl.getBoundingClientRect();
  let hits = '', html = '';
  G.links.forEach(function (l) {
    const a = pinPos(l.a, 'out:' + l.ap, wr), b = pinPos(l.b, 'in:' + l.bp, wr);
    if (!a || !b) return;
    const d = curve(a, b), type = pinDef(getNode(l.a), l.ap, 'out').type;
    hits += '<path class="hit" data-link="' + l.id + '" d="' + d + '"/>';
    html += '<path class="w t-' + type + (selLink === l.id ? ' sel' : '') + (hoverLink === l.id ? ' hov' : '') + '" data-link="' + l.id + '" d="' + d + '"/>';
  });
  if (tmpWire) html += '<path class="w tmp t-' + tmpWire.type + '" d="' + curve(tmpWire.a, tmpWire.b) + '"/>';
  wireHitsEl.innerHTML = hits;
  wiresEl.innerHTML = html;
  if (hoverLink != null && !wiresEl.querySelector('.w.hov')) hoverLink = null;
  wiresEl.classList.toggle('has-hl', hoverLink != null || selLink != null);
}

let wirePending = false;
export function scheduleWires() {
  if (wirePending) return;
  wirePending = true;
  requestAnimationFrame(function () { wirePending = false; updateWires(); });
}

/* ======================= Selection and rebuild ======================= */

let selNotifyPending = false;
function notifySelection() {
  if (selNotifyPending) return;
  selNotifyPending = true;
  requestAnimationFrame(function () { selNotifyPending = false; hooks.selectionChanged(); });
}

export function getSelectionInfo() {
  return { nodeIds: Object.keys(selNodes).map(Number), linkId: selLink };
}

export function syncSelection() {
  G.nodes.forEach(function (n) { if (RT[n.id]) RT[n.id].el.classList.toggle('sel', !!selNodes[n.id]); });
  notifySelection();
}

export function setSelection(id) {
  selNodes = {};
  if (id) selNodes[id] = 1;
  selLink = null;
  notifySelection();
}

export function resetSelection() {
  selNodes = {};
  selLink = null;
  notifySelection();
}

function selectOnly(id) {
  setSelection(id);
  syncSelection();
  scheduleWires();
}

export function rebuildAll() {
  nodesEl.innerHTML = '';
  Object.keys(RT).forEach(function (k) { delete RT[k]; });
  G.nodes.forEach(buildNode);
  refreshPins();
  updateWires();
  syncSelection();
  $('emptyTip').style.display = G.nodes.length ? 'none' : 'flex';
}

/* ======================= Canvas tools: select/pan, auto arrange, coordinates ======================= */

export function setPanMode(on) {
  panMode = !!on;
  gEl.classList.toggle('pan-mode', panMode);
  if (!spaceDown) gEl.style.cursor = panMode ? 'grab' : '';
}

export function isPanMode() { return panMode; }

/** Auto arrange: three columns (inputs / processing / outputs) on an 8 px grid; later manual drags are preserved. */
const ARRANGE_ORDER = { terrain: 10, shape: 20, noise: 21, paint: 22, trans: 30, tex: 31, fill: 40, maskop: 41, blend: 42, layer: 43, mapout: 60, atlasout: 61 };

export function arrangePositions() {
  const cols = [[], [], []];
  G.nodes.forEach(function (n) {
    const c = n.type === 'mapout' || n.type === 'atlasout' ? 2 : (DEFS[n.type].ins.length === 0 ? 0 : 1);
    cols[c].push(n);
  });
  const X0 = 40, GAP_X = 96, GAP_Y = 16, Y0 = 32;
  let x = X0;
  cols.forEach(function (col) {
    col.sort(function (a, b) {
      const oa = ARRANGE_ORDER[a.type] == null ? 50 : ARRANGE_ORDER[a.type];
      const ob = ARRANGE_ORDER[b.type] == null ? 50 : ARRANGE_ORDER[b.type];
      return oa - ob || a.y - b.y || a.x - b.x || a.id - b.id;
    });
    let y = Y0, maxW = 0;
    col.forEach(function (n) {
      const rt = RT[n.id], w = DEFS[n.type].w, h = rt && rt.el ? rt.el.offsetHeight : 140;
      n.x = Math.round(x / 8) * 8;
      n.y = Math.round(y / 8) * 8;
      y = n.y + Math.ceil(h / 8) * 8 + GAP_Y;
      maxW = Math.max(maxW, w);
    });
    x = Math.round((x + maxW + GAP_X) / 8) * 8;
  });
}

export function applyNodePositions() {
  G.nodes.forEach(function (n) {
    const rt = RT[n.id];
    if (rt && rt.el) { rt.el.style.left = n.x + 'px'; rt.el.style.top = n.y + 'px'; }
  });
}

/** Canvas toolbar "auto arrange" button: arrange, fit view, commit history. */
export function autoArrange() {
  if (!G.nodes.length) return;
  arrangePositions();
  applyNodePositions();
  updateWires();
  fitView();
  hooks.markDirty();
  hooks.commit();
}

/* ======================= Editing interactions ======================= */

function interactive(t) { return !!t.closest('input,select,button,textarea,label,canvas.paint'); }

// Suppress the browser context menu across the whole window. Right-click opens the add-node menu
// on pointerup, and on Windows the contextmenu event fires after pointerup, when the menu already
// sits under the cursor, so a listener on the canvas element alone never receives it.
document.addEventListener('contextmenu', function (e) { e.preventDefault(); });

// Status bar canvas coordinates (world space, rounded to whole pixels)
let lastCoordTxt = '';
gEl.addEventListener('pointermove', function (e) {
  const w = toWorld(e.clientX, e.clientY), txt = 'x ' + Math.round(w.x) + ' · y ' + Math.round(w.y);
  if (txt === lastCoordTxt) return;
  lastCoordTxt = txt;
  const el = $('sbCoords');
  if (el) el.textContent = txt;
});
gEl.addEventListener('pointerleave', function () {
  lastCoordTxt = '';
  const el = $('sbCoords');
  if (el) el.textContent = '—';
});

gEl.addEventListener('pointerdown', function (e) {
  const t = e.target;
  // The canvas toolbar is an overlay: it must not start panning, marquee selection or node dragging
  if (t.closest && t.closest('.cv-tools')) return;
  hooks.closeMenu();
  gEl.focus({ preventScroll: true });

  if (e.button === 1 || e.button === 2 || (e.button === 0 && spaceDown) || (e.button === 0 && panMode && !(t.closest && t.closest('.pin')))) { startPan(e); e.preventDefault(); return; }
  if (e.button !== 0) return;

  const pin = t.closest && t.closest('.pin');
  if (pin) { startWire(e, pin); e.preventDefault(); return; }

  const hit = t.closest && t.closest('.hit');
  if (hit) {
    selLink = +hit.dataset.link; selNodes = {}; syncSelection(); updateWires();
    if (e.altKey) {
      removeLinkById(selLink); selLink = null;
      refreshPins(); updateWires(); notifySelection(); hooks.markDirty(); hooks.commit();
    }
    e.preventDefault(); return;
  }

  const nodeEl = t.closest && t.closest('.node');
  if (nodeEl) {
    const id = +nodeEl.dataset.id;
    if (interactive(t)) { if (!selNodes[id]) selectOnly(id); return; }
    startNodeDrag(e, id); e.preventDefault(); return;
  }
  startMarquee(e); e.preventDefault();
});

gEl.addEventListener('dblclick', function (e) {
  if (e.target.closest('.node') || e.target.closest('.hit')) return;
  hooks.openMenu(e.clientX, e.clientY, {});
});

gEl.addEventListener('wheel', function (e) {
  e.preventDefault();
  zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
}, { passive: false });

/** Global drag tracking: after pointerdown, listens on window for pointermove / pointerup / pointercancel. */
export function track(move, up) {
  function m(e) { move(e); }
  function u(e) {
    window.removeEventListener('pointermove', m);
    window.removeEventListener('pointerup', u);
    window.removeEventListener('pointercancel', u);
    up(e);
  }
  window.addEventListener('pointermove', m);
  window.addEventListener('pointerup', u);
  window.addEventListener('pointercancel', u);
}

/* ---- Pan (middle button / right button / Space + left button) ---- */
function startPan(e) {
  const sx = e.clientX, sy = e.clientY, vx = view.x, vy = view.y, btn = e.button;
  let moved = false;
  gEl.style.cursor = 'grabbing';
  track(function (ev) {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
    view.x = vx + dx; view.y = vy + dy; applyView();
  }, function (ev) {
    gEl.style.cursor = '';
    if (btn === 2 && !moved) hooks.openMenu(ev.clientX, ev.clientY, {});
    else hooks.saveView();
  });
}

/* ---- Marquee selection (Shift adds to the current selection) ---- */
function startMarquee(e) {
  const r0 = gEl.getBoundingClientRect(), sx = e.clientX, sy = e.clientY, mq = $('marq');
  let moved = false;
  const base = e.shiftKey ? Object.assign({}, selNodes) : {};
  if (!e.shiftKey) { selNodes = {}; selLink = null; syncSelection(); updateWires(); }
  track(function (ev) {
    const x0 = Math.min(sx, ev.clientX), y0 = Math.min(sy, ev.clientY), x1 = Math.max(sx, ev.clientX), y1 = Math.max(sy, ev.clientY);
    if (x1 - x0 + y1 - y0 > 4) moved = true;
    if (!moved) return;
    mq.style.display = 'block';
    mq.style.left = (x0 - r0.left) + 'px'; mq.style.top = (y0 - r0.top) + 'px';
    mq.style.width = (x1 - x0) + 'px'; mq.style.height = (y1 - y0) + 'px';
    const sel = Object.assign({}, base);
    G.nodes.forEach(function (n) {
      const b = RT[n.id].el.getBoundingClientRect();
      if (b.right > x0 && b.left < x1 && b.bottom > y0 && b.top < y1) sel[n.id] = 1;
    });
    selNodes = sel; syncSelection();
  }, function () { mq.style.display = 'none'; });
}

/* ---- Node dragging (8 px snapping, moves every selected node) ---- */
function startNodeDrag(e, id) {
  if (e.shiftKey) { if (selNodes[id]) delete selNodes[id]; else selNodes[id] = 1; selLink = null; }
  else if (!selNodes[id]) { selNodes = {}; selNodes[id] = 1; selLink = null; }
  syncSelection(); updateWires();
  const ids = Object.keys(selNodes).map(Number), start = {}, sx = e.clientX, sy = e.clientY;
  let moved = false;
  ids.forEach(function (i) { const n = getNode(i); start[i] = { x: n.x, y: n.y }; });
  track(function (ev) {
    const dx = (ev.clientX - sx) / view.k, dy = (ev.clientY - sy) / view.k;
    if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
    if (!moved) return;
    ids.forEach(function (i) {
      const n = getNode(i);
      n.x = Math.round((start[i].x + dx) / 8) * 8;
      n.y = Math.round((start[i].y + dy) / 8) * 8;
      RT[i].el.style.left = n.x + 'px'; RT[i].el.style.top = n.y + 'px';
    });
    scheduleWires();
  }, function () {
    if (moved) hooks.commit();
    else if (!e.shiftKey && ids.length > 1) selectOnly(id);
  });
}

/* ---- Wiring (drag a pin, drop on a node to auto-connect, drag from an input to rewire; canLink prevents cycles) ---- */
function compatiblePins(anchor) {
  const out = [];
  G.nodes.forEach(function (n) {
    const rt = RT[n.id];
    Object.keys(rt.pins).forEach(function (k) {
      const el = rt.pins[k], dir = el.dataset.dir;
      let ok = false;
      if (dir !== anchor.dir && n.id !== anchor.node && el.dataset.type === anchor.type) {
        ok = anchor.dir === 'out' ? canLink(anchor.node, anchor.pin, n.id, el.dataset.pin)
                                  : canLink(n.id, el.dataset.pin, anchor.node, anchor.pin);
      }
      out.push({ el: el, ok: ok });
    });
  });
  return out;
}

function startWire(e, pinEl) {
  const nid = +pinEl.closest('.node').dataset.id, pid = pinEl.dataset.pin, dir = pinEl.dataset.dir, type = pinEl.dataset.type;
  let anchor = { node: nid, pin: pid, dir: dir, type: type }, detached = false;
  if (dir === 'in') {
    const l = linkTo(nid, pid);
    if (l) {
      anchor = { node: l.a, pin: l.ap, dir: 'out', type: type };
      removeLinkById(l.id); detached = true;
      refreshPins(); hooks.markDirty();
    }
  }
  const marks = compatiblePins(anchor);
  marks.forEach(function (m) { m.el.classList.add(m.ok ? 'ok' : 'no'); });
  function setTmp(ev) {
    const w = toWorld(ev.clientX, ev.clientY), a = pinPos(anchor.node, anchor.dir + ':' + anchor.pin);
    tmpWire = anchor.dir === 'out' ? { a: a, b: w, type: type } : { a: w, b: a, type: type };
    updateWires();
  }
  setTmp(e);
  track(setTmp, function (ev) {
    marks.forEach(function (m) { m.el.classList.remove('ok'); m.el.classList.remove('no'); });
    tmpWire = null;
    const target = document.elementFromPoint(ev.clientX, ev.clientY);
    let changed = detached;
    const pe = target && target.closest ? target.closest('.pin') : null;
    const ne = target && target.closest ? target.closest('.node') : null;
    if (pe) { changed = connectAnchor(anchor, pe) || changed; }
    else if (ne) { changed = autoConnect(anchor, +ne.dataset.id) || changed; }
    else if (target && gEl.contains(target) && !detached) {
      refreshPins(); updateWires();
      hooks.openMenu(ev.clientX, ev.clientY, { anchor: anchor });
      return;
    }
    refreshPins(); updateWires();
    if (changed) { hooks.markDirty(); hooks.commit(); }
  });
}

function connectAnchor(anchor, pinEl) {
  const tn = +pinEl.closest('.node').dataset.id, tp = pinEl.dataset.pin, td = pinEl.dataset.dir;
  if (td === anchor.dir) return false;
  return anchor.dir === 'out' ? addLink(anchor.node, anchor.pin, tn, tp) : addLink(tn, tp, anchor.node, anchor.pin);
}

function autoConnect(anchor, nid) {
  const n = getNode(nid), def = DEFS[n.type], list = anchor.dir === 'out' ? def.ins : def.outs;
  let free = null, any = null;
  list.forEach(function (p) {
    if (p.type !== anchor.type) return;
    if (!any) any = p;
    if (!free && (anchor.dir === 'in' || !linkTo(nid, p.id))) free = p;
  });
  const p = free || any;
  if (!p) return false;
  return anchor.dir === 'out' ? addLink(anchor.node, anchor.pin, nid, p.id) : addLink(nid, p.id, anchor.node, anchor.pin);
}

/* ---- Keyboard ---- */
window.addEventListener('keydown', function (e) {
  const tag = e.target && e.target.tagName;
  const typing = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
  if (e.code === 'Space' && !typing) {
    spaceDown = true; gEl.style.cursor = 'grab';
    if (e.target === gEl || e.target === document.body) e.preventDefault();
  }
  if (typing) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (mod && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    selNodes = {}; G.nodes.forEach(function (n) { selNodes[n.id] = 1; }); selLink = null;
    syncSelection(); updateWires(); return;
  }
  if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelection(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelection(); return; }
  if (e.key.toLowerCase() === 'f' && !mod) { fitView(); return; }
  if (e.key === 'Escape') { hooks.closeMenu(); selectOnly(0); }
});
window.addEventListener('keyup', function (e) {
  if (e.code === 'Space') { spaceDown = false; gEl.style.cursor = ''; }
});

function deleteSelection() {
  const ids = Object.keys(selNodes).map(Number);
  let changed = false;
  if (selLink) { removeLinkById(selLink); selLink = null; changed = true; }
  ids.forEach(function (id) { removeNode(id); changed = true; });
  selNodes = {};
  notifySelection();
  if (changed) { rebuildAll(); hooks.markDirty(); hooks.commit(); }
}

function duplicateSelection() {
  const ids = Object.keys(selNodes).map(Number);
  if (!ids.length) return;
  const map = {}, fresh = {};
  ids.forEach(function (id) {
    const n = getNode(id), c = addNode(n.type, n.x + 40, n.y + 40, JSON.parse(JSON.stringify(n.data)));
    map[id] = c.id; fresh[c.id] = 1;
  });
  G.links.slice().forEach(function (l) { if (map[l.a] && map[l.b]) addLink(map[l.a], l.ap, map[l.b], l.bp); });
  selNodes = fresh;
  rebuildAll(); hooks.markDirty(); hooks.commit();
}
