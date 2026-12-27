// Right-bottom panel: inspector, export and legend/statistics views, plus tab state.
// The inspector follows the hovered preview tile and the selected canvas node.
// The export panel reuses exporter.js; the statistics panel only shows real evaluation data.
import { G, getNode, linkTo } from './graph.js';
import { DEFS, KINDS, CATS, SIZES, PTYPES, refBit, tileFileName, atlasFileName, zipFileName } from './config.js';
import { state } from './preview.js';
import { ui, setUi, subscribeUi } from './ui.js';
import { getSelectionInfo } from './graph-view.js';
import { hooks } from './hooks.js';
import { t } from './i18n.js';

const $ = function (id) { return document.getElementById(id); };

const TABS = ['inspector', 'export', 'stats'];
const PORT_LEGEND = ['terrain', 'mask', 'map', 'trans', 'tex'];

let exp = { busy: false, msg: '', kind: '' }; // Transient state of the global export panel (not graph data).
let inited = false;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function slotOf(i) {
  const C = state.compiled;
  return C && C.slots && C.slots[i] ? C.slots[i] : null;
}
function slotName(i) {
  const s = slotOf(i);
  return s ? t(KINDS[s.kind]) : '—';
}
function titleOf(n) {
  return n.type === 'terrain' ? t('地形 · %s', t(KINDS[n.data.kind])) : t(DEFS[n.type].title);
}
function atlasNode() {
  return G.nodes.filter(function (n) { return n.type === 'atlasout'; })[0] || null;
}
function bitsOf(x, y) {
  return [refBit(x, y), refBit(x + 1, y), refBit(x + 1, y + 1), refBit(x, y + 1)]; // top, right, bottom, left
}
function maskValue(bits) {
  return (bits[0] << 3) | (bits[1] << 2) | (bits[2] << 1) | bits[3];
}

/* ======================= Inspector ======================= */

function tileDetail(tile) {
  const C = state.compiled, a = C && C.atlas;
  const x = tile[0], y = tile[1], bits = bitsOf(x, y), val = maskValue(bits);
  const an = atlasNode(), tw = an ? SIZES[an.data.size] : 128, th = tw / 2;
  const fg = a ? slotOf(a.fg) : null, bg = a ? slotOf(a.bg) : null;
  const st = (a && a.style) || {};
  let html = '<div class="ins-head"><span class="tag tag-tile">' + esc(t('掩码瓦片')) + '</span><b class="ins-title">' + esc(t('瓦片 %s', x + '' + y)) + '</b><span class="mono ins-sub">' + esc(t('掩码 %d / 15', val)) + '</span></div>';
  html += '<div class="kv">';
  html += '<span>' + esc(t('坐标')) + '</span><span class="mono">' + esc(t('(%s, %s) · 4×4 网格', x, y)) + '</span>';
  html += '<span>' + esc(t('掩码值')) + '</span><span class="mono">' + esc(t('%s · 上右下左 = %s（%s₂）', val, bits.join(''), val.toString(2).padStart(4, '0'))) + '</span>';
  html += '<span>' + esc(t('地形组成')) + '</span><span>' + (fg && bg
    ? '<i class="sw" style="background:' + esc(bg.color) + '"></i>' + esc(t(KINDS[bg.kind])) + esc(t('（0 / 背景）')) + ' · <i class="sw" style="background:' + esc(fg.color) + '"></i>' + esc(t(KINDS[fg.kind])) + esc(t('（1 / 前景）'))
    : '<em class="ph">' + esc(t('暂无数据')) + '</em>') + '</span>';
  html += '<span>' + esc(t('尺寸')) + '</span><span class="mono">' + esc(t('%d × %d px / 张 · 图集 %d × %d px', tw, th, tw * 4, th * 4)) + '</span>';
  html += '<span>' + esc(t('文件名')) + '</span><span class="mono">' + esc(tileFileName(x, y)) + '</span>';
  html += '<span>' + esc(t('过渡参数')) + '</span><span class="mono">' + (a
    ? esc(t('模式 %s · 带宽 %s · 蜿蜒 %s · 咬合 %s · 润色 %s', t(st.real ? '写实' : '硬裁剪'), (+st.blendW).toFixed(2), (+st.wobble).toFixed(2), (+st.hDepth).toFixed(2), (+st.edgeFx).toFixed(2)))
    : '—') + '</span>';
  html += '<span>' + esc(t('质感参数')) + '</span><span class="mono">' + (a
    ? esc(t('纹理尺度 %s · 凹凸 %s', (+st.noiseScale).toFixed(1), (+st.bump).toFixed(2)))
    : '—') + '</span>';
  html += '</div>';
  if (!a) html += '<div class="placeholder">' + esc((C && C.atlasNote) || t('暂无图集数据：请连接「16 掩码图集输出」的背景与前景地形')) + '</div>';
  return html;
}

function nodeDetail(n) {
  const def = DEFS[n.type], C = state.compiled;
  const cat = t(CATS[def.cat] || def.cat);
  let html = '<div class="ins-head"><span class="tag tag-' + esc(def.cat) + '">' + esc(cat) + '</span><b class="ins-title">' + esc(titleOf(n)) + '</b><span class="mono ins-sub">#' + n.id + '</span></div>';
  html += '<div class="kv">';
  html += '<span>' + esc(t('类型')) + '</span><span>' + esc(t(def.title)) + ' · ' + esc(cat) + '</span>';
  html += '<span>' + esc(t('位置')) + '</span><span class="mono">x ' + n.x + ' · y ' + n.y + '</span>';
  html += '<span>' + esc(t('输入')) + '</span><span>' + (def.ins.length ? def.ins.map(function (p) {
    const l = linkTo(n.id, p.id);
    return esc(t(p.label)) + (l ? ' ← #' + l.a : esc(t(p.optional ? '（可选）' : '（未连接）')));
  }).join(' · ') : esc(t('无'))) + '</span>';
  html += '<span>' + esc(t('输出')) + '</span><span>' + (def.outs.length ? def.outs.map(function (p) { return esc(t(p.label)) + esc(t('（%s）', t(PTYPES[p.type] || p.type))); }).join(' · ') : esc(t('无'))) + '</span>';
  let rows = '';
  def.props.forEach(function (p) {
    if (p.t === 'select') rows += '<span>' + esc(t(p.label)) + '</span><span>' + esc(t(p.opts[n.data[p.k]])) + '</span>';
    else if (p.t === 'color') rows += '<span>' + esc(t(p.label)) + '</span><span><i class="sw" style="background:' + esc(n.data[p.k]) + '"></i><span class="mono">' + esc(n.data[p.k]) + '</span></span>';
    else if (p.t === 'range') rows += '<span>' + esc(t(p.label)) + '</span><span class="mono">' + (+n.data[p.k]).toFixed(p.dec == null ? 2 : p.dec) + '</span>';
    else if (p.t === 'check') rows += '<span>' + esc(t(p.label)) + '</span><span>' + esc(t(n.data[p.k] ? '开启' : '关闭')) + '</span>';
    else if (p.t === 'seed') rows += '<span>' + esc(t(p.label)) + '</span><span class="mono">' + n.data.seed + '</span>';
    else if (p.t === 'paint') {
      const sum = n.data.cells.reduce(function (a, b) { return a + b; }, 0);
      rows += '<span>' + esc(t('掩码格点')) + '</span><span class="mono">' + sum + ' / 25</span>';
    }
  });
  if (rows) html += rows;
  html += '<span>' + esc(t('求值')) + '</span><span>' + (C && C.warns[n.id] ? '<em class="warn">' + esc(C.warns[n.id].join(t('；'))) + '</em>' : esc(t('正常'))) + '</span>';
  html += '</div>';
  return html;
}

function overview() {
  const C = state.compiled;
  const nodes = G.nodes.length, links = G.links.length;
  const terrains = G.nodes.filter(function (n) { return n.type === 'terrain'; }).length;
  const slots = C ? C.slots.length : 0;
  const title = ui.sample === 'ref' ? t('参考图') : ui.sample === 'coast' ? t('海岸线') : ui.sample === 'biome' ? t('生态区') : ui.sample === 'blank' ? t('空白画布') : (ui.sample || t('当前工程'));
  let html = '<div class="ins-head"><span class="tag">' + esc(t('项目概览')) + '</span><b class="ins-title">' + esc(title) + '</b><span class="mono ins-sub">' + esc(t('%d 节点 · %d 连线', nodes, links)) + '</span></div>';
  html += '<div class="kv">';
  html += '<span>' + esc(t('节点')) + '</span><span><span class="mono">' + nodes + '</span> · ' + esc(t('连线')) + ' <span class="mono">' + links + '</span> · ' + esc(t('地形')) + ' <span class="mono">' + terrains + '</span> · ' + esc(t('槽位')) + ' <span class="mono">' + slots + '</span></span>';
  html += '<span>' + esc(t('地图预览')) + '</span><span>' + (C && C.map ? '<em class="ok">' + esc(t('可用')) + '</em> · <span class="mono">5×5</span> ' + esc(t('格点')) : '<em class="ph">' + esc((C && C.mapNote) || t('暂无数据')) + '</em>') + '</span>';
  html += '<span>' + esc(t('图集导出')) + '</span><span>' + (C && C.atlas ? '<em class="ok">' + esc(t('可用')) + '</em> · <span class="mono">4×4</span> ' + esc(t('掩码瓦片')) : '<em class="ph">' + esc((C && C.atlasNote) || t('暂无数据')) + '</em>') + '</span>';
  html += '<span>' + esc(t('求值耗时')) + '</span><span class="mono">' + (ui.evalMs || 0).toFixed(1) + ' ms</span>';
  html += '</div>';
  html += '<div class="tips"><b>' + esc(t('操作提示')) + '</b><ul>' +
    '<li>' + t('<kbd>右键</kbd> / <kbd>双击</kbd> 画布空白处添加节点，或点击顶栏「添加节点」') + '</li>' +
    '<li>' + t('从引脚拖动到同色引脚连线；点击连线后按 <kbd>Del</kbd> 删除') + '</li>' +
    '<li>' + t('<kbd>空格</kbd>+拖动 / 中键 / 右键拖动平移，滚轮缩放，<kbd>F</kbd> 适应视图') + '</li>' +
    '<li>' + t('点击选中节点查看参数；悬停或点击预览中的掩码瓦片查看瓦片详情') + '</li>' +
    '</ul></div>';
  return html;
}

function renderInspector() {
  const C = state.compiled;
  const tile = state.hoverTile || state.selTile;
  if (tile && C && C.atlas) return tileDetail(tile);
  const si = getSelectionInfo();
  if (si.nodeIds.length) {
    const n = getNode(si.nodeIds[0]);
    if (n) return nodeDetail(n);
  }
  if (si.linkId != null) {
    const l = G.links.filter(function (x) { return x.id === si.linkId; })[0];
    if (l) {
      const a = getNode(l.a), b = getNode(l.b);
      let html = '<div class="ins-head"><span class="tag">' + esc(t('连线')) + '</span><b class="ins-title">' + esc(t('连线 #%d', l.id)) + '</b></div><div class="kv">';
      html += '<span>' + esc(t('起点')) + '</span><span>' + esc(a ? titleOf(a) : '?') + ' · ' + esc(l.ap) + '</span>';
      html += '<span>' + esc(t('终点')) + '</span><span>' + esc(b ? titleOf(b) : '?') + ' · ' + esc(l.bp) + '</span>';
      html += '<span>' + esc(t('提示')) + '</span><span>' + t('按 <kbd>Del</kbd> 删除，或从输入端拖出改接') + '</span></div>';
      return html;
    }
  }
  if (tile) return '<div class="placeholder">' + esc(t('暂无图集数据：请连接「16 掩码图集输出」的背景与前景地形')) + '</div>';
  return overview();
}

/* ======================= Export ======================= */

function exportStatusText(an, C) {
  if (exp.busy) return t('正在导出…');
  if (exp.msg) return exp.msg;
  if (!an) return t('暂无导出节点：请在画布添加「16 掩码图集输出」');
  if (!C || !C.atlas) return (C && C.atlasNote) || t('暂无数据：请给图集输出连上背景与前景地形');
  return t('就绪：可导出 4×4 图集 PNG 或 16 张单图 ZIP');
}

function renderExport() {
  const an = atlasNode(), C = state.compiled;
  const sizeIdx = an ? an.data.size : 1;
  const tw = SIZES[sizeIdx] || 128, th = tw / 2;
  const opts = DEFS.atlasout.props[0].opts;
  const can = !!(an && C && C.atlas && !exp.busy);
  const msg = exportStatusText(an, C);
  let html = '<div class="exp-head"><div><div class="exp-title">' + esc(t('全局导出')) + '</div><div class="exp-sub">' + esc(t('复用「16 掩码图集输出」节点的渲染与编码逻辑，导出为透明背景 PNG / ZIP')) + '</div></div>';
  html += '<label class="exp-size">' + esc(t('瓦片尺寸')) + ' <span class="selwrap"><select id="expSize"' + (an ? '' : ' disabled') + ' aria-label="' + esc(t('瓦片尺寸')) + '">' +
    opts.map(function (o, i) { return '<option value="' + i + '"' + (i === sizeIdx ? ' selected' : '') + '>' + esc(t(o)) + '</option>'; }).join('') +
    '</select><svg class="chev" data-icon="tabler:chevron-down" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6l6 -6"/></svg></span></label></div>';
  html += '<div class="exp-grid">';
  html += '<div class="exp-card"><span>' + esc(t('当前瓦片')) + '</span><b>' + tw + ' × ' + th + ' px</b></div>';
  html += '<div class="exp-card"><span>' + esc(t('导出范围')) + '</span><b>' + esc(t('4 × 4 = 16 张')) + '</b></div>';
  html += '<div class="exp-card"><span>' + esc(t('图集尺寸')) + '</span><b>' + (tw * 4) + ' × ' + (th * 4) + ' px</b></div>';
  html += '</div>';
  html += '<div class="exp-files"><span>' + esc(t('PNG 默认名')) + '</span><code>' + esc(atlasFileName(tw)) + '</code><span>' + esc(t('ZIP 默认名')) + '</span><code>' + esc(zipFileName(tw)) + '</code><span>' + esc(t('单图命名')) + '</span><code>' + esc(t('tile_<x><y>_<掩码上右下左>.png')) + '</code></div>';
  html += '<div class="exp-actions"><button class="btn-primary" id="btnExpSheet" data-gact="sheet"' + (can ? '' : ' disabled') + ' title="' + esc(t('导出 4×4 图集 PNG（透明背景）')) + '">' + esc(t('导出当前 PNG')) + '</button>' +
    '<button class="btn-secondary" id="btnExpZip" data-gact="zip"' + (can ? '' : ' disabled') + ' title="' + esc(t('导出 16 张单图 ZIP')) + '">' + esc(t('导出 ZIP')) + '</button></div>';
  html += '<div class="exp-status' + (exp.busy ? ' busy' : (exp.kind ? ' ' + esc(exp.kind) : '')) + '" id="expStatus" role="status" aria-live="polite">' + esc(msg) + '</div>';
  return html;
}

async function startExport(act) {
  const an = atlasNode(), C = state.compiled;
  if (!an || !C || !C.atlas || exp.busy) return;
  exp.busy = true; exp.msg = ''; exp.kind = '';
  refreshPanel();
  try {
    const res = await hooks.exportNode(act, an, function (msg, kind) {
      // exporter reports completion/cancel/error; busy state is owned by this panel.
      const busyText = t('正在导出…');
      if (msg && msg !== busyText) { exp.msg = msg; exp.kind = kind || ''; exp.busy = false; refreshPanel(); }
    });
    if (res && typeof res === 'object') {
      if (typeof res.ms === 'number') setUi({ exportMs: res.ms });
      if (res.message) { exp.msg = res.message; exp.kind = res.status === 'saved' ? 'ok' : (res.status === 'error' ? 'err' : ''); }
    }
  } catch (err) {
    exp.msg = t('导出失败：%s', err && err.message ? err.message : String(err)); exp.kind = 'err';
  } finally {
    exp.busy = false;
    refreshPanel();
  }
}

/* ======================= Legend and statistics ======================= */

function renderStats() {
  const C = state.compiled;
  const an = atlasNode();
  let html = '<div class="st-sec"><div class="st-title">' + esc(t('地形占比')) + '</div>';
  if (C && C.map) {
    const count = {};
    for (let i = 0; i < 25; i++) { const s = C.map.lat[i]; count[s] = (count[s] || 0) + 1; }
    html += '<div class="st-terr">';
    C.slots.forEach(function (s, i) {
      const n = count[i] || 0, pct = (n / 25 * 100);
      html += '<div class="st-terr-row"><i class="sw" style="background:' + esc(s.color) + '"></i><span>' + esc(t(KINDS[s.kind])) + '</span><span class="bar"><b style="width:' + pct.toFixed(1) + '%;background:' + esc(s.color) + '"></b></span><span class="mono">' + esc(t('%d 格 · %s%%', n, pct.toFixed(1))) + '</span></div>';
    });
    html += '</div>';
  } else {
    html += '<div class="placeholder">' + esc(t('暂无数据：%s', (C && C.mapNote) || t('未连接地图输出'))) + '</div>';
  }
  html += '</div>';
  html += '<div class="st-sec"><div class="st-title">' + esc(t('节点端口图例')) + '</div><div class="pins-legend">' +
    PORT_LEGEND.map(function (p) { return '<span style="--pc:var(--c-' + p + '-dot)"><i></i>' + esc(t(PTYPES[p])) + '</span>'; }).join('') + '</div></div>';
  html += '<div class="st-sec"><div class="st-title">' + esc(t('生成统计')) + '</div><div class="kv">';
  html += '<span>' + esc(t('地形图例')) + '</span><span><span class="legend" id="legend">' + (C ? C.slots.map(function (s) { return '<span><i style="background:' + esc(s.color) + '"></i>' + esc(t(KINDS[s.kind])) + '</span>'; }).join('') + (C.over ? '<span style="color:var(--c-trans-dot)">' + esc(t('地形超过 8 种，多出的会被合并')) + '</span>' : '') : '') + '</span></span>';
  const tw = SIZES[an ? an.data.size : 1] || 128;
  html += '<span>' + esc(t('生成瓦片数')) + '</span><span class="mono">' + (C && C.atlas && an ? esc(t('16 张（4×4）· %d × %d px', tw, tw / 2)) : esc(t('暂无数据'))) + '</span>';
  html += '<span>' + esc(t('求值耗时')) + '</span><span class="mono">' + (ui.evalMs || 0).toFixed(1) + ' ms</span>';
  html += '<span>' + esc(t('最近导出耗时')) + '</span><span class="mono">' + (ui.exportMs == null ? esc(t('暂无导出记录')) : ui.exportMs.toFixed(0) + ' ms') + '</span>';
  html += '</div></div>';
  return html;
}

/* ======================= Tabs and refresh ======================= */

function applyTabs() {
  TABS.forEach(function (tab) {
    const btn = document.querySelector('#inspectorTabs button[data-tab="' + tab + '"]');
    const panel = $('panel' + tab.charAt(0).toUpperCase() + tab.slice(1));
    const on = ui.tab === tab;
    if (btn) { btn.setAttribute('aria-selected', on ? 'true' : 'false'); btn.tabIndex = on ? 0 : -1; }
    if (panel) panel.hidden = !on;
  });
}

export function refreshPanel() {
  if (!inited) return;
  const pi = $('panelInspector'), pe = $('panelExport'), ps = $('panelStats');
  if (pi) pi.innerHTML = renderInspector();
  if (pe) pe.innerHTML = renderExport();
  if (ps) ps.innerHTML = renderStats();
  applyTabs();
}

export function setTab(tab) {
  if (TABS.indexOf(tab) < 0) return;
  setUi({ tab: tab });
}

export function initPanel() {
  if (inited) return;
  inited = true;
  const tabsEl = $('inspectorTabs');
  if (tabsEl) {
    tabsEl.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-tab]') : null;
      if (b) setTab(b.dataset.tab);
    });
    tabsEl.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return;
      const i = TABS.indexOf(ui.tab);
      let n = i;
      if (e.key === 'ArrowRight') n = (i + 1) % TABS.length;
      else if (e.key === 'ArrowLeft') n = (i + TABS.length - 1) % TABS.length;
      else if (e.key === 'Home') n = 0;
      else n = TABS.length - 1;
      e.preventDefault();
      setTab(TABS[n]);
      const btn = tabsEl.querySelector('button[data-tab="' + TABS[n] + '"]');
      if (btn) btn.focus();
    });
  }
  const pe = $('panelExport');
  if (pe) {
    pe.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-gact]') : null;
      if (b && !b.disabled) startExport(b.dataset.gact);
    });
    pe.addEventListener('change', function (e) {
      const s = e.target;
      if (!s || s.id !== 'expSize') return;
      const an = atlasNode();
      if (!an) return;
      an.data.size = +s.value;
      exp.msg = ''; exp.kind = ''; // Clear the previous export result when tile size changes.
      hooks.markDirty();
      hooks.commit();
      refreshPanel();
    });
  }
  subscribeUi(function () { applyTabs(); refreshPanel(); });
  refreshPanel();
}
