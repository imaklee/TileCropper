// Entry point: injects runtime hooks, restores the saved graph and UI state, loads the
// active .po catalog, binds toolbar/status bar/splitters/panel tabs/canvas tools, then
// evaluates the graph and renders the preview.
import { G, snapshot, restore } from './graph.js';
import { compile } from './eval.js';
import { DEFS } from './config.js';
import { buildSample } from './samples.js';
import {
  rebuildAll, fitView, applyView, resetSelection, syncSelection, track, view, updateWires,
  arrangePositions, applyNodePositions, autoArrange, zoomBy, setPanMode, getSelectionInfo
} from './graph-view.js';
import { state, initPreview, updatePreviewUI, renderPreview, updateTileHighlight, clearTileSelection, resetPreviewStatus } from './preview.js';
import { updateNodeVisuals, RT } from './node-dom.js';
import { hooks } from './hooks.js';
import { initHistory, commit, undo, redo, resetHistory, flushPersist, histInfo } from './history.js';
import { openMenu, closeMenu } from './menu.js';
import { initStore, storeGet, storeSet, storeFlush, storeBackend } from './store.js';
import { saveBytes, openText, readMemText, readMemBytes, clearMemFS, isDesktopRuntime } from './platform.js';
import { exportSheet, exportZip } from './exporter.js';
import { ui, setUi } from './ui.js';
import { initPanel, refreshPanel, setTab } from './panel.js';
import { t, applyI18n, loadLocale, getLocale, localeEndonym, i18nInfo } from './i18n.js';
import { invoke } from '../vendor/tauri-api/core.js';

const $ = function (id) { return document.getElementById(id); };

const GRAPH_FILE = 'tilecropper_graph.json';
const VIEW_SAVE_DEBOUNCE = 150;
// Message ID of the window title; translated by the active catalog.
const APP_TITLE = 'TileCropper · 等距双网格地形编辑器';

function jsonFilters() { return [{ name: t('节点图 JSON'), extensions: ['json'] }]; }

let dirty = false;

function markDirty() {
  if (dirty) return;
  dirty = true;
  requestAnimationFrame(recompute);
}

function recompute() {
  dirty = false;
  const t0 = performance.now();
  const C = compile();
  setUi({ evalMs: performance.now() - t0 });
  state.compiled = C;
  updateNodeVisuals(C);
  updatePreviewUI();
  renderPreview();
  refreshPanel();
  refreshStatus();
}

/* ======================= In-app notice (non-blocking replacement for alert) ======================= */

let noticeTimer = 0;
function notice(text, kind) {
  const el = $('notice');
  if (!el) return;
  el.textContent = text;
  el.className = 'notice show' + (kind ? ' ' + kind : '');
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(function () { el.classList.remove('show'); }, kind === 'err' ? 4200 : 2400);
}

/* ======================= Status bar (zoom / node count / save state) ======================= */

function refreshStatus() {
  const el = $('sbNodes');
  if (el) el.textContent = t('节点 %d · 连线 %d', G.nodes.length, G.links.length);
}

function updateSaveState(st) {
  setUi({ saveState: st });
  const el = $('sbSave');
  if (!el) return;
  el.dataset.state = st;
  el.textContent = st === 'dirty' ? t('未保存') : (st === 'saving' ? t('保存中…') : t('已保存'));
}

/* ======================= View / splitter persistence ======================= */

let viewTimer = 0;
let viewPending = false;

function saveViewNow() {
  viewTimer = 0;
  viewPending = false;
  const v = {
    x: view.x,
    y: view.y,
    k: view.k,
    collapsed: $('workspace').classList.contains('pv-collapsed')
  };
  return storeSet('view', v).then(function () { return storeFlush(); });
}

/** Debounced view save: continuous wheel zoom writes once after the input stops. */
function saveViewSoon() {
  viewPending = true;
  if (viewTimer) clearTimeout(viewTimer);
  viewTimer = setTimeout(saveViewNow, VIEW_SAVE_DEBOUNCE);
}

function flushView() {
  if (viewTimer) {
    clearTimeout(viewTimer);
    viewTimer = 0;
  }
  if (viewPending) return saveViewNow();
  return Promise.resolve();
}

function savePw(width) {
  const w = Math.round(width);
  if (!(w > 0)) return Promise.resolve();
  return storeSet('pw', w).then(function () { return storeFlush(); });
}

function savePh(ratio) {
  const r = Math.round(Math.max(0.25, Math.min(0.65, ratio)) * 1000) / 1000;
  return storeSet('ph', r).then(function () { return storeFlush(); });
}

function isValidView(v) {
  return !!v && typeof v === 'object' &&
    typeof v.x === 'number' && isFinite(v.x) &&
    typeof v.y === 'number' && isFinite(v.y) &&
    typeof v.k === 'number' && isFinite(v.k) && v.k > 0;
}

function applyPw(pw) {
  const n = Number(pw);
  if (!isFinite(n) || n < 100) return false;
  $('preview').style.setProperty('--pw', Math.round(n) + 'px');
  return true;
}

/** Height ratio of the bottom-right panel (0.25..0.65; default 0.42 ≈ 42% bottom / 58% top). */
function applyPh(ph) {
  let r = Number(ph);
  if (!isFinite(r)) r = 0.42;
  r = Math.max(0.25, Math.min(0.65, r));
  $('preview').style.setProperty('--ph', (r * 100).toFixed(1) + '%');
  setUi({ ph: r });
  return r;
}

/* ======================= Right panel collapse / expand ======================= */

function setCollapsed(v, persist) {
  const ws = $('workspace');
  ws.classList.toggle('pv-collapsed', v);
  $('btnCollapse').setAttribute('aria-expanded', v ? 'false' : 'true');
  $('btnExpand').setAttribute('aria-expanded', v ? 'true' : 'false');
  if (!persist) return;
  fitView();
  markDirty();
  hooks.saveView();
}

function initCollapse() {
  $('btnCollapse').addEventListener('click', function () { setCollapsed(true, true); });
  $('btnExpand').addEventListener('click', function () { setCollapsed(false, true); });
}

/* ======================= Samples / JSON file I/O ======================= */

/** Loads a built-in sample: rebuilds node DOM, resets selection, arranges three columns, fits view, commits history. */
function loadSample(name) {
  buildSample(name);
  resetSelection();
  rebuildAll();
  arrangePositions();
  applyNodePositions();
  updateWires();
  fitView();
  markDirty();
  commit();
  hooks.saveView();
  setUi({ sample: name });
  const sel = $('selSample');
  if (sel) sel.value = name;
  refreshPanel();
}

/**
 * Validates and parses graph JSON text.
 * Returns { ok: true, text } (text is ready for restore) or { ok: false, error } (localized reason).
 */
function parseGraph(text) {
  let o;
  try { o = JSON.parse(text); } catch (e) { return { ok: false, error: t('不是有效的 JSON 文本') }; }
  if (!o || typeof o !== 'object' || Array.isArray(o) || !Array.isArray(o.nodes) || !Array.isArray(o.links)) {
    return { ok: false, error: t('缺少 nodes 或 links 字段') };
  }
  const ids = {};
  for (let i = 0; i < o.nodes.length; i++) {
    const n = o.nodes[i];
    if (!n || typeof n !== 'object' || typeof n.id !== 'number' || !isFinite(n.id) ||
        typeof n.type !== 'string' || !DEFS[n.type] ||
        typeof n.x !== 'number' || !isFinite(n.x) || typeof n.y !== 'number' || !isFinite(n.y) ||
        !n.data || typeof n.data !== 'object') {
      return { ok: false, error: t('第 %d 个节点数据无效', i + 1) };
    }
    if (ids[n.id]) return { ok: false, error: t('节点 id 重复：%s', n.id) };
    ids[n.id] = 1;
  }
  for (let i = 0; i < o.links.length; i++) {
    const l = o.links[i];
    if (!l || typeof l !== 'object' || typeof l.id !== 'number' || !isFinite(l.id) ||
        !ids[l.a] || !ids[l.b] || typeof l.ap !== 'string' || typeof l.bp !== 'string') {
      return { ok: false, error: t('第 %d 条连线数据无效', i + 1) };
    }
  }
  // Tolerate a missing or too-small nextId (hand-written or legacy files) by bumping it to max(id)+1;
  // otherwise keep the original text so the file round-trips byte for byte.
  let maxId = 0;
  o.nodes.forEach(function (n) { if (n.id > maxId) maxId = n.id; });
  o.links.forEach(function (l) { if (l.id > maxId) maxId = l.id; });
  if (typeof o.nextId !== 'number' || !isFinite(o.nextId) || o.nextId <= maxId) {
    o.nextId = maxId + 1;
    return { ok: true, text: JSON.stringify(o) };
  }
  return { ok: true, text: text };
}

// Disables the trigger button while a file dialog is open and returns focus to it afterwards.
async function withFileButton(btn, task) {
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  try {
    await task();
  } finally {
    if (btn) {
      btn.disabled = false;
      try { btn.focus(); } catch (e) { /* focus is best effort */ }
    }
  }
}

async function saveGraphToFile() {
  const btn = $('btnSave');
  await withFileButton(btn, async function () {
    try {
      const bytes = new TextEncoder().encode(snapshot());
      const res = await saveBytes({ defaultPath: GRAPH_FILE, filters: jsonFilters(), bytes: bytes });
      if (res.status === 'cancelled') { notice(t('已取消保存'), 'info'); return; }
      notice(t('已保存节点图：%s', res.path), 'ok');
    } catch (err) {
      notice(t('保存失败：%s', err && err.message ? err.message : String(err)), 'err');
    }
  });
}

async function loadGraphFromFile() {
  const btn = $('btnLoad');
  await withFileButton(btn, async function () {
    let res;
    try {
      res = await openText({ defaultPath: GRAPH_FILE, filters: jsonFilters() });
    } catch (err) {
      notice(t('载入失败：%s', err && err.message ? err.message : String(err)), 'err');
      return;
    }
    if (res.status === 'cancelled') { notice(t('已取消载入'), 'info'); return; }
    const parsed = parseGraph(res.text);
    if (!parsed.ok) { notice(t('载入失败：不是有效的节点图文件（%s）', parsed.error), 'err'); return; }
    restore(parsed.text);
    resetSelection();
    rebuildAll();
    fitView();
    markDirty();
    commit();
    hooks.saveView();
    notice(t('已载入节点图：%s', res.path), 'ok');
  });
}

/* ======================= Top bar toolbar / status bar / canvas tools ======================= */

function initToolbar() {
  $('btnUndo').addEventListener('click', undo);
  $('btnRedo').addEventListener('click', redo);
  $('btnFit').addEventListener('click', fitView);
  function openAddMenu() {
    const r = $('graph').getBoundingClientRect();
    openMenu(r.left + Math.min(r.width / 2 - 150, r.width - 320), r.top + 60, {});
  }
  $('btnAdd').addEventListener('click', openAddMenu);
  $('selSample').addEventListener('change', function () {
    if (this.value) loadSample(this.value);
  });
  $('btnSave').addEventListener('click', saveGraphToFile);
  $('btnLoad').addEventListener('click', loadGraphFromFile);
  const be = $('btnExport');
  if (be) be.addEventListener('click', function () {
    if ($('workspace').classList.contains('pv-collapsed')) setCollapsed(false, true);
    setTab('export');
    refreshPanel();
  });

  // Status bar zoom controls: - 51% +
  const zo = $('btnZoomOut'), zi = $('btnZoomIn');
  if (zo) zo.addEventListener('click', function () { zoomBy(1 / 1.2); });
  if (zi) zi.addEventListener('click', function () { zoomBy(1.2); });
  const tzo = $('toolZoomOut'), tzi = $('toolZoomIn');
  if (tzo) tzo.addEventListener('click', function () { zoomBy(1 / 1.2); });
  if (tzi) tzi.addEventListener('click', function () { zoomBy(1.2); });

  // Canvas tools: select / pan, auto arrange
  const ts = $('toolSelect'), tp = $('toolPan'), ta = $('toolArrange');
  function applyPanMode(on) {
    setPanMode(on);
    setUi({ panMode: on });
    if (ts) { ts.classList.toggle('on', !on); ts.setAttribute('aria-pressed', on ? 'false' : 'true'); }
    if (tp) { tp.classList.toggle('on', on); tp.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  }
  if (ts) ts.addEventListener('click', function () { applyPanMode(false); });
  if (tp) tp.addEventListener('click', function () { applyPanMode(true); });
  if (ta) ta.addEventListener('click', function () { autoArrange(); });
}

/* ======================= Interface language ======================= */

/** Syncs document title, <html lang>, the language button and the native window title with the active locale. */
function applyLocaleShell() {
  const title = t(APP_TITLE);
  document.title = title;
  document.documentElement.lang = getLocale();
  const cur = $('langCur');
  if (cur) cur.textContent = localeEndonym(getLocale());
  const menu = $('langMenu');
  if (menu) {
    Array.from(menu.querySelectorAll('.lang-item')).forEach(function (el) {
      const on = el.dataset.lang === getLocale();
      el.classList.toggle('on', on);
      el.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
  if (isDesktopRuntime()) {
    try {
      invoke('plugin:window|set_title', { label: 'main', value: title }).catch(function () { /* best effort */ });
    } catch (e) { /* best effort */ }
  }
}

/** Switches the active catalog, re-translates the static shell and re-renders dynamic UI. */
async function switchLocale(code) {
  if (code === getLocale()) return;
  await loadLocale(code);
  applyI18n();
  applyLocaleShell();
  setUi({ lang: getLocale() });
  storeSet('lang', getLocale()).then(function () { return storeFlush(); }).catch(function () { /* best effort */ });
  rebuildAll();
  refreshPanel();
  refreshStatus();
  updateSaveState(ui.saveState);
  resetPreviewStatus();
  updatePreviewUI();
  renderPreview();
}

function initLang() {
  const btn = $('btnLang'), menu = $('langMenu');
  if (!btn || !menu) return;
  function setOpen(on) {
    menu.hidden = !on;
    btn.setAttribute('aria-expanded', on ? 'true' : 'false');
    btn.classList.toggle('open', on);
  }
  btn.addEventListener('click', function (e) {
    e.stopPropagation();
    setOpen(menu.hidden);
  });
  menu.addEventListener('click', async function (e) {
    const item = e.target.closest && e.target.closest('.lang-item');
    if (!item || item.disabled) return;
    const code = item.dataset.lang || 'zh-CN';
    setOpen(false);
    btn.focus({ preventScroll: true });
    await switchLocale(code);
  });
  document.addEventListener('pointerdown', function (e) {
    if (menu.hidden) return;
    if (e.target === btn || btn.contains(e.target) || menu.contains(e.target)) return;
    setOpen(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !menu.hidden) { setOpen(false); btn.focus({ preventScroll: true }); }
  });
}

/* ======================= Horizontal (canvas / panel) and vertical (preview / panel) splitters ======================= */

function initSplitter() {
  const sp = $('splitter'), pv = $('preview'), ws = $('workspace');
  sp.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    sp.classList.add('drag');
    const total = ws.getBoundingClientRect();
    track(function (ev) {
      const w = Math.max(340, Math.min(total.right - ev.clientX, total.width * 0.72));
      pv.style.setProperty('--pw', w + 'px');
      markDirty();
    }, function () {
      sp.classList.remove('drag');
      savePw(pv.getBoundingClientRect().width);
    });
  });
}

function initSplitterV() {
  const sp = $('splitterV'), pv = $('preview');
  if (!sp) return;
  sp.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    sp.classList.add('drag');
    track(function (ev) {
      const r = pv.getBoundingClientRect();
      const ratio = (r.bottom - ev.clientY) / r.height;
      applyPh(ratio);
      markDirty();
    }, function () {
      sp.classList.remove('drag');
      savePh(ui.ph);
    });
  });
}

/* ======================= Boot: load saved state, restore graph or fall back to the default sample ======================= */

async function boot() {
  // Inject runtime hooks (export buttons reach the exporter through hooks.exportNode and use native save dialogs).
  hooks.markDirty = markDirty;
  hooks.commit = commit;
  hooks.openMenu = openMenu;
  hooks.closeMenu = closeMenu;
  hooks.saveView = saveViewSoon;
  hooks.exportNode = function (act, n, onState) {
    return act === 'sheet' ? exportSheet(n, onState) : exportZip(n, onState);
  };
  hooks.selectionChanged = function () {
    const si = getSelectionInfo();
    if (si.nodeIds.length || si.linkId != null) {
      if (state.selTile) { state.selTile = null; updateTileHighlight(); }
    }
    refreshPanel();
  };
  hooks.tileChanged = function () { refreshPanel(); };
  hooks.tileSelected = function () {
    // Clicking a mask tile clears graph selection and shows tile details in the inspector.
    resetSelection();
    syncSelection();
    updateWires();
    refreshPanel();
  };

  let savedGraph = null, savedView = null, savedPw = null, savedPh = null, savedLang = null;
  try {
    await initStore();
    savedGraph = await storeGet('graph');
    savedView = await storeGet('view');
    savedPw = await storeGet('pw');
    savedPh = await storeGet('ph');
    savedLang = await storeGet('lang');
  } catch (e) {
    savedGraph = null; savedView = null; savedPw = null; savedPh = null; savedLang = null;
  }

  // Load the interface language before the first render so no text flashes in the wrong locale.
  const initialLocale = await loadLocale(typeof savedLang === 'string' && savedLang ? savedLang : 'zh-CN');
  setUi({ lang: initialLocale });
  applyI18n();
  applyLocaleShell();

  applyPw(savedPw);
  applyPh(savedPh);
  if (savedView && isValidView(savedView) && savedView.collapsed) setCollapsed(true, false);

  applyView();
  initPreview(markDirty);
  initPanel();
  initCollapse();
  initToolbar();
  initLang();
  initSplitter();
  initSplitterV();
  initHistory(function onRestore() {
    resetSelection();
    rebuildAll();
    markDirty();
  }, updateSaveState);

  let restored = false;
  if (typeof savedGraph === 'string' && savedGraph) {
    const parsed = parseGraph(savedGraph);
    if (parsed.ok) {
      try {
        restore(parsed.text);
        restored = true;
      } catch (e) {
        restored = false;
      }
    }
  }

  if (restored) {
    // Restore the previous project, keeping user-arranged node positions and the saved view.
    setUi({ sample: '' });
    const sel = $('selSample');
    if (sel) sel.value = '';
    resetSelection();
    rebuildAll();
    if (savedView && isValidView(savedView)) {
      view.x = savedView.x; view.y = savedView.y; view.k = savedView.k;
      applyView();
    } else {
      fitView();
    }
    markDirty();
    resetHistory(); // Baseline the restored graph so undo never reverts to the default sample.
  } else {
    // Missing, empty or invalid saved graph: fall back to the default "reference" sample.
    loadSample('ref');
  }

  // Flush pending autosaves immediately before the page is hidden or closed (desktop plugin-store
  // also has a 200 ms autoSave fallback).
  function flushAll() {
    flushPersist();
    flushView();
  }
  window.addEventListener('pagehide', flushAll);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushAll();
  });

  // Debug and automation hooks (same surface as the prototype plus read-only helpers).
  window.__tc = {
    G: G,
    compile: compile,
    getState: function () { return state; },
    getUi: function () { return ui; },
    getSelection: getSelectionInfo,
    setTab: setTab,
    autoArrange: autoArrange,
    snapshot: snapshot,
    histInfo: histInfo,
    storeBackend: storeBackend,
    isDesktop: isDesktopRuntime,
    readMemText: readMemText,
    readMemBytes: readMemBytes,
    clearMemFS: clearMemFS,
    i18n: i18nInfo,
    flush: function () { return Promise.all([flushPersist(), flushView()]); }
  };
  document.documentElement.dataset.ready = '1';
  hideBootSplash();
}

// Fades out and removes the boot splash once the first evaluation and render are done.
function hideBootSplash() {
  const sp = $('bootSplash');
  if (!sp) return;
  sp.classList.add('done');
  setTimeout(function () { if (sp.parentNode) sp.parentNode.removeChild(sp); }, 220);
}

// The desktop main window starts hidden (visible:false). Show it as soon as the script runs so the
// splash can paint instead of an empty background-colored window; Rust shows it after 6 s as a fallback.
if (isDesktopRuntime()) {
  try { invoke('ui_ready').catch(function () { /* Rust fallback timer shows the window */ }); } catch (e) { /* ignore */ }
}

boot().catch(function (err) {
  console.error('TileCropper boot failed:', err);
  const msg = $('bootMsg');
  if (msg) msg.textContent = t('加载失败：%s', err && err.message ? err.message : String(err));
  const sp = $('bootSplash');
  if (sp) sp.classList.add('err');
});
