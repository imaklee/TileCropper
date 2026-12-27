// Desktop export pipeline: offscreen WebGL render of the 4x4 atlas -> PNG / per-tile ZIP -> saveBytes().
// While an export runs the node buttons are disabled and a "exporting" message is shown in the node note.
// Export is not undoable and does not commit history. The global export panel reuses exportSheet/exportZip
// with an optional onState callback to mirror progress.
import { SIZES, atlasFileName, zipFileName, tileFileName } from './config.js';
import { state } from './preview.js';
import { createRenderer, slotUniforms, styleUniforms } from './gl-renderer.js';
import { encodePNG, makeZipBytes } from './png.js';
import { saveBytes } from './platform.js';
import { RT } from './node-dom.js';
import { setUi } from './ui.js';
import { t } from './i18n.js';

function pngFilters() { return [{ name: t('PNG 图片'), extensions: ['png'] }]; }
function zipFilters() { return [{ name: t('ZIP 压缩包'), extensions: ['zip'] }]; }

const busy = {}; // Node id -> export in progress.
let exporter = null; // Shared offscreen WebGL renderer, created on first use.

/** Lazily creates the offscreen export renderer (straight alpha, preserved drawing buffer for readPixels). */
export function getExporter() {
  if (!exporter) {
    exporter = createRenderer(document.createElement('canvas'), {
      antialias: false, alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true
    });
    if (!exporter) throw new Error(t('WebGL 不可用'));
  }
  return exporter;
}

/**
 * Renders the 4x4 mask atlas (u_export=1: transparent background, no cut lines or indices).
 * @param {number} tw Tile width (64/128/256/512); tile height is tw/2.
 * @returns {{px: Uint8Array, W: number, H: number}}
 */
export function renderSheet(tw) {
  const C = state.compiled;
  if (!C || !C.atlas) throw new Error(t('请先给图集输出连上背景与前景地形'));
  const th = tw / 2, ex = getExporter(), su = slotUniforms(C);
  ex.canvas.width = tw * 4; ex.canvas.height = th * 4;
  ex.setLattice(new Uint8Array(25));
  ex.draw(Object.assign({
    part: 1, arrow: 0, map: [0, 0, 1, 1], atl: [tw * 2, th * 2, tw, th], cols: su.cols, kinds: su.kinds,
    fg: C.atlas.fg, bg: C.atlas.bg, showCut: 0, showLabel: 0, hover: [-10, -10], exp: 1, scissor: null
  }, styleUniforms(C.atlas.style)));
  // Pixels are read once; the atlas PNG and per-tile crops share the same buffer.
  return { px: ex.read(), W: tw * 4, H: th * 4 };
}

function note(n, msg) {
  const rt = RT[n.id];
  if (rt && rt.note) rt.note.textContent = msg;
}

function setBusy(n, on) {
  const rt = RT[n.id];
  if (!rt || !rt.el) return;
  const btns = rt.el.querySelectorAll('.nbtn[data-act]');
  for (let i = 0; i < btns.length; i++) btns[i].disabled = on;
}

// Returns keyboard focus to the trigger button after export; disabling it drops focus to <body>.
function restoreFocus(el) {
  if (el && el.isConnected && !el.disabled) { try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
}

function errText(err) {
  return err && err.message ? err.message : String(err);
}

function emit(cb, msg, kind) {
  if (typeof cb === 'function') { try { cb(msg, kind); } catch (e) { /* ignore panel callback errors */ } }
}

/** Exports the atlas PNG (default name tilecropper_atlas_<w>x<h>.png); onState(msg, kind) is optional. */
export async function exportSheet(n, onState) {
  if (busy[n.id]) return { status: 'busy', message: t('正在导出…'), ms: 0 };
  busy[n.id] = true;
  const prevFocus = document.activeElement;
  const t0 = performance.now();
  setBusy(n, true);
  note(n, t('正在导出…'));
  emit(onState, t('正在导出…'), 'busy');
  let result;
  try {
    const tw = SIZES[n.data.size];
    const s = renderSheet(tw);
    const bytes = await encodePNG(s.px, s.W, s.H, 0, 0, s.W, s.H);
    const res = await saveBytes({ defaultPath: atlasFileName(tw), filters: pngFilters(), bytes: bytes });
    if (res.status === 'cancelled') {
      note(n, t('已取消导出'));
      result = { status: 'cancelled', message: t('已取消导出'), ms: performance.now() - t0 };
      emit(onState, result.message, '');
    } else {
      const msg = t('已导出图集：%d×%d px · 透明背景', s.W, s.H);
      note(n, msg);
      result = { status: 'saved', message: msg, ms: performance.now() - t0 };
      emit(onState, msg, 'ok');
    }
  } catch (err) {
    const msg = t('导出失败：%s', errText(err));
    note(n, msg);
    result = { status: 'error', message: msg, ms: performance.now() - t0 };
    emit(onState, msg, 'err');
  } finally {
    busy[n.id] = false;
    setBusy(n, false);
    restoreFocus(prevFocus);
    setUi({ exportMs: Math.round(result ? result.ms : performance.now() - t0) });
  }
  return result;
}

/** Exports the 16 per-tile PNGs as a ZIP (default name tilecropper_tiles_<w>x<h>.zip); onState is optional. */
export async function exportZip(n, onState) {
  if (busy[n.id]) return { status: 'busy', message: t('正在导出…'), ms: 0 };
  busy[n.id] = true;
  const prevFocus = document.activeElement;
  const t0 = performance.now();
  setBusy(n, true);
  note(n, t('正在导出…'));
  emit(onState, t('正在导出…'), 'busy');
  let result;
  try {
    const tw = SIZES[n.data.size], th = tw / 2;
    const s = renderSheet(tw), names = [], jobs = [];
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      names.push(tileFileName(x, y));
      jobs.push(encodePNG(s.px, s.W, s.H, x * tw, y * th, tw, th));
    }
    const list = await Promise.all(jobs);
    const files = list.map(function (bytes, i) { return { name: names[i], data: bytes }; });
    const zip = makeZipBytes(files);
    const res = await saveBytes({ defaultPath: zipFileName(tw), filters: zipFilters(), bytes: zip });
    if (res.status === 'cancelled') {
      note(n, t('已取消导出'));
      result = { status: 'cancelled', message: t('已取消导出'), ms: performance.now() - t0 };
      emit(onState, result.message, '');
    } else {
      const msg = t('已导出 16 张单图：%d×%d px · tile_坐标_掩码(上右下左).png', tw, th);
      note(n, msg);
      result = { status: 'saved', message: msg, ms: performance.now() - t0 };
      emit(onState, msg, 'ok');
    }
  } catch (err) {
    const msg = t('导出失败：%s', errText(err));
    note(n, msg);
    result = { status: 'error', message: msg, ms: performance.now() - t0 };
    emit(onState, msg, 'err');
  } finally {
    busy[n.id] = false;
    setBusy(n, false);
    restoreFocus(prevFocus);
    setUi({ exportMs: Math.round(result ? result.ms : performance.now() - t0) });
  }
  return result;
}
