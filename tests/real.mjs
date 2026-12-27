// Real WebView2 checks (`npm run test:app`): launches a debug instance, attaches via CDP and verifies real plugin-store persistence,
// restart restore, JSON save/open dialog round-trips and real fs writes of the atlas PNG / tile ZIP (test hooks only replace path picking;
// I/O goes through real plugin IPC).
// Covers S3 regression + S4 subset + S5 full checks (version/window config, anti-flash background, alert removal, button busy state and focus return,
// U2/U2.1 layout specs, real rendering of three views and language menu interaction) plus 0.3.0 localization (.po catalogs, native title, persistence).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { fetchJson, connectCdp } from './cdp.mjs';
import { decodePng, pixelAt, parseZip } from './formats.mjs';
import { REF_ROWS } from '../src/js/config.js';
import { layout as appLayout } from '../src/js/gl-renderer.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'output');
fs.mkdirSync(outDir, { recursive: true });
const PORT = process.env.TILECROPPER_TEST_PORT || '9223';
const APP_URL_RE = /127\.0\.0\.1:1430/;
const STORE_DIR = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'com.tilecropper.desktop');
const STORE_FILE = path.join(STORE_DIR, 'tilecropper.json');
const JSON_SAVE_PATH = path.join(outDir, 's3_real_graph.json').replace(/\\/g, '/');
const BAD_JSON_PATH = path.join(outDir, 's3_real_bad.json').replace(/\\/g, '/');
const S4_ATLAS_128 = path.join(outDir, 's4_real_atlas_128.png').replace(/\\/g, '/');
const S4_ZIP_128 = path.join(outDir, 's4_real_tiles_128.zip').replace(/\\/g, '/');
const S4_CANCEL = path.join(outDir, 's4_real_cancel.png').replace(/\\/g, '/');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
function check(name, ok, detail) {
  checks.push({ name, status: ok ? '通过' : '失败', detail: detail || '' });
  console.log(`${ok ? '通过' : '失败'} | ${name}${detail ? ' | ' + detail : ''}`);
}

function readStore() {
  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const o = JSON.parse(raw);
    return { exists: true, raw, obj: o, bytes: Buffer.byteLength(raw) };
  } catch (e) {
    return { exists: false, error: e.message };
  }
}
async function waitStore(pred, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const s = readStore();
    if (s.exists) {
      try { if (pred(s.obj, s)) return s; } catch (e) { /* File may still be being written */ }
    }
    await sleep(150);
  }
  return null;
}

/* ---------------- Start / stop app instances ---------------- */

function buildEnv() {
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  env[pathKey] = (env[pathKey] || '') + path.delimiter + path.join(os.homedir(), '.cargo', 'bin');
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete env[k];
  env.CARGO_NET_OFFLINE = 'true';
  env.TILECROPPER_DEBUG_PORT = PORT;
  env.TILECROPPER_DEBUG_EXTRA_ARGS = process.env.TILECROPPER_DEBUG_EXTRA_ARGS || '--no-sandbox';
  return env;
}

function startApp(label) {
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'dev-debug.mjs')], {
    cwd: root,
    env: buildEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let log = '';
  const push = (d) => { log += String(d); if (log.length > 40000) log = log.slice(-20000); };
  child.stdout.on('data', push);
  child.stderr.on('data', push);
  child.on('exit', () => {});
  console.log(`[${label}] 已启动 dev:debug（pid=${child.pid}，调试端口 ${PORT}）`);
  return { child, label, getLog: () => log };
}

function stopApp(app) {
  if (!app || !app.child || app.child.exitCode !== null) return;
  console.log(`[${app.label}] 停止进程树 pid=${app.child.pid}`);
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(app.child.pid), '/T', '/F'], { stdio: 'ignore' });
  else app.child.kill('SIGTERM');
}

async function waitPortClosed(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { await fetchJson(`http://127.0.0.1:${PORT}/json/version`, 800); } catch (e) { return true; }
    await sleep(250);
  }
  return false;
}

async function attach(app) {
  const start = Date.now();
  let page = null;
  while (Date.now() - start < 240000) {
    if (app.child.exitCode !== null) throw new Error(`[${app.label}] dev:debug 提前退出（code=${app.child.exitCode}）：\n` + app.getLog().slice(-3000));
    try {
      const list = await fetchJson(`http://127.0.0.1:${PORT}/json/list`, 3000);
      page = list.find((t) => t.type === 'page' && APP_URL_RE.test(t.url || ''));
      if (page) break;
    } catch (e) { /* Window not ready yet */ }
    await sleep(400);
  }
  if (!page) throw new Error(`[${app.label}] 等待真机窗口超时（240s）\n` + app.getLog().slice(-3000));
  const cdp = await connectCdp(page.webSocketDebuggerUrl);
  const errors = [];
  cdp.on((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') errors.push('异常：' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push('console.error：' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const browser = await cdp.evaluate(`navigator.userAgent`);
  return { cdp, errors, browser, page };
}

async function waitReady(cdp, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await cdp.evaluate(`!!(window.__tc && document.documentElement.dataset.ready === '1' && window.__tc.getState().compiled)`)) return true;
    } catch (e) { /* Navigating / evaluating */ }
    await sleep(150);
  }
  return false;
}

async function waitFor(cdp, expr, timeoutMs = 8000, step = 120) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (await cdp.evaluate(expr)) return true; } catch (e) { /* Page reloading */ }
    await sleep(step);
  }
  return false;
}

async function mouseDrag(cdp, from, to, button = 'left', steps = 8) {
  const bits = button === 'middle' ? 4 : 1;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button, buttons: bits, clickCount: 1 });
  await sleep(60);
  for (let i = 1; i <= steps; i++) {
    const x = from.x + (to.x - from.x) * i / steps, y = from.y + (to.y - from.y) * i / steps;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button, buttons: bits });
    await sleep(15);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button, buttons: 0, clickCount: 1 });
  await sleep(150);
}

async function shot(cdp, name) {
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(data, 'base64');
    fs.writeFileSync(path.join(outDir, name), buf);
    return true;
  } catch (e) { return false; }
}

// Captures a screenshot and decodes it to RGBA pixels (for real rendering checks; not saved to disk)
async function capturePng(cdp, name) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(data, 'base64');
  if (name) fs.writeFileSync(path.join(outDir, name), buf);
  return decodePng(buf);
}
// Compares against the U2 canvas background --bg-canvas #15161A = rgb(21, 22, 26)
function isBg(px, tol = 6) {
  return Math.abs(px[0] - 21) <= tol && Math.abs(px[1] - 22) <= tol && Math.abs(px[2] - 26) <= tol;
}
// CSS pixel coordinates -> screenshot device pixels (WebView2 screenshots scale by DPR; use png/innerWidth)
function pxAtCss(png, sx, sy, cx, cy) {
  const x = Math.max(0, Math.min(png.width - 1, Math.round(cx * sx)));
  const y = Math.max(0, Math.min(png.height - 1, Math.round(cy * sy)));
  return pixelAt(png, x, y);
}
// Real mouse click (CDP Input events trigger the full pointerdown/mousedown/click sequence)
async function mouseClick(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(40);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(160);
}
async function pressEscape(cdp) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(160);
}
// Reads the native top-level window title reported by Windows (used to verify setTitle on locale change).
function getNativeTitle() {
  if (process.platform !== 'win32') return '';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-Process | Where-Object { $_.MainWindowTitle -like 'TileCropper*' } | Select-Object -First 1).MainWindowTitle"], { encoding: 'utf8', timeout: 20000 });
  return String(r.stdout || '').trim();
}

/* ---------------- Main flow ---------------- */

const result = { stage: '0.3.0', time: new Date().toISOString(), platform: process.platform, storeFile: STORE_FILE, checks, errors: [], screenshots: [] };
let backupPath = null;
let app1 = null, app2 = null;
let exitCode = 0;

try {
  // Back up an existing store file and restore it after the test; if none existed, keep the generated one for inspection
  if (fs.existsSync(STORE_FILE)) {
    backupPath = STORE_FILE + '.test-bak';
    fs.copyFileSync(STORE_FILE, backupPath);
    fs.rmSync(STORE_FILE, { force: true });
    console.log('已备份原有 store 文件：' + backupPath);
  }
  for (const p of [JSON_SAVE_PATH, BAD_JSON_PATH, S4_ATLAS_128, S4_ZIP_128, S4_CANCEL]) { try { fs.rmSync(p, { force: true }); } catch (e) {} }

  /* ===== First launch: real plugin-store autosave + real JSON write ===== */
  app1 = startApp('实例1');
  const a1 = await attach(app1);
  result.browser = a1.browser;
  const ready1 = await waitReady(a1.cdp);
  await sleep(500);

  const base = await a1.cdp.evaluate(`(() => ({
    ready: document.documentElement.dataset.ready, desktop: window.__tc.isDesktop(), backend: window.__tc.storeBackend(),
    nodes: window.__tc.G.nodes.length, links: window.__tc.G.links.length, slots: window.__tc.getState().compiled.slots.length,
    hist: window.__tc.histInfo(), undoDisabled: document.getElementById('btnUndo').disabled, redoDisabled: document.getElementById('btnRedo').disabled,
    title: document.title,
  }))()`);
  check('真机启动：WebView2 就绪，运行于桌面模式且 store 后端为 plugin-store',
    ready1 && base.ready === '1' && base.desktop === true && base.backend === 'plugin-store',
    `UA=${String(a1.browser).slice(0, 80)}… desktop=${base.desktop} backend=${base.backend}`);
  check('真机首次启动（空存档）：载入默认参考图 8 节点 / 10 连线 / 2 槽位，撤销重做禁用',
    base.nodes === 8 && base.links === 10 && base.slots === 2 && base.hist.undo === 0 && base.hist.redo === 0 && base.undoDisabled && base.redoDisabled,
    `nodes=${base.nodes} links=${base.links} slots=${base.slots} hist=${JSON.stringify(base.hist)}`);

  /* ===== S5 full: version/window config, runtime behavior and real rendering of three views ===== */
  // Static checks: version consistent in three files, window metadata, anti-flash background, alert removed
  const conf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const cargoText = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const winCfg = (conf.app.windows || []).find((w) => w.label === 'main') || {};
  const cargoVer = (/^version\s*=\s*"([^"]+)"/m.exec(cargoText) || [])[1] || '';
  const cap = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri', 'capabilities', 'default.json'), 'utf8'));
  const hasSetTitle = (cap.permissions || []).includes('core:window:allow-set-title');
  check('S5 版本与窗口配置：package.json / Cargo.toml / tauri.conf.json 均为 0.3.0，标题/副标题/默认 1440×920/最小 1024×640/防白闪底色 #15161A，具备 set-title 权限',
    pkg.version === '0.3.0' && cargoVer === '0.3.0' && conf.version === '0.3.0' && winCfg.title === 'TileCropper · 等距双网格地形编辑器' &&
    conf.bundle.shortDescription === 'Isometric Dual-Grid Terrain Editor' && hasSetTitle &&
    winCfg.width === 1440 && winCfg.height === 920 && winCfg.minWidth === 1024 && winCfg.minHeight === 640 &&
    winCfg.center === true && winCfg.resizable === true && String(winCfg.backgroundColor).toLowerCase() === '#15161a' &&
    (conf.bundle.icon || []).length >= 4 && (conf.bundle.targets || []).includes('nsis'),
    `pkg=${pkg.version} cargo=${cargoVer} conf=${conf.version} 窗口=${winCfg.width}×${winCfg.height} 最小=${winCfg.minWidth}×${winCfg.minHeight} bg=${winCfg.backgroundColor} 副标题="${conf.bundle.shortDescription}" setTitle=${hasSetTitle} icons=${(conf.bundle.icon || []).length} targets=[${(conf.bundle.targets || []).join(',')}]`);
  const jsDir = path.join(root, 'src', 'js');
  const alertFiles = fs.readdirSync(jsDir).filter((f) => f.endsWith('.js') && /\balert\s*\(/.test(fs.readFileSync(path.join(jsDir, f), 'utf8')));
  const htmlAlert = /\balert\s*\(/.test(fs.readFileSync(path.join(root, 'src', 'index.html'), 'utf8'));
  check('S5 alert 全部移除：src/js 与 index.html 不含 alert( 调用（统一改用应用内非阻塞提示）',
    alertFiles.length === 0 && !htmlAlert, `命中文件=[${alertFiles.join(',')}] html=${htmlAlert}`);
  const libRs = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');
  const baseArgs = (/const BASE_BROWSER_ARGS: &str = "([^"]+)"/.exec(libRs) || [])[1] || '';
  const argFlags = baseArgs.split(/\s+/);
  check('0.3.0 浏览器参数：默认 --disable-gpu 软件合成 + SwiftShader 软件 WebGL（原生下拉菜单可见、画布拖动流畅）',
    ['--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'].every((f) => argFlags.includes(f)),
    `BASE_BROWSER_ARGS="${baseArgs}"`);

  // Real UI specs and rendering (default reference sample, compare view)
  const s5 = await a1.cdp.evaluate(`(() => {
    const svgs = Array.from(document.querySelectorAll('svg[data-icon]'));
    const names = svgs.map((s) => s.getAttribute('data-icon'));
    const lb = document.getElementById('btnLang');
    const ui = window.__tc.getUi();
    const cv = document.getElementById('gl'), r = cv.getBoundingClientRect();
    const bl = document.querySelector('.brand svg.logo');
    const brandText = document.querySelector('.brand').textContent.replace(/\s+/g, ' ').trim();
    return {
      title: document.title, htmlLang: document.documentElement.lang, uiLang: ui.lang, hasMinimap: 'minimap' in ui,
      w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio, sw: screen.width, sh: screen.height,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      groups: Array.from(document.querySelectorAll('.topbar .tb-group')).map((g) => g.getAttribute('aria-label') || 'brand'),
      minimapEls: document.querySelectorAll('#minimap, #minimapCv, #toolMinimap, .minimap').length,
      iconCount: svgs.length, iconNames: names,
      iconAllTabler: names.length > 0 && names.every((n) => /^tabler:[a-z0-9-]+$/.test(n)),
      brandLogo: bl ? { icon: bl.getAttribute('data-icon'), w: bl.getAttribute('width'), h: bl.getAttribute('height'), color: getComputedStyle(bl).color, hasImg: !!document.querySelector('.brand img') } : null,
      brandText: brandText,
      langText: lb ? lb.textContent.replace(/\\s+/g, ' ').trim() : '',
      langIcon: lb && lb.querySelector('svg') ? lb.querySelector('svg').getAttribute('data-icon') : '',
      langAria: lb ? lb.getAttribute('aria-expanded') : '',
      slots: document.querySelectorAll('#atlGrid path.slot').length,
      frames: document.querySelectorAll('#atlGrid path.frame').length,
      idxs: document.querySelectorAll('#atlGrid text.idx').length,
      canvas: { W: cv.width, H: cv.height, left: r.left, top: r.top, rw: r.width, rh: r.height },
      mode: window.__tc.getState().mode,
    };
  })()`);
  const nativeTitle1 = getNativeTitle();
  check('S5 真机窗口与元数据：标题/中文界面/深色画布底色与配置一致，系统窗口标题同步，窗口不小于最小尺寸，WebGL 画布已就绪',
    s5.title === 'TileCropper · 等距双网格地形编辑器' && nativeTitle1 === s5.title && s5.htmlLang === 'zh-CN' && s5.uiLang === 'zh-CN' &&
    s5.bodyBg === 'rgb(21, 22, 26)' && s5.w >= 1024 && s5.h >= 640 && s5.canvas.W > 0 && s5.canvas.H > 0,
    `title="${s5.title}" 原生标题="${nativeTitle1}" lang=${s5.htmlLang}/${s5.uiLang} 视口=${s5.w}×${s5.h} CSS DPR=${s5.dpr} 屏幕=${s5.sw}×${s5.sh} 底色=${s5.bodyBg} 画布=${s5.canvas.W}×${s5.canvas.H}px`);
  const groupsOk = s5.groups.length === 6 && ['brand', '编辑', '节点与视图', '文件与导出', '界面语言', '面板布局'].every((g) => s5.groups.includes(g));
  check('S5 真机 U2/U2.1 界面：6 个顶栏分组、无小地图、Tabler 图标统一、品牌标志为蓝色立方体（tabler:cube）、语言按钮「简体中文」、16 掩码槽位层 16 槽',
    groupsOk && s5.minimapEls === 0 && !s5.hasMinimap && s5.iconAllTabler && s5.iconCount >= 30 &&
    ['tabler:device-floppy', 'tabler:folder-open', 'tabler:download', 'tabler:language', 'tabler:layout-sidebar-right-collapse', 'tabler:cube'].every((n) => s5.iconNames.includes(n)) &&
    !!s5.brandLogo && s5.brandLogo.icon === 'tabler:cube' && s5.brandLogo.w === '18' && s5.brandLogo.h === '18' && s5.brandLogo.color === 'rgb(74, 115, 168)' && !s5.brandLogo.hasImg && s5.brandText === 'TileCropper' &&
    s5.langText.includes('简体中文') && s5.langIcon === 'tabler:language' && s5.slots === 16 && s5.frames === 16 && s5.idxs === 16 && s5.mode === 0,
    `分组=[${s5.groups.join(' / ')}] 小地图元素=${s5.minimapEls} ui.minimap=${s5.hasMinimap} 图标=${s5.iconCount}（全 Tabler=${s5.iconAllTabler}） 品牌标志=${JSON.stringify(s5.brandLogo)} 语言按钮="${s5.langText}" 槽位=${s5.slots}/${s5.frames}/${s5.idxs}`);

  // Real mouse/keyboard interaction with the language menu
  const lbc = await a1.cdp.evaluate(`(() => { const r = document.getElementById('btnLang').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await mouseClick(a1.cdp, lbc.x, lbc.y);
  const langOpen = await a1.cdp.evaluate(`(() => {
    const m = document.getElementById('langMenu'), b = document.getElementById('btnLang'), mr = m.getBoundingClientRect(), br = b.getBoundingClientRect();
    return {
      hidden: m.hidden, expanded: b.getAttribute('aria-expanded'),
      items: Array.from(m.querySelectorAll('.lang-item')).map((it) => ({ lang: it.dataset.lang, on: it.classList.contains('on'), disabled: it.disabled, text: it.textContent.replace(/\\s+/g, ' ').trim(), check: !!it.querySelector('svg[data-icon="tabler:check"]') })),
      w: mr.width, h: mr.height, gapRight: Math.abs(mr.right - br.right), below: mr.top - br.bottom,
    };
  })()`);
  await pressEscape(a1.cdp);
  const langClosed = await a1.cdp.evaluate(`({ hidden: document.getElementById('langMenu').hidden, expanded: document.getElementById('btnLang').getAttribute('aria-expanded'), lang: window.__tc.getUi().lang, active: document.activeElement ? document.activeElement.id : '' })`);
  const zhItem = langOpen.items.find((i) => i.lang === 'zh-CN'), enItem = langOpen.items.find((i) => i.lang === 'en');
  check('S5 真机语言菜单交互：鼠标点击展开、简体中文选中 / English 可选、Esc 关闭且语言不变',
    !langOpen.hidden && langOpen.expanded === 'true' && langOpen.items.length === 2 && !!zhItem && zhItem.on && zhItem.check && !zhItem.disabled &&
    !!enItem && !enItem.disabled && !enItem.on && enItem.text.includes('English') && !enItem.text.includes('即将支持') &&
    langOpen.w >= 160 && langOpen.gapRight <= 1 && langOpen.below >= 0 && langOpen.below <= 12 &&
    langClosed.hidden && langClosed.expanded === 'false' && langClosed.lang === 'zh-CN' && langClosed.active === 'btnLang',
    `菜单=${Math.round(langOpen.w)}×${Math.round(langOpen.h)} 右对齐误差=${langOpen.gapRight.toFixed(1)}px 选项=[${langOpen.items.map((i) => i.lang + (i.on ? '*' : '') + (i.disabled ? '(禁用)' : '')).join(', ')}] Esc后 hidden=${langClosed.hidden} lang=${langClosed.lang} 焦点=${langClosed.active}`);

  // Native <select> dropdowns must open on real mouse click (top bar project selector and node material selector)
  const selC = await a1.cdp.evaluate(`(() => { const s = document.getElementById('selSample'); const r = s.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, value: s.value }; })()`);
  await mouseClick(a1.cdp, selC.x, selC.y);
  const selOpen = await a1.cdp.evaluate(`(() => { const s = document.getElementById('selSample'); return { open: s.matches(':open'), active: document.activeElement === s, value: s.value }; })()`);
  await pressEscape(a1.cdp);
  const selClosed = await a1.cdp.evaluate(`(() => { const s = document.getElementById('selSample'); return { open: s.matches(':open'), value: s.value }; })()`);
  const nselC = await a1.cdp.evaluate(`(() => { const s = document.querySelector('#nodes .node select'); if (!s) return null; const r = s.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  let nselOpen = { open: false, active: false };
  if (nselC) {
    await mouseClick(a1.cdp, nselC.x, nselC.y);
    nselOpen = await a1.cdp.evaluate(`(() => { const s = document.querySelector('#nodes .node select'); return { open: s.matches(':open'), active: document.activeElement === s }; })()`);
    await pressEscape(a1.cdp);
  }
  check('0.3.0 真机原生下拉菜单：鼠标点击工程下拉与节点材质下拉均可展开（:open），Esc 关闭且不改变选择',
    selOpen.open && selOpen.active && !selClosed.open && selClosed.value === selC.value && !!nselC && nselOpen.open && nselOpen.active,
    `工程下拉 open=${selOpen.open} active=${selOpen.active} Esc后 open=${selClosed.open} 值不变=${selClosed.value === selC.value}；节点下拉 open=${nselOpen.open} active=${nselOpen.active}`);

  // Right-click on empty canvas: only the add-node menu opens, the browser context menu is suppressed
  const rc = await a1.cdp.evaluate(`(() => {
    window.__ctxEvents = [];
    window.__ctxProbe = function (e) { setTimeout(function () { window.__ctxEvents.push({ prevented: e.defaultPrevented }); }, 0); };
    window.addEventListener('contextmenu', window.__ctxProbe);
    const g = document.getElementById('graph').getBoundingClientRect();
    for (let fy = 0.25; fy <= 0.9; fy += 0.05) for (let fx = 0.1; fx <= 0.9; fx += 0.05) {
      const x = g.left + g.width * fx, y = g.top + g.height * fy;
      const el = document.elementFromPoint(x, y);
      if (el && !el.closest('.node, .hit, .cv-tools, #menu')) return { x: x, y: y };
    }
    return null;
  })()`);
  let rcState = { open: false, events: [], title: '' };
  if (rc) {
    await a1.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rc.x, y: rc.y });
    await a1.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rc.x, y: rc.y, button: 'right', buttons: 2, clickCount: 1 });
    await sleep(40);
    await a1.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rc.x, y: rc.y, button: 'right', buttons: 0, clickCount: 1 });
    await sleep(300);
    rcState = await a1.cdp.evaluate(`(() => { const m = document.getElementById('menu'); return { open: m.classList.contains('open'), events: window.__ctxEvents, title: document.getElementById('menuTitle').textContent }; })()`);
    await pressEscape(a1.cdp);
    await a1.cdp.evaluate(`window.removeEventListener('contextmenu', window.__ctxProbe); 1`);
  }
  const rcClosed = await a1.cdp.evaluate(`({ open: document.getElementById('menu').classList.contains('open') })`);
  check('0.3.0 真机右键菜单：画布空白处右键只弹出添加节点菜单，浏览器原生右键菜单被抑制（contextmenu defaultPrevented），Esc 关闭',
    !!rc && rcState.open && rcState.events.length === 1 && rcState.events[0].prevented && rcState.title === '' && !rcClosed.open,
    `右键点=(${rc ? Math.round(rc.x) + ',' + Math.round(rc.y) : '无'}) 菜单open=${rcState.open} contextmenu事件=${JSON.stringify(rcState.events)} 标题="${rcState.title}" Esc后open=${rcClosed.open}`);

  // Real rendering of three views: decode screenshots and sample pixels in the preview canvas
  const s5Shot0 = await capturePng(a1.cdp, 's5_real_view0.png');
  const s5Scale = { x: s5Shot0.width / s5.w, y: s5Shot0.height / s5.h };
  let s5NonBg0 = 0, s5Total0 = 0;
  const s5Colors0 = new Set();
  {
    const r = s5.canvas;
    for (let y = Math.ceil(r.top) + 2; y < r.top + r.rh - 2; y += 4) for (let x = Math.ceil(r.left) + 2; x < r.left + r.rw - 2; x += 4) {
      const p = pxAtCss(s5Shot0, s5Scale.x, s5Scale.y, x, y);
      s5Total0++;
      if (!isBg(p)) s5NonBg0++;
      s5Colors0.add((p[0] >> 3) + ',' + (p[1] >> 3) + ',' + (p[2] >> 3));
    }
  }
  check('S5 真机渲染（变换对比视图）：预览画布已绘制地图与 16 掩码图集（非背景像素与颜色种类）',
    s5NonBg0 > 300 && s5Colors0.size > 15,
    `截图=${s5Shot0.width}×${s5Shot0.height} 采样=${s5Total0} 非背景=${s5NonBg0} 颜色种类=${s5Colors0.size}`);

  // 16-mask view: real mouse click on the segmented control
  const tab1 = await a1.cdp.evaluate(`(() => { const r = document.querySelector('#modeTabs button[data-mode="1"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await mouseClick(a1.cdp, tab1.x, tab1.y);
  const mode1Ok = await waitFor(a1.cdp, `window.__tc.getState().mode === 1`, 4000);
  await sleep(300);
  const s5Shot1 = await capturePng(a1.cdp, 's5_real_view1.png');
  const s5Scale1 = { x: s5Shot1.width / s5.w, y: s5Shot1.height / s5.h };
  const L1 = appLayout(s5.canvas.W, s5.canvas.H, 1, 1);
  let s5Visible1 = 0;
  const s5Diffs1 = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const px = L1.atl[0] + (x + 0.5 - 2) * L1.atl[2], py = L1.atl[1] + (y + 0.5 - 2) * L1.atl[3];
    const cx = s5.canvas.left + px * s5.canvas.rw / s5.canvas.W, cy = s5.canvas.top + py * s5.canvas.rh / s5.canvas.H;
    let best = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const p = pxAtCss(s5Shot1, s5Scale1.x, s5Scale1.y, cx + dx, cy + dy);
      best = Math.max(best, Math.abs(p[0] - 21) + Math.abs(p[1] - 22) + Math.abs(p[2] - 26));
    }
    if (best > 30) s5Visible1++;
    s5Diffs1.push(best);
  }
  const m1Ui = await a1.cdp.evaluate(`({ mode: window.__tc.getState().mode, aria1: document.querySelector('#modeTabs button[data-mode="1"]').getAttribute('aria-selected'), aria0: document.querySelector('#modeTabs button[data-mode="0"]').getAttribute('aria-selected'), slots: document.querySelectorAll('#atlGrid path.slot').length })`);
  check('S5 真机三视图（16 掩码）：真实点击切换，16 个瓦片均着色可见，槽位层保持 16 槽',
    mode1Ok && m1Ui.mode === 1 && m1Ui.aria1 === 'true' && m1Ui.aria0 === 'false' && s5Visible1 === 16 && m1Ui.slots === 16,
    `${s5Visible1}/16 瓦片着色正常，最小色差=${Math.min(...s5Diffs1)} 模式=${m1Ui.mode} 槽位=${m1Ui.slots}`);

  // Map-only view: real mouse click
  const tab2 = await a1.cdp.evaluate(`(() => { const r = document.querySelector('#modeTabs button[data-mode="2"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await mouseClick(a1.cdp, tab2.x, tab2.y);
  const mode2Ok = await waitFor(a1.cdp, `window.__tc.getState().mode === 2`, 4000);
  await sleep(300);
  const s5Shot2 = await capturePng(a1.cdp, 's5_real_view2.png');
  const s5Scale2 = { x: s5Shot2.width / s5.w, y: s5Shot2.height / s5.h };
  let s5NonBg2 = 0;
  {
    const r = s5.canvas;
    for (let y = Math.ceil(r.top) + 2; y < r.top + r.rh - 2; y += 4) for (let x = Math.ceil(r.left) + 2; x < r.left + r.rw - 2; x += 4) {
      if (!isBg(pxAtCss(s5Shot2, s5Scale2.x, s5Scale2.y, x, y))) s5NonBg2++;
    }
  }
  const m2Ui = await a1.cdp.evaluate(`({ mode: window.__tc.getState().mode, aria2: document.querySelector('#modeTabs button[data-mode="2"]').getAttribute('aria-selected'), slots: document.querySelectorAll('#atlGrid path.slot').length })`);
  check('S5 真机三视图（仅地图）：真实点击切换，仅地图区域渲染，图集槽位层清空',
    mode2Ok && m2Ui.mode === 2 && m2Ui.aria2 === 'true' && s5NonBg2 > 150 && m2Ui.slots === 0,
    `非背景采样=${s5NonBg2} 模式=${m2Ui.mode} 槽位=${m2Ui.slots}`);

  // Back to compare view, then continue the S3/S4 flow from the default state
  const tab0 = await a1.cdp.evaluate(`(() => { const r = document.querySelector('#modeTabs button[data-mode="0"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await mouseClick(a1.cdp, tab0.x, tab0.y);
  const mode0Back = await waitFor(a1.cdp, `window.__tc.getState().mode === 0`, 4000);
  await sleep(250);
  const m0Ui = await a1.cdp.evaluate(`({ mode: window.__tc.getState().mode, aria0: document.querySelector('#modeTabs button[data-mode="0"]').getAttribute('aria-selected'), slots: document.querySelectorAll('#atlGrid path.slot').length, nodes: window.__tc.G.nodes.length, links: window.__tc.G.links.length })`);
  check('S5 真机三视图往返：切回变换对比视图后 16 槽位层恢复、图未被改动',
    mode0Back && m0Ui.mode === 0 && m0Ui.aria0 === 'true' && m0Ui.slots === 16 && m0Ui.nodes === 8 && m0Ui.links === 10,
    `模式=${m0Ui.mode} 槽位=${m0Ui.slots} 节点=${m0Ui.nodes} 连线=${m0Ui.links}`);
  result.s5 = {
    viewport: { w: s5.w, h: s5.h, dpr: s5.dpr, screenW: s5.sw, screenH: s5.sh },
    render0: { nonBg: s5NonBg0, samples: s5Total0, colors: s5Colors0.size, shot: `${s5Shot0.width}×${s5Shot0.height}` },
    view1: { visible: s5Visible1, minDiff: Math.min(...s5Diffs1) },
    view2: { nonBg: s5NonBg2 },
    languageMenu: { items: langOpen.items.map((i) => ({ lang: i.lang, on: i.on, disabled: i.disabled })) }
  };
  result.screenshots.push('tests/output/s5_real_view0.png', 'tests/output/s5_real_view1.png', 'tests/output/s5_real_view2.png');

  // After the first launch plugin-store should persist the default graph to the real store file (graph/view)
  const firstStore = await waitStore((o) => typeof o.graph === 'string' && o.view && typeof o.view.k === 'number');
  check('真机自动保存：store 文件真实落盘于 app_data_dir（含 graph / view 键）',
    !!firstStore && path.resolve(STORE_FILE) === path.resolve(STORE_DIR, 'tilecropper.json'),
    firstStore ? `${STORE_FILE}（${firstStore.bytes} 字节，keys=[${Object.keys(firstStore.obj).join(',')}]）` : '未生成 store 文件');

  // Edit: switch to the coast sample + drag the splitter (pw) + middle-button pan (view)
  await a1.cdp.evaluate(`(() => { const s = document.getElementById('selSample'); s.value = 'coast'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(a1.cdp, `window.__tc.G.nodes.length === 12 && window.__tc.getState().compiled && window.__tc.getState().compiled.slots.length === 3`);
  await sleep(400);
  const sp = await a1.cdp.evaluate(`(() => { const r = document.getElementById('splitter').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await mouseDrag(a1.cdp, sp, { x: sp.x - 83, y: sp.y });
  await sleep(300);
  const pwAfterDrag = await a1.cdp.evaluate(`Math.round(document.getElementById('preview').getBoundingClientRect().width)`);
  const gr = await a1.cdp.evaluate(`(() => { const r = document.getElementById('graph').getBoundingClientRect(); return { x: r.x + r.width * 0.5, y: r.y + r.height * 0.5 }; })()`);
  await mouseDrag(a1.cdp, gr, { x: gr.x + 40, y: gr.y - 25 }, 'middle');
  await sleep(400);

  const edited = await a1.cdp.evaluate(`(() => {
    const G = window.__tc.G, C = window.__tc.getState().compiled;
    const w = document.getElementById('world');
    const m = /translate\\(([-0-9.]+)px,\\s*([-0-9.]+)px\\)\\s*scale\\(([-0-9.]+)\\)/.exec(w.style.transform) || [];
    return { nodes: G.nodes.length, links: G.links.length, slots: C.slots.length, legend: document.getElementById('legend').textContent, snap: window.__tc.snapshot(), tx: +m[1], ty: +m[2], tk: +m[3], pw: Math.round(document.getElementById('preview').getBoundingClientRect().width), zoom: document.getElementById('zoomTxt').textContent };
  })()`);

  // Wait for the real store file to sync the latest graph / view / pw
  const synced = await waitStore((o) => {
    if (typeof o.graph !== 'string' || !o.view || typeof o.pw !== 'number') return false;
    const g = JSON.parse(o.graph);
    const pg = JSON.parse(edited.snap);
    return g.nodes.length === 12 && g.links.length === 14 && o.graph === edited.snap && Math.abs(o.view.x - edited.tx) < 0.05 && Math.abs(o.view.k - edited.tk) < 0.002 && o.pw === edited.pw;
  }, 15000);
  check('真机自动保存：编辑后 store 文件同步为海岸线图 + 视图 + 预览宽度（graph / view / pw 三键齐全）',
    !!synced,
    synced ? `keys=[${Object.keys(synced.obj).join(',')}] graph.nodes=12 graph.links=14 view=(${synced.obj.view.x.toFixed(1)}, ${synced.obj.view.y.toFixed(1)}, k=${synced.obj.view.k.toFixed(3)}) pw=${synced.obj.pw}（页面 ${edited.pw}）` : '等待 15s 未同步：' + JSON.stringify(readStore().obj || {}).slice(0, 200));
  if (synced) {
    check('真机自动保存：store.graph 与页面 snapshot() 逐字节一致，pw 与预览宽度一致',
      synced.obj.graph === edited.snap && synced.obj.pw === pwAfterDrag,
      `graphEq=${synced.obj.graph === edited.snap} pw=${synced.obj.pw}/${pwAfterDrag} bytes=${synced.bytes}`);
  }

  // Real JSON save to disk (the hook only replaces path picking; dialog.save + fs.writeFile go through real IPC)
  // The hook delays 250 ms before returning the path and records whether the save button is disabled; afterwards check it is restored and focus returns
  await a1.cdp.evaluate(`(() => {
    window.__alertCount = 0; window.alert = function () { window.__alertCount++; };
    window.__saveBusy = null;
    window.__tilecropperTestHooks = { pickSavePath: (o) => new Promise((resolve) => {
      window.__pickSaveArgs = { defaultPath: o && o.defaultPath, filters: o && o.filters };
      window.__saveBusy = { disabled: document.getElementById('btnSave').disabled };
      setTimeout(() => resolve(${JSON.stringify(JSON_SAVE_PATH)}), 250);
    }) };
  })()`);
  const snapBeforeSave = await a1.cdp.evaluate(`window.__tc.snapshot()`);
  await a1.cdp.evaluate(`document.getElementById('btnSave').click()`);
  const savedNotice = await waitFor(a1.cdp, `(() => { const n = document.getElementById('notice'); return n.classList.contains('show') && n.textContent.indexOf('已保存节点图') >= 0; })()`, 8000);
  await sleep(150);
  let savedText = null, savedParsed = null;
  try { savedText = fs.readFileSync(JSON_SAVE_PATH, 'utf8'); savedParsed = JSON.parse(savedText); } catch (e) {}
  const saveUi = await a1.cdp.evaluate(`(() => { const n = document.getElementById('notice'), b = document.getElementById('btnSave'); return { notice: n.textContent, cls: n.className, args: window.__pickSaveArgs || null, alertCount: window.__alertCount, busy: window.__saveBusy, btnDisabled: b.disabled, active: document.activeElement ? document.activeElement.id : '' }; })()`);
  check('真机 JSON 保存：真实 fs 写入磁盘，文件内容可解析且与 snapshot() 逐字节等价',
    savedNotice && savedText !== null && savedText === snapBeforeSave && savedParsed && Array.isArray(savedParsed.nodes) && savedParsed.nodes.length === 12 && savedParsed.links.length === 14 && saveUi.notice.includes(JSON_SAVE_PATH) && saveUi.cls.includes('ok'),
    `文件=${JSON_SAVE_PATH} 字节=${savedText ? Buffer.byteLength(savedText) : 0} nodes=${savedParsed ? savedParsed.nodes.length : -1} links=${savedParsed ? savedParsed.links.length : -1} 通知="${saveUi.notice}"`);
  check('真机 JSON 保存：系统保存对话框默认名 tilecropper_graph.json 与 json 过滤器',
    saveUi.args && saveUi.args.defaultPath === 'tilecropper_graph.json' && Array.isArray(saveUi.args.filters) && saveUi.args.filters[0].extensions.includes('json'),
    `args=${JSON.stringify(saveUi.args)}`);

  // Switch to biome (20 nodes), then load the saved file through real fs.readTextFile
  await a1.cdp.evaluate(`(() => { const s = document.getElementById('selSample'); s.value = 'biome'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(a1.cdp, `window.__tc.G.nodes.length === 20`);
  await sleep(350);
  await a1.cdp.evaluate(`(() => { window.__loadBusy = null; window.__tilecropperTestHooks = { pickOpenPath: (o) => new Promise((resolve) => {
    window.__pickOpenArgs = { defaultPath: o && o.defaultPath, filters: o && o.filters };
    window.__loadBusy = { disabled: document.getElementById('btnLoad').disabled };
    setTimeout(() => resolve(${JSON.stringify(JSON_SAVE_PATH)}), 250);
  }) }; })()`);
  await a1.cdp.evaluate(`document.getElementById('btnLoad').click()`);
  const loadedNotice = await waitFor(a1.cdp, `(() => { const n = document.getElementById('notice'); return n.classList.contains('show') && n.textContent.indexOf('已载入节点图') >= 0 && window.__tc.G.nodes.length === 12; })()`, 8000);
  await sleep(250);
  const loadUi = await a1.cdp.evaluate(`(() => { const n = document.getElementById('notice'), b = document.getElementById('btnLoad'); return { snap: window.__tc.snapshot(), nodes: window.__tc.G.nodes.length, links: window.__tc.G.links.length, domNodes: document.querySelectorAll('.node').length, wires: document.querySelectorAll('#wires path.w').length, notice: n.textContent, cls: n.className, args: window.__pickOpenArgs || null, sel: document.querySelectorAll('.node.sel').length, busy: window.__loadBusy, btnDisabled: b.disabled, active: document.activeElement ? document.activeElement.id : '' }; })()`);
  check('真机 JSON 载入往返：经真实 readTextFile 读取，图与保存前 snapshot() 完全一致（节点/连线/DOM）',
    loadedNotice && loadUi.snap === snapBeforeSave && loadUi.nodes === 12 && loadUi.links === 14 && loadUi.domNodes === 12 && loadUi.wires === 14 && loadUi.sel === 0 && loadUi.notice.includes(JSON_SAVE_PATH) && loadUi.cls.includes('ok'),
    `snapEq=${loadUi.snap === snapBeforeSave} nodes=${loadUi.nodes} links=${loadUi.links} dom=${loadUi.domNodes} wires=${loadUi.wires} 通知="${loadUi.notice}"`);
  check('真机 JSON 载入：系统打开对话框默认名与过滤器正确',
    loadUi.args && loadUi.args.defaultPath === 'tilecropper_graph.json' && Array.isArray(loadUi.args.filters) && loadUi.args.filters[0].extensions.includes('json'),
    `args=${JSON.stringify(loadUi.args)}`);
  check('S5 真机文件操作体验：保存/载入对话框等待期间触发按钮禁用，完成后恢复可用并归还键盘焦点',
    saveUi.busy && saveUi.busy.disabled === true && saveUi.btnDisabled === false && saveUi.active === 'btnSave' &&
    loadUi.busy && loadUi.busy.disabled === true && loadUi.btnDisabled === false && loadUi.active === 'btnLoad',
    `保存：等待中禁用=${saveUi.busy && saveUi.busy.disabled} 完成后禁用=${saveUi.btnDisabled} 焦点=${saveUi.active}；载入：等待中禁用=${loadUi.busy && loadUi.busy.disabled} 完成后禁用=${loadUi.btnDisabled} 焦点=${loadUi.active}`);

  // Invalid JSON file: localized in-app error, no alert, current graph untouched
  fs.writeFileSync(BAD_JSON_PATH, '{ this is not json', 'utf8');
  await a1.cdp.evaluate(`(() => { document.getElementById('notice').textContent = ''; window.__tilecropperTestHooks = { pickOpenPath: () => ${JSON.stringify(BAD_JSON_PATH)} }; })()`);
  await a1.cdp.evaluate(`document.getElementById('btnLoad').click()`);
  const badNotice = await waitFor(a1.cdp, `(() => { const n = document.getElementById('notice'); return n.classList.contains('show') && n.textContent.indexOf('载入失败') >= 0; })()`, 6000);
  await sleep(150);
  const badUi = await a1.cdp.evaluate(`(() => { const n = document.getElementById('notice'); return { notice: n.textContent, cls: n.className, snap: window.__tc.snapshot(), nodes: window.__tc.G.nodes.length, alertCount: window.__alertCount }; })()`);
  check('真机非法 JSON 文件：应用内中文错误提示，不弹 alert、图不被破坏',
    badNotice && badUi.notice.includes('载入失败') && badUi.notice.includes('不是有效的节点图文件') && badUi.cls.includes('err') && badUi.snap === snapBeforeSave && badUi.nodes === 12 && badUi.alertCount === 0,
    `通知="${badUi.notice}" alert=${badUi.alertCount}`);

  // Cancel load
  await a1.cdp.evaluate(`(() => { document.getElementById('notice').textContent = ''; window.__tilecropperTestHooks = { pickOpenPath: () => null }; })()`);
  await a1.cdp.evaluate(`document.getElementById('btnLoad').click()`);
  const cancelNotice = await waitFor(a1.cdp, `document.getElementById('notice').textContent === '已取消载入'`, 5000);
  const cancelUi = await a1.cdp.evaluate(`({ notice: document.getElementById('notice').textContent, snap: window.__tc.snapshot() })`);
  check('真机取消载入：提示“已取消载入”，图不变', cancelNotice && cancelUi.snap === snapBeforeSave, `通知="${cancelUi.notice}" 图未变=${cancelUi.snap === snapBeforeSave}`);
  await a1.cdp.evaluate(`delete window.__tilecropperTestHooks;`);

  /* ===== S4 subset: real fs writes of atlas PNG / tile ZIP to disk, decoded and verified ===== */
  const expTileNames = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const rb = (xx, yy) => (REF_ROWS[yy] >> xx) & 1;
    expTileNames.push('tile_' + x + y + '_' + rb(x, y) + rb(x + 1, y) + rb(x + 1, y + 1) + rb(x, y + 1) + '.png');
  }
  const readDiskSoon = async (p, timeoutMs = 6000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try { if (fs.existsSync(p)) return fs.readFileSync(p); } catch (e) { /* Write in progress */ }
      await sleep(100);
    }
    return null;
  };

  // Atlas PNG: the hook delays 300 ms before returning the path and records the busy state (buttons disabled + "Exporting…")
  await a1.cdp.evaluate(`(() => {
    window.__realBusy = null;
    window.__pickSaveArgs = [];
    window.__tilecropperTestHooks = { pickSavePath: (o) => new Promise((resolve) => {
      window.__pickSaveArgs.push({ defaultPath: o && o.defaultPath, filters: o && o.filters });
      const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
      window.__realBusy = { note: n.querySelector('.nnote').textContent, disabled: Array.from(n.querySelectorAll('.nbtn[data-act]')).map(b => b.disabled) };
      setTimeout(() => resolve(${JSON.stringify(S4_ATLAS_128)}), 300);
    }) };
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
    n.querySelector('.nbtn[data-act="sheet"]').click();
  })()`);
  const atlasNotice = await waitFor(a1.cdp, `(() => { const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出'); return n.querySelector('.nnote').textContent === '已导出图集：512×256 px · 透明背景'; })()`, 15000);
  const atlasBuf = await readDiskSoon(S4_ATLAS_128);
  const atlasUi = await a1.cdp.evaluate(`(() => { const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出'); return { note: n.querySelector('.nnote').textContent, btns: Array.from(n.querySelectorAll('.nbtn[data-act]')).map(b => b.disabled), busy: window.__realBusy, args: window.__pickSaveArgs }; })()`);
  let atlasPng = null, atlasErr = '';
  try { atlasPng = atlasBuf ? decodePng(atlasBuf) : null; } catch (e) { atlasErr = e.message; }
  let atlasCornersOk = false, atlasCentersOk = false;
  if (atlasPng) {
    atlasCornersOk = [[0, 0], [atlasPng.width - 1, 0], [0, atlasPng.height - 1], [atlasPng.width - 1, atlasPng.height - 1]].map(([x, y]) => pixelAt(atlasPng, x, y)[3]).every((a) => a === 0);
    atlasCentersOk = true;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) if (pixelAt(atlasPng, x * 128 + 64, y * 64 + 32)[3] !== 255) atlasCentersOk = false;
  }
  check('真机 S4 图集导出：真实 fs 写入 s4_real_atlas_128.png（512×256 RGBA，角点透明、16 瓦片中心不透明）',
    atlasNotice && !!atlasPng && atlasPng.width === 512 && atlasPng.height === 256 && atlasPng.colorType === 6 && atlasCornersOk && atlasCentersOk && atlasUi.note === '已导出图集：512×256 px · 透明背景',
    atlasPng ? `文件=${S4_ATLAS_128} 字节=${atlasBuf.length} 尺寸=${atlasPng.width}×${atlasPng.height} colorType=${atlasPng.colorType} 角点透明=${atlasCornersOk} 中心全不透明=${atlasCentersOk}` : `解码失败：${atlasErr || '文件未落盘'}`);
  check('真机 S4 图集导出：默认名 tilecropper_atlas_128x64.png 与 png 过滤器；导出期间按钮禁用并显示“正在导出…”，完成后恢复',
    atlasUi.args.length === 1 && atlasUi.args[0].defaultPath === 'tilecropper_atlas_128x64.png' && atlasUi.args[0].filters[0].extensions.includes('png') && !!atlasUi.busy && atlasUi.busy.note === '正在导出…' && atlasUi.busy.disabled.length === 2 && atlasUi.busy.disabled.every(Boolean) && atlasUi.btns.every((d) => d === false),
    `args=${JSON.stringify(atlasUi.args)} 导出中提示="${atlasUi.busy ? atlasUi.busy.note : '?'}" 导出中禁用=${JSON.stringify(atlasUi.busy ? atlasUi.busy.disabled : null)} 完成后禁用=${JSON.stringify(atlasUi.btns)}`);

  // Tile ZIP: 16 PNGs of 128x64 + pixel-identical to atlas crops
  await a1.cdp.evaluate(`(() => {
    window.__pickSaveArgs = [];
    window.__tilecropperTestHooks = { pickSavePath: (o) => { window.__pickSaveArgs.push({ defaultPath: o && o.defaultPath, filters: o && o.filters }); return ${JSON.stringify(S4_ZIP_128)}; } };
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
    n.querySelector('.nbtn[data-act="zip"]').click();
  })()`);
  const zipNotice = await waitFor(a1.cdp, `(() => { const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出'); return n.querySelector('.nnote').textContent === '已导出 16 张单图：128×64 px · tile_坐标_掩码(上右下左).png'; })()`, 25000);
  const zipBuf = await readDiskSoon(S4_ZIP_128);
  const zipUi = await a1.cdp.evaluate(`(() => { const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出'); return { note: n.querySelector('.nnote').textContent, btns: Array.from(n.querySelectorAll('.nbtn[data-act]')).map(b => b.disabled), args: window.__pickSaveArgs }; })()`);
  let zip = null, zipErr = '';
  try { zip = zipBuf ? parseZip(zipBuf) : null; } catch (e) { zipErr = e.message; }
  const zipNames = zip ? zip.entries.map((e) => e.name) : [];
  let tilesOk = false, cropDiff = 0, cornersOk = true, centersOk = true;
  if (zip && zip.entries.length === 16) {
    tilesOk = true;
    zip.entries.forEach((e, idx) => {
      const x = idx % 4, y = Math.floor(idx / 4);
      const png = decodePng(e.data);
      if (png.width !== 128 || png.height !== 64 || png.colorType !== 6) tilesOk = false;
      if (![[0, 0], [127, 0], [0, 63], [127, 63]].every(([px, py]) => pixelAt(png, px, py)[3] === 0)) cornersOk = false;
      if (pixelAt(png, 64, 32)[3] !== 255) centersOk = false;
      if (atlasPng) {
        for (let r = 0; r < 64; r++) for (let c = 0; c < 128; c++) {
          const a = pixelAt(atlasPng, x * 128 + c, y * 64 + r), b = pixelAt(png, c, r);
          if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2] || a[3] !== b[3]) cropDiff++;
        }
      }
    });
  }
  check('真机 S4 单图 ZIP 导出：真实 fs 写入 s4_real_tiles_128.zip（16 条目、文件名与掩码一致、CRC 正确、每张 128×64 透明 PNG 且与图集裁剪一致）',
    zipNotice && !!zip && zip.total === 16 && zip.entries.length === 16 && JSON.stringify(zipNames) === JSON.stringify(expTileNames) && tilesOk && cornersOk && centersOk && cropDiff === 0,
    zip ? `文件=${S4_ZIP_128} 字节=${zipBuf.length} 条目=${zip.entries.length}/${zip.total} 文件名一致=${JSON.stringify(zipNames) === JSON.stringify(expTileNames)} 尺寸/类型=${tilesOk} 角点透明=${cornersOk} 中心不透明=${centersOk} 与图集裁剪差异=${cropDiff} 像素` : `ZIP 解析失败：${zipErr || '文件未落盘'}`);
  check('真机 S4 单图 ZIP 导出：默认名 tilecropper_tiles_128x64.zip 与 zip 过滤器；成功提示、按钮恢复',
    zipUi.args.length === 1 && zipUi.args[0].defaultPath === 'tilecropper_tiles_128x64.zip' && zipUi.args[0].filters[0].extensions.includes('zip') && zipUi.note === '已导出 16 张单图：128×64 px · tile_坐标_掩码(上右下左).png' && zipUi.btns.every((d) => d === false),
    `args=${JSON.stringify(zipUi.args)} 提示="${zipUi.note}" 完成后禁用=${JSON.stringify(zipUi.btns)}`);

  // Cancel export: "Export cancelled" notice, nothing written, buttons restored
  await a1.cdp.evaluate(`(() => {
    window.__pickSaveArgs = [];
    window.__tilecropperTestHooks = { pickSavePath: (o) => { window.__pickSaveArgs.push({ defaultPath: o && o.defaultPath }); return null; } };
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
    n.querySelector('.nbtn[data-act="sheet"]').click();
  })()`);
  const cancelExpNotice = await waitFor(a1.cdp, `(() => { const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出'); return n.querySelector('.nnote').textContent === '已取消导出'; })()`, 8000);
  await sleep(200);
  const cancelExpUi = await a1.cdp.evaluate(`(() => { const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出'); return { note: n.querySelector('.nnote').textContent, btns: Array.from(n.querySelectorAll('.nbtn[data-act]')).map(b => b.disabled), args: window.__pickSaveArgs }; })()`);
  check('真机 S4 取消导出：提示“已取消导出”，不写文件、按钮恢复',
    cancelExpNotice && cancelExpUi.note === '已取消导出' && cancelExpUi.args.length === 1 && cancelExpUi.args[0].defaultPath === 'tilecropper_atlas_128x64.png' && !fs.existsSync(S4_CANCEL) && cancelExpUi.btns.every((d) => d === false),
    `提示="${cancelExpUi.note}" 文件未写入=${!fs.existsSync(S4_CANCEL)} 默认名=${cancelExpUi.args[0] && cancelExpUi.args[0].defaultPath} 按钮禁用=${JSON.stringify(cancelExpUi.btns)}`);

  // Write failure: "Export failed: <reason>" notice, no alert, buttons restored
  await a1.cdp.evaluate(`(() => {
    window.__alertCount = 0; window.alert = function () { window.__alertCount++; };
    window.__tilecropperTestHooks = { pickSavePath: () => { throw new Error('磁盘已满'); } };
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
    n.querySelector('.nbtn[data-act="sheet"]').click();
  })()`);
  const failExpNotice = await waitFor(a1.cdp, `(() => { const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出'); return n.querySelector('.nnote').textContent === '导出失败：磁盘已满'; })()`, 8000);
  const failExpUi = await a1.cdp.evaluate(`(() => { const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出'); return { note: n.querySelector('.nnote').textContent, btns: Array.from(n.querySelectorAll('.nbtn[data-act]')).map(b => b.disabled), alertCount: window.__alertCount }; })()`);
  check('真机 S4 写入失败：提示“导出失败：磁盘已满”，不弹 alert、按钮恢复',
    failExpNotice && failExpUi.note === '导出失败：磁盘已满' && failExpUi.alertCount === 0 && failExpUi.btns.every((d) => d === false),
    `提示="${failExpUi.note}" alert=${failExpUi.alertCount} 按钮禁用=${JSON.stringify(failExpUi.btns)}`);

  result.s4 = {
    atlas: { file: S4_ATLAS_128, bytes: atlasBuf ? atlasBuf.length : 0, width: atlasPng ? atlasPng.width : 0, height: atlasPng ? atlasPng.height : 0 },
    zip: { file: S4_ZIP_128, bytes: zipBuf ? zipBuf.length : 0, entries: zip ? zip.entries.length : 0, names: zipNames }
  };
  result.screenshots.push(await shot(a1.cdp, 's4_real_after_export.png') ? 'tests/output/s4_real_after_export.png' : null);
  await a1.cdp.evaluate(`delete window.__tilecropperTestHooks;`);

  /* ===== 0.3.0 localization: .po catalogs, native title, store persistence and cross-restart restore ===== */
  const snapBeforeLang = await a1.cdp.evaluate(`window.__tc.snapshot()`);
  const lbc2 = await a1.cdp.evaluate(`(() => { const r = document.getElementById('btnLang').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await mouseClick(a1.cdp, lbc2.x, lbc2.y);
  const enPos = await a1.cdp.evaluate(`(() => { const r = document.querySelector('#langMenu .lang-item[data-lang="en"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await mouseClick(a1.cdp, enPos.x, enPos.y);
  const enOk = await waitFor(a1.cdp, `window.__tc.getUi().lang === 'en' && document.documentElement.lang === 'en' && document.title === 'TileCropper · Isometric Dual-Grid Terrain Editor'`, 8000);
  await sleep(450);
  const nativeTitleEn = getNativeTitle();
  const enUi = await a1.cdp.evaluate(`(() => {
    const cjk = /[\\u4e00-\\u9fff]/;
    const txt = (el) => el ? el.textContent.replace(/\\s+/g, ' ').trim() : '';
    const titles = Array.from(document.querySelectorAll('.node .nt')).map((e) => e.textContent);
    const save = document.getElementById('sbSave');
    return {
      lang: window.__tc.getUi().lang, docLang: document.documentElement.lang, title: document.title, cur: txt(document.getElementById('langCur')),
      menuHidden: document.getElementById('langMenu').hidden, expanded: document.getElementById('btnLang').getAttribute('aria-expanded'),
      add: txt(document.getElementById('btnAdd')), fit: txt(document.getElementById('btnFit')), save: txt(document.getElementById('btnSave')), tab: txt(document.getElementById('tabInspector')),
      opt0: document.getElementById('selSample').options[0].textContent, placeholder: document.getElementById('menuSearch').getAttribute('placeholder'),
      statusText: txt(document.getElementById('status')), sbHover: txt(document.getElementById('sbHover')), sbNodes: txt(document.getElementById('sbNodes')), sbSave: txt(save),
      titles: titles, titlesClean: titles.length === 12 && titles.every((x) => !cjk.test(x)),
      inspClean: !cjk.test(document.getElementById('panelInspector').textContent), inspText: txt(document.getElementById('panelInspector')).slice(0, 100),
      i18n: window.__tc.i18n(), snap: window.__tc.snapshot(),
      res: performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /locales\\//.test(n)),
    };
  })()`);
  check('真机多语言（English）：真实鼠标切换，.po 在 CSP 下加载成功，顶栏 / 节点 / 检查器 / 状态栏全部英文且图不变',
    enOk && enUi.lang === 'en' && enUi.docLang === 'en' && enUi.title === 'TileCropper · Isometric Dual-Grid Terrain Editor' && enUi.cur === 'English' && enUi.menuHidden && enUi.expanded === 'false' &&
    enUi.add === 'Add Node' && enUi.fit === 'Fit View' && enUi.save === 'Save' && enUi.tab === 'Inspector' &&
    enUi.opt0 === 'Current project · Load sample…' && enUi.placeholder === 'Search nodes… (e.g. terrain, mask, layer)' &&
    enUi.statusText === 'Move the pointer over the map cells or mask tiles for details' && enUi.sbHover === 'Ready' && /^Nodes 12 · Links 14$/.test(enUi.sbNodes) && ['Saved', 'Unsaved', 'Saving…'].includes(enUi.sbSave) &&
    enUi.titlesClean && enUi.inspClean && enUi.i18n.locale === 'en' && enUi.i18n.size === 287 &&
    enUi.res.some((n) => /locales\/zh-CN\.po$/.test(n)) && enUi.res.some((n) => /locales\/en\.po$/.test(n)) && enUi.snap === snapBeforeLang,
    `lang=${enUi.lang}/${enUi.docLang} title="${enUi.title}" 按钮=${enUi.add}/${enUi.fit}/${enUi.save} 选项="${enUi.opt0}" 状态="${enUi.statusText}" 节点=${enUi.sbNodes} 节点标题=${enUi.titles.slice(0, 3).join(' | ')} 图未变=${enUi.snap === snapBeforeLang} i18n=${JSON.stringify(enUi.i18n)} 资源=${enUi.res.join(',')}`);
  check('真机多语言（English）：原生窗口标题同步为英文（文档标题 + 系统窗口标题）',
    enOk && enUi.title === 'TileCropper · Isometric Dual-Grid Terrain Editor' && nativeTitleEn === 'TileCropper · Isometric Dual-Grid Terrain Editor',
    `文档标题="${enUi.title}" 系统窗口标题="${nativeTitleEn}"`);
  const langStored = await waitStore((o) => o.lang === 'en' && typeof o.graph === 'string' && o.graph === snapBeforeLang, 12000);
  check('真机多语言持久化：plugin-store 写入 lang=en（与 graph / view / pw 同文件）',
    !!langStored, langStored ? `keys=[${Object.keys(langStored.obj).join(',')}] lang=${langStored.obj.lang} bytes=${langStored.bytes}` : '等待 12s 未写入 lang');
  result.i18n = { locale: enUi.i18n.locale, messages: enUi.i18n.size, nativeTitleEn: nativeTitleEn, resources: enUi.res };
  result.screenshots.push(await shot(a1.cdp, 's5_real_en.png') ? 'tests/output/s5_real_en.png' : null);

  // Record the expected final state before restart (including the store file)
  const beforeRestart = await waitStore((o) => {
    if (typeof o.graph !== 'string' || !o.view || typeof o.pw !== 'number') return false;
    return o.graph === snapBeforeSave && o.lang === 'en';
  }, 12000);
  const expectedView = beforeRestart ? beforeRestart.obj.view : null;
  const expectedPw = beforeRestart ? beforeRestart.obj.pw : null;
  result.storeBeforeRestart = beforeRestart ? { path: STORE_FILE, keys: Object.keys(beforeRestart.obj), bytes: beforeRestart.bytes, graphNodes: 12, graphLinks: 14, view: expectedView, pw: expectedPw, lang: beforeRestart.obj.lang } : null;
  result.screenshots.push(await shot(a1.cdp, 's3_real_before_restart.png') ? 'tests/output/s3_real_before_restart.png' : null);
  result.errors.push(...a1.errors.map((e) => '[实例1] ' + e));
  check('真机控制台（实例1）无报错', a1.errors.length === 0, a1.errors.join('；') || '无异常与 console.error');

  /* ===== Restart the app: verify cross-restart restore ===== */
  stopApp(app1);
  const closed = await waitPortClosed();
  await sleep(800);
  check('真机重启：实例1 已退出、调试端口关闭', closed, `端口 ${PORT} 已释放=${closed}`);

  app2 = startApp('实例2');
  const a2 = await attach(app2);
  const ready2 = await waitReady(a2.cdp);
  await sleep(700);
  const restored = await a2.cdp.evaluate(`(() => {
    const G = window.__tc.G, C = window.__tc.getState().compiled, ws = document.getElementById('workspace');
    const m = /translate\\(([-0-9.]+)px,\\s*([-0-9.]+)px\\)\\s*scale\\(([-0-9.]+)\\)/.exec(document.getElementById('world').style.transform) || [];
    return {
      ready: document.documentElement.dataset.ready, backend: window.__tc.storeBackend(), desktop: window.__tc.isDesktop(),
      nodes: G.nodes.length, links: G.links.length, domNodes: document.querySelectorAll('.node').length, wires: document.querySelectorAll('#wires path.w').length,
      slots: C.slots.length, legend: document.getElementById('legend').textContent, zoom: document.getElementById('zoomTxt').textContent,
      tx: +m[1], ty: +m[2], tk: +m[3], pw: Math.round(document.getElementById('preview').getBoundingClientRect().width),
      collapsed: ws.classList.contains('pv-collapsed'), snap: window.__tc.snapshot(), hist: window.__tc.histInfo(),
      undoDisabled: document.getElementById('btnUndo').disabled, redoDisabled: document.getElementById('btnRedo').disabled,
      title: document.title, htmlLang: document.documentElement.lang, uiLang: window.__tc.getUi().lang, langCur: document.getElementById('langCur').textContent.trim(),
      nodeTitles: Array.from(document.querySelectorAll('.node .nt')).map((e) => e.textContent), placeholder: document.getElementById('menuSearch').getAttribute('placeholder'),
    };
  })()`);
  const restoredCjk = restored.nodeTitles.some((x) => /[\u4e00-\u9fff]/.test(x));
  check('真机重启恢复：从真实 plugin-store 恢复海岸线图（12 节点 / 14 连线 / 3 槽位 / 英文图例）与英语界面（lang=en 持久化），历史基线重置',
    ready2 && restored.backend === 'plugin-store' && restored.nodes === 12 && restored.links === 14 && restored.domNodes === 12 && restored.wires === 14 && restored.slots === 3 && restored.legend.includes('Shallow water') && restored.snap === snapBeforeSave && restored.hist.undo === 0 && restored.hist.redo === 0 && restored.undoDisabled && restored.redoDisabled &&
    restored.title === 'TileCropper · Isometric Dual-Grid Terrain Editor' && restored.htmlLang === 'en' && restored.uiLang === 'en' && restored.langCur === 'English' && restored.nodeTitles.length === 12 && !restoredCjk && restored.placeholder === 'Search nodes… (e.g. terrain, mask, layer)',
    `nodes=${restored.nodes} links=${restored.links} dom=${restored.domNodes} wires=${restored.wires} slots=${restored.slots} legend="${restored.legend}" graphEq=${restored.snap === snapBeforeSave} title="${restored.title}" lang=${restored.htmlLang}/${restored.uiLang} 语言按钮=${restored.langCur} 节点标题=${restored.nodeTitles.slice(0, 3).join(' | ')} hist=${JSON.stringify(restored.hist)}`);
  check('真机重启恢复：视图（平移/缩放）与预览宽度（pw）与重启前 store 一致',
    !!expectedView && Math.abs(restored.tx - expectedView.x) < 0.05 && Math.abs(restored.ty - expectedView.y) < 0.05 && Math.abs(restored.tk - expectedView.k) < 0.002 && restored.zoom === Math.round(expectedView.k * 100) + '%' && Math.abs(restored.pw - expectedPw) <= 1 && !restored.collapsed,
    `view=(${restored.tx.toFixed(1)}, ${restored.ty.toFixed(1)}, k=${restored.tk.toFixed(3)}) 期望=(${expectedView ? expectedView.x.toFixed(1) : '?'}, ${expectedView ? expectedView.y.toFixed(1) : '?'}, k=${expectedView ? expectedView.k.toFixed(3) : '?'}) pw=${restored.pw}/${expectedPw} zoom=${restored.zoom}`);

  // Screenshot immediately after restart (restored state: coast sample + saved view / preview width)
  result.screenshots.push(await shot(a2.cdp, 's3_real_restored.png') ? 'tests/output/s3_real_restored.png' : null);

  // Switch back to Simplified Chinese after restart: native title, UI and store return to zh-CN.
  const lbc3 = await a2.cdp.evaluate(`(() => { const r = document.getElementById('btnLang').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await mouseClick(a2.cdp, lbc3.x, lbc3.y);
  const zhPos = await a2.cdp.evaluate(`(() => { const r = document.querySelector('#langMenu .lang-item[data-lang="zh-CN"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await mouseClick(a2.cdp, zhPos.x, zhPos.y);
  const zhOk = await waitFor(a2.cdp, `window.__tc.getUi().lang === 'zh-CN' && document.documentElement.lang === 'zh-CN' && document.title === 'TileCropper · 等距双网格地形编辑器'`, 8000);
  await sleep(450);
  const nativeTitleZh = getNativeTitle();
  const zhUi = await a2.cdp.evaluate(`(() => {
    const titles = Array.from(document.querySelectorAll('.node .nt')).map((e) => e.textContent);
    return { lang: window.__tc.getUi().lang, docLang: document.documentElement.lang, title: document.title, cur: document.getElementById('langCur').textContent.trim(), add: document.getElementById('btnAdd').textContent.trim(), legend: document.getElementById('legend').textContent, titlesZh: titles.filter((x) => /[\\u4e00-\\u9fff]/.test(x)).length, titles: titles.length, snap: window.__tc.snapshot() };
  })()`);
  const langBack = await waitStore((o) => o.lang === 'zh-CN', 8000);
  check('真机重启后切回简体中文：原生窗口标题 / 界面 / 节点标题 / 图例恢复中文，store 写回 lang=zh-CN，图不变',
    zhOk && nativeTitleZh === 'TileCropper · 等距双网格地形编辑器' && zhUi.lang === 'zh-CN' && zhUi.docLang === 'zh-CN' && zhUi.cur === '简体中文' && zhUi.add === '添加节点' && zhUi.legend.includes('浅水') && zhUi.titlesZh === zhUi.titles && zhUi.snap === snapBeforeSave && !!langBack,
    `title="${zhUi.title}" 原生标题="${nativeTitleZh}" 按钮=${zhUi.add} 语言按钮=${zhUi.cur} 图例含浅水=${zhUi.legend.includes('浅水')} 中文节点标题=${zhUi.titlesZh}/${zhUi.titles} store.lang=${langBack ? langBack.obj.lang : '?'} 图未变=${zhUi.snap === snapBeforeSave}`);
  result.screenshots.push(await shot(a2.cdp, 's5_real_restored_zh.png') ? 'tests/output/s5_real_restored_zh.png' : null);


  // Continue editing after restart: autosave keeps writing to the real store file
  await a2.cdp.evaluate(`(() => { const s = document.getElementById('selSample'); s.value = 'biome'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(a2.cdp, `window.__tc.G.nodes.length === 20`);
  const afterRestartEdit = await waitStore((o) => { try { const g = JSON.parse(o.graph); return g.nodes.length === 20 && g.links.length === 19; } catch (e) { return false; } }, 15000);
  check('真机重启后继续编辑：plugin-store 自动保存继续落盘（生态区 20 节点 / 19 连线）',
    !!afterRestartEdit, afterRestartEdit ? `store.graph nodes=20 links=19（${afterRestartEdit.bytes} 字节）` : '等待 15s 未同步');
  result.screenshots.push(await shot(a2.cdp, 's3_real_after_edit.png') ? 'tests/output/s3_real_after_edit.png' : null);
  result.errors.push(...a2.errors.map((e) => '[实例2] ' + e));
  check('真机控制台（实例2）无报错', a2.errors.length === 0, a2.errors.join('；') || '无异常与 console.error');
  result.final = { nodes: restored.nodes, links: restored.links, slots: restored.slots, backend: restored.backend, storeFile: STORE_FILE };
} catch (err) {
  result.fatal = String(err && err.stack || err);
  check('真机验收流程执行完成（无未捕获异常）', false, result.fatal.split('\n').slice(0, 3).join(' | '));
} finally {
  try { stopApp(app1); } catch (e) {}
  try { stopApp(app2); } catch (e) {}
  await waitPortClosed(8000);
  // Restore the original store (if it existed before the test); otherwise keep the generated one for inspection
  if (backupPath && fs.existsSync(backupPath)) {
    try { fs.copyFileSync(backupPath, STORE_FILE); fs.rmSync(backupPath, { force: true }); } catch (e) {}
  }
}

const pass = checks.filter((c) => c.status === '通过').length;
const fail = checks.length - pass;
result.pass = pass; result.fail = fail;
result.screenshots = result.screenshots.filter(Boolean);
fs.writeFileSync(path.join(outDir, 's5_real_probe.json'), JSON.stringify(result, null, 2));
console.log(`\n真机验收（0.3.0，含 S3/S4/S5 回归）：${pass} 通过 / ${fail} 失败`);
exitCode = fail || result.fatal ? 1 : 0;
process.exit(exitCode);
