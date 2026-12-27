// Preview panel (top-right): WebGL context, view modes, preview zoom, hover hints,
// tile hover/selection highlight layers and ResizeObserver.
import { createRenderer, renderPreview as drawPreview, layout } from './gl-renderer.js';
import { KINDS, refBit } from './config.js';
import { hooks } from './hooks.js';
import { t } from './i18n.js';

const $ = function (id) { return document.getElementById(id); };

const canvas = $('gl'), box = $('box');

export const state = {
  mode: 0,            // 0 compare / 1 16 masks / 2 map only
  hover: null,        // Hovered map cell [gx, gy] (sent to WebGL u_hover)
  hoverTile: null,    // Hovered mask tile [x, y]
  selTile: null,      // Selected mask tile [x, y]
  pzoom: 1,           // Preview zoom (0.5..2.5, 1 = fit)
  compiled: null
};

let R = null, glErrRaw = '';
try {
  R = createRenderer(canvas, { antialias: false, alpha: false });
} catch (err) {
  glErrRaw = err && err.message ? err.message : String(err);
}
let glNoWebGL = !R && !glErrRaw;

function glFailText() {
  if (R) return '';
  if (glErrRaw) return t('着色器编译失败：%s', glErrRaw);
  if (glNoWebGL) return t('当前浏览器不支持 WebGL。');
  return '';
}

let onDirty = function () {};
let inited = false;

function slotName(i) {
  const s = state.compiled.slots[i];
  return s ? t(KINDS[s.kind]) : '—';
}

function curLayout() {
  return layout(canvas.width, canvas.height, state.mode, state.pzoom || 1);
}

export function mapCell(px) {
  if (state.mode === 1 || !state.compiled || !state.compiled.map) return null;
  const m = curLayout().map;
  const sx = (px[0] - m[0]) / m[2], sy = (px[1] - m[1]) / m[3], gx = 0.5 * (sx + sy), gy = 0.5 * (sy - sx);
  if (gx < 0 || gx > 4 || gy < 0 || gy > 4) return null;
  return [Math.min(4, Math.round(gx)), Math.min(4, Math.round(gy))];
}

export function atlasCell(px) {
  if (state.mode === 2 || !state.compiled || !state.compiled.atlas) return null;
  const a = curLayout().atl;
  const gx = (px[0] - a[0]) / a[2] + 2, gy = (px[1] - a[1]) / a[3] + 2, cx = Math.floor(gx), cy = Math.floor(gy);
  if (cx < 0 || cx > 3 || cy < 0 || cy > 3) return null;
  const lx = (gx - cx) * 2.2 - 1.1, ly = (gy - cy) * 2.2 - 1.1;
  if (Math.abs(lx) + Math.abs(ly) > 1) return null;
  return [cx, cy];
}

function toDevice(e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height];
}

export function renderPreview() {
  drawPreview(canvas, R, state);
  updateAtlasGrid();
  updateTileHighlight();
}

/** Keeps the preview status line and the status bar hover text in sync. */
function setStatus(html, text) {
  const el = $('status');
  if (el) el.innerHTML = html;
  const sb = $('sbHover');
  if (sb) sb.textContent = text || (el ? el.textContent : t('就绪'));
}

function defaultStatusHtml() { return t('移动鼠标查看地图格点 / 掩码瓦片信息'); }
function readyText() { return t('就绪'); }

/** Restores the default preview status line and status bar hover text in the active locale. */
export function resetPreviewStatus() { setStatus(defaultStatusHtml(), readyText()); }

export function updatePreviewUI() {
  const C = state.compiled, m = state.mode;
  function hint(elm, text, left, width) {
    elm.style.display = text ? 'flex' : 'none';
    elm.textContent = text || '';
    elm.style.left = left; elm.style.width = width;
  }
  const glFail = glFailText();
  const needMap = (m === 0 || m === 2) && !C.map, needAtl = (m === 0 || m === 1) && !C.atlas;
  if (glFail) { hint($('hintL'), glFail, '0', '100%'); hint($('hintR'), '', '0', '0'); return; }
  if (m === 0) { hint($('hintL'), needMap ? C.mapNote : '', '0', '50%'); hint($('hintR'), needAtl ? C.atlasNote : '', '50%', '50%'); }
  else if (m === 2) { hint($('hintL'), needMap ? C.mapNote : '', '0', '100%'); hint($('hintR'), '', '0', '0'); }
  else { hint($('hintL'), '', '0', '0'); hint($('hintR'), needAtl ? C.atlasNote : '', '0', '100%'); }
  const zv = $('pvZoomTxt');
  if (zv) zv.textContent = Math.round((state.pzoom || 1) * 100) + '%';
}

/** 16-mask slot layer (#atlGrid): slot background (evenodd diamond cutout) + 1px frame + 0-15 index. */
export function updateAtlasGrid() {
  const svg = $('atlGrid');
  if (!svg) return;
  const rect = box.getBoundingClientRect();
  svg.setAttribute('width', rect.width);
  svg.setAttribute('height', rect.height);
  svg.setAttribute('viewBox', '0 0 ' + rect.width + ' ' + rect.height);
  const C = state.compiled;
  if (state.mode === 2 || !C || !C.atlas || !canvas.width || !rect.width) { svg.innerHTML = ''; return; }
  const a = curLayout().atl, sx = rect.width / canvas.width, sy = rect.height / canvas.height;
  const cw = a[2] * sx, ch = a[3] * sy, x0 = (a[0] - 2 * a[2]) * sx, y0 = (a[1] - 2 * a[3]) * sy;
  const hw = cw / 2.2, hh = ch / 2.2;
  function f(v) { return v.toFixed(1); }
  let html = '<rect class="cellline" x="' + f(x0) + '" y="' + f(y0) + '" width="' + f(cw * 4) + '" height="' + f(ch * 4) + '" rx="2"/>';
  for (let cy = 0; cy < 4; cy++) {
    for (let cx = 0; cx < 4; cx++) {
      const l = x0 + cx * cw, tp = y0 + cy * ch, mx = l + cw / 2, my = tp + ch / 2;
      const dia = 'M' + f(mx) + ' ' + f(my - hh) + 'L' + f(mx + hw) + ' ' + f(my) + 'L' + f(mx) + ' ' + f(my + hh) + 'L' + f(mx - hw) + ' ' + f(my) + 'Z';
      const cell = 'M' + f(l) + ' ' + f(tp) + 'H' + f(l + cw) + 'V' + f(tp + ch) + 'H' + f(l) + 'Z';
      html += '<path class="slot" fill-rule="evenodd" d="' + cell + dia + '"/>';
      html += '<path class="frame" d="' + dia + '"/>';
      html += '<text class="idx" x="' + f(l + 3.5) + '" y="' + f(tp + 10.5) + '">' + (cy * 4 + cx) + '</text>';
    }
  }
  svg.innerHTML = html;
}

/** Mask tile highlight overlay (SVG isometric diamonds) for hovered and selected tiles. */
export function updateTileHighlight() {
  const svg = $('tileHl');
  if (!svg) return;
  const C = state.compiled;
  const tiles = [];
  if (C && C.atlas && state.mode !== 2) {
    if (state.selTile) tiles.push({ xy: state.selTile, cls: 'sel' });
    if (state.hoverTile && (!state.selTile || state.hoverTile[0] !== state.selTile[0] || state.hoverTile[1] !== state.selTile[1])) tiles.push({ xy: state.hoverTile, cls: 'hov' });
  }
  const rect = box.getBoundingClientRect();
  svg.setAttribute('width', rect.width);
  svg.setAttribute('height', rect.height);
  svg.setAttribute('viewBox', '0 0 ' + rect.width + ' ' + rect.height);
  if (!tiles.length) { svg.innerHTML = ''; return; }
  const a = curLayout().atl, sx = rect.width / canvas.width, sy = rect.height / canvas.height;
  let html = '';
  tiles.forEach(function (tile) {
    const cx = (a[0] + (tile.xy[0] + 0.5 - 2) * a[2]) * sx;
    const cy = (a[1] + (tile.xy[1] + 0.5 - 2) * a[3]) * sy;
    const hw = a[2] / 2.2 * sx, hh = a[3] / 2.2 * sy;
    html += '<polygon class="' + tile.cls + '" points="' +
      [cx, cy - hh, cx + hw, cy, cx, cy + hh, cx - hw, cy].map(function (v) { return v.toFixed(1); }).join(' ') + '"/>';
  });
  svg.innerHTML = html;
}

export function clearTileSelection() {
  if (!state.selTile) return;
  state.selTile = null;
  updateTileHighlight();
}

export function setPreviewZoom(z) {
  state.pzoom = Math.max(0.5, Math.min(2.5, z));
  updatePreviewUI();
  renderPreview();
  updateTileHighlight();
}

/** Binds preview interactions and size observation; dirtyHandler triggers re-evaluation and redraw. */
export function initPreview(dirtyHandler) {
  onDirty = dirtyHandler || function () {};
  if (inited) return;
  inited = true;

  canvas.addEventListener('pointermove', function (e) {
    const px = toDevice(e), mc = mapCell(px), ac = atlasCell(px), C = state.compiled, old = state.hover, oldTile = state.hoverTile;
    state.hover = mc;
    state.hoverTile = ac;
    if (mc) {
      const terrain = slotName(C.map.lat[mc[1] * 5 + mc[0]]);
      setStatus(
        t('格点 <b>(%d, %d)</b> · 地形 <b>%s</b>', mc[0], mc[1], terrain),
        t('格点 (%d, %d) · 地形 %s', mc[0], mc[1], terrain));
    } else if (ac) {
      const x = ac[0], y = ac[1];
      const bits = refBit(x, y) + '' + refBit(x + 1, y) + refBit(x + 1, y + 1) + refBit(x, y + 1);
      const val = (refBit(x, y) << 3) | (refBit(x + 1, y) << 2) | (refBit(x + 1, y + 1) << 1) | refBit(x, y + 1);
      const txt = t('掩码瓦片 %s · 上右下左 = %s（掩码 %d）', x + '' + y, bits, val);
      setStatus(
        t('掩码瓦片 <b>%s</b> · 上右下左 = <b>%s</b>（1 = %s，0 = %s）', x + '' + y, bits, slotName(C.atlas.fg), slotName(C.atlas.bg)),
        txt);
    } else setStatus(defaultStatusHtml(), readyText());
    const hoverChanged = (!old) !== (!mc) || (old && mc && (old[0] !== mc[0] || old[1] !== mc[1]));
    const tileChanged = (!oldTile) !== (!ac) || (oldTile && ac && (oldTile[0] !== ac[0] || oldTile[1] !== ac[1]));
    if (tileChanged) { updateTileHighlight(); if (hooks.tileChanged) hooks.tileChanged(); }
    if (hoverChanged) onDirty();
  });
  canvas.addEventListener('pointerleave', function () {
    const hadMap = !!state.hover, hadTile = !!state.hoverTile;
    state.hover = null;
    state.hoverTile = null;
    setStatus(defaultStatusHtml(), readyText());
    if (hadTile) { updateTileHighlight(); if (hooks.tileChanged) hooks.tileChanged(); }
    if (hadMap) onDirty();
  });
  canvas.addEventListener('click', function (e) {
    const ac = atlasCell(toDevice(e));
    if (ac) {
      state.selTile = ac;
      updateTileHighlight();
      if (hooks.tileSelected) hooks.tileSelected(ac);
      else if (hooks.tileChanged) hooks.tileChanged();
    } else if (state.selTile) {
      state.selTile = null;
      updateTileHighlight();
      if (hooks.tileChanged) hooks.tileChanged();
    }
  });

  Array.prototype.forEach.call($('modeTabs').querySelectorAll('button'), function (b) {
    b.addEventListener('click', function () {
      state.mode = +b.dataset.mode; state.hover = null; state.hoverTile = null;
      Array.prototype.forEach.call($('modeTabs').querySelectorAll('button'), function (o) {
        o.setAttribute('aria-selected', o === b ? 'true' : 'false');
      });
      setStatus(defaultStatusHtml(), readyText());
      updateTileHighlight();
      if (hooks.tileChanged) hooks.tileChanged();
      onDirty();
    });
  });

  const pvOut = $('btnPvOut'), pvIn = $('btnPvIn'), pvFit = $('btnPvFit');
  if (pvOut) pvOut.addEventListener('click', function () { setPreviewZoom(state.pzoom / 1.15); });
  if (pvIn) pvIn.addEventListener('click', function () { setPreviewZoom(state.pzoom * 1.15); });
  if (pvFit) pvFit.addEventListener('click', function () { setPreviewZoom(1); });

  if (window.ResizeObserver) new ResizeObserver(function () { onDirty(); updateAtlasGrid(); updateTileHighlight(); }).observe(box);
}

export function hasWebGL() { return !!R; }
export function getGlFail() { return glFailText(); }
