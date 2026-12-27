// S1-S4 browser-mode end-to-end checks: S1 layout and read-only first paint; S2 samples, node editing, menus, view and controls;
// S3 undo/redo, autosave and JSON I/O; S4 desktop export (PNG/ZIP encoding, size presets, cancel/failure, disabled buttons);
// U1 layout pass (plan A, right column split top/bottom): four regions, grouped toolbar, status bar, tabs/inspector/export/stats, tile highlight sync and auto arrange;
// U2 full layout pass and visual refinement: matte industrial dark tokens, five button variants, line icons, node header bar/dot, 1.5 px wires with dimming,
//   preview at 75-80% width centered + 16-mask slot matrix, fitView safe margins, compact key-value overview, type scale and tabular figures.
// Zero third-party dependencies: headless Chrome + local static server + CDP.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { launchHeadlessChrome } from './cdp.mjs';
import { decodePng, pixelAt, parseZip } from './formats.mjs';
import { VERT as APP_VERT, FRAG as APP_FRAG } from '../src/js/shaders.js';
import { REF_ROWS, KINDS } from '../src/js/config.js';
import { layout as appLayout } from '../src/js/gl-renderer.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcRoot = path.join(root, 'src');
const docRoot = path.join(root, 'doc');
const outDir = path.join(root, 'tests', 'output');
// Headless Chrome for browser-mode checks: CHROME_PATH overrides the default tools/chrome-win64/chrome.exe.
const chrome = process.env.CHROME_PATH || path.join(root, 'tools', 'chrome-win64', 'chrome.exe');
if (!fs.existsSync(chrome)) {
  console.error('未找到 Chrome：' + chrome + '（请设置环境变量 CHROME_PATH 指向 Chrome / Chromium 可执行文件，或放到 tools/chrome-win64/chrome.exe）');
  process.exit(1);
}
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.ttf': 'font/ttf', '.po': 'text/plain; charset=utf-8' };

fs.mkdirSync(outDir, { recursive: true });

// Local static server: /proto/* maps to doc/ (used to load the v3 prototype for comparison), everything else to src/
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  let base, rel;
  if (urlPath.startsWith('/proto/')) { base = docRoot; rel = urlPath.slice('/proto/'.length); }
  else { base = srcRoot; rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, ''); }
  const file = path.join(base, rel);
  if (!file.startsWith(base) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('未找到：' + rel);
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;

const results = [];
function check(name, ok, detail) {
  results.push({ name, status: ok ? '通过' : '失败', detail: detail || '' });
  console.log(`${ok ? '通过' : '失败'} | ${name}${detail ? ' | ' + detail : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const BUTTON_BITS = { left: 1, right: 2, middle: 4 };

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-e2e-'));
const { child, cdp } = await launchHeadlessChrome(chrome, { port: 9333, userDataDir, width: 1440, height: 920 });
const consoleErrors = [];
cdp.on((msg) => {
  if (msg.method === 'Runtime.exceptionThrown') consoleErrors.push('异常：' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') consoleErrors.push('console.error：' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
});
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
// Since S3 the app persists autosaves: tests pass ?fresh=1 so the browser-mode store key is cleared before the new document runs
await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
  source: `try { if (location.search.indexOf('fresh=1') >= 0) localStorage.removeItem('tilecropper.store.v3'); } catch (e) {}`
});

async function waitFor(expr, timeoutMs = 8000, step = 100) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (await cdp.evaluate(expr)) return true; } catch { /* Navigating / reloading */ }
    await sleep(step);
  }
  return false;
}
async function shot(name) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const bytes = Buffer.from(data, 'base64');
  if (name) fs.writeFileSync(path.join(outDir, name), bytes);
  return bytes;
}
function rectOf(png, r, x, y) {
  return pixelAt(png, Math.max(0, Math.min(png.width - 1, Math.round(x))), Math.max(0, Math.min(png.height - 1, Math.round(y))));
}
function isBg(px, tol = 6) {
  // U2 canvas background --bg-canvas: #15161A = rgb(21, 22, 26)
  return Math.abs(px[0] - 21) <= tol && Math.abs(px[1] - 22) <= tol && Math.abs(px[2] - 26) <= tol;
}
// Reads preview canvas size (device pixels + CSS size) so Node can compute probe coordinates with the same layout() formula
async function glInfo() {
  return cdp.evaluate(`(() => { const cv = document.getElementById('gl'), r = cv.getBoundingClientRect(); return { W: cv.width, H: cv.height, left: r.left, top: r.top, rw: r.width, rh: r.height }; })()`);
}
function glToClient(gi, px, py) {
  return [gi.left + px * gi.rw / gi.W, gi.top + py * gi.rh / gi.H];
}
// Wire colors by type (matches config.js KCOL / CSS variables)
function pixelDiff(p, q) {
  return Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]);
}
function regionChanged(a, b, r, threshold = 40) {
  let changed = 0, total = 0;
  for (let y = Math.ceil(r.y) + 4; y < r.y + r.h - 4; y += 7) for (let x = Math.ceil(r.x) + 4; x < r.x + r.w - 4; x += 7) {
    const p = rectOf(a, null, x, y), q = rectOf(b, null, x, y);
    total++;
    if (Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) > threshold) changed++;
  }
  return { changed, total, ratio: total ? changed / total : 0 };
}
// Wire layer probes: stacking/z-index/hit and visible counts/card wire samples (gap in the background area, ctrl in the control area)/clickable hit point free
const wireProbeExpr = `(() => {
  const world = document.getElementById('world');
  const order = Array.from(world.children).map(e => e.id);
  const z = id => getComputedStyle(document.getElementById(id)).zIndex;
  const firstChild = document.querySelector('.node > *');
  const hitCount = document.querySelectorAll('#wireHits path.hit').length;
  const wCount = document.querySelectorAll('#wires path.w').length;
  const nodes = Array.from(document.querySelectorAll('.node'));
  const CTRL = '.nh, select, input[type=number], input[type=color], button, .chk .box';
  const SHELL = ['nb', 'np', 'prow', 'ctl', 'pin-row'];
  let gap = null, ctrl = null, ctrlPin = null, free = null;
  for (const p of Array.from(document.querySelectorAll('#wires path.w'))) {
    const len = p.getTotalLength(), m = p.getScreenCTM();
    const type = Array.from(p.classList).find(c => c.startsWith('t-'));
    for (let d = 0; d <= len; d += 2) {
      const pt = p.getPointAtLength(d);
      const sx = pt.x * m.a + pt.y * m.c + m.e, sy = pt.x * m.b + pt.y * m.d + m.f;
      if (sx < 2 || sy < 2 || sx > innerWidth - 2 || sy > innerHeight - 2) continue;
      const under = document.elementFromPoint(sx, sy);
      if (!free && under && under.classList && under.classList.contains('hit')) free = { x: sx, y: sy, link: under.dataset.link };
      if (gap && ctrl && free) continue;
      for (const n of nodes) {
        const r = n.getBoundingClientRect();
        if (!(sx > r.left + 8 && sx < r.right - 8 && sy > r.top + 8 && sy < r.bottom - 8)) continue;
        if (!under) break;
        const title = n.querySelector('.nt').textContent;
        const desc = under.tagName.toLowerCase() + (under.className ? '.' + String(under.className).split(' ')[0] : '');
        if (!ctrl && under.matches && under.matches(CTRL) && under.closest('.node')) {
          ctrl = { x: sx, y: sy, type: type, nodeTitle: title, under: desc };
        }
        if (!ctrlPin && under.matches && under.matches('.pin') && under.closest('.node')) {
          ctrlPin = { x: sx, y: sy, type: type, nodeTitle: title, under: desc };
        }
        if (!gap && (under === n || (under.classList && SHELL.some(c => under.classList.contains(c))))) {
          gap = { x: sx, y: sy, type: type, nodeTitle: title, under: under === n ? 'node' : under.className };
        }
        break;
      }
    }
    if (gap && ctrl && free) break;
  }
  return { order, zHits: z('wireHits'), zWires: z('wires'), zNodes: z('nodes'), zContent: firstChild ? getComputedStyle(firstChild).zIndex : '', hitCount, wCount, gap, ctrl: ctrl || ctrlPin, ctrlIsPin: !ctrl && !!ctrlPin, free };
})()`;
// Compares "wires shown" and "wires hidden" screenshots around each sample point:
// U2: node cards are opaque #24262C and wires sit below the node container, so hiding them changes nothing inside cards; outside cards hit points differ clearly
async function layerPixelChecks(probe, prefix, label) {
  const withWires = decodePng(await shot(prefix + '_wires_on.png'));
  await cdp.evaluate(`document.getElementById('wires').style.visibility = 'hidden'`);
  await sleep(120);
  const noWires = decodePng(await shot(prefix + '_wires_off.png'));
  await cdp.evaluate(`document.getElementById('wires').style.visibility = ''`);
  await sleep(80);
  if (probe.free) {
    let maxD = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      maxD = Math.max(maxD, pixelDiff(rectOf(withWires, null, probe.free.x + dx, probe.free.y + dy), rectOf(noWires, null, probe.free.x + dx, probe.free.y + dy)));
    }
    check(`${label}可见连线在节点外正常绘制（隐藏 #wires 后连线命中点像素变化）`, maxD >= 12,
      `连线命中点 (${Math.round(probe.free.x)},${Math.round(probe.free.y)}) 隐藏前后最大像素差=${maxD}`);
  }
  if (probe.gap) {
    let maxD = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      maxD = Math.max(maxD, pixelDiff(rectOf(withWires, null, probe.gap.x + dx, probe.gap.y + dy), rectOf(noWires, null, probe.gap.x + dx, probe.gap.y + dy)));
    }
    check(`${label}连线位于节点容器之下（不透明节点卡片 #24262C 覆盖连线，连线不穿过卡片表面）`, maxD <= 2,
      `节点「${probe.gap.nodeTitle}」.${String(probe.gap.under).trim().split(' ')[0]} 处隐藏前后最大像素差=${maxD}（${probe.gap.type}）`);
  }
  if (probe.ctrl) {
    const d = pixelDiff(rectOf(withWires, null, probe.ctrl.x, probe.ctrl.y), rectOf(noWires, null, probe.ctrl.x, probe.ctrl.y));
    check(`${label}连线不遮挡节点操作内容（标题栏/控件像素不被连线覆盖）`, d <= 2,
      `节点「${probe.ctrl.nodeTitle}」${probe.ctrl.under} 处隐藏前后像素差=${d}`);
  }
}
// Style probes (U2 §8): opaque node cards, dark header + 3 px left category bar, 8 px pins / 14 px hit area, port legend
const styleProbeExpr = `(() => {
  const cs = (el, pseudo) => el ? getComputedStyle(el, pseudo) : null;
  const node = document.querySelector('.node'), nb = cs(node);
  const nhEl = node.querySelector('.nh'), nh = cs(nhEl), strip = cs(nhEl, '::before');
  const pinOn = document.querySelector('.pin.on');
  // In the default sample all pins may be connected: temporarily strip .on to read the unconnected style, then restore
  const pinAny = document.querySelector('.pin');
  let pin = document.querySelector('.pin:not(.on)'), tmpPin = null;
  if (!pin && pinAny) { tmpPin = pinAny; pinAny.classList.remove('on'); pin = pinAny; }
  const ps = cs(pin), pb = cs(pin, '::before');
  const pinW = ps ? ps.width : '', pinH = ps ? ps.height : '', pinRadius = ps ? ps.borderRadius : '', pinBorder = ps ? ps.borderTopWidth : '';
  const pinBg = ps ? ps.backgroundColor : '', pinColor = ps ? ps.borderTopColor : '';
  const pinHitTop = pb ? pb.top : '', pinHitLeft = pb ? pb.left : '', pinHitRight = pb ? pb.right : '', pinHitBottom = pb ? pb.bottom : '';
  if (tmpPin) tmpPin.classList.add('on');
  const pson = cs(pinOn);
  const lg = document.querySelector('#panelStats .pins-legend');
  const lgi = document.querySelector('#panelStats .pins-legend i'), lgcs = cs(lgi);
  const dots = Array.from(document.querySelectorAll('.node .nh .dot')).length, allNodes = document.querySelectorAll('.node').length;
  return {
    nodeBg: nb ? nb.backgroundColor : '', nodeBorder: nb ? nb.borderTopColor : '', nodeRadius: nb ? nb.borderTopLeftRadius : '',
    nhBg: nh ? nh.backgroundColor : '', nhImg: nh ? nh.backgroundImage : '', stripBg: strip ? strip.backgroundColor : '', stripW: strip ? strip.width : '',
    dots: dots, allNodes: allNodes,
    pinCount: document.querySelectorAll('.pin').length, pinOnCount: document.querySelectorAll('.pin.on').length,
    pinW: pinW, pinH: pinH, pinRadius: pinRadius, pinBorder: pinBorder,
    pinBg: pinBg, pinColor: pinColor,
    pinOnBg: pson ? pson.backgroundColor : '', pinOnColor: pson ? pson.borderTopColor : '',
    pinHitTop: pinHitTop, pinHitLeft: pinHitLeft, pinHitRight: pinHitRight, pinHitBottom: pinHitBottom,
    hasHelp: !!document.querySelector('.help'), hasGraphHud: !!document.querySelector('.graph-hud'),
    legendItems: lg ? lg.querySelectorAll('span').length : 0,
    legendText: lg ? lg.textContent.replace(/\\s+/g, '') : '',
    legendIcon: lgcs ? { w: lgcs.width, h: lgcs.height, border: lgcs.borderTopWidth, bg: lgcs.backgroundColor, radius: lgcs.borderRadius } : null,
  };
})()`;
function styleChecks(s, label) {
  check(`${label}节点卡片：不透明 #24262C 底 + #353942 边 + 6px 圆角`,
    s.nodeBg === 'rgb(36, 38, 44)' && s.nodeBorder === 'rgb(53, 57, 66)' && s.nodeRadius === '6px',
    `background=${s.nodeBg} border=${s.nodeBorder} radius=${s.nodeRadius}`);
  check(`${label}节点标题栏：深色 #2D3038（无高饱和渐变）+ 3px 左侧语义色条 + 每个节点 6px 色点`,
    s.nhBg === 'rgb(45, 48, 56)' && s.nhImg === 'none' && s.stripW === '3px' && s.stripBg === 'rgb(79, 115, 90)' && s.dots === s.allNodes && s.allNodes > 0,
    `标题栏=${s.nhBg} 背景图=${s.nhImg} 色条=${s.stripW}/${s.stripBg} 色点=${s.dots}/${s.allNodes}`);
  check(`${label}引脚：8px 圆点（命中区 14px，::before 外扩 3px），未连接 #191B20 底 + 语义色描边，已连接同色实心`,
    s.pinCount > 0 && s.pinOnCount > 0 && s.pinW === '8px' && s.pinH === '8px' && s.pinRadius === '50%' && parseFloat(s.pinBorder) >= 1 && parseFloat(s.pinBorder) <= 1.5 &&
    s.pinBg === 'rgb(25, 27, 32)' && s.pinBg !== s.pinColor && s.pinOnBg === s.pinOnColor &&
    s.pinHitTop === '-3px' && s.pinHitLeft === '-3px' && s.pinHitRight === '-3px' && s.pinHitBottom === '-3px',
    `引脚 ${s.pinCount} 个（已连接 ${s.pinOnCount}）：${s.pinW}×${s.pinH} 边框=${s.pinBorder} 描边=${s.pinColor} 底=${s.pinBg}；已连接底=${s.pinOnBg}；命中区 inset=${s.pinHitTop}/${s.pinHitRight}/${s.pinHitBottom}/${s.pinHitLeft}`);
  check(`${label}右下方面板端口图例为圆圈图标（画布左下与右侧说明文字已移除）`,
    !s.hasHelp && !s.hasGraphHud && s.legendItems === 5 && s.legendText === '地形掩码地图过渡质感' &&
    s.legendIcon && s.legendIcon.radius === '50%' && s.legendIcon.border === '2px' && s.legendIcon.bg === s.pinBg,
    `help=${s.hasHelp} graphHud=${s.hasGraphHud}；图例 ${s.legendItems} 项「${s.legendText}」；图标 ${s.legendIcon ? s.legendIcon.w + '×' + s.legendIcon.h + ' ' + s.legendIcon.border + ' ' + s.legendIcon.bg : '无'}`);
}

// ============ 0. Shaders byte-identical ============
{
  const html = fs.readFileSync(path.join(docRoot, 'terrain_tilecropper_v3.html'), 'utf8');
  const start = html.indexOf("  var VERT = 'attribute");
  const end = html.indexOf('\n`;', html.indexOf('  var FRAG =')) + '\n`;'.length;
  const block = html.slice(start, end);
  const ctx = {};
  vm.runInNewContext(block + '\n;this.__v = VERT; this.__f = FRAG;', ctx);
  check('着色器 VERT/FRAG 与 v3 原型逐字节一致', ctx.__v === APP_VERT && ctx.__f === APP_FRAG, `VERT ${APP_VERT.length} 字符 / FRAG ${APP_FRAG.length} 字符`);
}

// ============ 1. Load the refactored first screen ============
await cdp.send('Page.navigate', { url: baseUrl + '/' });
const appReady = await waitFor(`!!(window.__tc && document.documentElement.dataset.ready === '1' && window.__tc.getState().compiled)`);
check('重构版页面加载与求值完成', appReady, appReady ? 'window.__tc 就绪' : '等待超时');
await sleep(400);

const appInfo = await cdp.evaluate(`(() => {
  const tc = window.__tc, st = tc && tc.getState(), C = st && st.compiled;
  const cv = document.getElementById('gl');
  return {
    nodes: tc ? tc.G.nodes.length : -1,
    links: tc ? tc.G.links.length : -1,
    domNodes: document.querySelectorAll('.node').length,
    wires: document.querySelectorAll('#wires path.w').length,
    titles: Array.from(document.querySelectorAll('.node .nt')).map(e => e.textContent),
    slots: C ? C.slots.length : -1,
    hasMap: !!(C && C.map), hasAtlas: !!(C && C.atlas),
    mapNote: C ? C.mapNote : '', atlasNote: C ? C.atlasNote : '',
    canvas: cv ? cv.width + 'x' + cv.height : 'none',
    zoom: document.getElementById('zoomTxt').textContent,
    legend: document.getElementById('legend').textContent,
    ready: document.documentElement.dataset.ready,
    emptyTip: getComputedStyle(document.getElementById('emptyTip')).display,
    sampleOptions: document.getElementById('selSample').options.length,
    mode: st ? st.mode : -1,
  };
})()`);
check('默认参考图示例：8 节点 / 10 连线', appInfo.nodes === 8 && appInfo.links === 10, `nodes=${appInfo.nodes} links=${appInfo.links}`);
check('节点 DOM 与连线 SVG 数量一致', appInfo.domNodes === 8 && appInfo.wires === 10, `domNodes=${appInfo.domNodes} wires=${appInfo.wires}`);
check('默认示例节点标题顺序正确', JSON.stringify(appInfo.titles) === JSON.stringify(['地形 · 草地', '地形 · 泥土', '形状掩码', '掩码混合', '地形过渡', '地表质感', '地图输出', '16 掩码图集输出']), appInfo.titles.join(' / '));
check('求值结果：2 个槽位，地图与图集均可用', appInfo.slots === 2 && appInfo.hasMap && appInfo.hasAtlas && !appInfo.mapNote && !appInfo.atlasNote, `slots=${appInfo.slots} map=${appInfo.hasMap} atlas=${appInfo.hasAtlas}`);
check('图例显示 2 种地形', appInfo.legend.includes('草地') && appInfo.legend.includes('泥土'), appInfo.legend);
check('预览画布已初始化', /^\d+x\d+$/.test(appInfo.canvas) && appInfo.canvas !== '0x0', `canvas=${appInfo.canvas} zoom=${appInfo.zoom}`);
check('顶栏示例下拉 5 项（含占位项）', appInfo.sampleOptions === 5, String(appInfo.sampleOptions));

// U2 typography and hierarchy (§10): --font-ui / --font-mono tokens, size/weight scale, tabular right-aligned numbers
// Numeric input (seed) only exists on the noise mask node: add one temporarily to probe, then restore the default sample
await addNodeViaMenu('噪声', '噪声掩码');
const fontProbeExpr = `(async () => {
  await document.fonts.ready;
  const fam = el => el ? getComputedStyle(el).fontFamily : '';
  const bs = getComputedStyle(document.body), rs = getComputedStyle(document.documentElement);
  const fw = el => el ? getComputedStyle(el).fontWeight : '';
  const fs = el => el ? getComputedStyle(el).fontSize : '';
  const num = document.querySelector('.val'), nodeNum = document.querySelector('.node input[type=number]');
  return {
    uiVar: rs.getPropertyValue('--font-ui').trim(), monoVar: rs.getPropertyValue('--font-mono').trim(),
    body: fam(document.body), nodeTitle: fam(document.querySelector('.node .nt')), nodeCtl: fam(document.querySelector('.node select')),
    kbd: fam(document.querySelector('.sb-keys kbd')), btn: fam(document.querySelector('#btnAdd')), mono: fam(num),
    sizes: { brand: fs(document.querySelector('.brand b')), insTitle: fs(document.querySelector('.ins-title')), nodeTitle: fs(document.querySelector('.node .nt')), btn: fs(document.querySelector('#btnAdd')), tab: fs(document.querySelector('#tabInspector')), pl2: fs(document.querySelector('.prow .pl2')), val: fs(num), status: fs(document.querySelector('.statusbar')) },
    weights: { brand: fw(document.querySelector('.brand b')), insTitle: fw(document.querySelector('.ins-title')), nodeTitle: fw(document.querySelector('.node .nt')), btn: fw(document.querySelector('#btnAdd')), tab: fw(document.querySelector('#tabInspector')), pl2: fw(document.querySelector('.prow .pl2')) },
    valAlign: num ? getComputedStyle(num).textAlign : '', valNum: num ? getComputedStyle(num).fontVariantNumeric : '', numAlign: nodeNum ? getComputedStyle(nodeNum).textAlign : '',
    smoothing: bs.getPropertyValue('-webkit-font-smoothing').trim(), rendering: bs.textRendering, transform: bs.transform,
  };
})()`;
{
  const fi = await cdp.evaluate(fontProbeExpr);
  const uiOk = ['IBM Plex Sans SC', 'Noto Sans SC', 'HarmonyOS Sans SC', 'Microsoft YaHei UI'].every((f) => fi.body.includes(f) && fi.nodeTitle.includes(f) && fi.btn.includes(f) && fi.nodeCtl.includes(f));
  const kbdOk = fi.kbd.includes('JetBrains Mono');
  const monoOk = fi.mono.includes('JetBrains Mono') && fi.mono.includes('IBM Plex Mono') && fi.monoVar.includes('JetBrains Mono');
  check('界面字体使用 U2 设计变量栈：--font-ui（IBM Plex Sans SC / Noto Sans SC / HarmonyOS Sans SC / Microsoft YaHei UI）应用到正文/节点/控件/按钮（kbd 用等宽栈）',
    uiOk && kbdOk && fi.uiVar.includes('IBM Plex Sans SC') && fi.monoVar.includes('JetBrains Mono'),
    `--font-ui=${fi.uiVar}；body=${fi.body.slice(0, 60)}；kbd=${fi.kbd.slice(0, 40)}`);
  const s = fi.sizes, w = fi.weights;
  const sizeOk = s.brand === '14px' && s.insTitle === '13px' && s.nodeTitle === '13px' && s.btn === '12px' && s.tab === '12px' && s.pl2 === '11px' && s.val === '12px' && s.status === '11px';
  const weightOk = w.brand === '600' && w.insTitle === '600' && w.nodeTitle === '500' && w.btn === '500' && w.tab === '500' && w.pl2 === '400' && Object.values(w).every((v) => parseInt(v, 10) < 700);
  check('字体层级严格按表：品牌 14/600 · 面板标题 13/600 · 节点标题 13/500 · 按钮 12/500 · Tab 12/500 · 参数标签 11/400 · 参数值 12 等宽 · 状态 11；无 ≥700 字重',
    sizeOk && weightOk, `字号=${JSON.stringify(s)} 字重=${JSON.stringify(w)}`);
  check('等宽数字：滑块值 / 数值输入右对齐 + tabular-nums，等宽字体栈 JetBrains Mono / IBM Plex Mono',
    fi.valAlign === 'right' && fi.valNum === 'tabular-nums' && fi.numAlign === 'right' && monoOk && fi.mono.includes('JetBrains Mono'),
    `val=${fi.mono.slice(0, 42)} align=${fi.valAlign}/${fi.numAlign} numeric=${fi.valNum} monoOk=${monoOk}`);
  check('字体消除锯齿：灰度抗锯齿 + optimizeLegibility + 合成层（关闭次像素渲染）',
    fi.smoothing === 'antialiased' && String(fi.rendering).toLowerCase() === 'optimizelegibility' && fi.transform !== 'none',
    `font-smoothing=${fi.smoothing} text-rendering=${fi.rendering} transform=${fi.transform}`);
}
await appFresh(); // Remove the temporarily added noise mask node and restore the default reference sample

// First-screen screenshot and canvas content
const appShot = await shot('s1_app.png');
const appPng = decodePng(appShot);
const canvasRect = await cdp.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
{
  const colors = new Set();
  let nonBg = 0;
  for (let y = Math.ceil(canvasRect.y) + 2; y < canvasRect.y + canvasRect.h - 2; y += 3) {
    for (let x = Math.ceil(canvasRect.x) + 2; x < canvasRect.x + canvasRect.w - 2; x += 3) {
      const p = rectOf(appPng, canvasRect, x, y);
      if (!isBg(p)) nonBg++;
      colors.add((p[0] >> 3) + ',' + (p[1] >> 3) + ',' + (p[2] >> 3));
    }
  }
  check('变换对比视图画布已渲染（非背景像素与颜色种类）', nonBg > 500 && colors.size > 20, `非背景采样=${nonBg}，颜色种类=${colors.size}`);
}

// ============ 2. View modes ============
await cdp.evaluate(`document.querySelector('#modeTabs button[data-mode="1"]').click()`);
const mode1 = await waitFor(`window.__tc.getState().mode === 1 && window.__tc.getState().compiled`);
await sleep(350);
const maskShot = await shot('s1_masks.png');
const maskPng = decodePng(maskShot);
{
  const gi = await glInfo();
  const L1 = appLayout(gi.W, gi.H, 1, 1);
  const centers = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const px = L1.atl[0] + (x + 0.5 - 2) * L1.atl[2], py = L1.atl[1] + (y + 0.5 - 2) * L1.atl[3];
    centers.push(glToClient(gi, px, py));
  }
  const modeState = await cdp.evaluate(`({ mode: window.__tc.getState().mode, aria: document.querySelector('#modeTabs button[data-mode="1"]').getAttribute('aria-selected') })`);
  let visible = 0;
  const details = [];
  for (const [cx, cy] of centers) {
    let best = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const p = rectOf(maskPng, canvasRect, cx + dx, cy + dy);
      best = Math.max(best, Math.abs(p[0] - 21) + Math.abs(p[1] - 22) + Math.abs(p[2] - 26));
    }
    if (best > 30) visible++;
    details.push(best);
  }
  check('16 掩码视图：16 个瓦片均可见且无黑块', mode1 && modeState.mode === 1 && modeState.aria === 'true' && visible === 16, `${visible}/16 瓦片着色正常，最小色差=${Math.min(...details)}`);
}

await cdp.evaluate(`document.querySelector('#modeTabs button[data-mode="2"]').click()`);
const mode2 = await waitFor(`window.__tc.getState().mode === 2`);
await sleep(350);
const mapShot = await shot('s1_map.png');
const mapPng = decodePng(mapShot);
{
  const mapRect = await cdp.evaluate(`(() => { const r = document.getElementById('gl').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  let nonBg = 0;
  for (let y = Math.ceil(mapRect.y) + 2; y < mapRect.y + mapRect.h - 2; y += 3) {
    for (let x = Math.ceil(mapRect.x) + 2; x < mapRect.x + mapRect.w - 2; x += 3) {
      if (!isBg(rectOf(mapPng, mapRect, x, y))) nonBg++;
    }
  }
  check('仅地图视图渲染正常', mode2 && nonBg > 300, `非背景采样=${nonBg}`);
}

// ============ 3. Hover status bar (map cells + mask tiles) ============
await cdp.evaluate(`document.querySelector('#modeTabs button[data-mode="0"]').click()`);
await waitFor(`window.__tc.getState().mode === 0`);
await sleep(250);
{
  const gi = await glInfo();
  const L0 = appLayout(gi.W, gi.H, 0, 1);
  // Map cell (2,2): g=(2,2) -> diamond center; mask tile (1,1): cell center
  const mapPt = glToClient(gi, L0.map[0], L0.map[1] + 2 * L0.map[2]);
  const atlPt = glToClient(gi, L0.atl[0] + (1 + 0.5 - 2) * L0.atl[2], L0.atl[1] + (1 + 0.5 - 2) * L0.atl[3]);
  const pts = { map: mapPt, atl: atlPt };
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pts.map[0], y: pts.map[1] });
  await sleep(250);
  const s1 = await cdp.evaluate(`document.getElementById('status').textContent`);
  check('悬停地图格点状态栏', s1.includes('格点 (2, 2)') && s1.includes('地形'), s1);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pts.atl[0], y: pts.atl[1] });
  await sleep(250);
  const s2 = await cdp.evaluate(`document.getElementById('status').textContent`);
  check('悬停掩码瓦片状态栏（含掩码位）', s2.includes('掩码瓦片 11') && s2.includes('上右下左'), s2);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 20, y: 10 });
}

// ============ 4. Window resize layout (1024x640) ============
{
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 640, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const lay = await cdp.evaluate(`(() => {
    const r = el => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
    const cv = document.getElementById('gl');
    return {
      scrollW: document.documentElement.scrollWidth, innerW: innerWidth, innerH: innerHeight,
      graph: r(document.getElementById('graph')), preview: r(document.getElementById('preview')),
      canvas: r(cv), canvasSize: cv.width + 'x' + cv.height, topbar: r(document.querySelector('.topbar')),
      splitterDisplay: getComputedStyle(document.getElementById('splitter')).display,
      ws: r(document.getElementById('workspace')),
      zoom: document.getElementById('zoomTxt').textContent,
    };
  })()`);
  const noScroll = lay.scrollW <= lay.innerW + 1;
  const okSizes = lay.graph.w > 200 && lay.preview.w >= 340 && lay.canvas.w > 100 && lay.canvas.h > 50 && lay.topbar.h >= 40;
  const stacked = lay.splitterDisplay === 'none' && Math.abs(lay.preview.w - lay.ws.w) <= 2 && lay.preview.y >= lay.graph.y + lay.graph.h - 2;
  check('1024×640（<1200px）布局不塌陷、无横向滚动条，右侧面板上下堆叠', noScroll && okSizes && stacked,
    `graph=${Math.round(lay.graph.w)}×${Math.round(lay.graph.h)} preview=${Math.round(lay.preview.w)}×${Math.round(lay.preview.h)}（stacked=${stacked}）canvas=${lay.canvasSize} scrollW=${lay.scrollW}/${lay.innerW}`);
  await shot('s1_1024x640.png');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
}

// ============ 4.5 Wire layers (below nodes, translucent cards) and right panel collapse/expand ============
{
  const probe = await cdp.evaluate(wireProbeExpr);
  check('连线层级：命中层(z0) < 可见连线(z1) < 节点容器(z2，不透明卡片覆盖连线)',
    JSON.stringify(probe.order) === JSON.stringify(['wireHits', 'nodes', 'wires']) && probe.zHits === '0' && probe.zWires === '1' && probe.zNodes === '2' && probe.zContent === '3',
    `层序=${probe.order.join(' < ')} z: 命中=${probe.zHits} 连线=${probe.zWires} 节点容器=${probe.zNodes} 节点内容=${probe.zContent} 命中=${probe.hitCount} 可见=${probe.wCount}`);
  styleChecks(await cdp.evaluate(styleProbeExpr), '');
  const wireStyle = await cdp.evaluate(`(() => {
    const w = document.querySelector('#wires .w'), cs = getComputedStyle(w);
    const types = {}; Array.from(document.querySelectorAll('#wires .w')).forEach(p => { const t = Array.from(p.classList).find(c => c.startsWith('t-')); if (t && !types[t]) types[t] = getComputedStyle(p).stroke; });
    return { w: cs.strokeWidth, op: cs.opacity, types: types, hasHl: document.getElementById('wires').classList.contains('has-hl') };
  })()`);
  check('连线样式：1.5px 线宽、默认透明度 0.78、低饱和语义色（地形/掩码/地图/过渡/质感）',
    wireStyle.w === '1.5px' && Math.abs(parseFloat(wireStyle.op) - 0.78) <= 0.01 && !wireStyle.hasHl && Object.keys(wireStyle.types).length >= 4,
    `线宽=${wireStyle.w} 透明度=${wireStyle.op} 颜色=${JSON.stringify(wireStyle.types)}`);
  check('连线命中路径与可见路径一一对应（10 条）且存在可点击命中点',
    probe.hitCount === 10 && probe.wCount === 10 && !!probe.free,
    `hit=${probe.hitCount} w=${probe.wCount} 命中点=${probe.free ? Math.round(probe.free.x) + ',' + Math.round(probe.free.y) : '无'}`);
  check('存在节点卡片内的连线采样点（连线从节点卡片下方经过）', !!probe.gap,
    `底色区=${probe.gap ? '「' + probe.gap.nodeTitle + '」.' + String(probe.gap.under).trim().split(' ')[0] + ' (' + Math.round(probe.gap.x) + ',' + Math.round(probe.gap.y) + ')' : '无'}；控件区=${probe.ctrl ? '「' + probe.ctrl.nodeTitle + '」' + probe.ctrl.under + ' (' + Math.round(probe.ctrl.x) + ',' + Math.round(probe.ctrl.y) + ')' : '无'}`);
  await layerPixelChecks(probe, 's1_layer', '');

  if (probe.free) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: probe.free.x, y: probe.free.y });
    await sleep(200);
    const hov = await cdp.evaluate(`(() => {
      const h = document.querySelectorAll('#wires .w.hov');
      const wires = document.getElementById('wires');
      const other = Array.from(wires.querySelectorAll('.w')).find(p => !p.classList.contains('hov'));
      const hs = h[0] ? getComputedStyle(h[0]) : null, os = other ? getComputedStyle(other) : null;
      return { n: h.length, link: h[0] ? h[0].dataset.link : '', hasHl: wires.classList.contains('has-hl'), hovW: hs ? hs.strokeWidth : '', hovOp: hs ? hs.opacity : '', otherOp: os ? os.opacity : '' };
    })()`);
    check('悬停连线：高亮 2px / 不透明，其余连线压暗到 0.25（#wires.has-hl）',
      hov.n === 1 && hov.link === probe.free.link && hov.hasHl && hov.hovW === '2px' && Math.abs(parseFloat(hov.hovOp) - 1) <= 0.01 && Math.abs(parseFloat(hov.otherOp) - 0.25) <= 0.01,
      `高亮=${hov.n} link=${hov.link}/${probe.free.link} has-hl=${hov.hasHl} 高亮=${hov.hovW}/${hov.hovOp} 其余=${hov.otherOp}`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 20, y: 10 });
    await sleep(150);
    const hov2 = await cdp.evaluate(`(() => { const wires = document.getElementById('wires'); const other = wires.querySelector('.w'); return { n: wires.querySelectorAll('.w.hov').length, hasHl: wires.classList.contains('has-hl'), op: other ? getComputedStyle(other).opacity : '' }; })()`);
    check('移出连线后高亮取消，连线恢复默认 0.78 透明度', hov2.n === 0 && !hov2.hasHl && Math.abs(parseFloat(hov2.op) - 0.78) <= 0.01,
      `残留高亮=${hov2.n} has-hl=${hov2.hasHl} 透明度=${hov2.op}`);
  }

  // Collapse right panel -> immersive full-width canvas -> expand to restore
  const before = await cdp.evaluate(`(() => {
    const r = el => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
    const cv = document.getElementById('gl');
    return { graph: r(document.getElementById('graph')), preview: r(document.getElementById('preview')), ws: r(document.getElementById('workspace')), zoom: document.getElementById('zoomTxt').textContent, canvas: cv.width + 'x' + cv.height, canvasRect: r(cv), grass: r(Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '地形 · 草地')) };
  })()`);
  const beforeShot = decodePng(await shot());

  await cdp.evaluate(`document.getElementById('btnCollapse').click()`);
  await sleep(450);
  const cx0 = before.canvasRect.x + before.canvasRect.w / 2, cy0 = before.canvasRect.y + before.canvasRect.h / 2;
  const col = await cdp.evaluate(`(() => {
    const r = el => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
    const be = document.getElementById('btnExpand'), bc = document.getElementById('btnCollapse');
    const under = document.elementFromPoint(${cx0}, ${cy0});
    return {
      cls: document.getElementById('workspace').classList.contains('pv-collapsed'),
      pvDisplay: getComputedStyle(document.getElementById('preview')).display,
      spDisplay: getComputedStyle(document.getElementById('splitter')).display,
      graph: r(document.getElementById('graph')), ws: r(document.getElementById('workspace')),
      beDisplay: getComputedStyle(be).display, beRect: r(be),
      bcAria: bc.getAttribute('aria-expanded'), beAria: be.getAttribute('aria-expanded'),
      zoom: document.getElementById('zoomTxt').textContent,
      grassX: r(Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '地形 · 草地')).x,
      hitCenter: { tag: under ? (under.id || under.tagName) : '', inGraph: !!(under && under.closest && under.closest('#graph')) },
    };
  })()`);
  const colShot = decodePng(await shot('s1_collapsed.png'));
  const changed = regionChanged(beforeShot, colShot, before.canvasRect);
  const refit = col.zoom !== before.zoom || Math.abs(col.grassX - before.grass.x) > 10;
  check('收起右侧栏：预览与分隔条隐藏，画布占满整行',
    col.cls && col.pvDisplay === 'none' && col.spDisplay === 'none' && Math.abs(col.graph.w - col.ws.w) <= 2 && col.graph.w > before.graph.w + 200,
    `class=${col.cls} preview=${col.pvDisplay} splitter=${col.spDisplay} graph=${Math.round(col.graph.w)}/${Math.round(col.ws.w)}（收起前 ${Math.round(before.graph.w)}）`);
  check('收起后显示展开把手并更新无障碍状态',
    col.beDisplay !== 'none' && col.beRect.w > 0 && col.bcAria === 'false' && col.beAria === 'true',
    `把手=${col.beDisplay} ${Math.round(col.beRect.w)}×${Math.round(col.beRect.h)} aria=${col.bcAria}/${col.beAria}`);
  check('收起后原预览区域变为节点图画布（适应视图重新居中 / 重算缩放）',
    refit && col.hitCenter.inGraph && col.hitCenter.tag !== 'gl' && changed.ratio > 0.15,
    `zoom ${before.zoom}→${col.zoom}，草地节点 x ${before.grass.x.toFixed(0)}→${col.grassX.toFixed(0)}，原画布中心命中=${col.hitCenter.tag}（属于 #graph=${col.hitCenter.inGraph}），区域像素变化=${(changed.ratio * 100).toFixed(0)}%（${changed.changed}/${changed.total}）`);

  await cdp.evaluate(`document.getElementById('btnExpand').click()`);
  await sleep(500);
  const exp = await cdp.evaluate(`(() => {
    const r = el => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
    const cv = document.getElementById('gl');
    return {
      cls: document.getElementById('workspace').classList.contains('pv-collapsed'),
      pvDisplay: getComputedStyle(document.getElementById('preview')).display,
      graph: r(document.getElementById('graph')), preview: r(document.getElementById('preview')),
      canvas: cv.width + 'x' + cv.height,
      bcAria: document.getElementById('btnCollapse').getAttribute('aria-expanded'),
      beAria: document.getElementById('btnExpand').getAttribute('aria-expanded'),
      beDisplay: getComputedStyle(document.getElementById('btnExpand')).display,
      zoom: document.getElementById('zoomTxt').textContent,
    };
  })()`);
  const expShot = decodePng(await shot('s1_expanded.png'));
  let nonBg = 0;
  for (let y = Math.ceil(before.canvasRect.y) + 2; y < before.canvasRect.y + before.canvasRect.h - 2; y += 3) {
    for (let x = Math.ceil(before.canvasRect.x) + 2; x < before.canvasRect.x + before.canvasRect.w - 2; x += 3) {
      if (!isBg(rectOf(expShot, null, x, y))) nonBg++;
    }
  }
  const backOk = !exp.cls && exp.pvDisplay !== 'none' && exp.beDisplay === 'none' &&
    Math.abs(exp.graph.w - before.graph.w) <= 1 && Math.abs(exp.preview.w - before.preview.w) <= 1 &&
    exp.canvas === before.canvas && exp.zoom === before.zoom && exp.bcAria === 'true' && exp.beAria === 'false';
  check('展开右侧栏：布局与缩放恢复，预览重新渲染', backOk && nonBg > 500,
    `graph=${Math.round(exp.graph.w)}（原 ${Math.round(before.graph.w)}）canvas=${exp.canvas}（原 ${before.canvas}）zoom=${exp.zoom} 非背景采样=${nonBg}`);
}

// ============ 5. U1 layout pass checks (plan A: right column split top/bottom) ============
const STORE_LS_KEY = 'tilecropper.store.v3';
async function lsStore() {
  return cdp.evaluate(`(() => { try { return JSON.parse(localStorage.getItem('${STORE_LS_KEY}') || '{}'); } catch (e) { return {}; } })()`);
}
function bitsAtT(x, y) { return [refBitT(x, y), refBitT(x + 1, y), refBitT(x + 1, y + 1), refBitT(x, y + 1)]; }
function maskAtT(x, y) { const b = bitsAtT(x, y); return (b[0] << 3) | (b[1] << 2) | (b[2] << 1) | b[3]; }
let u1Zoom0 = '';

await cdp.send('Page.navigate', { url: baseUrl + '/?fresh=1' });
const u1Ready = await waitFor(`!!(window.__tc && document.documentElement.dataset.ready === '1' && window.__tc.getState().compiled)`);
await sleep(600);
check('U1 页面加载与求值完成（?fresh=1）', u1Ready, u1Ready ? 'window.__tc 就绪' : '等待超时');

/* ---- 5.1 Four-region structure, default split ratios, auto fitView and three-column arrange ---- */
{
  const geo = await cdp.evaluate(`(() => {
    const r = el => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom }; };
    const cs = id => getComputedStyle(document.getElementById(id));
    const ws = r(document.getElementById('workspace')), g = r(document.getElementById('graph')), sp = r(document.getElementById('splitter'));
    const pv = r(document.getElementById('preview')), top = r(document.getElementById('pvTop')), bot = r(document.getElementById('pvBottom'));
    const tb = r(document.querySelector('.topbar')), sb = r(document.getElementById('statusbar'));
    const zoomTxt = document.getElementById('zoomTxt');
    const nodes = Array.from(document.querySelectorAll('.node')).map(n => { const b = n.getBoundingClientRect(); return { title: n.querySelector('.nt').textContent, x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom, left: parseFloat(n.style.left), top: parseFloat(n.style.top) }; });
    return {
      top: tb, bottom: sb, ws: ws, graph: g, splitter: sp, preview: pv, pvTop: top, pvBottom: bot,
      pvDisplay: cs('preview').display, spDisplay: cs('splitter').display, spVDisplay: cs('splitterV').display,
      zoomTxt: zoomTxt.textContent,
      zoomInStatus: !!zoomTxt.closest('#statusbar'),
      nodes: nodes, scrollW: document.documentElement.scrollWidth, innerW: innerWidth,
    };
  })()`);
  const rightRatio = geo.preview.w / geo.ws.w;
  const bottomRatio = geo.pvBottom.h / geo.preview.h;
  const topRatio = geo.pvTop.h / geo.preview.h;
  const zoom = parseInt(geo.zoomTxt, 10);
  u1Zoom0 = geo.zoomTxt;
  check('四区结构：顶栏 48px / 底部状态栏 28px / 左画布 + 横向分隔条 + 右面板（约 58 : 42）',
    Math.abs(geo.top.h - 48) <= 1 && Math.abs(geo.bottom.h - 28) <= 1 &&
    Math.abs(geo.top.y + geo.top.h - geo.ws.y) <= 1 && Math.abs(geo.ws.bottom - geo.bottom.y) <= 1 &&
    Math.abs(geo.graph.x + geo.graph.w + geo.splitter.w - geo.preview.x) <= 1.5 &&
    Math.abs(geo.graph.w + geo.splitter.w + geo.preview.w - geo.ws.w) <= 1.5 &&
    rightRatio >= 0.39 && rightRatio <= 0.45 && geo.graph.w > geo.preview.w && geo.scrollW <= geo.innerW + 1,
    `top=${geo.top.h.toFixed(0)}px status=${geo.bottom.h.toFixed(0)}px graph=${geo.graph.w.toFixed(0)}px splitter=${geo.splitter.w.toFixed(0)}px preview=${geo.preview.w.toFixed(0)}px（右侧占比 ${(rightRatio * 100).toFixed(1)}%）`);
  check('右侧上下分栏：实时预览约 58% / 检查器面板约 42%，上下分隔条可拖拽，右下无大面积空白',
    geo.pvDisplay !== 'none' && geo.spDisplay !== 'none' && geo.spVDisplay !== 'none' &&
    bottomRatio >= 0.38 && bottomRatio <= 0.46 && topRatio >= 0.52 && topRatio <= 0.62 &&
    Math.abs(geo.pvTop.bottom + 6 - geo.pvBottom.y) <= 1.5 && Math.abs(geo.pvBottom.bottom - geo.preview.bottom) <= 1 &&
    Math.abs(geo.pvBottom.h - geo.preview.h * 0.42) <= 2,
    `pvTop=${geo.pvTop.h.toFixed(0)}px（${(topRatio * 100).toFixed(1)}%）splitterV=${(geo.pvBottom.y - geo.pvTop.bottom).toFixed(0)}px pvBottom=${geo.pvBottom.h.toFixed(0)}px（${(bottomRatio * 100).toFixed(1)}%）`);
  const inside = geo.nodes.every(n => n.x >= geo.graph.x - 1 && n.y >= geo.graph.y - 1 && n.right <= geo.graph.right + 1 && n.bottom <= geo.graph.bottom + 1);
  check('左侧画布加载后自动 fitView：默认缩放 70%~90%，节点全部落在画布内且可读',
    geo.nodes.length === 8 && zoom >= 70 && zoom <= 90 && inside && geo.zoomInStatus,
    `zoom=${geo.zoomTxt}（要求 70%~90%）节点=${geo.nodes.length} 全部在画布内=${inside} 缩放控件位于状态栏=${geo.zoomInStatus}`);
  const byT = {};
  geo.nodes.forEach(n => { byT[n.title] = n; });
  const col0 = ['地形 · 草地', '地形 · 泥土', '形状掩码', '地形过渡', '地表质感'].map(t => byT[t]);
  const blend = byT['掩码混合'];
  const outs = [byT['地图输出'], byT['16 掩码图集输出']];
  const col0Right = Math.max.apply(null, col0.map(n => n.right));
  const col2Left = Math.min.apply(null, outs.map(n => n.x));
  const gridOk = geo.nodes.every(n => n.left % 8 === 0 && n.top % 8 === 0);
  const colX = (arr) => arr.every(n => n.left === arr[0].left);
  const colNoOverlap = (arr) => { const s = arr.slice().sort((a, b) => a.top - b.top); return s.every((n, i) => i === 0 || n.y >= s[i - 1].bottom - 1); };
  check('节点按输入列 / 处理列 / 输出列三列自动整理（8px 栅格、同列左对齐且不重叠）',
    col0.every(Boolean) && !!blend && outs.every(Boolean) &&
    colX(col0) && col0Right < blend.x && blend.right < col2Left && colNoOverlap(col0) && colNoOverlap(outs) &&
    gridOk && blend.x > col0[0].x && col2Left > blend.x,
    `列0 x=${col0[0] ? col0[0].left : '?'}（${col0.length} 个）右缘=${col0Right.toFixed(0)}；处理列「掩码混合」x=${blend.left} 右缘=${blend.right.toFixed(0)}；输出列 x=${col2Left.toFixed(0)}；8px 栅格=${gridOk}`);
}

/* ---- 5.2 Grouped toolbar, visual weight, shortcut hints ---- */
{
  const t = await cdp.evaluate(`(() => {
    const tb = document.querySelector('.topbar');
    const groups = Array.from(tb.querySelectorAll('.tb-group')).map(g => g.getAttribute('aria-label') || 'brand');
    const sel = document.getElementById('selSample');
    const brandGroup = tb.querySelector('.tb-brand');
    const btn = id => document.getElementById(id);
    const cs = id => getComputedStyle(btn(id));
    const rect = id => { const r = btn(id).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
    const topBtns = Array.from(tb.querySelectorAll('button')).filter(b => b.matches('.btn-primary,.btn-secondary,.btn-ghost,.btn-icon,.btn-danger'));
    const primary = topBtns.filter(b => b.classList.contains('btn-primary')).map(b => b.id);
    const secondary = topBtns.filter(b => b.classList.contains('btn-secondary')).map(b => b.id);
    const icon = topBtns.filter(b => b.classList.contains('btn-icon')).map(b => b.id);
    const bg = id => cs(id).backgroundColor;
    const ids = ['btnUndo', 'btnRedo', 'btnAdd', 'btnFit', 'btnSave', 'btnLoad', 'btnExport', 'btnCollapse'];
    const inTop = {}; ids.forEach(id => { inTop[id] = !!tb.querySelector('#' + id); });
    const keys = document.querySelector('.sb-keys');
    const cvTools = document.getElementById('cvTools');
    const allSvg = Array.from(document.querySelectorAll('button svg'));
    const svgUnified = allSvg.every(s => s.getAttribute('viewBox') === '0 0 24 24' && s.getAttribute('fill') === 'none' && s.getAttribute('stroke') === 'currentColor' && s.getAttribute('stroke-width') === '1.5' && s.getAttribute('stroke-linecap') === 'round' && s.getAttribute('stroke-linejoin') === 'round');
    const svgSizes = Array.from(new Set(allSvg.map(s => s.getAttribute('width') + 'x' + s.getAttribute('height'))));
    const iconSvgs = Array.from(document.querySelectorAll('button svg, .selwrap svg.chev, .warn svg'));
    const brandLogoEl = document.querySelector('.brand svg.logo');
    const brandText = document.querySelector('.brand').textContent.replace(/\s+/g, ' ').trim();
    const tablerAll = iconSvgs.length > 0 && iconSvgs.every(s => /^tabler:[a-z0-9-]+$/.test(s.getAttribute('data-icon') || ''));
    const tablerNames = Array.from(new Set(iconSvgs.map(s => s.getAttribute('data-icon'))));
    const rs = getComputedStyle(document.documentElement);
    const rules = []; try { Array.from(document.styleSheets[0].cssRules).forEach(r => rules.push(r.cssText)); } catch (e) {}
    const hasRule = s => rules.some(r => r.indexOf(s) >= 0);
    return {
      groups: groups, brandHasSel: !!brandGroup && brandGroup.contains(sel),
      primary: primary, secondary: secondary, icon: icon,
      colors: { add: bg('btnAdd'), exp: bg('btnExport'), save: bg('btnSave'), load: bg('btnLoad'), fit: bg('btnFit'), undo: bg('btnUndo'), collapse: bg('btnCollapse') },
      borders: { exp: cs('btnExport').borderTopColor, undo: cs('btnUndo').borderTopColor },
      sepCount: tb.querySelectorAll('.sep').length, inTop: inTop,
      titles: ids.map(id => ({ id: id, title: btn(id).title, aria: btn(id).getAttribute('aria-label') })),
      zoomInTop: !!tb.querySelector('#zoomTxt, .zoomtxt'),
      selOptions: Array.from(sel.options).map(o => o.textContent),
      keysText: keys ? keys.textContent.replace(/\\s+/g, ' ').trim() : '', keysKbd: keys ? keys.querySelectorAll('kbd').length : 0,
      keysColor: keys ? getComputedStyle(keys).color : '', keysSize: keys ? getComputedStyle(keys).fontSize : '',
      graphHelp: !!document.querySelector('#graph .help, #graph .graph-hud'),
      cvToolsInGraph: !!(cvTools && cvTools.closest('#graph')),
      cvToolIds: Array.from(document.querySelectorAll('#cvTools button')).map(b => b.id),
      heights: ['btnUndo', 'btnAdd', 'btnFit', 'btnSave', 'btnExport', 'btnCollapse'].map(id => Math.round(rect(id).h)),
      sizes: { undo: rect('btnUndo').w + 'x' + rect('btnUndo').h, collapse: rect('btnCollapse').w + 'x' + rect('btnCollapse').h, pvOut: (() => { const r = btn('btnPvOut').getBoundingClientRect(); return r.width + 'x' + r.height; })() },
      radius: { add: getComputedStyle(btn('btnAdd')).borderTopLeftRadius, cv: getComputedStyle(document.getElementById('toolSelect')).borderTopLeftRadius, seg: getComputedStyle(document.querySelector('.seg')).borderTopLeftRadius, tab: getComputedStyle(document.getElementById('tabInspector')).borderTopLeftRadius },
      addText: btn('btnAdd').textContent.replace(/\\s+/g, ' ').trim(), addCaret: !!btn('btnAdd').querySelector('svg.caret'),
      svgAll: topBtns.every(b => !!b.querySelector('svg')), svgLine: allSvg.every(s => s.getAttribute('fill') === 'none'),
      svgUnified: svgUnified, svgCount: allSvg.length, svgSizes: svgSizes,
      tablerAll: tablerAll, tablerNames: tablerNames, iconCount: iconSvgs.length,
      brandLogo: brandLogoEl ? { icon: brandLogoEl.getAttribute('data-icon'), w: brandLogoEl.getAttribute('width'), h: brandLogoEl.getAttribute('height'), color: getComputedStyle(brandLogoEl).color, hasImg: !!document.querySelector('.brand img') } : null,
      brandText: brandText,
      docTitle: document.title,
      focusVar: rs.getPropertyValue('--focus').trim(),
      rules: { focusVisible: hasRule(':focus-visible') && hasRule('outline: 2px solid'), primaryHover: hasRule('.btn-primary:hover'), primaryActive: hasRule('.btn-primary:active'), secondaryHover: hasRule('.btn-secondary:hover'), ghost: hasRule('.btn-ghost'), danger: hasRule('.btn-danger'), disabled: hasRule('cursor: not-allowed') && hasRule('opacity: 0.42'), dangerBg: hasRule('--danger-bg: #5A3535') },
    };
  })()`);
  check('顶部工具栏分组：品牌 + 工程下拉 / 编辑（撤销·重做）/ 节点与视图（添加节点·适应视图）/ 文件与导出 / 界面语言 / 面板布局，组间 1px 分隔线',
    t.groups.includes('编辑') && t.groups.includes('节点与视图') && t.groups.includes('文件与导出') && t.groups.includes('界面语言') && t.groups.includes('面板布局') &&
    t.brandHasSel && t.selOptions.length === 5 && t.selOptions[0].includes('当前工程') &&
    Object.values(t.inTop).every(v => v) && t.sepCount >= 4 && t.addCaret && t.addText === '添加节点',
    `分组=[${t.groups.join(' / ')}] 分隔线=${t.sepCount} 工程下拉=${t.brandHasSel}（${t.selOptions.length} 项）`);
  check('按钮权重清晰：仅「添加节点」为实心主按钮（#4A73A8），导出/保存/载入/适应视图为 Secondary（#23262D + #353942），撤销/重做/面板折叠为 IconButton；高度 32px、圆角 4px（视图切换 6px）',
    JSON.stringify(t.primary) === JSON.stringify(['btnAdd']) &&
    JSON.stringify(t.secondary.slice().sort()) === JSON.stringify(['btnExport', 'btnFit', 'btnLoad', 'btnSave']) &&
    JSON.stringify(t.icon.slice().sort()) === JSON.stringify(['btnCollapse', 'btnRedo', 'btnUndo']) &&
    t.colors.add === 'rgb(74, 115, 168)' && t.colors.exp === 'rgb(35, 38, 45)' && t.colors.save === 'rgb(35, 38, 45)' && t.colors.load === 'rgb(35, 38, 45)' && t.colors.fit === 'rgb(35, 38, 45)' &&
    t.colors.undo === 'rgba(0, 0, 0, 0)' && t.colors.collapse === 'rgba(0, 0, 0, 0)' && t.borders.exp === 'rgb(53, 57, 66)' &&
    t.heights.every(h => h === 32) && t.radius.add === '4px' && t.radius.cv === '4px' && t.radius.seg === '6px',
    `主按钮=[${t.primary.join(', ')}] Secondary=[${t.secondary.join(', ')}] Icon=[${t.icon.join(', ')}] 颜色 add=${t.colors.add} 导出=${t.colors.exp}/${t.borders.exp} 高度=[${t.heights.join(',')}] 圆角 add/cv/seg=${t.radius.add}/${t.radius.cv}/${t.radius.seg}`);
  check('五类按钮样式与状态齐备：Primary / Secondary / Ghost / IconButton / Danger，含 hover(+亮度) / active / disabled(.42 + not-allowed) / focus-visible(2px #6B8FC4)',
    t.focusVar === '#6B8FC4' && t.rules.focusVisible && t.rules.primaryHover && t.rules.primaryActive && t.rules.secondaryHover && t.rules.ghost && t.rules.danger && t.rules.disabled && t.rules.dangerBg &&
    t.sizes.undo === '32x32' && t.sizes.collapse === '32x32' && t.sizes.pvOut === '24x24',
    `--focus=${t.focusVar} 规则=${JSON.stringify(t.rules)} IconButton 尺寸=${t.sizes.undo}/${t.sizes.collapse} 预览缩放按钮=${t.sizes.pvOut}`);
  check('顶栏按钮均带 title / aria-label、图标为统一线性 SVG（viewBox 0 0 24 24 / 1.5 描边 / 圆角端点 / currentColor）；缩放控件不在顶栏而位于底部状态栏',
    t.titles.every(x => x.title && x.aria) && !t.zoomInTop && t.svgAll && t.svgLine && t.svgUnified &&
    t.svgSizes.every(s => ['14x14', '16x16', '18x18'].includes(s)),
    `tooltip 完整=${t.titles.every(x => x.title && x.aria)} 线性 SVG=${t.svgAll}/${t.svgLine}/${t.svgUnified} 共 ${t.svgCount} 个，尺寸=[${t.svgSizes.join(', ')}] 顶栏含缩放=${t.zoomInTop}`);
  check('图标采用开源图标库 Tabler Icons：全部按钮 / 下拉 / 告警 / 骰子图标带 data-icon="tabler:*" 且为 Tabler 线性路径；品牌标志为蓝色立方体（tabler:cube，18px，--accent），顶栏无副标题',
    t.tablerAll && t.iconCount >= 20 && ['tabler:device-floppy', 'tabler:folder-open', 'tabler:download', 'tabler:language', 'tabler:layout-sidebar-right-collapse', 'tabler:alert-triangle', 'tabler:chevron-down', 'tabler:pointer', 'tabler:hand-grab', 'tabler:zoom-in', 'tabler:zoom-out'].every(n => t.tablerNames.includes(n)) &&
    !!t.brandLogo && t.brandLogo.icon === 'tabler:cube' && t.brandLogo.w === '18' && t.brandLogo.h === '18' && t.brandLogo.color === 'rgb(74, 115, 168)' && !t.brandLogo.hasImg && t.brandText === 'TileCropper' && t.docTitle === 'TileCropper · 等距双网格地形编辑器',
    `图标 ${t.iconCount} 个，全部 tabler=${t.tablerAll}；去重 ${t.tablerNames.length} 种：${t.tablerNames.join(', ')}；品牌标志=${JSON.stringify(t.brandLogo)} 品牌文字="${t.brandText}" 标题="${t.docTitle}"`);
  check('快捷键提示移入状态栏（右键 / 拖动引脚 / Del，11px #6F7685），画布左下裸文字移除并改为悬浮工具条',
    t.keysKbd === 3 && t.keysText.includes('右键') && t.keysText.includes('添加节点') && t.keysText.includes('拖动引脚') && t.keysText.includes('Del') && t.keysText.includes('删除') &&
    t.keysColor === 'rgb(111, 118, 133)' && t.keysSize === '11px' &&
    !t.graphHelp && t.cvToolsInGraph && t.cvToolIds.length === 5 && JSON.stringify(t.cvToolIds) === JSON.stringify(['toolSelect', 'toolPan', 'toolArrange', 'toolZoomOut', 'toolZoomIn']),
    `kbd=${t.keysKbd} 文本="${t.keysText}" 颜色=${t.keysColor}/${t.keysSize} 画布裸提示=${t.graphHelp} 悬浮工具条=${t.cvToolIds.join(',')}`);
}

/* ---- 5.3 Status bar zoom controls and floating zoom buttons ---- */
{
  const z0 = await cdp.evaluate(`document.getElementById('zoomTxt').textContent`);
  const zFont = await cdp.evaluate(`getComputedStyle(document.getElementById('zoomTxt')).fontFamily`);
  await cdp.evaluate(`document.getElementById('btnZoomOut').click()`);
  await sleep(120);
  const zOut = await cdp.evaluate(`document.getElementById('zoomTxt').textContent`);
  await cdp.evaluate(`document.getElementById('btnZoomIn').click()`);
  await sleep(120);
  const zIn = await cdp.evaluate(`document.getElementById('zoomTxt').textContent`);
  await cdp.evaluate(`document.getElementById('toolZoomIn').click()`);
  await sleep(120);
  const zToolIn = await cdp.evaluate(`document.getElementById('zoomTxt').textContent`);
  await cdp.evaluate(`document.getElementById('toolZoomOut').click()`);
  await sleep(120);
  const zToolOut = await cdp.evaluate(`document.getElementById('zoomTxt').textContent`);
  await cdp.evaluate(`document.getElementById('btnFit').click()`);
  await sleep(220);
  const zFit = await cdp.evaluate(`document.getElementById('zoomTxt').textContent`);
  check('状态栏缩放控件 `- 51% +` 与悬浮缩放按钮：缩小 / 放大 / 适应视图恢复，等宽数字字体',
    z0 === u1Zoom0 && parseInt(zOut, 10) < parseInt(z0, 10) && parseInt(zIn, 10) > parseInt(zOut, 10) &&
    parseInt(zToolIn, 10) > parseInt(zIn, 10) && parseInt(zToolOut, 10) < parseInt(zToolIn, 10) &&
    zFit === z0 && /mono|JetBrains/i.test(zFont),
    `初始=${z0} 缩小=${zOut} 放大=${zIn} 悬浮放大=${zToolIn} 悬浮缩小=${zToolOut} 适应视图=${zFit} 字体=${zFont.slice(0, 40)}`);
}

/* ---- 5.4 Status bar info: coordinates / node count / save state ---- */
{
  const init = await cdp.evaluate(`(() => { const sv = document.getElementById('sbSave'); return { nodes: document.getElementById('sbNodes').textContent, saveState: sv.dataset.state, saveText: sv.textContent, coords: document.getElementById('sbCoords').textContent, hover: document.getElementById('sbHover').textContent }; })()`);
  check('状态栏：节点数 / 连线数、保存状态、坐标与悬停占位', init.nodes === '节点 8 · 连线 10' && init.saveState === 'saved' && init.saveText === '已保存' && init.coords === '—',
    `节点="${init.nodes}" 保存=${init.saveState}/${init.saveText} 坐标="${init.coords}" 悬停="${init.hover}"`);
  const gR = await rectOfSel('#graph');
  const ep = await emptyPoint(gR.x + gR.w * 0.5, gR.y + gR.h - 96);
  await mouseMove(ep.x, ep.y);
  await sleep(160);
  const coordTxt = await cdp.evaluate(`document.getElementById('sbCoords').textContent`);
  check('状态栏画布坐标随鼠标移动更新（世界坐标）', /^x -?\d+ · y -?\d+$/.test(coordTxt), `坐标="${coordTxt}"`);
  const gBefore = await nodeInfoByTitle('地形 · 草地');
  const t = await titleCenter('地形 · 草地');
  await dragPath([{ x: t.x, y: t.y }, { x: t.x + 56, y: t.y + 40 }]);
  const dirty = await cdp.evaluate(`(() => { const sv = document.getElementById('sbSave'); return { state: sv.dataset.state, text: sv.textContent }; })()`);
  const savedOk = await waitFor(`document.getElementById('sbSave').dataset.state === 'saved'`, 4000);
  const after = await cdp.evaluate(`(() => { const sv = document.getElementById('sbSave'); return { state: sv.dataset.state, text: sv.textContent }; })()`);
  const gMoved = await nodeInfoByTitle('地形 · 草地');
  check('保存状态：拖动节点后立即显示“未保存”，自动保存落盘后恢复“已保存”',
    dirty.state === 'dirty' && dirty.text === '未保存' && savedOk && after.state === 'saved' && after.text === '已保存' && (gMoved.left !== gBefore.left || gMoved.top !== gBefore.top),
    `编辑后=${dirty.state}/${dirty.text} → 落盘后=${after.state}/${after.text}；节点 (${gBefore.left},${gBefore.top})→(${gMoved.left},${gMoved.top})`);
  await cdp.evaluate(`document.getElementById('btnUndo').click()`);
  await sleep(200);
  await waitFor(`document.getElementById('sbSave').dataset.state === 'saved'`, 4000);
  const gAfterUndo = await nodeInfoByTitle('地形 · 草地');
  check('顶栏撤销按钮恢复节点位置（回到自动整理后的位置）', Math.abs(gAfterUndo.left - gBefore.left) <= 0.01 && Math.abs(gAfterUndo.top - gBefore.top) <= 0.01,
    `拖动前 (${gBefore.left}, ${gBefore.top}) → 撤销后 (${gAfterUndo.left}, ${gAfterUndo.top})`);
}

/* ---- 5.5 Tab switching (mouse + keyboard) and inspector overview / node details ---- */
{
  const def = await cdp.evaluate(`(() => {
    const t = id => document.getElementById(id);
    return { tab: window.__tc.getUi().tab, inspSel: t('tabInspector').getAttribute('aria-selected'), expSel: t('tabExport').getAttribute('aria-selected'), stSel: t('tabStats').getAttribute('aria-selected'),
      inspHidden: t('panelInspector').hidden, expHidden: t('panelExport').hidden, stHidden: t('panelStats').hidden,
      title: document.querySelector('#panelInspector .ins-title').textContent, text: document.getElementById('panelInspector').textContent.replace(/\\s+/g, ' '),
      cards: document.querySelectorAll('#panelInspector .ov-card').length, tips: document.querySelectorAll('#panelInspector .tips li').length,
      kvRows: Array.from(document.querySelectorAll('#panelInspector .kv > span:nth-child(odd)')).map(e => e.textContent),
      kvText: Array.from(document.querySelectorAll('#panelInspector .kv > span:nth-child(even)')).map(e => e.textContent.replace(/\\s+/g, ' ').trim()),
      tipsSize: document.querySelector('#panelInspector .tips') ? getComputedStyle(document.querySelector('#panelInspector .tips')).fontSize : '',
      tabCount: document.querySelectorAll('#inspectorTabs button[data-tab]').length };
  })()`);
  check('右下方面板默认 Tab 为“检查器”，三个 Tab（检查器 / 导出 / 图例统计）互斥显示',
    def.tab === 'inspector' && def.inspSel === 'true' && def.expSel === 'false' && def.stSel === 'false' && !def.inspHidden && def.expHidden && def.stHidden && def.tabCount === 3,
    `tab=${def.tab} aria=${def.inspSel}/${def.expSel}/${def.stSel} hidden=${def.inspHidden}/${def.expHidden}/${def.stHidden}`);
  check('检查器无选中时显示项目概览（紧凑键值属性表，无大圆角 KPI 卡片）与 11px 操作提示（数据来自真实求值）',
    def.title === '参考图' && def.text.includes('项目概览') && def.text.includes('操作提示') && def.cards === 0 && def.tips === 4 && def.tipsSize === '11px' &&
    def.text.includes('地图预览') && def.text.includes('图集导出') && /求值耗时 ?\d+\.\d ms/.test(def.text) &&
    JSON.stringify(def.kvRows) === JSON.stringify(['节点', '地图预览', '图集导出', '求值耗时']) &&
    def.kvText[0] === '8 · 连线 10 · 地形 2 · 槽位 2' && def.kvText[1] === '可用 · 5×5 格点' && def.kvText[2] === '可用 · 4×4 掩码瓦片',
    `标题=${def.title} KPI 卡片=${def.cards} 提示条=${def.tips}/${def.tipsSize} 属性表=[${def.kvRows.join(' | ')}] 值=[${def.kvText.join(' | ')}]`);
  await cdp.evaluate(`document.getElementById('tabInspector').focus()`);
  const keyTab = async (key, code, vk) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: key, code: code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: key, code: code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await sleep(130);
    return cdp.evaluate(`({ tab: window.__tc.getUi().tab, focus: document.activeElement ? document.activeElement.id : '', insp: document.getElementById('panelInspector').hidden, exp: document.getElementById('panelExport').hidden, st: document.getElementById('panelStats').hidden })`);
  };
  const k1 = await keyTab('ArrowRight', 'ArrowRight', 39);
  const k2 = await keyTab('End', 'End', 35);
  const k3 = await keyTab('Home', 'Home', 36);
  const k4 = await keyTab('ArrowLeft', 'ArrowLeft', 37);
  check('Tab 键盘可达：→ 导出、End 图例统计、Home 检查器、← 图例统计（aria-selected、面板显隐与焦点同步）',
    k1.tab === 'export' && k1.focus === 'tabExport' && k1.exp === false && k1.insp === true &&
    k2.tab === 'stats' && k2.focus === 'tabStats' && k2.st === false &&
    k3.tab === 'inspector' && k3.focus === 'tabInspector' && k3.insp === false &&
    k4.tab === 'stats' && k4.focus === 'tabStats' && k4.st === false,
    `→=${k1.tab}/${k1.focus} End=${k2.tab}/${k2.focus} Home=${k3.tab}/${k3.focus} ←=${k4.tab}/${k4.focus}`);
  await cdp.evaluate(`document.getElementById('tabInspector').click()`);
  await sleep(120);
  const tc = await titleCenter('地形 · 草地');
  await clickAt(tc.x, tc.y);
  await sleep(240);
  const nd = await cdp.evaluate(`(() => { const p = document.getElementById('panelInspector'); const n = document.querySelector('.node.sel'); return { sel: document.querySelectorAll('.node.sel').length, tag: p.querySelector('.tag') ? p.querySelector('.tag').textContent : '', title: p.querySelector('.ins-title') ? p.querySelector('.ins-title').textContent : '', text: p.textContent.replace(/\\s+/g, ' '), sub: p.querySelector('.ins-sub') ? p.querySelector('.ins-sub').textContent : '', nodeId: n ? +n.dataset.id : -1 }; })()`);
  check('检查器与画布选中节点联动：显示名称 / 类型 / 参数 / 位置 / 求值状态',
    nd.sel === 1 && nd.tag === '地形' && nd.title === '地形 · 草地' && nd.sub === '#' + nd.nodeId &&
    nd.text.includes('类型') && nd.text.includes('材质') && nd.text.includes('草地') && nd.text.includes('颜色') && nd.text.includes('#5f8f42') && nd.text.includes('位置') && nd.text.includes('求值') && nd.text.includes('正常'),
    `选中=${nd.sel} 标签=${nd.tag} 标题=${nd.title} ${nd.sub}`);
  const gR2 = await rectOfSel('#graph');
  const ep2 = await emptyPoint(gR2.x + gR2.w * 0.5, gR2.y + gR2.h - 96);
  await clickAt(ep2.x, ep2.y);
  await sleep(220);
  const back = await cdp.evaluate(`({ sel: document.querySelectorAll('.node.sel').length, title: document.querySelector('#panelInspector .ins-title') ? document.querySelector('#panelInspector .ins-title').textContent : '' })`);
  check('点击画布空白取消选择：检查器回到项目概览', back.sel === 0 && back.title === '参考图', `选中=${back.sel} 检查器=${back.title}`);
}

/* ---- 5.6 Preview hover / click mask tile: highlight and inspector sync ---- */
{
  await cdp.evaluate(`document.querySelector('#modeTabs button[data-mode="1"]').click()`);
  await waitFor(`window.__tc.getState().mode === 1`);
  await sleep(320);
  const tx = 1, ty = 1;
  const val = maskAtT(tx, ty), bits = bitsAtT(tx, ty).join('');
  const fname = 'tile_' + tx + ty + '_' + bits + '.png';
  const gi6 = await glInfo();
  const L6 = appLayout(gi6.W, gi6.H, 1, 1);
  const ptC = glToClient(gi6, L6.atl[0] + (tx + 0.5 - 2) * L6.atl[2], L6.atl[1] + (ty + 0.5 - 2) * L6.atl[3]);
  const pt = { x: ptC[0], y: ptC[1] };
  await mouseMove(pt.x, pt.y);
  await sleep(280);
  const hov = await cdp.evaluate(`(() => {
    const p = document.getElementById('panelInspector'), svg = document.getElementById('tileHl'), box = document.getElementById('box').getBoundingClientRect();
    const poly = svg.querySelector('polygon.hov');
    let cen = null;
    if (poly) { const nums = poly.getAttribute('points').trim().split(/\\s+/).map(Number), n = nums.length / 2; let sx = 0, sy = 0; for (let i = 0; i < n; i++) { sx += nums[i * 2]; sy += nums[i * 2 + 1]; } cen = { x: sx / n + box.left, y: sy / n + box.top }; }
    return { hov: svg.querySelectorAll('polygon.hov').length, sel: svg.querySelectorAll('polygon.sel').length, cen: cen,
      status: document.getElementById('status').textContent, sbHover: document.getElementById('sbHover').textContent,
      hoverTile: window.__tc.getState().hoverTile, selTile: window.__tc.getState().selTile,
      title: p.querySelector('.ins-title') ? p.querySelector('.ins-title').textContent : '', tag: p.querySelector('.tag') ? p.querySelector('.tag').textContent : '',
      text: p.textContent.replace(/\\s+/g, ' '), tab: window.__tc.getUi().tab };
  })()`);
  check('悬停掩码瓦片：预览高亮菱形覆盖对应瓦片（位置与瓦片中心一致）',
    hov.hov === 1 && hov.sel === 0 && !!hov.cen && Math.abs(hov.cen.x - pt.x) <= 3 && Math.abs(hov.cen.y - pt.y) <= 3,
    `高亮=${hov.hov} 选中=${hov.sel} 菱形中心=(${hov.cen ? hov.cen.x.toFixed(1) + ',' + hov.cen.y.toFixed(1) : '无'}) 瓦片中心=(${pt.x.toFixed(1)},${pt.y.toFixed(1)})`);
  const grid = await cdp.evaluate(`(() => {
    const g = document.getElementById('atlGrid');
    const slot = g.querySelector('path.slot'), frame = g.querySelector('path.frame');
    const idx = Array.from(g.querySelectorAll('text.idx')).map(t => t.textContent);
    const frames = Array.from(g.querySelectorAll('path.frame'));
    const fr = frames[${ty * 4 + tx}] ? frames[${ty * 4 + tx}].getBoundingClientRect() : null;
    return { slots: g.querySelectorAll('path.slot').length, frames: frames.length, idx: idx,
      fill: slot ? getComputedStyle(slot).fill : '', frameStroke: frame ? getComputedStyle(frame).stroke : '', frameW: frame ? getComputedStyle(frame).strokeWidth : '',
      cx: fr ? fr.x + fr.width / 2 : 0, cy: fr ? fr.y + fr.height / 2 : 0 };
  })()`);
  check('16 掩码矩阵槽位层（#atlGrid）：16 个 #1B1D23 槽底（挖出菱形窗口）+ 16 个 1px #353942 细框 + 0–15 微型编号，与瓦片位置一致',
    grid.slots === 16 && grid.frames === 16 && JSON.stringify(grid.idx) === JSON.stringify(Array.from({ length: 16 }, (_, i) => String(i))) &&
    grid.fill === 'rgb(27, 29, 35)' && grid.frameStroke === 'rgb(53, 57, 66)' && grid.frameW === '1px' &&
    Math.abs(grid.cx - pt.x) <= 3 && Math.abs(grid.cy - pt.y) <= 3,
    `槽底=${grid.slots} 细框=${grid.frames}/${grid.frameW}/${grid.frameStroke} 槽底色=${grid.fill} 编号=[${grid.idx.join(',')}] 细框中心=(${grid.cx.toFixed(1)},${grid.cy.toFixed(1)})`);
  check('悬停掩码瓦片：视口底部状态提示 + 状态栏悬停信息同步（含掩码位）',
    hov.status.includes('掩码瓦片 11') && hov.status.includes('上右下左 = ' + bits) && hov.status.includes('1 = 泥土') && hov.status.includes('0 = 草地') &&
    hov.sbHover.includes('掩码瓦片 11') && hov.sbHover.includes('上右下左 = ' + bits) && hov.sbHover.includes('掩码 ' + val) && JSON.stringify(hov.hoverTile) === JSON.stringify([tx, ty]),
    `视口=${hov.status}；状态栏=${hov.sbHover}`);
  check('悬停掩码瓦片：右下检查器实时显示瓦片详情（名称 / 掩码值 0~15 / 地形组成 / 尺寸 / 参数）',
    hov.tab === 'inspector' && hov.tag === '掩码瓦片' && hov.title === '瓦片 11' &&
    hov.text.includes('掩码 ' + val + ' / 15') && hov.text.includes('掩码值') && hov.text.includes(bits) && hov.text.includes(val.toString(2).padStart(4, '0')) &&
    hov.text.includes('地形组成') && hov.text.includes('草地') && hov.text.includes('泥土') &&
    hov.text.includes('尺寸') && hov.text.includes('128 × 64 px') && hov.text.includes('图集 512 × 256 px') &&
    hov.text.includes('文件名') && hov.text.includes(fname) && hov.text.includes('过渡参数') && hov.text.includes('质感参数'),
    `标题=${hov.title} 掩码=${val}（${bits}）文件=${fname}`);
  await clickAt(pt.x, pt.y);
  await sleep(240);
  const sel = await cdp.evaluate(`({ sel: document.querySelectorAll('#tileHl polygon.sel').length, hov: document.querySelectorAll('#tileHl polygon.hov').length, selTile: window.__tc.getState().selTile, nodeIds: window.__tc.getSelection().nodeIds, title: document.querySelector('#panelInspector .ins-title').textContent })`);
  check('点击掩码瓦片：高亮切换为选中态并保持，检查器保持瓦片详情',
    sel.sel === 1 && sel.hov === 0 && JSON.stringify(sel.selTile) === JSON.stringify([tx, ty]) && sel.nodeIds.length === 0 && sel.title === '瓦片 11',
    `选中菱形=${sel.sel} 悬停菱形=${sel.hov} selTile=${JSON.stringify(sel.selTile)} 检查器=${sel.title}`);
  const pvh = await rectOfSel('.pv-head');
  await mouseMove(pvh.cx, pvh.cy);
  await sleep(220);
  const away = await cdp.evaluate(`({ sel: document.querySelectorAll('#tileHl polygon.sel').length, hov: document.querySelectorAll('#tileHl polygon.hov').length, hoverTile: window.__tc.getState().hoverTile, status: document.getElementById('status').textContent, sbHover: document.getElementById('sbHover').textContent, title: document.querySelector('#panelInspector .ins-title').textContent })`);
  check('移出预览：悬停高亮与状态提示复位，已选瓦片高亮与检查器详情保留',
    away.sel === 1 && away.hov === 0 && away.hoverTile === null && away.status === '移动鼠标查看地图格点 / 掩码瓦片信息' && away.sbHover === '就绪' && away.title === '瓦片 11',
    `选中=${away.sel} 悬停=${away.hov} 视口="${away.status}" 状态栏="${away.sbHover}" 检查器=${away.title}`);
  const boxR = await rectOfSel('#box');
  await clickAt(boxR.x + 10, boxR.y + 10);
  await sleep(240);
  const cleared = await cdp.evaluate(`({ sel: document.querySelectorAll('#tileHl polygon.sel').length, selTile: window.__tc.getState().selTile, title: document.querySelector('#panelInspector .ins-title').textContent })`);
  check('点击预览空白处取消瓦片选中，检查器回到项目概览',
    cleared.sel === 0 && cleared.selTile === null && cleared.title === '参考图',
    `选中=${cleared.sel} selTile=${JSON.stringify(cleared.selTile)} 检查器=${cleared.title}`);
  await mouseMove(pt.x, pt.y);
  await sleep(180);
  await clickAt(pt.x, pt.y);
  await sleep(180);
  const tc2 = await titleCenter('形状掩码');
  await clickAt(tc2.x, tc2.y);
  await sleep(280);
  const nodeSel = await cdp.evaluate(`({ selTile: window.__tc.getState().selTile, sel: document.querySelectorAll('#tileHl polygon.sel, #tileHl polygon.hov').length, title: document.querySelector('#panelInspector .ins-title').textContent, nodeSel: document.querySelectorAll('.node.sel').length })`);
  check('选中瓦片后点击画布节点：切换为节点详情，瓦片高亮清除',
    nodeSel.selTile === null && nodeSel.sel === 0 && nodeSel.title === '形状掩码' && nodeSel.nodeSel === 1,
    `selTile=${JSON.stringify(nodeSel.selTile)} 高亮=${nodeSel.sel} 检查器=${nodeSel.title}`);
  await cdp.evaluate(`document.querySelector('#modeTabs button[data-mode="0"]').click()`);
  await waitFor(`window.__tc.getState().mode === 0`);
  await sleep(280);
}

/* ---- 5.7 Stats tab ---- */
{
  await cdp.evaluate(`document.getElementById('tabStats').click()`);
  await sleep(200);
  const st = await cdp.evaluate(`(() => {
    const p = document.getElementById('panelStats'), C = window.__tc.getState().compiled, ui = window.__tc.getUi();
    const rows = Array.from(p.querySelectorAll('.st-terr-row')).map(r => ({ name: r.querySelectorAll('span')[0].textContent, bar: r.querySelector('.bar b').style.width, text: r.querySelector('.mono').textContent }));
    const counts = {}; for (let i = 0; i < 25; i++) { const s = C.map.lat[i]; counts[s] = (counts[s] || 0) + 1; }
    return { hidden: p.hidden, rows: rows, counts: counts, slots: C.slots.map(s => ({ kind: s.kind, color: s.color })),
      pins: Array.from(p.querySelectorAll('.pins-legend span')).map(e => e.textContent), pinIcons: p.querySelectorAll('.pins-legend i').length,
      legend: Array.from(document.querySelectorAll('#legend span')).map(e => e.textContent),
      text: p.textContent.replace(/\\s+/g, ' '), evalMs: ui.evalMs, exportMs: ui.exportMs, tab: ui.tab };
  })()`);
  const expRows = st.slots.map((s, i) => { const n = st.counts[i] || 0, pct = (n / 25 * 100); return { name: KINDS[s.kind], n: n, pct: pct.toFixed(1) + '%', bar: pct.toFixed(1) + '%' }; });
  const rowsOk = st.rows.length === expRows.length && st.rows.every((r, i) => r.name === expRows[i].name && r.text === expRows[i].n + ' 格 · ' + expRows[i].pct && Math.abs(parseFloat(r.bar) - parseFloat(expRows[i].bar)) < 0.05);
  const sum = st.rows.reduce((a, r) => a + parseFloat(r.text.split('·')[1]), 0);
  check('图例统计：地形色块与占比来自真实求值格点（草地 / 泥土，占比合计 100%）',
    st.hidden === false && st.tab === 'stats' && rowsOk && Math.abs(sum - 100) < 0.05,
    `行=${st.rows.map(r => r.name + ' ' + r.text).join(' | ')} 合计=${sum.toFixed(1)}% 期望=${expRows.map(r => r.name + ' ' + r.n + ' 格 ' + r.pct).join(' | ')}`);
  check('图例统计：节点端口圆圈图例（地形 / 掩码 / 地图 / 过渡 / 质感）与地形图例',
    st.pins.length === 5 && st.pinIcons === 5 && JSON.stringify(st.pins) === JSON.stringify(['地形', '掩码', '地图', '过渡', '质感']) && JSON.stringify(st.legend) === JSON.stringify(['草地', '泥土']),
    `端口图例=[${st.pins.join(' ')}] 地形图例=[${st.legend.join(' ')}]`);
  check('图例统计：生成瓦片数 16 张（4×4）· 128 × 64 px、求值耗时、最近导出耗时占位（不伪造数据）',
    st.text.includes('16 张（4×4）· 128 × 64 px') && new RegExp('求值耗时 ?' + st.evalMs.toFixed(1) + ' ms').test(st.text) &&
    st.exportMs === null && st.text.includes('最近导出耗时暂无导出记录'),
    `求值=${st.evalMs.toFixed(1)}ms 导出耗时=${JSON.stringify(st.exportMs)} 生成瓦片数=${st.text.includes('16 张（4×4）· 128 × 64 px')}`);
}

/* ---- 5.8 Export tab: global export reuses the existing export logic ---- */
{
  await cdp.evaluate(`document.getElementById('tabExport').click()`);
  await sleep(200);
  const ex0 = await cdp.evaluate(`(() => {
    const p = document.getElementById('panelExport');
    return { hidden: p.hidden, text: p.textContent.replace(/\\s+/g, ' '), cards: Array.from(p.querySelectorAll('.exp-card')).map(c => c.textContent.replace(/\\s+/g, ' ')), codes: Array.from(p.querySelectorAll('.exp-files code')).map(c => c.textContent),
      sheetDisabled: document.getElementById('btnExpSheet').disabled, zipDisabled: document.getElementById('btnExpZip').disabled,
      status: document.getElementById('expStatus').textContent, sizeVal: document.getElementById('expSize').value,
      sizeOpts: Array.from(document.getElementById('expSize').options).map(o => o.textContent) };
  })()`);
  check('导出 Tab：全局导出主操作区显示瓦片尺寸 128×64、导出范围 4×4=16 张、默认文件名与两个导出按钮',
    ex0.hidden === false && ex0.text.includes('全局导出') && ex0.cards.length === 3 &&
    ex0.cards[0].includes('128 × 64 px') && ex0.cards[1].includes('4 × 4 = 16 张') && ex0.cards[2].includes('512 × 256 px') &&
    ex0.codes.includes('tilecropper_atlas_128x64.png') && ex0.codes.includes('tilecropper_tiles_128x64.zip') &&
    ex0.sheetDisabled === false && ex0.zipDisabled === false && ex0.status === '就绪：可导出 4×4 图集 PNG 或 16 张单图 ZIP' && ex0.sizeVal === '1' &&
    JSON.stringify(ex0.sizeOpts) === JSON.stringify(['64 × 32', '128 × 64', '256 × 128', '512 × 256']),
    `卡片=[${ex0.cards.join(' / ')}] 状态="${ex0.status}"`);
  const snap0 = await cdp.evaluate(`window.__tc.snapshot()`);
  const hist0 = await cdp.evaluate(`window.__tc.histInfo()`);
  await cdp.evaluate(`(() => { window.__tc.clearMemFS(); window.__pickSaveArgs = []; window.__pickPaths = ['F:/tmp/u1_sheet.png', 'F:/tmp/u1_tiles.zip']; window.__tilecropperTestHooks = { pickSavePath: (o) => { window.__pickSaveArgs.push({ defaultPath: o && o.defaultPath, filters: o && o.filters }); return window.__pickPaths.shift() || null; } }; })()`);
  await cdp.evaluate(`document.getElementById('btnExpSheet').click()`);
  const sheetOk = await waitFor(`/已导出图集/.test(document.getElementById('expStatus').textContent)`, 15000);
  await sleep(180);
  const sheet = await cdp.evaluate(`(() => { const s = document.getElementById('expStatus'); const an = window.__tc.G.nodes.filter(n => n.type === 'atlasout')[0]; const el = document.querySelector('.node[data-id="' + an.id + '"] .nnote'); return { status: s.textContent, cls: s.className, note: el ? el.textContent : '', args: window.__pickSaveArgs, sheetDisabled: document.getElementById('btnExpSheet').disabled, zipDisabled: document.getElementById('btnExpZip').disabled, exportMs: window.__tc.getUi().exportMs, snap: window.__tc.snapshot(), hist: window.__tc.histInfo() }; })()`);
  const sheetB64 = await readMemB64('F:/tmp/u1_sheet.png');
  const sheetPng = sheetB64 ? decodePng(Buffer.from(sheetB64, 'base64')) : null;
  check('全局导出「导出当前 PNG」复用图集导出逻辑：写入 tilecropper_atlas_128x64.png（512×256 RGBA），同步节点提示与面板状态',
    sheetOk && !!sheetPng && sheetPng.width === 512 && sheetPng.height === 256 && sheetPng.colorType === 6 &&
    sheet.args[0] && sheet.args[0].defaultPath === 'tilecropper_atlas_128x64.png' && sheet.args[0].filters[0].extensions.includes('png') &&
    sheet.status === '已导出图集：512×256 px · 透明背景' && /ok/.test(sheet.cls) && sheet.note === '已导出图集：512×256 px · 透明背景' &&
    sheet.sheetDisabled === false && sheet.zipDisabled === false && typeof sheet.exportMs === 'number' && sheet.exportMs >= 0,
    sheetPng ? `文件=${sheetPng.width}×${sheetPng.height} colorType=${sheetPng.colorType} 状态="${sheet.status}" 节点提示="${sheet.note}" exportMs=${sheet.exportMs}` : '未取得导出文件');
  await cdp.evaluate(`document.getElementById('btnExpZip').click()`);
  const zipOk = await waitFor(`/已导出 16 张单图/.test(document.getElementById('expStatus').textContent)`, 20000);
  await sleep(180);
  const zip = await cdp.evaluate(`(() => { const s = document.getElementById('expStatus'); const an = window.__tc.G.nodes.filter(n => n.type === 'atlasout')[0]; const el = document.querySelector('.node[data-id="' + an.id + '"] .nnote'); return { status: s.textContent, cls: s.className, note: el ? el.textContent : '', args: window.__pickSaveArgs, exportMs: window.__tc.getUi().exportMs, snap: window.__tc.snapshot(), hist: window.__tc.histInfo() }; })()`);
  const zipB64 = await readMemB64('F:/tmp/u1_tiles.zip');
  let zipParsed = null, zipErr = '';
  try { zipParsed = zipB64 ? parseZip(Buffer.from(zipB64, 'base64')) : null; } catch (e) { zipErr = e.message; }
  const zNames = zipParsed ? zipParsed.entries.map(e => e.name) : [];
  check('全局导出「导出 ZIP」复用单图 ZIP 逻辑：写入 tilecropper_tiles_128x64.zip（16 条目，文件名与掩码一致）',
    zipOk && !!zipParsed && zipParsed.entries.length === 16 && JSON.stringify(zNames) === JSON.stringify(expectedTileNames()) &&
    zip.args[1] && zip.args[1].defaultPath === 'tilecropper_tiles_128x64.zip' && zip.args[1].filters[0].extensions.includes('zip') &&
    zip.status === '已导出 16 张单图：128×64 px · tile_坐标_掩码(上右下左).png' && zip.note === zip.status && /ok/.test(zip.cls),
    zipParsed ? `条目=${zipParsed.entries.length} 状态="${zip.status}"` : ('ZIP 解析失败：' + zipErr));
  check('全局导出不改变图数据与撤销历史（复用导出流程，不重复实现）',
    sheet.snap === snap0 && zip.snap === snap0 && sheet.hist.undo === hist0.undo && zip.hist.undo === hist0.undo && zip.hist.redo === hist0.redo,
    `snap 不变=${zip.snap === snap0} 历史 ${hist0.undo}/${hist0.redo} → ${zip.hist.undo}/${zip.hist.redo}`);
  await cdp.evaluate(`(() => { const s = document.getElementById('expSize'); s.value = '0'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const sizeWait = await waitFor(`(() => { const C = window.__tc.getState().compiled; return !!(C && C.atlas && C.atlas.size === 64); })()`);
  await sleep(220);
  const sz = await cdp.evaluate(`(() => { const p = document.getElementById('panelExport'); const an = window.__tc.G.nodes.filter(n => n.type === 'atlasout')[0]; return { dataSize: an.data.size, cards: Array.from(p.querySelectorAll('.exp-card')).map(c => c.textContent.replace(/\\s+/g, ' ')), codes: Array.from(p.querySelectorAll('.exp-files code')).map(c => c.textContent), sizeVal: document.getElementById('expSize').value, hist: window.__tc.histInfo(), undoDisabled: document.getElementById('btnUndo').disabled, status: document.getElementById('expStatus').textContent }; })()`);
  check('导出面板尺寸档位切换（64 × 32）：写回图集节点数据、可撤销、默认文件名与图集尺寸联动',
    sizeWait && sz.dataSize === 0 && sz.cards[0].includes('64 × 32 px') && sz.cards[2].includes('256 × 128 px') && sz.codes.includes('tilecropper_atlas_64x32.png') && sz.codes.includes('tilecropper_tiles_64x32.zip') && sz.sizeVal === '0' && sz.undoDisabled === false && sz.hist.undo === hist0.undo + 1 && sz.status === '就绪：可导出 4×4 图集 PNG 或 16 张单图 ZIP',
    `节点 data.size=${sz.dataSize} 卡片=[${sz.cards.join(' / ')}] 历史 undo=${sz.hist.undo}/${hist0.undo + 1} 状态="${sz.status}"`);
  await cdp.evaluate(`(() => { const s = document.getElementById('expSize'); s.value = '1'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`(() => { const C = window.__tc.getState().compiled; return !!(C && C.atlas && C.atlas.size === 128); })()`);
  await sleep(220);
  await waitFor(`document.getElementById('sbSave').dataset.state === 'saved'`, 4000);
  await cdp.evaluate(`document.getElementById('tabStats').click()`);
  await sleep(200);
  const st2 = await cdp.evaluate(`(() => { const ui = window.__tc.getUi(); return { text: document.getElementById('panelStats').textContent.replace(/\\s+/g, ' '), exportMs: ui.exportMs }; })()`);
  const em = st2.text.match(/最近导出耗时 ([^ ]+ ?[^ ]*)/);
  check('图例统计：导出后「最近导出耗时」显示真实毫秒数（不再占位）',
    typeof st2.exportMs === 'number' && st2.exportMs >= 0 && st2.text.includes('最近导出耗时' + Math.round(st2.exportMs) + ' ms'),
    `exportMs=${st2.exportMs} 面板="${em ? em[0] : ''}"`);
}

/* ---- 5.9 Floating canvas toolbar: select / pan, auto arrange (bottom-right minimap removed) ---- */
{
  await cdp.evaluate(`document.getElementById('tabInspector').click()`);
  await sleep(120);
  const tools = await cdp.evaluate(`(() => {
    const t = document.getElementById('cvTools'), g = document.getElementById('graph');
    const btn = id => document.getElementById(id);
    const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
    const overlays = Array.from(g.querySelectorAll(':scope > .cv-tools, :scope > .minimap, :scope > canvas, :scope > .minimap-wrap'));
    return { inGraph: t.closest('#graph') === g, pos: getComputedStyle(t).position, ids: Array.from(t.querySelectorAll('button')).map(b => b.id),
      titles: Array.from(t.querySelectorAll('button')).map(b => b.title), arias: Array.from(t.querySelectorAll('button')).map(b => b.getAttribute('aria-label')),
      selectOn: btn('toolSelect').classList.contains('on'), panOn: btn('toolPan').classList.contains('on'),
      selAria: btn('toolSelect').getAttribute('aria-pressed'), panAria: btn('toolPan').getAttribute('aria-pressed'),
      toolH: rect(btn('toolSelect')).h, toolW: rect(btn('toolSelect')).w,
      hasMinimap: !!document.getElementById('minimap') || !!document.getElementById('minimapCv') || !!document.getElementById('toolMinimap'),
      uiMinimap: 'minimap' in window.__tc.getUi(),
      overlayIds: overlays.map(e => e.id || e.className) };
  })()`);
  check('画布悬浮工具条（左下）：选择 / 平移 / 自动整理 / 缩放，按钮带 tooltip 与 aria-label',
    tools.inGraph && tools.pos === 'absolute' && JSON.stringify(tools.ids) === JSON.stringify(['toolSelect', 'toolPan', 'toolArrange', 'toolZoomOut', 'toolZoomIn']) &&
    tools.titles.every(t => t && t.length > 0) && tools.arias.every(a => a && a.length > 0) && tools.selectOn && !tools.panOn && tools.selAria === 'true' && tools.panAria === 'false' &&
    tools.toolW === 28 && tools.toolH === 28,
    `ids=[${tools.ids.join(' ')}] 位置=${tools.pos} 按钮=${tools.toolW}×${tools.toolH}`);
  check('蓝图操作区右下角预览窗口（小地图）已删除：无 #minimap / #minimapCv / #toolMinimap，画布内仅保留左下悬浮工具条',
    !tools.hasMinimap && !tools.uiMinimap && tools.overlayIds.length === 1 && tools.overlayIds[0] === 'cvTools',
    `minimap 元素=${tools.hasMinimap} ui.minimap=${tools.uiMinimap} 画布覆盖层=[${tools.overlayIds.join(', ')}]`);
  const worldT = () => cdp.evaluate(`document.getElementById('world').style.transform`);
  await cdp.evaluate(`document.getElementById('btnFit').click()`);
  await sleep(240);
  await cdp.evaluate(`document.getElementById('toolPan').click()`);
  await sleep(140);
  const pm = await cdp.evaluate(`({ cls: document.getElementById('graph').classList.contains('pan-mode'), panOn: document.getElementById('toolPan').classList.contains('on'), selOn: document.getElementById('toolSelect').classList.contains('on'), panAria: document.getElementById('toolPan').getAttribute('aria-pressed'), selAria: document.getElementById('toolSelect').getAttribute('aria-pressed'), ui: window.__tc.getUi().panMode })`);
  const gR = await rectOfSel('#graph');
  const ep = await emptyPoint(gR.x + gR.w * 0.5, gR.y + gR.h - 96);
  const gn0 = await nodeInfoByTitle('地形 · 草地');
  await dragPath([{ x: ep.x, y: ep.y }, { x: ep.x + 40, y: ep.y + 28 }]);
  await sleep(140);
  const gn1 = await nodeInfoByTitle('地形 · 草地');
  check('平移工具：激活后左键拖动平移画布（节点随视图移动、不产生框选）',
    pm.cls && pm.panOn && !pm.selOn && pm.panAria === 'true' && pm.selAria === 'false' && pm.ui === true && Math.abs(gn1.x - gn0.x - 40) <= 1.5 && Math.abs(gn1.y - gn0.y - 28) <= 1.5,
    `pan-mode=${pm.cls} aria=${pm.panAria}/${pm.selAria} 节点位移=(${(gn1.x - gn0.x).toFixed(1)}, ${(gn1.y - gn0.y).toFixed(1)})`);
  await cdp.evaluate(`document.getElementById('toolSelect').click()`);
  await sleep(140);
  const sm = await cdp.evaluate(`({ cls: document.getElementById('graph').classList.contains('pan-mode'), panOn: document.getElementById('toolPan').classList.contains('on'), selOn: document.getElementById('toolSelect').classList.contains('on'), panAria: document.getElementById('toolPan').getAttribute('aria-pressed'), selAria: document.getElementById('toolSelect').getAttribute('aria-pressed'), ui: window.__tc.getUi().panMode })`);
  const wt2 = await worldT();
  await dragPath([{ x: ep.x, y: ep.y }, { x: ep.x - 36, y: ep.y - 22 }]);
  await sleep(140);
  const wt3 = await worldT();
  check('选择工具：恢复后左键拖动空白处不再平移视图（框选模式）',
    !sm.cls && !sm.panOn && sm.selOn && sm.panAria === 'false' && sm.selAria === 'true' && sm.ui === false && wt3 === wt2,
    `pan-mode=${sm.cls} aria=${sm.panAria}/${sm.selAria} transform 不变=${wt3 === wt2}`);
  await cdp.evaluate(`document.getElementById('btnFit').click()`);
  await sleep(240);
  const gt = await titleCenter('地形 · 草地');
  await dragPath([{ x: gt.x, y: gt.y }, { x: gt.x + 90, y: gt.y + 64 }]);
  await sleep(160);
  const arrDragged = await cdp.evaluate(`window.__tc.G.nodes.map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y }))`);
  const histPre = await cdp.evaluate(`window.__tc.histInfo()`);
  await cdp.evaluate(`document.getElementById('toolArrange').click()`);
  await sleep(380);
  const arrAfter = await cdp.evaluate(`(() => { const nodes = window.__tc.G.nodes.map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y })); const zoom = document.getElementById('zoomTxt').textContent; const gr = document.getElementById('graph').getBoundingClientRect(); const allIn = Array.from(document.querySelectorAll('.node')).every(e => { const r = e.getBoundingClientRect(); return r.left >= gr.left - 1 && r.top >= gr.top - 1 && r.right <= gr.right + 1 && r.bottom <= gr.bottom + 1; }); const byType = t => nodes.filter(n => n.type === t); const cols = { terrain: byType('terrain'), shape: byType('shape'), trans: byType('trans'), tex: byType('tex'), blend: byType('blend'), out: nodes.filter(n => n.type === 'mapout' || n.type === 'atlasout') }; return { nodes: nodes, zoom: zoom, allIn: allIn, hist: window.__tc.histInfo(), cols: cols }; })()`);
  const col0Arr = arrAfter.cols.terrain.concat(arrAfter.cols.shape, arrAfter.cols.trans, arrAfter.cols.tex);
  const x0 = col0Arr[0].x;
  const blendN = arrAfter.cols.blend[0];
  const outX = Math.min.apply(null, arrAfter.cols.out.map(n => n.x));
  const movedBack = arrAfter.nodes.find(n => n.type === 'terrain').x !== arrDragged.find(n => n.type === 'terrain').x;
  const grid8 = arrAfter.nodes.every(n => n.x % 8 === 0 && n.y % 8 === 0);
  check('自动整理：手动拖拽后点击「自动整理」恢复输入 / 处理 / 输出三列（8px 栅格、适应视图、可撤销）',
    col0Arr.every(n => n.x === x0) && x0 < blendN.x && blendN.x < outX && movedBack && grid8 && arrAfter.allIn && arrAfter.hist.undo === histPre.undo + 1 && Math.abs(parseInt(arrAfter.zoom, 10) - parseInt(u1Zoom0, 10)) <= 8,
    `列0 x=${x0} 处理列 x=${blendN.x} 输出列 x=${outX} 手动位置被整理=${movedBack} 8px=${grid8} 全部可见=${arrAfter.allIn} 历史 ${histPre.undo}→${arrAfter.hist.undo} zoom=${arrAfter.zoom}`);
  await waitFor(`document.getElementById('sbSave').dataset.state === 'saved'`, 4000);
}

/* ---- 5.10 Horizontal / vertical splitter drag, clamping and persistence (including reload restore) ---- */
{
  const sp = await rectOfSel('#splitter');
  const pv0 = await rectOfSel('#preview');
  const gR0 = await rectOfSel('#graph');
  await dragPath([{ x: sp.cx, y: sp.cy }, { x: sp.cx - 70, y: sp.cy }]);
  await sleep(260);
  const pv1 = await rectOfSel('#preview');
  const gR1 = await rectOfSel('#graph');
  check('横向 splitter：拖动调整画布 / 右侧面板宽度（预览变宽、画布变窄）',
    Math.abs((pv1.w - pv0.w) - 70) <= 4 && Math.abs((gR0.w - gR1.w) - 70) <= 4 && pv1.w > pv0.w,
    `preview ${pv0.w.toFixed(0)} → ${pv1.w.toFixed(0)}px（+${(pv1.w - pv0.w).toFixed(1)}）；graph ${gR0.w.toFixed(0)} → ${gR1.w.toFixed(0)}px`);
  await sleep(320);
  const ls1 = await lsStore();
  check('横向 splitter 宽度持久化到 store.pw', typeof ls1.pw === 'number' && Math.abs(ls1.pw - Math.round(pv1.w)) <= 1 && ls1.pw >= 340,
    `store.pw=${ls1.pw} 预览宽=${pv1.w.toFixed(1)}`);
  const vsp = await rectOfSel('#splitterV');
  const pvV0 = await rectOfSel('#preview');
  const bot0 = await rectOfSel('#pvBottom');
  const top0 = await rectOfSel('#pvTop');
  await dragPath([{ x: vsp.cx, y: vsp.cy }, { x: vsp.cx, y: vsp.cy - 56 }]);
  await sleep(260);
  const pvV1 = await rectOfSel('#preview');
  const bot1 = await rectOfSel('#pvBottom');
  const top1 = await rectOfSel('#pvTop');
  const phStyle = await cdp.evaluate(`document.getElementById('preview').style.getPropertyValue('--ph')`);
  const uiPh = await cdp.evaluate(`window.__tc.getUi().ph`);
  const expectRatio = bot1.h / pvV1.h;
  check('纵向 splitter：拖动调整右上预览 / 右下方面板高度比例（--ph 与 ui 状态同步）',
    Math.abs((bot1.h - bot0.h) - 56) <= 4 && Math.abs((top0.h - top1.h) - 56) <= 4 &&
    Math.abs(uiPh - expectRatio) <= 0.012 && Math.abs(parseFloat(phStyle) - expectRatio * 100) <= 0.6 && bot1.h > bot0.h,
    `pvBottom ${bot0.h.toFixed(0)} → ${bot1.h.toFixed(0)}px（+${(bot1.h - bot0.h).toFixed(1)}）--ph=${phStyle} ui.ph=${uiPh.toFixed(3)} 实际=${expectRatio.toFixed(3)}`);
  await sleep(320);
  const ls2 = await lsStore();
  check('纵向 splitter 比例持久化到 localStorage（store.ph ≈ ui.ph）', typeof ls2.ph === 'number' && Math.abs(ls2.ph - uiPh) <= 0.002 && ls2.ph > 0.42 && ls2.ph < 0.65,
    `store.ph=${ls2.ph} ui.ph=${uiPh.toFixed(3)}`);
  const pvMaxR = await rectOfSel('#preview');
  let vsp2 = await rectOfSel('#splitterV');
  await dragPath([{ x: vsp2.cx, y: vsp2.cy }, { x: vsp2.cx, y: pvMaxR.y + 18 }], { steps: 10 });
  await sleep(220);
  const phMax = await cdp.evaluate(`window.__tc.getUi().ph`);
  const botMax = await rectOfSel('#pvBottom');
  const pvMax = await rectOfSel('#preview');
  vsp2 = await rectOfSel('#splitterV');
  await dragPath([{ x: vsp2.cx, y: vsp2.cy }, { x: vsp2.cx, y: pvMaxR.y + pvMaxR.h * 0.9 }], { steps: 10 });
  await sleep(220);
  const phMin = await cdp.evaluate(`window.__tc.getUi().ph`);
  const botMin = await rectOfSel('#pvBottom');
  const pvMin = await rectOfSel('#preview');
  check('纵向 splitter 高度比例限制在 25% ~ 65%（不会挤没预览区或面板）',
    phMax === 0.65 && phMin === 0.25 && botMax.h / pvMax.h <= 0.66 && botMax.h / pvMax.h >= 0.64 && botMin.h / pvMin.h >= 0.24 && botMin.h / pvMin.h <= 0.26,
    `上限 ui.ph=${phMax} 实际=${(botMax.h / pvMax.h).toFixed(3)}；下限 ui.ph=${phMin} 实际=${(botMin.h / pvMin.h).toFixed(3)}`);
  vsp2 = await rectOfSel('#splitterV');
  const pvNow = await rectOfSel('#preview');
  const target42 = pvNow.y + pvNow.h - pvNow.h * 0.42 - 3;
  await dragPath([{ x: vsp2.cx, y: vsp2.cy }, { x: vsp2.cx, y: target42 }], { steps: 10 });
  await sleep(320);
  const bot42 = await rectOfSel('#pvBottom');
  const pv42 = await rectOfSel('#preview');
  check('纵向 splitter 拖回默认 42% 比例', Math.abs(bot42.h / pv42.h - 0.42) <= 0.012, `pvBottom 占比=${(bot42.h / pv42.h * 100).toFixed(1)}%`);
  await sleep(420);
  const lsBefore = await lsStore();
  const pvBeforeReload = await rectOfSel('#preview');
  const botBeforeReload = await rectOfSel('#pvBottom');
  const viewBefore = await cdp.evaluate(`(() => { const m = /translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)\\s*scale\\(([-\\d.]+)\\)/.exec(document.getElementById('world').style.transform); return m ? { x: +m[1], y: +m[2], k: +m[3] } : null; })()`);
  await cdp.send('Page.navigate', { url: baseUrl + '/' });
  const reReady = await waitFor(`!!(window.__tc && document.documentElement.dataset.ready === '1' && window.__tc.getState().compiled)`);
  await sleep(650);
  const re = await cdp.evaluate(`(() => {
    const r = el => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
    const m = /translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)\\s*scale\\(([-\\d.]+)\\)/.exec(document.getElementById('world').style.transform);
    return { preview: r(document.getElementById('preview')), pvBottom: r(document.getElementById('pvBottom')), view: m ? { x: +m[1], y: +m[2], k: +m[3] } : null, sample: window.__tc.getUi().sample, selVal: document.getElementById('selSample').value, title: document.querySelector('#panelInspector .ins-title') ? document.querySelector('#panelInspector .ins-title').textContent : '', nodes: window.__tc.G.nodes.length, zoom: document.getElementById('zoomTxt').textContent, legend: document.getElementById('legend').textContent };
  })()`);
  check('重载后恢复：横向 splitter 宽度 pw、纵向 splitter 比例 ph 与视图（缩放 / 平移）保持用户拖拽结果',
    reReady && Math.abs(re.preview.w - pvBeforeReload.w) <= 1.5 && Math.abs(re.pvBottom.h / re.preview.h - botBeforeReload.h / pvBeforeReload.h) <= 0.015 &&
    !!re.view && !!viewBefore && Math.abs(re.view.x - viewBefore.x) <= 0.6 && Math.abs(re.view.y - viewBefore.y) <= 0.6 && Math.abs(re.view.k - viewBefore.k) <= 0.002 &&
    lsBefore.pw != null && lsBefore.ph != null,
    `pw: ${pvBeforeReload.w.toFixed(0)} → ${re.preview.w.toFixed(0)}px；ph: ${(botBeforeReload.h / pvBeforeReload.h).toFixed(3)} → ${(re.pvBottom.h / re.preview.h).toFixed(3)}；view ${JSON.stringify(viewBefore)} → ${JSON.stringify(re.view)}`);
  check('重载后恢复当前工程：示例下拉显示占位项“当前工程”，检查器概览标题为“当前工程”，节点与图例完整',
    re.sample === '' && re.selVal === '' && re.title === '当前工程' && re.nodes === 8 && re.legend.includes('草地') && re.legend.includes('泥土'),
    `sample="${re.sample}" sel="${re.selVal}" 概览标题="${re.title}" 节点=${re.nodes} 图例="${re.legend}"`);
}

/* ---- 5.11 Node semantic colors (low-saturation base + dot) and port sizes ---- */
{
  const sem = await cdp.evaluate(`(() => {
    const nodes = Array.from(document.querySelectorAll('.node'));
    const by = t => nodes.find(n => n.querySelector('.nt').textContent === t);
    const stripOf = t => { const n = by(t); return n ? getComputedStyle(n.querySelector('.nh'), '::before').backgroundColor : ''; };
    const dotOf = t => { const n = by(t); return n ? getComputedStyle(n.querySelector('.nh .dot')).backgroundColor : ''; };
    const nhOf = t => { const n = by(t); return n ? getComputedStyle(n.querySelector('.nh')) : null; };
    const cls = t => { const n = by(t); return n ? n.className : ''; };
    const pinAny = document.querySelector('.pin');
    let pin = document.querySelector('.pin:not(.on)'), tmpPin = null;
    if (!pin && pinAny) { tmpPin = pinAny; pinAny.classList.remove('on'); pin = pinAny; }
    const pcs = getComputedStyle(pin), pb = getComputedStyle(pin, '::before');
    const pinW = pcs.width, pinH = pcs.height, pinRadius = pcs.borderRadius, pinBorder = pcs.borderTopWidth, pinBg = pcs.backgroundColor, pinColor = pcs.borderTopColor;
    const pbTop = pb.top, pbLeft = pb.left, pbRight = pb.right, pbBottom = pb.bottom, pbContent = pb.content;
    if (tmpPin) tmpPin.classList.add('on');
    const nh = nhOf('地形 · 草地');
    return {
      strips: { terrain: stripOf('地形 · 草地'), mask: stripOf('形状掩码'), map: stripOf('掩码混合'), trans: stripOf('地形过渡'), tex: stripOf('地表质感'), out: stripOf('地图输出') },
      dots: { terrain: dotOf('地形 · 草地'), mask: dotOf('形状掩码'), map: dotOf('掩码混合'), trans: dotOf('地形过渡'), tex: dotOf('地表质感'), out: dotOf('地图输出') },
      nhBg: nh ? nh.backgroundColor : '', nhImg: nh ? nh.backgroundImage : '', nhW: nh ? nh.width : '',
      classes: { terrain: cls('地形 · 草地'), mask: cls('形状掩码'), map: cls('掩码混合'), trans: cls('地形过渡'), tex: cls('地表质感'), out: cls('地图输出') },
      pinW: pinW, pinH: pinH, pinRadius: pinRadius, pinBorder: pinBorder, pinBg: pinBg, pinColor: pinColor,
      pbTop: pbTop, pbLeft: pbLeft, pbRight: pbRight, pbBottom: pbBottom, pbContent: pbContent,
    };
  })()`);
  const eq = (s, r, g, b) => s === 'rgb(' + r + ', ' + g + ', ' + b + ')';
  check('节点语义色（U2 去 AI 味低饱和）：标题栏统一 #2D3038 无渐变；3px 左侧色条 地形#4F735A / 掩码#6E4A52 / 地图#4C5F75 / 过渡#66523A / 质感#514761 / 输出#663F3D',
    sem.nhBg === 'rgb(45, 48, 56)' && sem.nhImg === 'none' &&
    sem.classes.terrain.includes('cat-terrain') && eq(sem.strips.terrain, 79, 115, 90) &&
    sem.classes.mask.includes('cat-mask') && eq(sem.strips.mask, 110, 74, 82) &&
    sem.classes.map.includes('cat-map') && eq(sem.strips.map, 76, 95, 117) &&
    sem.classes.trans.includes('cat-trans') && eq(sem.strips.trans, 102, 82, 58) &&
    sem.classes.tex.includes('cat-tex') && eq(sem.strips.tex, 81, 71, 97) &&
    sem.classes.out.includes('cat-out') && eq(sem.strips.out, 102, 63, 61),
    `标题栏=${sem.nhBg}/${sem.nhImg}；色条 地形=${sem.strips.terrain} 掩码=${sem.strips.mask} 地图=${sem.strips.map} 过渡=${sem.strips.trans} 质感=${sem.strips.tex} 输出=${sem.strips.out}`);
  check('节点标题栏 6px 色点：地形跟随地形颜色，其余分类使用语义色点（掩码#C08A95 / 地图#7F9AB8 / 过渡#C29B66 / 质感#9C8BBC / 输出#C9827C）',
    eq(sem.dots.terrain, 95, 143, 66) && eq(sem.dots.mask, 192, 138, 149) && eq(sem.dots.map, 127, 154, 184) &&
    eq(sem.dots.trans, 194, 155, 102) && eq(sem.dots.tex, 156, 139, 188) && eq(sem.dots.out, 201, 130, 124),
    `色点 地形=${sem.dots.terrain} 掩码=${sem.dots.mask} 地图=${sem.dots.map} 过渡=${sem.dots.trans} 质感=${sem.dots.tex} 输出=${sem.dots.out}`);
  check('端口尺寸：引脚圆点 8px（1.5px 描边，命中区 14px：::before 外扩 3px）',
    sem.pinW === '8px' && sem.pinH === '8px' && sem.pinRadius === '50%' && parseFloat(sem.pinBorder) >= 1 && parseFloat(sem.pinBorder) <= 1.5 && sem.pinBg === 'rgb(25, 27, 32)' &&
    sem.pbContent !== 'none' && sem.pbTop === '-3px' && sem.pbLeft === '-3px' && sem.pbRight === '-3px' && sem.pbBottom === '-3px',
    `引脚=${sem.pinW}×${sem.pinH} 描边=${sem.pinBorder} 底色=${sem.pinBg} 描边色=${sem.pinColor} ::before inset=${sem.pbTop}/${sem.pbRight}/${sem.pbBottom}/${sem.pbLeft}`);
}

/* ---- 5.12 Preview panel: mode segmented control, zoom / fit, vertical centering, bottom status line ---- */
{
  await cdp.evaluate(`document.querySelector('#modeTabs button[data-mode="0"]').click()`);
  await waitFor(`window.__tc.getState().mode === 0`);
  await sleep(360);
  const pv0 = await cdp.evaluate(`(() => {
    const seg = document.getElementById('modeTabs'), head = document.querySelector('.pv-head'), status = document.querySelector('.pv-statusline'), box = document.getElementById('box'), pv = document.getElementById('preview'), pvTop = document.getElementById('pvTop');
    const r = el => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom }; };
    return { tabs: Array.from(seg.querySelectorAll('button')).map(b => b.textContent), segRadius: getComputedStyle(seg).borderTopLeftRadius, segInHead: !!head.querySelector('#modeTabs'),
      zoomTxt: document.getElementById('pvZoomTxt').textContent, statusText: document.getElementById('status').textContent, statusRect: r(status), boxRect: r(box), pvRect: r(pv), pvTopRect: r(pvTop),
      statusInTop: !!document.getElementById('pvTop').contains(status), zoomBtns: ['btnPvOut', 'btnPvFit', 'btnPvIn'].map(id => !!document.getElementById(id)),
      zoomIcons: ['btnPvOut', 'btnPvFit', 'btnPvIn'].filter(id => { const b = document.getElementById(id); return !!b && !!b.querySelector('svg'); }).length,
      zoomSm: ['btnPvOut', 'btnPvFit', 'btnPvIn'].filter(id => { const b = document.getElementById(id); return !!b && b.classList.contains('btn-icon') && b.classList.contains('sm'); }).length };
  })()`);
  check('预览区视图切换分段控件（变换对比 / 16 掩码 / 仅地图）与图标化缩放 / 适配控件（− / 适配 / + / %）',
    JSON.stringify(pv0.tabs) === JSON.stringify(['变换对比', '16 掩码', '仅地图']) && pv0.segInHead && pv0.zoomBtns.every(Boolean) && pv0.zoomTxt === '100%' && pv0.segRadius === '6px' &&
    pv0.zoomIcons === 3 && pv0.zoomSm === 3,
    `视图=[${pv0.tabs.join(' / ')}] 缩放=${pv0.zoomTxt} 分段圆角=${pv0.segRadius} 缩放图标=${pv0.zoomIcons} 小图标按钮=${pv0.zoomSm}`);
  check('预览状态提示改为视口底部一行（不占大块空白，默认文案保留）',
    pv0.statusInTop && pv0.statusText === '移动鼠标查看地图格点 / 掩码瓦片信息' && Math.abs(pv0.statusRect.h - 24) <= 1 &&
    Math.abs(pv0.statusRect.bottom - pv0.pvTopRect.bottom) <= 1 && Math.abs(pv0.boxRect.bottom - pv0.statusRect.y) <= 1 && pv0.boxRect.h > 150,
    `提示行高=${pv0.statusRect.h}px 位于预览区底部=${Math.abs(pv0.statusRect.bottom - pv0.pvTopRect.bottom) <= 1} 画布高=${pv0.boxRect.h.toFixed(0)}px`);
  const cen = await cdp.evaluate(`(() => { const cv = document.getElementById('gl'), r = cv.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  await sleep(140);
  const pvShot = decodePng(await shot('u2_preview_mode0.png'));
  let minY = 1e9, maxY = -1e9, minX = 1e9, maxX = -1e9, cnt = 0;
  for (let y = Math.ceil(cen.y) + 2; y < cen.y + cen.h - 2; y += 2) {
    for (let x = Math.ceil(cen.x) + 2; x < cen.x + cen.w - 2; x += 2) {
      const p = pixelAt(pvShot, Math.round(x), Math.round(y));
      if (!isBg(p)) { cnt++; if (y < minY) minY = y; if (y > maxY) maxY = y; if (x < minX) minX = x; if (x > maxX) maxX = x; }
    }
  }
  const contentCenter = (minY + maxY) / 2, canvasCenter = cen.y + cen.h / 2;
  const widthRatio = (maxX - minX) / cen.w;
  check('预览内容占视口宽度 75%~80%、垂直居中（地图 + 箭头 + 16 掩码矩阵均衡排布）',
    cnt > 300 && widthRatio >= 0.75 && widthRatio <= 0.82 && Math.abs(contentCenter - canvasCenter) <= cen.h * 0.06 && (maxY - minY) >= cen.h * 0.25,
    `内容横向 ${minX.toFixed(0)}~${maxX.toFixed(0)}（宽 ${(maxX - minX).toFixed(0)}px = 视口 ${cen.w.toFixed(0)}px 的 ${(widthRatio * 100).toFixed(1)}%）；纵向 ${minY.toFixed(0)}~${maxY.toFixed(0)}（高 ${(maxY - minY).toFixed(0)}px / 画布 ${cen.h.toFixed(0)}px），中心偏差=${(contentCenter - canvasCenter).toFixed(1)}px`);
  const pz = [];
  await cdp.evaluate(`document.getElementById('btnPvIn').click()`);
  await sleep(180);
  pz.push(await cdp.evaluate(`({ txt: document.getElementById('pvZoomTxt').textContent, z: window.__tc.getState().pzoom })`));
  const shotIn = decodePng(await shot());
  await cdp.evaluate(`document.getElementById('btnPvFit').click()`);
  await sleep(180);
  pz.push(await cdp.evaluate(`({ txt: document.getElementById('pvZoomTxt').textContent, z: window.__tc.getState().pzoom })`));
  await cdp.evaluate(`document.getElementById('btnPvOut').click()`);
  await sleep(180);
  pz.push(await cdp.evaluate(`({ txt: document.getElementById('pvZoomTxt').textContent, z: window.__tc.getState().pzoom })`));
  await cdp.evaluate(`document.getElementById('btnPvFit').click()`);
  await sleep(180);
  pz.push(await cdp.evaluate(`({ txt: document.getElementById('pvZoomTxt').textContent, z: window.__tc.getState().pzoom })`));
  const chg = regionChanged(pvShot, shotIn, cen);
  check('预览缩放 / 适配：+ 放大（115%）→ 适配（100%）→ − 缩小（87%）→ 适配（100%），画布内容随缩放变化',
    pz[0].txt === '115%' && Math.abs(pz[0].z - 1.15) < 1e-6 && pz[1].txt === '100%' && pz[1].z === 1 && pz[2].txt === '87%' && pz[2].z < 1 && pz[3].txt === '100%' && pz[3].z === 1 && chg.changed > 0,
    `序列=${pz.map(x => x.txt).join(' → ')} 放大后像素变化=${chg.changed}/${chg.total}`);
}

// ============ 6. S2: sample switching (ref / coast / biome / blank; U1 auto arrange and placeholder) ============
const SAMPLE_EXPECT = {
  ref: { nodes: 8, links: 10, slots: 2, legend: ['草地', '泥土'], map: true, atlas: true },
  coast: { nodes: 12, links: 14, slots: 3, legend: ['草地', '沙地', '浅水'], map: true, atlas: true },
  biome: { nodes: 20, links: 19, slots: 6, legend: ['草地', '泥土', '沙地', '岩石', '雪地', '浅水'], map: true, atlas: false },
  blank: { nodes: 4, links: 4, slots: 0, legend: [], map: false, atlas: false },
};
const SAMPLE_TITLE = { ref: '参考图', coast: '海岸线', biome: '生态区', blank: '空白画布' };
const sampleProbeExpr = `(() => {
  const C = window.__tc.getState().compiled;
  const gr = document.getElementById('graph').getBoundingClientRect();
  const nodes = Array.from(document.querySelectorAll('.node'));
  const allIn = nodes.every(e => { const r = e.getBoundingClientRect(); return r.left >= gr.left - 1 && r.top >= gr.top - 1 && r.right <= gr.right + 1 && r.bottom <= gr.bottom + 1; });
  return {
    nodes: window.__tc.G.nodes.length, links: window.__tc.G.links.length,
    domNodes: nodes.length,
    wires: document.querySelectorAll('#wires path.w').length,
    titles: Array.from(document.querySelectorAll('.node .nt')).map(e => e.textContent),
    slots: C.slots.length, hasMap: !!C.map, hasAtlas: !!C.atlas, mapNote: C.mapNote, atlasNote: C.atlasNote,
    legend: Array.from(document.querySelectorAll('#legend span')).map(e => e.textContent),
    zoom: document.getElementById('zoomTxt').textContent,
    allIn: allIn, zoomNum: parseInt(document.getElementById('zoomTxt').textContent, 10),
    grid8: window.__tc.G.nodes.every(n => n.x % 8 === 0 && n.y % 8 === 0),
    sampleVal: document.getElementById('selSample').value,
    inspTitle: document.querySelector('#panelInspector .ins-title') ? document.querySelector('#panelInspector .ins-title').textContent : '',
    inspOkCount: document.querySelectorAll('#panelInspector .kv em.ok').length,
    inspPhCount: document.querySelectorAll('#panelInspector .kv em.ph').length,
    statsRows: document.querySelectorAll('#panelStats .st-terr-row').length,
    statsText: document.getElementById('panelStats').textContent.replace(/\\s+/g, ' '),
    statsPlaceholder: document.querySelectorAll('#panelStats .placeholder').length,
    expDisabled: !document.getElementById('btnExpSheet') || document.getElementById('btnExpSheet').disabled,
    expZipDisabled: !document.getElementById('btnExpZip') || document.getElementById('btnExpZip').disabled,
    expStatus: document.getElementById('expStatus') ? document.getElementById('expStatus').textContent : '',
    expCards: Array.from(document.querySelectorAll('#panelExport .exp-card')).map(c => c.textContent.replace(/\\s+/g, ' ')),
  };
})()`;
async function selectSample(name) {
  await cdp.evaluate(`(() => { const s = document.getElementById('selSample'); s.value = ${JSON.stringify(name)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
}
for (const name of ['ref', 'coast', 'biome', 'blank']) {
  const exp = SAMPLE_EXPECT[name];
  await cdp.send('Page.navigate', { url: baseUrl + '/?fresh=1' });
  await waitFor(`!!(window.__tc && document.documentElement.dataset.ready === '1' && window.__tc.getState().compiled)`);
  if (name !== 'ref') await selectSample(name);
  const okWait = await waitFor(`window.__tc.G.nodes.length === ${exp.nodes} && window.__tc.G.links.length === ${exp.links} && window.__tc.getState().compiled && window.__tc.getState().compiled.slots.length === ${exp.slots}`);
  await sleep(480);
  const appInfo = await cdp.evaluate(sampleProbeExpr);
  await shot('s2_app_' + name + '.png');
  const appOk = okWait && appInfo.nodes === exp.nodes && appInfo.links === exp.links && appInfo.domNodes === exp.nodes && appInfo.wires === exp.links && appInfo.slots === exp.slots && appInfo.hasMap === exp.map && appInfo.hasAtlas === exp.atlas && JSON.stringify(appInfo.legend) === JSON.stringify(exp.legend);
  check(`示例 ${name}：节点 / 连线 / 槽位 / 图例 / 预览符合预期（重构版）`, appOk,
    `nodes=${appInfo.nodes}/${exp.nodes} links=${appInfo.links}/${exp.links} dom=${appInfo.domNodes} wires=${appInfo.wires} slots=${appInfo.slots}/${exp.slots} map=${appInfo.hasMap} atlas=${appInfo.hasAtlas} legend=[${appInfo.legend.join(' ')}]`);
  const colCheck = name === 'ref' ? (appInfo.zoomNum >= 70 && appInfo.zoomNum <= 90) : (appInfo.zoomNum >= 25 && appInfo.zoomNum <= 100);
  check(`示例 ${name}：自动整理三列（8px 栅格）并 fitView 完整可见，示例下拉与检查器概览同步`,
    appInfo.allIn && appInfo.grid8 && colCheck && appInfo.sampleVal === name && appInfo.inspTitle === SAMPLE_TITLE[name],
    `全部在画布内=${appInfo.allIn} 8px=${appInfo.grid8} zoom=${appInfo.zoom} 下拉=${appInfo.sampleVal} 概览=${appInfo.inspTitle}`);
  const okCount = (exp.map ? 1 : 0) + (exp.atlas ? 1 : 0), phCount = 2 - okCount;
  check(`示例 ${name}：检查器概览与图例统计 / 导出面板占位真实（可用 ${okCount} 项、暂无数据 ${phCount} 项，不编造数据）`,
    appInfo.inspOkCount === okCount && appInfo.inspPhCount === phCount &&
    (exp.map ? (appInfo.statsRows === exp.slots && appInfo.statsPlaceholder === 0) : (appInfo.statsRows === 0 && appInfo.statsPlaceholder >= 1 && appInfo.statsText.includes('暂无数据'))) &&
    (exp.atlas
      ? (!appInfo.expDisabled && !appInfo.expZipDisabled && appInfo.expStatus === '就绪：可导出 4×4 图集 PNG 或 16 张单图 ZIP' && appInfo.expCards[0].includes('128 × 64 px'))
      : (appInfo.expDisabled && appInfo.expZipDisabled && appInfo.expStatus.length > 0 && !appInfo.expStatus.startsWith('就绪') && appInfo.expCards[0].includes('128 × 64 px'))),
    `概览 ok/ph=${appInfo.inspOkCount}/${appInfo.inspPhCount}（期望 ${okCount}/${phCount}）统计行=${appInfo.statsRows} 占位=${appInfo.statsPlaceholder} 导出禁用=${appInfo.expDisabled}/${appInfo.expZipDisabled} 状态="${appInfo.expStatus}"`);
  if (name === 'blank') {
    check('示例 blank：无图集数据时统计面板显示“暂无数据”占位、导出按钮禁用并给出缺失原因（不伪造）',
      appInfo.statsText.includes('暂无数据') && appInfo.statsPlaceholder >= 1 && appInfo.expDisabled && appInfo.expZipDisabled &&
      appInfo.expStatus.includes('给图集输出连上') && appInfo.inspOkCount === 0 && appInfo.inspPhCount === 2 && appInfo.legend.length === 0,
      `统计占位=${appInfo.statsPlaceholder} 导出状态="${appInfo.expStatus}" 概览 ok/ph=${appInfo.inspOkCount}/${appInfo.inspPhCount} 图例=[${appInfo.legend.join(' ')}]`);
  }
}

// ============ 7. S2: editing interactions (refactored build) ============
async function appFresh() {
  await cdp.send('Page.navigate', { url: baseUrl + '/?fresh=1' });
  const ok = await waitFor(`!!(window.__tc && document.documentElement.dataset.ready === '1' && window.__tc.getState().compiled)`);
  await sleep(300);
  return ok;
}
async function rectOfSel(sel) {
  return cdp.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; })()`);
}
async function nodeInfoByTitle(title) {
  return cdp.evaluate(`(() => {
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === ${JSON.stringify(title)});
    if (!n) return null;
    const r = n.getBoundingClientRect();
    return { id: +n.dataset.id, x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2, left: parseFloat(n.style.left), top: parseFloat(n.style.top), sel: n.classList.contains('sel') };
  })()`);
}
async function nodeIdByTitle(title) {
  return cdp.evaluate(`(() => { const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === ${JSON.stringify(title)}); return n ? +n.dataset.id : -1; })()`);
}
async function nodeInfoById(id) {
  return cdp.evaluate(`(() => {
    const n = document.querySelector('.node[data-id="${id}"]');
    if (!n) return null;
    const r = n.getBoundingClientRect();
    return { id: ${id}, x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2, left: parseFloat(n.style.left), top: parseFloat(n.style.top), sel: n.classList.contains('sel') };
  })()`);
}
async function pinCenterByTitle(title, dir, pin) {
  return cdp.evaluate(`(() => {
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === ${JSON.stringify(title)});
    if (!n) return null;
    const p = n.querySelector('.pin[data-dir="${dir}"][data-pin="${pin}"]');
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
}
async function pinCenterById(id, dir, pin) {
  return cdp.evaluate(`(() => {
    const n = document.querySelector('.node[data-id="${id}"]');
    if (!n) return null;
    const p = n.querySelector('.pin[data-dir="${dir}"][data-pin="${pin}"]');
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
}
async function titleCenter(title) {
  return cdp.evaluate(`(() => {
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === ${JSON.stringify(title)});
    if (!n) return null;
    const r = n.querySelector('.nh').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
}
async function emptyPoint(x, y, maxR = 60) {
  return cdp.evaluate(`(() => {
    const g = document.getElementById('graph').getBoundingClientRect();
    for (let r = 0; r <= ${maxR}; r += 4) {
      for (let dy = -r; dy <= r; dy += 4) for (let dx = -r; dx <= r; dx += 4) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const px = ${x} + dx, py = ${y} + dy;
        if (px < g.left + 6 || py < g.top + 6 || px > g.right - 6 || py > g.bottom - 6) continue;
        const el = document.elementFromPoint(px, py);
        if (el && el.id === 'graph') return { x: px, y: py };
      }
    }
    return null;
  })()`);
}
async function mouseMove(x, y, modifiers = 0, buttons = 0, button = 'none') {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers, buttons, button });
}
async function mouseDown(x, y, { button = 'left', modifiers = 0, clickCount = 1 } = {}) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: BUTTON_BITS[button] || 1, modifiers, clickCount });
}
async function mouseUp(x, y, { button = 'left', modifiers = 0, clickCount = 1 } = {}) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, modifiers, clickCount });
}
async function clickAt(x, y, { button = 'left', modifiers = 0, clickCount = 1 } = {}) {
  await mouseMove(x, y, modifiers);
  await mouseDown(x, y, { button, modifiers, clickCount });
  await mouseUp(x, y, { button, modifiers, clickCount });
  await sleep(70);
}
async function dragPath(points, { button = 'left', modifiers = 0, steps = 8 } = {}) {
  const bits = BUTTON_BITS[button] || 1;
  const p0 = points[0];
  await mouseMove(p0.x, p0.y, modifiers);
  await mouseDown(p0.x, p0.y, { button, modifiers });
  await sleep(40);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    for (let s = 1; s <= steps; s++) {
      await mouseMove(a.x + (b.x - a.x) * s / steps, a.y + (b.y - a.y) * s / steps, modifiers, bits, button);
      await sleep(10);
    }
  }
  const pn = points[points.length - 1];
  await mouseUp(pn.x, pn.y, { button, modifiers });
  await sleep(100);
}
async function dragWithMid(from, to, midCb, { button = 'left', modifiers = 0, steps = 6 } = {}) {
  const bits = BUTTON_BITS[button] || 1;
  await mouseMove(from.x, from.y, modifiers);
  await mouseDown(from.x, from.y, { button, modifiers });
  await sleep(40);
  const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2;
  await mouseMove(mx, my, modifiers, bits, button);
  await sleep(100);
  const mid = midCb ? await midCb() : null;
  for (let s = 1; s <= steps; s++) {
    await mouseMove(mx + (to.x - mx) * s / steps, my + (to.y - my) * s / steps, modifiers, bits, button);
    await sleep(10);
  }
  await mouseUp(to.x, to.y, { button, modifiers });
  await sleep(110);
  return mid;
}
const KEYS = {
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  Enter: { key: 'Enter', code: 'Enter', vk: 13 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  f: { key: 'f', code: 'KeyF', vk: 70, text: 'f' },
  a: { key: 'a', code: 'KeyA', vk: 65 },
  d: { key: 'd', code: 'KeyD', vk: 68 },
  z: { key: 'z', code: 'KeyZ', vk: 90 },
};
async function keyDown(name, modifiers = 0) {
  const k = KEYS[name];
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers, text: modifiers ? undefined : k.text });
}
async function keyUp(name, modifiers = 0) {
  const k = KEYS[name];
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers });
}
async function pressKey(name, modifiers = 0) {
  await keyDown(name, modifiers);
  await keyUp(name, modifiers);
  await sleep(90);
}
async function menuInfo() {
  return cdp.evaluate(`(() => {
    const m = document.getElementById('menu'), t = document.getElementById('menuTitle');
    return {
      open: m.classList.contains('open'), title: t.textContent, titleShown: getComputedStyle(t).display !== 'none',
      items: Array.from(document.querySelectorAll('#menuList .mi')).map(e => e.querySelector('b').textContent),
      cur: Array.from(document.querySelectorAll('#menuList .mi')).findIndex(e => e.classList.contains('cur')),
      cats: Array.from(document.querySelectorAll('#menuList .mc')).map(e => e.textContent),
      none: !!document.querySelector('#menuList .none'),
      active: document.activeElement ? document.activeElement.id : '',
    };
  })()`);
}
async function menuSearch(text) {
  await cdp.evaluate(`(() => { const s = document.getElementById('menuSearch'); s.value = ${JSON.stringify(text)}; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(70);
}
async function menuItemCenter(title) {
  return cdp.evaluate(`(() => {
    const it = Array.from(document.querySelectorAll('#menuList .mi')).find(e => e.querySelector('b').textContent === ${JSON.stringify(title)});
    if (!it) return null;
    const r = it.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
}
async function addNodeViaMenu(query, title) {
  const b = await rectOfSel('#btnAdd');
  await clickAt(b.cx, b.cy);
  await sleep(90);
  await menuSearch(query);
  const pos = await menuItemCenter(title);
  if (!pos) return -1;
  await clickAt(pos.x, pos.y);
  await sleep(160);
  return cdp.evaluate(`window.__tc.G.nodes[window.__tc.G.nodes.length - 1].id`);
}
async function buttonCenterInNode(nodeId, text) {
  return cdp.evaluate(`(() => {
    const n = document.querySelector('.node[data-id="${nodeId}"]');
    if (!n) return null;
    const b = Array.from(n.querySelectorAll('button')).find(e => e.textContent.trim() === ${JSON.stringify(text)});
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
}
async function buttonCenterBySelector(nodeId, sel) {
  return cdp.evaluate(`(() => {
    const n = document.querySelector('.node[data-id="${nodeId}"]');
    if (!n) return null;
    const b = n.querySelector(${JSON.stringify(sel)});
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
}
async function selectedIds() {
  return cdp.evaluate(`Array.from(document.querySelectorAll('.node.sel')).map(e => +e.dataset.id)`);
}

/* ---- 7.1 Add-node menu (right-click / search / keyboard / double-click / top bar button) ---- */
{
  await appFresh();
  const gRect = await rectOfSel('#graph');
  const ep = await emptyPoint(gRect.x + gRect.w * 0.5, gRect.y + gRect.h - 90);
  await clickAt(ep.x, ep.y, { button: 'right' });
  await sleep(120);
  const m1 = await menuInfo();
  check('右键空白处打开添加节点菜单（12 个节点 / 5 个分类，搜索框自动聚焦）',
    m1.open && !m1.titleShown && m1.items.length === 12 && m1.cats.length === 5 && m1.cur === 0 && m1.active === 'menuSearch',
    `open=${m1.open} items=${m1.items.length} cats=[${m1.cats.join(' ')}] active=${m1.active}`);

  await menuSearch('掩码');
  const m2 = await menuInfo();
  check('搜索“掩码”筛选出 7 个相关节点（标题/描述/关键词匹配）',
    m2.items.length === 7 && ['形状掩码', '噪声掩码', '手绘掩码', '掩码运算', '图层', '掩码混合', '16 掩码图集输出'].every((t) => m2.items.includes(t)) && JSON.stringify(m2.cats) === JSON.stringify(['掩码', '地图', '输出']),
    `items=[${m2.items.join(' ')}] cats=[${m2.cats.join(' ')}]`);

  await menuSearch('图层');
  const m3 = await menuInfo();
  check('搜索“图层”仅匹配图层节点', m3.items.length === 1 && m3.items[0] === '图层', `items=[${m3.items.join(' ')}]`);

  await menuSearch('不存在xyz');
  const m4 = await menuInfo();
  check('搜索无匹配时显示“没有匹配的节点”', m4.items.length === 0 && m4.none, `items=${m4.items.length} none=${m4.none}`);

  await menuSearch('掩码');
  await pressKey('ArrowDown');
  await pressKey('ArrowDown');
  const mCur1 = await menuInfo();
  await pressKey('ArrowUp');
  const mCur2 = await menuInfo();
  await pressKey('Enter');
  await sleep(160);
  const mAfter = await menuInfo();
  const added = await cdp.evaluate(`(() => {
    const G = window.__tc.G, n = G.nodes[G.nodes.length - 1];
    const el = document.querySelector('.node[data-id="' + n.id + '"]');
    return { nodes: G.nodes.length, newId: n.id, type: n.type, title: el ? el.querySelector('.nt').textContent : '', sel: document.querySelectorAll('.node.sel').length, selId: document.querySelector('.node.sel') ? +document.querySelector('.node.sel').dataset.id : -1, seed: el && el.querySelector('input[type=number]') ? el.querySelector('input[type=number]').value : '', hasThumb: !!(el && el.querySelector('canvas.iso')), undoDisabled: document.getElementById('btnUndo').disabled };
  })()`);
  check('菜单键盘导航：↓↓ 定位第 3 项、↑ 回第 2 项（噪声掩码）', mCur1.cur === 2 && mCur2.cur === 1, `↓×2 当前=${mCur1.cur}，↑ 当前=${mCur2.cur}`);
  check('回车添加所选节点（噪声掩码）并关闭菜单', mAfter.open === false && added.nodes === 9 && added.type === 'noise' && added.title === '噪声掩码' && added.seed === '3' && added.hasThumb,
    `open=${mAfter.open} nodes=${added.nodes} type=${added.type} title=${added.title} seed=${added.seed} thumb=${added.hasThumb}`);
  check('新节点自动选中且撤销按钮可用', added.sel === 1 && added.selId === added.newId && added.undoDisabled === false,
    `sel=${added.sel} id=${added.selId}/${added.newId} undoDisabled=${added.undoDisabled}`);

  const ep2 = await emptyPoint(gRect.x + gRect.w * 0.5, gRect.y + gRect.h - 120);
  await clickAt(ep2.x, ep2.y);
  await clickAt(ep2.x, ep2.y, { clickCount: 2 });
  await sleep(140);
  const mDbl = await menuInfo();
  await pressKey('Escape');
  await sleep(100);
  const mEsc = await menuInfo();
  const selAfterEsc = await selectedIds();
  check('双击空白处打开菜单，Esc 关闭并清空选择', mDbl.open && mDbl.active === 'menuSearch' && !mEsc.open && selAfterEsc.length === 0,
    `dblclick open=${mDbl.open} active=${mDbl.active}，Esc open=${mEsc.open} sel=${selAfterEsc.length}`);

  const texId = await addNodeViaMenu('地表质感', '地表质感');
  const texInfo = await cdp.evaluate(`(() => { const n = window.__tc.G.nodes[window.__tc.G.nodes.length - 1]; return { nodes: window.__tc.G.nodes.length, type: n.type, title: document.querySelector('.node[data-id="' + n.id + '"] .nt').textContent, sel: document.querySelectorAll('.node.sel').length, selId: document.querySelector('.node.sel') ? +document.querySelector('.node.sel').dataset.id : -1, open: document.getElementById('menu').classList.contains('open') }; })()`);
  check('顶栏“添加节点”按钮打开菜单并点击添加（地表质感）',
    texId > 0 && texInfo.nodes === 10 && texInfo.type === 'tex' && texInfo.title === '地表质感' && texInfo.sel === 1 && texInfo.selId === texId && !texInfo.open,
    `id=${texId} nodes=${texInfo.nodes} type=${texInfo.type} sel=${texInfo.selId} menuOpen=${texInfo.open}`);
}

/* ---- 7.2 Wiring: rewire / auto-connect / cycle guard / drag-to-empty filter / click and Alt delete / detach from input ---- */
{
  await appFresh();
  // (1) Rewire: grass.out -> mask blend.fg (occupied) replaces the existing link
  const pGrass = await pinCenterByTitle('地形 · 草地', 'out', 'out');
  const pBlendFg = await pinCenterByTitle('掩码混合', 'in', 'fg');
  await dragPath([pGrass, pBlendFg]);
  const r1 = await cdp.evaluate(`(() => { const G = window.__tc.G; const blend = G.nodes.find(n => n.type === 'blend'); const grass = G.nodes.find(n => n.type === 'terrain' && n.data.kind === 0); const l = G.links.find(l => l.b === blend.id && l.bp === 'fg'); return { links: G.links.length, fgFrom: l ? l.a : -1, grass: grass.id, pinsOn: document.querySelectorAll('.pin.on').length, tmp: document.querySelectorAll('#wires path.tmp').length }; })()`);
  check('拖线到已占用的输入引脚：改接成功（掩码混合.前景 ← 草地）', r1.links === 10 && r1.fgFrom === r1.grass && r1.pinsOn === 16 && r1.tmp === 0,
    `links=${r1.links} fgFrom=${r1.fgFrom}/${r1.grass} pinsOn=${r1.pinsOn}（16 个已连接引脚）tmp=${r1.tmp}`);

  // (2) Auto-connect: drag grass.out onto the "Layer" node header -> connects to the free compatible input layer.terrain
  const layerId = await addNodeViaMenu('图层', '图层');
  const layerInfo = await nodeInfoById(layerId);
  await dragPath([pGrass, { x: layerInfo.cx, y: layerInfo.y + 14 }]);
  const r2 = await cdp.evaluate(`(() => { const G = window.__tc.G; const l = G.links.find(l => l.b === ${layerId} && l.bp === 't'); return { nodes: G.nodes.length, links: G.links.length, a: l ? l.a : -1, ap: l ? l.ap : '' }; })()`);
  check('拖线到节点主体：自动连接到空闲的兼容输入（图层.地形）', layerId > 0 && r2.nodes === 9 && r2.links === 11 && r2.a === 1 && r2.ap === 'out',
    `layer=${layerId} nodes=${r2.nodes} links=${r2.links} from=${r2.a}.${r2.ap}`);

  // (3) Cycle guard: coast sample layer2.out -> layer1.base must be rejected (marked no while dragging)
  await appFresh();
  await selectSample('coast');
  await waitFor(`window.__tc.G.nodes.length === 12 && window.__tc.getState().compiled && window.__tc.getState().compiled.slots.length === 3`);
  await sleep(350);
  const layers = await cdp.evaluate(`window.__tc.G.nodes.filter(n => n.type === 'layer').map(n => n.id)`);
  const fillId = await cdp.evaluate(`window.__tc.G.nodes.find(n => n.type === 'fill').id`);
  const pL2Out = await pinCenterById(layers[1], 'out', 'out');
  const pL1Base = await pinCenterById(layers[0], 'in', 'base');
  const mid = await dragWithMid(pL2Out, pL1Base, async () => cdp.evaluate(`(() => {
    const l1 = document.querySelector('.node[data-id="${layers[0]}"]');
    const base = l1.querySelector('.pin[data-dir="in"][data-pin="base"]');
    return { baseNo: base.classList.contains('no'), baseOk: base.classList.contains('ok'), okPins: document.querySelectorAll('.pin.ok').length, noPins: document.querySelectorAll('.pin.no').length, tmp: document.querySelectorAll('#wires path.w.tmp').length };
  })()`));
  const afterCycle = await cdp.evaluate(`(() => { const G = window.__tc.G; const l = G.links.find(l => l.b === ${layers[0]} && l.bp === 'base'); return { links: G.links.length, baseFrom: l ? l.a : -1 }; })()`);
  check('拖线过程中：显示临时线，兼容引脚标记 ok、不兼容/成环目标标记 no',
    mid.tmp === 1 && mid.baseNo && !mid.baseOk && mid.okPins >= 1 && mid.noPins >= 1,
    `tmp=${mid.tmp} 图层1.底图 no=${mid.baseNo} okPins=${mid.okPins} noPins=${mid.noPins}`);
  check('成环连线被拒绝（图层2 → 图层1.底图 无效，原连线保持不变）', afterCycle.links === 14 && afterCycle.baseFrom === fillId,
    `links=${afterCycle.links}/14 baseFrom=${afterCycle.baseFrom}/${fillId}`);

  // (4) Drop on empty canvas: type-filtered menu -> add and auto-connect
  await appFresh();
  const blendId = await cdp.evaluate(`window.__tc.G.nodes.find(n => n.type === 'blend').id`);
  const pBlendOut = await pinCenterByTitle('掩码混合', 'out', 'out');
  const gRect = await rectOfSel('#graph');
  const ep = await emptyPoint(gRect.x + gRect.w * 0.5, gRect.y + gRect.h - 100);
  const mid4 = await dragWithMid(pBlendOut, ep, async () => cdp.evaluate(`({ tmp: document.querySelectorAll('#wires path.w.tmp').length })`));
  await sleep(140);
  const m4 = await menuInfo();
  check('拖线到空白处：过程中显示临时线，松手打开按类型筛选的节点菜单',
    mid4.tmp === 1 && m4.open && m4.titleShown && m4.title === '只显示可连接「地图」的节点' && JSON.stringify(m4.items) === JSON.stringify(['图层', '地图输出']),
    `tmp=${mid4.tmp} open=${m4.open} title="${m4.title}" items=[${m4.items.join(' ')}]`);
  const itemPos = await menuItemCenter('图层');
  await clickAt(itemPos.x, itemPos.y);
  await sleep(180);
  const r4 = await cdp.evaluate(`(() => {
    const G = window.__tc.G, n = G.nodes[G.nodes.length - 1];
    const l = G.links.find(l => l.b === n.id && l.bp === 'base');
    return { nodes: G.nodes.length, newId: n.id, links: G.links.length, type: n.type, a: l ? l.a : -1, sel: document.querySelectorAll('.node.sel').length, selId: document.querySelector('.node.sel') ? +document.querySelector('.node.sel').dataset.id : -1, tmp: document.querySelectorAll('#wires path.tmp').length, open: document.getElementById('menu').classList.contains('open') };
  })()`);
  check('从筛选菜单添加节点并自动连线（图层.底图 ← 掩码混合），新节点被选中',
    r4.nodes === 9 && r4.links === 11 && r4.type === 'layer' && r4.a === blendId && r4.sel === 1 && r4.selId === r4.newId && r4.tmp === 0 && !r4.open,
    `nodes=${r4.nodes} links=${r4.links} type=${r4.type} from=${r4.a}/${blendId} sel=${r4.selId}/${r4.newId} tmp=${r4.tmp}`);

  // (5) Click a wire to select -> Del deletes; Alt+click deletes directly
  await appFresh();
  const probeA = await cdp.evaluate(wireProbeExpr);
  await clickAt(probeA.free.x, probeA.free.y);
  await sleep(120);
  const selA = await cdp.evaluate(`(() => ({ n: document.querySelectorAll('#wires path.w.sel').length, id: document.querySelector('#wires path.w.sel') ? document.querySelector('#wires path.w.sel').dataset.link : '' }))()`);
  await pressKey('Delete');
  await sleep(150);
  const delA = await cdp.evaluate(`(() => ({ links: window.__tc.G.links.length, sel: document.querySelectorAll('#wires path.w.sel').length, hits: document.querySelectorAll('#wireHits path.hit').length, wires: document.querySelectorAll('#wires path.w').length }))()`);
  check('点击连线选中，Del 删除选中连线', selA.n === 1 && selA.id === probeA.free.link && delA.links === 9 && delA.sel === 0 && delA.hits === 9 && delA.wires === 9,
    `选中=${selA.n} link=${selA.id}/${probeA.free.link}，删除后 links=${delA.links} hits=${delA.hits} wires=${delA.wires}`);
  const probeB = await cdp.evaluate(wireProbeExpr);
  await clickAt(probeB.free.x, probeB.free.y, { modifiers: MOD.alt });
  await sleep(150);
  const delB = await cdp.evaluate(`(() => ({ links: window.__tc.G.links.length, sel: document.querySelectorAll('#wires path.w.sel').length, hits: document.querySelectorAll('#wireHits path.hit').length }))()`);
  check('Alt+点击连线直接删除（不进入选中态）', delB.links === 8 && delB.sel === 0 && delB.hits === 8, `links=${delB.links} sel=${delB.sel} hits=${delB.hits}`);

  // (6) Drag from an input: releasing on empty canvas disconnects without opening the menu; the node shows a warning
  await appFresh();
  const pBlendBg = await pinCenterByTitle('掩码混合', 'in', 'bg');
  const ep6 = await emptyPoint(gRect.x + gRect.w * 0.5, gRect.y + gRect.h - 100);
  const mid6 = await dragWithMid(pBlendBg, ep6, async () => cdp.evaluate(`(() => ({ tmp: document.querySelectorAll('#wires path.w.tmp').length, links: window.__tc.G.links.length }))()`));
  await sleep(180);
  const r6 = await cdp.evaluate(`(() => {
    const G = window.__tc.G, blend = G.nodes.find(n => n.type === 'blend');
    const C = window.__tc.getState().compiled;
    const el = document.querySelector('.node[data-id="' + blend.id + '"]');
    const warn = el.querySelector('.warn');
    const bgPin = el.querySelector('.pin[data-dir="in"][data-pin="bg"]');
    return { links: G.links.length, tmp: document.querySelectorAll('#wires path.tmp').length, menuOpen: document.getElementById('menu').classList.contains('open'), bgOn: bgPin.classList.contains('on'), warnHidden: warn.hidden, warnTitle: warn.title, warns: (C.warns[blend.id] || []).join('；'), compiled: !!C };
  })()`);
  check('从输入端拖出：拖动中显示临时线且连线已脱离，松手在空白处断开且不弹菜单',
    mid6.tmp === 1 && mid6.links === 9 && r6.links === 9 && r6.tmp === 0 && !r6.menuOpen && !r6.bgOn,
    `mid tmp=${mid6.tmp} links=${mid6.links}，after links=${r6.links} tmp=${r6.tmp} menu=${r6.menuOpen} bgOn=${r6.bgOn}`);
  check('断开后节点显示告警 ⚠ 并提示缺失输入（未连接「背景」）',
    r6.warnHidden === false && r6.warnTitle.includes('未连接「背景」') && r6.warns.includes('未连接「背景」'),
    `hidden=${r6.warnHidden} title="${r6.warnTitle}" compiledWarns="${r6.warns}"`);
}

/* ---- 7.3 Node drag / marquee / multi-select / duplicate and delete / shortcuts / view / splitters ---- */
{
  await appFresh();
  // (1) Node drag snaps to 8 px
  const shBefore = await nodeInfoByTitle('形状掩码');
  const k = shBefore.w / 214;
  const hitsBefore = await cdp.evaluate(`Array.from(document.querySelectorAll('#wireHits path.hit')).map(p => p.getAttribute('d'))`);
  const shTitle = await titleCenter('形状掩码');
  await dragPath([shTitle, { x: shTitle.x + 37, y: shTitle.y + 23 }]);
  const shAfter = await nodeInfoByTitle('形状掩码');
  const expX = Math.round((shBefore.left + 37 / k) / 8) * 8, expY = Math.round((shBefore.top + 23 / k) / 8) * 8;
  const hitsAfter = await cdp.evaluate(`Array.from(document.querySelectorAll('#wireHits path.hit')).map(p => p.getAttribute('d'))`);
  const hitChanged = hitsBefore.filter((d, i) => d !== hitsAfter[i]).length;
  const undoState = await cdp.evaluate(`({ undo: document.getElementById('btnUndo').disabled, redo: document.getElementById('btnRedo').disabled })`);
  check('拖动节点：8px 吸附到网格，样式与数据同步', shAfter.left === expX && shAfter.top === expY && shAfter.left % 8 === 0 && shAfter.top % 8 === 0 && (shAfter.left !== shBefore.left || shAfter.top !== shBefore.top),
    `(${shBefore.left},${shBefore.top}) → (${shAfter.left},${shAfter.top})，期望 (${expX},${expY})，k=${k.toFixed(3)}`);
  check('拖动节点时连线实时更新，编辑后撤销按钮可用', hitChanged >= 1 && undoState.undo === false && undoState.redo === true,
    `连线路径变化=${hitChanged} 条，undoDisabled=${undoState.undo} redoDisabled=${undoState.redo}`);

  // (2) Marquee multi-select + multi-drag + Shift add/remove + click empty to clear + Shift marquee add
  await appFresh();
  const grass = await nodeInfoByTitle('地形 · 草地');
  const dirt = await nodeInfoByTitle('地形 · 泥土');
  const mStart = await emptyPoint(grass.x - 12, grass.y - 12, 40);
  await dragPath([mStart, { x: dirt.x + dirt.w + 10, y: dirt.y + dirt.h + 10 }]);
  const sel1 = await selectedIds();
  const marqHidden = await cdp.evaluate(`getComputedStyle(document.getElementById('marq')).display`);
  check('框选：拖出选框选中「地形·草地」与「地形·泥土」两个节点', JSON.stringify(sel1.slice().sort()) === JSON.stringify([grass.id, dirt.id].sort()) && marqHidden === 'none',
    `选中=[${sel1.join(',')}]，期望=[${grass.id},${dirt.id}]，选框=${marqHidden}`);

  const gTitle = await titleCenter('地形 · 草地');
  await dragPath([gTitle, { x: gTitle.x + 24, y: gTitle.y + 16 }]);
  const g2 = await nodeInfoById(grass.id), d2 = await nodeInfoById(dirt.id);
  check('多选拖动：两个选中节点同步移动并各自 8px 吸附',
    (g2.left !== grass.left || g2.top !== grass.top) && (d2.left !== dirt.left || d2.top !== dirt.top) && g2.left % 8 === 0 && g2.top % 8 === 0 && d2.left % 8 === 0 && d2.top % 8 === 0 && g2.left - grass.left === d2.left - dirt.left && Math.abs((g2.top - grass.top) - (d2.top - dirt.top)) <= 8,
    `草地 (${grass.left},${grass.top})→(${g2.left},${g2.top})；泥土 (${dirt.left},${dirt.top})→(${d2.left},${d2.top})（各节点独立吸附到 8px 网格）`);

  const shTitleC = await titleCenter('形状掩码');
  await clickAt(shTitleC.x, shTitleC.y, { modifiers: MOD.shift });
  const sel2 = await selectedIds();
  await clickAt(shTitleC.x, shTitleC.y, { modifiers: MOD.shift });
  const sel3 = await selectedIds();
  check('Shift+点击节点：加选 / 再点减选', sel2.length === 3 && sel2.includes(3) && sel3.length === 2 && !sel3.includes(3),
    `加选后=${sel2.length} 项，减选后=${sel3.length} 项`);

  const gRect3 = await rectOfSel('#graph');
  const epClear = await emptyPoint(gRect3.x + gRect3.w * 0.5, gRect3.y + gRect3.h - 90);
  await clickAt(epClear.x, epClear.y);
  const sel4 = await selectedIds();
  check('点击空白处清空选择', sel4.length === 0, `剩余选中=${sel4.length}`);

  const shRect = await nodeInfoById(3);
  const shStart = await emptyPoint(shRect.x - 8, shRect.y + shRect.h * 0.5, 24);
  await dragPath([shStart, { x: shRect.x + shRect.w + 8, y: shRect.y + shRect.h + 8 }]);
  const sel5 = await selectedIds();
  const trRect = await nodeInfoByTitle('地形过渡');
  const trStart = await emptyPoint(trRect.x - 8, trRect.y - 8, 32);
  await dragPath([trStart, { x: trRect.x + trRect.w + 8, y: trRect.y + trRect.h + 8 }], { modifiers: MOD.shift });
  const sel6 = await selectedIds();
  check('Shift+框选：在已有选择基础上叠加选中「地形过渡」',
    JSON.stringify(sel5) === JSON.stringify([3]) && sel6.length === 2 && sel6.includes(3) && sel6.includes(trRect.id),
    `首次=[${sel5.join(',')}]，叠加后=[${sel6.join(',')}]`);

  // (3) Ctrl+D duplicate / Del delete / Ctrl+A select all / Esc / undo-redo baseline
  await appFresh();
  const initBtns = await cdp.evaluate(`({ undo: document.getElementById('btnUndo').disabled, redo: document.getElementById('btnRedo').disabled })`);
  const origGrass = await nodeInfoByTitle('地形 · 草地');
  const gT = await titleCenter('地形 · 草地');
  await clickAt(gT.x, gT.y);
  await pressKey('d', MOD.ctrl);
  await sleep(150);
  const dup = await cdp.evaluate(`(() => {
    const G = window.__tc.G, n = G.nodes[G.nodes.length - 1], el = document.querySelector('.node[data-id="' + n.id + '"]');
    return { nodes: G.nodes.length, newId: n.id, links: G.links.length, type: n.type, kind: n.data.kind, color: n.data.color, x: n.x, y: n.y, left: el.style.left, top: el.style.top, title: el.querySelector('.nt').textContent, sel: document.querySelectorAll('.node.sel').length, selId: +document.querySelector('.node.sel').dataset.id, undo: document.getElementById('btnUndo').disabled };
  })()`);
  check('Ctrl+D 复制选中节点（偏移 40px、数据深拷贝并选中副本）',
    dup.nodes === 9 && dup.links === 10 && dup.type === 'terrain' && dup.kind === 0 && dup.color === '#5f8f42' && dup.x === origGrass.left + 40 && dup.y === origGrass.top + 40 && dup.left === (origGrass.left + 40) + 'px' && dup.top === (origGrass.top + 40) + 'px' && dup.title === '地形 · 草地' && dup.sel === 1 && dup.selId === dup.newId,
    `nodes=${dup.nodes} links=${dup.links} 副本=(${dup.x},${dup.y}) style=${dup.left},${dup.top} kind=${dup.kind} sel=${dup.selId}/${dup.newId}`);
  check('初始撤销/重做按钮禁用，编辑后撤销可用', initBtns.undo === true && initBtns.redo === true && dup.undo === false,
    `初始 undo/redo 禁用=${initBtns.undo}/${initBtns.redo}，复制后 undo 禁用=${dup.undo}`);

  await pressKey('Delete');
  await sleep(150);
  const afterDel = await cdp.evaluate(`({ nodes: window.__tc.G.nodes.length, sel: document.querySelectorAll('.node.sel').length, dom: document.querySelectorAll('.node').length })`);
  check('Del 删除选中节点（DOM 与数据同步）', afterDel.nodes === 8 && afterDel.dom === 8 && afterDel.sel === 0, `nodes=${afterDel.nodes} dom=${afterDel.dom} sel=${afterDel.sel}`);

  await pressKey('a', MOD.ctrl);
  const selAll = await selectedIds();
  await pressKey('Escape');
  const selEsc = await selectedIds();
  check('Ctrl+A 全选 8 个节点，Esc 取消选择', selAll.length === 8 && selEsc.length === 0, `全选=${selAll.length} Esc 后=${selEsc.length}`);

  await pressKey('z', MOD.ctrl);
  await sleep(160);
  const afterUndo = await cdp.evaluate(`({ nodes: window.__tc.G.nodes.length, dom: document.querySelectorAll('.node').length, redo: document.getElementById('btnRedo').disabled })`);
  await pressKey('z', MOD.ctrl | MOD.shift);
  await sleep(160);
  const afterRedo = await cdp.evaluate(`({ nodes: window.__tc.G.nodes.length, dom: document.querySelectorAll('.node').length })`);
  check('Ctrl+Z / Ctrl+Shift+Z：撤销与重做恢复删除/复制', afterUndo.nodes === 9 && afterUndo.dom === 9 && afterUndo.redo === false && afterRedo.nodes === 8 && afterRedo.dom === 8,
    `撤销后=${afterUndo.nodes}，重做后=${afterRedo.nodes}`);

  // (4) View: wheel zoom / F fit / middle-button pan / Space+drag / right-button drag / splitters / fit view button
  await appFresh();
  const g0 = await nodeInfoByTitle('地形 · 草地');
  const zoom0 = await cdp.evaluate(`document.getElementById('zoomTxt').textContent`);
  const gRect4 = await rectOfSel('#graph');
  const ep4 = await emptyPoint(gRect4.x + gRect4.w * 0.5, gRect4.y + gRect4.h - 100);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: ep4.x, y: ep4.y, deltaX: 0, deltaY: -240, modifiers: 0 });
  await sleep(180);
  const zoomWheel = await cdp.evaluate(`document.getElementById('zoomTxt').textContent`);
  const gWheel = await nodeInfoByTitle('地形 · 草地');
  check('滚轮缩放：以指针为中心放大并更新缩放百分比', zoomWheel !== zoom0 && parseInt(zoomWheel) > parseInt(zoom0) && gWheel.w > g0.w * 1.2,
    `zoom ${zoom0}→${zoomWheel}，节点宽 ${g0.w.toFixed(1)}→${gWheel.w.toFixed(1)}`);
  await pressKey('f');
  await sleep(140);
  const zoomF = await cdp.evaluate(`document.getElementById('zoomTxt').textContent`);
  const gF = await nodeInfoByTitle('地形 · 草地');
  check('F 键适应视图：缩放与节点位置恢复', zoomF === zoom0 && Math.abs(gF.x - g0.x) <= 0.6 && Math.abs(gF.y - g0.y) <= 0.6,
    `zoom=${zoomF}（原 ${zoom0}），节点 (${gF.x.toFixed(1)},${gF.y.toFixed(1)}) / (${g0.x.toFixed(1)},${g0.y.toFixed(1)})`);

  await dragPath([ep4, { x: ep4.x + 50, y: ep4.y + 35 }], { button: 'middle' });
  const gMid = await nodeInfoByTitle('地形 · 草地');
  const curMid = await cdp.evaluate(`document.getElementById('graph').style.cursor`);
  check('中键拖动平移画布（缩放不变，光标复位）', Math.abs(gMid.x - g0.x - 50) <= 1.5 && Math.abs(gMid.y - g0.y - 35) <= 1.5 && curMid === '',
    `位移 (${(gMid.x - g0.x).toFixed(1)}, ${(gMid.y - g0.y).toFixed(1)})，期望 (50, 35)，cursor="${curMid}"`);
  await pressKey('f');
  await sleep(120);

  await keyDown('Space');
  await sleep(80);
  const curSpace = await cdp.evaluate(`document.getElementById('graph').style.cursor`);
  await dragPath([ep4, { x: ep4.x - 30, y: ep4.y + 20 }]);
  const gSpace = await nodeInfoByTitle('地形 · 草地');
  await keyUp('Space');
  await sleep(80);
  const curAfterSpace = await cdp.evaluate(`document.getElementById('graph').style.cursor`);
  check('空格+左键拖动平移画布（按下空格显示抓取光标，松开复位）', curSpace === 'grab' && Math.abs(gSpace.x - g0.x + 30) <= 1.5 && Math.abs(gSpace.y - g0.y - 20) <= 1.5 && curAfterSpace === '',
    `cursor=${curSpace}→${curAfterSpace}，位移 (${(gSpace.x - g0.x).toFixed(1)}, ${(gSpace.y - g0.y).toFixed(1)})，期望 (-30, 20)`);
  await pressKey('f');
  await sleep(120);

  await dragPath([ep4, { x: ep4.x + 40, y: ep4.y - 25 }], { button: 'right' });
  await sleep(100);
  const gRight = await nodeInfoByTitle('地形 · 草地');
  const menuAfterRightDrag = await cdp.evaluate(`document.getElementById('menu').classList.contains('open')`);
  check('右键拖动平移画布（移动后不弹出菜单）', Math.abs(gRight.x - g0.x - 40) <= 1.5 && Math.abs(gRight.y - g0.y + 25) <= 1.5 && menuAfterRightDrag === false,
    `位移 (${(gRight.x - g0.x).toFixed(1)}, ${(gRight.y - g0.y).toFixed(1)})，期望 (40, -25)，菜单=${menuAfterRightDrag}`);
  await pressKey('f');
  await sleep(120);

  const sp = await rectOfSel('#splitter');
  const pvBefore = await rectOfSel('#preview');
  const grBefore = await rectOfSel('#graph');
  await dragPath([{ x: sp.cx, y: sp.cy }, { x: sp.cx - 80, y: sp.cy }]);
  const pvAfter = await rectOfSel('#preview');
  const grAfter = await rectOfSel('#graph');
  check('拖动分隔条调整预览宽度（预览变宽、画布变窄）', Math.abs((pvAfter.w - pvBefore.w) - 80) <= 4 && Math.abs((grBefore.w - grAfter.w) - 80) <= 4,
    `preview ${pvBefore.w.toFixed(0)}→${pvAfter.w.toFixed(0)}，graph ${grBefore.w.toFixed(0)}→${grAfter.w.toFixed(0)}`);
  const fitBtn = await rectOfSel('#btnFit');
  await clickAt(fitBtn.cx, fitBtn.cy);
  await sleep(200);
  const fitCheck = await cdp.evaluate(`(() => {
    const g = document.getElementById('graph').getBoundingClientRect();
    const ct = document.getElementById('cvTools').getBoundingClientRect();
    const rects = Array.from(document.querySelectorAll('.node')).map(n => n.getBoundingClientRect());
    const hit = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
    return { zoom: document.getElementById('zoomTxt').textContent, inside: rects.every(r => r.left >= g.left - 1 && r.top >= g.top - 1 && r.right <= g.right + 1 && r.bottom <= g.bottom + 1), nodes: rects.length,
      minL: Math.min.apply(null, rects.map(r => r.left - g.left)), maxR: Math.min.apply(null, rects.map(r => g.right - r.right)),
      minT: Math.min.apply(null, rects.map(r => r.top - g.top)), maxB: Math.min.apply(null, rects.map(r => g.bottom - r.bottom)),
      overlapTools: rects.filter(r => hit(r, ct)).length };
  })()`);
  check('适应视图按钮：节点完整落在安全边距内（左右 ≥40px / 底部 ≥64px），不被左下悬浮工具条遮挡',
    fitCheck.inside && fitCheck.nodes === 8 && fitCheck.minL >= 39.5 && fitCheck.maxR >= 39.5 && fitCheck.minT >= 39.5 && fitCheck.maxB >= 63.5 && fitCheck.overlapTools === 0,
    `zoom=${fitCheck.zoom}（原 ${zoom0}），8 节点全部在画布内=${fitCheck.inside}；边距 左=${fitCheck.minL.toFixed(1)} 右=${fitCheck.maxR.toFixed(1)} 上=${fitCheck.minT.toFixed(1)} 下=${fitCheck.maxB.toFixed(1)}；与悬浮工具条重叠=${fitCheck.overlapTools}`);
}

/* ---- 7.4 Paint mask / noise seed / control linkage / output options / export buttons ---- */
{
  await appFresh();
  // (1) Paint mask: add -> click / drag to paint -> evaluation cache sync -> clear/fill all/invert
  const paintId = await addNodeViaMenu('手绘', '手绘掩码');
  const cvRect = await cdp.evaluate(`(() => { const n = document.querySelector('.node[data-id="${paintId}"]'); const c = n.querySelector('canvas.paint'); const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const cellPt = (cx, cy) => ({ x: cvRect.x + (cx / 110) * cvRect.w, y: cvRect.y + (cy / 55) * cvRect.h });
  const cellXY = (x, y) => [55 + (x - y) * 11, 5.5 + (x + y) * 5.5];
  await clickAt(cellPt(...cellXY(2, 2)).x, cellPt(...cellXY(2, 2)).y);
  await sleep(140);
  const paint1 = await cdp.evaluate(`(() => { const G = window.__tc.G, n = G.nodes.find(n => n.id === ${paintId}); const C = window.__tc.getState().compiled; const c = C.cache[${paintId}]; return { sum: n.data.cells.reduce((a, b) => a + b, 0), c12: n.data.cells[12], cacheSum: c ? Array.from(c).reduce((a, b) => a + b, 0) : -1 }; })()`);
  check('手绘掩码：点击画布中心绘制格点 (2,2) 并刷新求值缓存', paintId > 0 && paint1.c12 === 1 && paint1.sum === 1 && paint1.cacheSum === 1,
    `cells[12]=${paint1.c12} sum=${paint1.sum} cacheSum=${paint1.cacheSum}`);

  await dragPath([cellPt(...cellXY(0, 2)), cellPt(...cellXY(4, 2))], { steps: 10 });
  await sleep(140);
  const paint2 = await cdp.evaluate(`(() => { const G = window.__tc.G, n = G.nodes.find(n => n.id === ${paintId}); const C = window.__tc.getState().compiled; const c = C.cache[${paintId}]; return { row2: [n.data.cells[10], n.data.cells[11], n.data.cells[12], n.data.cells[13], n.data.cells[14]], sum: n.data.cells.reduce((a, b) => a + b, 0), cacheSum: c ? Array.from(c).reduce((a, b) => a + b, 0) : -1 }; })()`);
  check('手绘掩码：沿第 3 行拖动连续绘制 5 个格点', paint2.row2.every((v) => v === 1) && paint2.sum >= 5 && paint2.cacheSum === paint2.sum,
    `行 y=2 格点=[${paint2.row2.join(',')}]，总数=${paint2.sum}，缓存=${paint2.cacheSum}`);

  const paintSteps = [];
  for (const [label, expSum] of [['清空', 0], ['填满', 25], ['反相', 0]]) {
    const b = await buttonCenterInNode(paintId, label);
    await clickAt(b.x, b.y);
    await sleep(130);
    const s = await cdp.evaluate(`(() => { const G = window.__tc.G, n = G.nodes.find(n => n.id === ${paintId}); const C = window.__tc.getState().compiled; const c = C.cache[${paintId}]; return { sum: n.data.cells.reduce((a, b) => a + b, 0), cacheSum: c ? Array.from(c).reduce((a, b) => a + b, 0) : -1 }; })()`);
    paintSteps.push({ label, expSum, sum: s.sum, cacheSum: s.cacheSum });
  }
  check('手绘掩码：清空 / 填满 / 反相按钮生效并刷新求值',
    paintSteps.every((s) => s.sum === s.expSum && s.cacheSum === s.expSum),
    paintSteps.map((s) => `${s.label}=${s.sum}(缓存${s.cacheSum})`).join('，'));

  // (2) Noise mask: random seed icon button / numeric input / coverage slider
  const noiseId = await addNodeViaMenu('噪声', '噪声掩码');
  const noiseBefore = await cdp.evaluate(`(() => { const G = window.__tc.G, n = G.nodes.find(n => n.id === ${noiseId}); const C = window.__tc.getState().compiled; const c = C.cache[${noiseId}]; return { seed: n.data.seed, cache: c ? Array.from(c).join('') : '' }; })()`);
  const dice = await buttonCenterBySelector(noiseId, '.nbtn[data-act="seed"]');
  await clickAt(dice.x, dice.y);
  await sleep(160);
  const noiseAfterDice = await cdp.evaluate(`(() => { const G = window.__tc.G, n = G.nodes.find(n => n.id === ${noiseId}); const C = window.__tc.getState().compiled; const c = C.cache[${noiseId}]; const el = document.querySelector('.node[data-id="${noiseId}"]'); const sb = el.querySelector('.nbtn[data-act="seed"]'); return { seed: n.data.seed, inputVal: el.querySelector('input[type=number]').value, sum: c ? Array.from(c).reduce((a, b) => a + b, 0) : -1, cache: c ? Array.from(c).join('') : '', seedSvg: !!(sb && sb.querySelector('svg')), seedIcon: sb && sb.querySelector('svg') ? sb.querySelector('svg').getAttribute('data-icon') : '', seedText: sb ? sb.textContent.trim() : 'x' }; })()`);
  check('噪声掩码：点击随机种子图标按钮（Tabler dice-5 线性 SVG，非 emoji）生成 0–9998 新种子，输入框与求值结果同步',
    noiseAfterDice.seed !== noiseBefore.seed && noiseAfterDice.seed >= 0 && noiseAfterDice.seed <= 9998 && String(noiseAfterDice.seed) === noiseAfterDice.inputVal && noiseAfterDice.sum === 10 && noiseAfterDice.cache !== noiseBefore.cache && noiseAfterDice.seedSvg && noiseAfterDice.seedIcon === 'tabler:dice-5' && noiseAfterDice.seedText === '',
    `seed ${noiseBefore.seed}→${noiseAfterDice.seed}，输入框=${noiseAfterDice.inputVal}，掩码格点=${noiseAfterDice.sum}（覆盖率 0.4×25）图标=${noiseAfterDice.seedIcon}`);

  await cdp.evaluate(`(() => {
    const el = document.querySelector('.node[data-id="${noiseId}"]');
    const num = el.querySelector('input[type=number]');
    num.value = 42; num.dispatchEvent(new Event('change', { bubbles: true }));
    const r = el.querySelector('input[type=range]');
    r.value = 0.8; r.dispatchEvent(new Event('input', { bubbles: true }));
    r.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(180);
  const noiseSet = await cdp.evaluate(`(() => { const G = window.__tc.G, n = G.nodes.find(n => n.id === ${noiseId}); const C = window.__tc.getState().compiled; const c = C.cache[${noiseId}]; const el = document.querySelector('.node[data-id="${noiseId}"]'); const r = el.querySelector('input[type=range]'); return { seed: n.data.seed, cover: n.data.cover, sum: c ? Array.from(c).reduce((a, b) => a + b, 0) : -1, val: el.querySelector('.val').textContent, p: r.style.getPropertyValue('--p') }; })()`);
  check('噪声掩码：种子数值输入与覆盖率滑杆（0.8 → 20 格点）联动',
    noiseSet.seed === 42 && noiseSet.cover === 0.8 && noiseSet.sum === 20 && noiseSet.val === '0.80' && Math.abs(parseFloat(noiseSet.p) - 83.33) <= 0.2,
    `seed=${noiseSet.seed} cover=${noiseSet.cover} 掩码格点=${noiseSet.sum} val="${noiseSet.val}" --p=${noiseSet.p}`);

  // (3) Terrain control linkage: material select (title/color/dot/slot/legend) and color picker
  await appFresh();
  const grassId = await nodeIdByTitle('地形 · 草地');
  await cdp.evaluate(`(() => { const el = document.querySelector('.node[data-id="${grassId}"]'); const s = el.querySelector('select'); s.value = '5'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(180);
  const terr1 = await cdp.evaluate(`(() => {
    const G = window.__tc.G, n = G.nodes.find(n => n.id === ${grassId}), C = window.__tc.getState().compiled;
    const el = document.querySelector('.node[data-id="${grassId}"]');
    return { title: el.querySelector('.nt').textContent, color: n.data.color, kind: n.data.kind, colorInput: el.querySelector('input[type=color]').value, dot: getComputedStyle(el.querySelector('.dot')).backgroundColor, slotKind: C.slots[0] ? C.slots[0].kind : -1, slotColor: C.slots[0] ? C.slots[0].color : '', legend: document.getElementById('legend').textContent };
  })()`);
  check('地形材质下拉：标题 / 颜色 / 圆点 / 槽位 / 图例联动（草地 → 浅水）',
    terr1.title === '地形 · 浅水' && terr1.color === '#3d7fa6' && terr1.kind === 5 && terr1.colorInput === '#3d7fa6' && terr1.dot === 'rgb(61, 127, 166)' && terr1.slotKind === 5 && terr1.slotColor === '#3d7fa6' && terr1.legend.includes('浅水'),
    `title="${terr1.title}" color=${terr1.color} dot=${terr1.dot} slot=${terr1.slotKind}/${terr1.slotColor} legend="${terr1.legend.trim()}"`);

  await cdp.evaluate(`(() => { const el = document.querySelector('.node[data-id="${grassId}"]'); const c = el.querySelector('input[type=color]'); c.value = '#ff0000'; c.dispatchEvent(new Event('input', { bubbles: true })); c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(180);
  const terr2 = await cdp.evaluate(`(() => {
    const G = window.__tc.G, n = G.nodes.find(n => n.id === ${grassId}), C = window.__tc.getState().compiled;
    const el = document.querySelector('.node[data-id="${grassId}"]');
    return { color: n.data.color, dot: getComputedStyle(el.querySelector('.dot')).backgroundColor, slotColor: C.slots[0] ? C.slots[0].color : '', legend: document.getElementById('legend').innerHTML };
  })()`);
  check('地形颜色选择器：节点圆点 / 槽位 / 图例颜色同步',
    terr2.color === '#ff0000' && terr2.dot === 'rgb(255, 0, 0)' && terr2.slotColor === '#ff0000' && terr2.legend.includes('#ff0000'),
    `color=${terr2.color} dot=${terr2.dot} slot=${terr2.slotColor}`);

  // (4) Output nodes: checkboxes (show index / quadrant crop lines) and atlas size presets
  const mapOutId = await nodeIdByTitle('地图输出');
  const atlasOutId = await nodeIdByTitle('16 掩码图集输出');
  const chks = await cdp.evaluate(`(() => Array.from(document.querySelectorAll('.node[data-id="${mapOutId}"] .chk')).map(e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }))()`);
  await clickAt(chks[0].x, chks[0].y);
  await sleep(120);
  await clickAt(chks[1].x, chks[1].y);
  await sleep(180);
  const outOpts = await cdp.evaluate(`(() => {
    const G = window.__tc.G, C = window.__tc.getState().compiled;
    const mo = G.nodes.find(n => n.id === ${mapOutId}), ao = G.nodes.find(n => n.id === ${atlasOutId});
    return { label: mo.data.label, cut: mo.data.cut, cLabel: C.map ? C.map.label : -1, cCut: C.map ? C.map.cut : -1, atlasSize: C.atlas ? C.atlas.size : -1, aoSize: ao.data.size };
  })()`);
  check('地图输出复选框：显示编号 / 四象限裁剪线写入求值结果', outOpts.label === 1 && outOpts.cut === 1 && outOpts.cLabel === 1 && outOpts.cCut === 1,
    `data.label=${outOpts.label} data.cut=${outOpts.cut} compiled=${outOpts.cLabel}/${outOpts.cCut}`);
  await cdp.evaluate(`(() => { const el = document.querySelector('.node[data-id="${atlasOutId}"]'); const s = el.querySelector('select'); s.value = '0'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(180);
  const atlasSize = await cdp.evaluate(`(() => { const G = window.__tc.G, C = window.__tc.getState().compiled; return { data: G.nodes.find(n => n.id === ${atlasOutId}).data.size, size: C.atlas ? C.atlas.size : -1 }; })()`);
  check('图集输出瓦片尺寸档位切换（64 × 32）', atlasSize.data === 0 && atlasSize.size === 64, `data.size=${atlasSize.data} compiled.size=${atlasSize.size}`);

  // (5) Export buttons: real export since S4 (browser mode writes to the in-memory file table; size preset was just switched to 64 x 32)
  const noteBefore = await cdp.evaluate(`document.querySelector('.node[data-id="${atlasOutId}"] .nnote').textContent`);
  const expBtn = await buttonCenterInNode(atlasOutId, '导出图集 PNG');
  await clickAt(expBtn.x, expBtn.y);
  const expDone = await waitFor(`(() => { const n = document.querySelector('.node[data-id="${atlasOutId}"] .nnote'); return n && n.textContent === '已导出图集：256×128 px · 透明背景'; })()`);
  const noteAfter = await cdp.evaluate(`document.querySelector('.node[data-id="${atlasOutId}"] .nnote').textContent`);
  const expFile = await cdp.evaluate(`(() => { const b = window.__tc.readMemBytes('tilecropper_atlas_64x32.png'); return b ? { len: b.length, head: Array.from(b.subarray(0, 8)) } : null; })()`);
  check('导出按钮接入真实导出：点击“导出图集 PNG”按默认名 tilecropper_atlas_64x32.png 写入并更新节点提示',
    expDone && noteAfter !== noteBefore && noteAfter === '已导出图集：256×128 px · 透明背景' && !!expFile && expFile.len > 100 && expFile.head.join(',') === '137,80,78,71,13,10,26,10',
    `"${noteBefore}" → "${noteAfter}" 文件=${expFile ? expFile.len + ' 字节' : '未写入'}`);
}

/* ---- 8. S3: undo/redo (limit 80), autosave and boot restore, JSON save / load ---- */
const STORE_KEY = 'tilecropper.store.v3';
async function storeRaw() {
  return cdp.evaluate(`(() => { try { return JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null'); } catch (e) { return null; } })()`);
}
const storeHasExpr = (cond) => `(() => { try { const s = JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null'); if (!s) return false; const g = s.graph ? JSON.parse(s.graph) : null; return !!(g && (${cond})); } catch (e) { return false; } })()`;

/* ---- 8.1 Browser-mode store backend and default autosave on boot ---- */
{
  await appFresh();
  const savedOk = await waitFor(`(() => { try { const s = JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null'); return !!(s && typeof s.graph === 'string' && s.view && typeof s.view.k === 'number'); } catch (e) { return false; } })()`);
  const info = await cdp.evaluate(`(() => {
    const s = JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null');
    const tc = window.__tc;
    return { backend: tc.storeBackend(), desktop: tc.isDesktop(), hasGraph: !!(s && s.graph), graphEq: !!(s && s.graph === tc.snapshot()), view: s ? s.view : null, hasPw: !!(s && 'pw' in s), graphNodes: s && s.graph ? JSON.parse(s.graph).nodes.length : -1, hist: tc.histInfo(), undoDisabled: document.getElementById('btnUndo').disabled, redoDisabled: document.getElementById('btnRedo').disabled };
  })()`);
  check('浏览器模式 store 后端为 localStorage，启动后防抖写入 graph / view（默认参考图）',
    savedOk && info.backend === 'localStorage' && !info.desktop && info.graphEq && info.graphNodes === 8 && info.view && typeof info.view.x === 'number' && typeof info.view.y === 'number' && !info.hasPw,
    `backend=${info.backend} desktop=${info.desktop} graphEq=${info.graphEq} nodes=${info.graphNodes} view=${JSON.stringify(info.view)} hasPw=${info.hasPw}`);
  check('启动基线历史为空：撤销 / 重做按钮禁用', info.hist.undo === 0 && info.hist.redo === 0 && info.undoDisabled && info.redoDisabled,
    `hist=${JSON.stringify(info.hist)} undoDisabled=${info.undoDisabled} redoDisabled=${info.redoDisabled}`);
}

/* ---- 8.2 Undo / redo after consecutive edits restores nodes, links, properties, paint; new edits clear redo ---- */
{
  await appFresh();
  const base = await cdp.evaluate(`window.__tc.snapshot()`);
  const baseInfo = await cdp.evaluate(`(() => {
    const G = window.__tc.G, blend = G.nodes.find(n => n.type === 'blend'), grass = G.nodes.find(n => n.type === 'terrain' && n.data.kind === 0);
    return { grassId: grass.id, shapeId: G.nodes.find(n => n.type === 'shape').id, blendId: blend.id, maskFrom: G.links.find(l => l.b === blend.id && l.bp === 'mask').a };
  })()`);

  // (a) Node: right-click empty canvas to add a noise mask
  const gRect = await rectOfSel('#graph');
  const ep = await emptyPoint(gRect.x + gRect.w * 0.5, gRect.y + gRect.h - 120);
  await clickAt(ep.x, ep.y, { button: 'right' });
  await sleep(120);
  await menuSearch('噪声');
  const mi = await menuItemCenter('噪声掩码');
  await clickAt(mi.x, mi.y);
  await sleep(180);
  const noiseId = await cdp.evaluate(`window.__tc.G.nodes[window.__tc.G.nodes.length - 1].id`);

  // (b) Link: noise mask.out -> mask blend.mask (replaces shape mask -> mask)
  const pNoiseOut = await pinCenterById(noiseId, 'out', 'out');
  const pBlendMask = await pinCenterByTitle('掩码混合', 'in', 'mask');
  await dragPath([pNoiseOut, pBlendMask]);
  await sleep(160);

  // (c) Property: terrain grass material -> shallow water
  await cdp.evaluate(`(() => { const el = document.querySelector('.node[data-id="${baseInfo.grassId}"]'); const s = el.querySelector('select'); s.value = '5'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(160);

  // (d) Paint: add a paint mask and click the center cell (2,2)
  const paintId = await addNodeViaMenu('手绘', '手绘掩码');
  const cvRect = await cdp.evaluate(`(() => { const n = document.querySelector('.node[data-id="${paintId}"]'); const c = n.querySelector('canvas.paint'); const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const paintPt = { x: cvRect.x + (55 / 110) * cvRect.w, y: cvRect.y + (27.5 / 55) * cvRect.h };
  await clickAt(paintPt.x, paintPt.y);
  await sleep(180);

  const probeExpr = `(() => {
    const tc = window.__tc, G = tc.G, blend = G.nodes.find(n => n.type === 'blend');
    const l = G.links.find(l => l.b === blend.id && l.bp === 'mask');
    const grass = G.nodes.find(n => n.id === ${baseInfo.grassId});
    const paint = G.nodes.find(n => n.id === ${paintId});
    return { snap: tc.snapshot(), nodes: G.nodes.length, links: G.links.length, maskFrom: l ? l.a : -1, grassKind: grass ? grass.data.kind : -1, paintSum: paint ? paint.data.cells.reduce((a, b) => a + b, 0) : -1, hist: tc.histInfo(), undoDisabled: document.getElementById('btnUndo').disabled, redoDisabled: document.getElementById('btnRedo').disabled };
  })()`;
  const afterEdits = await cdp.evaluate(probeExpr);
  check('S3 编辑序列完成：添加节点 / 改接连线 / 修改属性 / 手绘各提交一次',
    afterEdits.nodes === 10 && afterEdits.links === 10 && afterEdits.maskFrom === noiseId && afterEdits.grassKind === 5 && afterEdits.paintSum === 1 && afterEdits.hist.undo === 5 && afterEdits.hist.redo === 0,
    `nodes=${afterEdits.nodes} links=${afterEdits.links} maskFrom=${afterEdits.maskFrom}/${noiseId} grassKind=${afterEdits.grassKind} paintSum=${afterEdits.paintSum} hist=${JSON.stringify(afterEdits.hist)}`);

  // Five consecutive undos: verify paint -> node -> property -> link -> node
  const undoSteps = [];
  for (let i = 0; i < 5; i++) {
    await cdp.evaluate(`document.getElementById('btnUndo').click()`);
    await sleep(120);
    undoSteps.push(await cdp.evaluate(probeExpr));
  }
  check('撤销第 1 步：恢复手绘（手绘节点仍在但格点清空）',
    undoSteps[0].nodes === 10 && undoSteps[0].paintSum === 0 && undoSteps[0].grassKind === 5 && undoSteps[0].maskFrom === noiseId,
    `nodes=${undoSteps[0].nodes} paintSum=${undoSteps[0].paintSum} grassKind=${undoSteps[0].grassKind}`);
  check('撤销第 2 步：恢复节点（手绘节点移除，噪声节点保留）',
    undoSteps[1].nodes === 9 && undoSteps[1].paintSum === -1 && undoSteps[1].grassKind === 5 && undoSteps[1].maskFrom === noiseId,
    `nodes=${undoSteps[1].nodes} paintSum=${undoSteps[1].paintSum} grassKind=${undoSteps[1].grassKind}`);
  check('撤销第 3 步：恢复属性（草地材质回到草地）',
    undoSteps[2].nodes === 9 && undoSteps[2].grassKind === 0 && undoSteps[2].maskFrom === noiseId,
    `nodes=${undoSteps[2].nodes} grassKind=${undoSteps[2].grassKind} maskFrom=${undoSteps[2].maskFrom}`);
  check('撤销第 4 步：恢复连线（掩码混合.掩码 回到 形状掩码）',
    undoSteps[3].nodes === 9 && undoSteps[3].links === 10 && undoSteps[3].maskFrom === baseInfo.shapeId && undoSteps[3].grassKind === 0,
    `nodes=${undoSteps[3].nodes} links=${undoSteps[3].links} maskFrom=${undoSteps[3].maskFrom}/${baseInfo.shapeId}`);
  check('撤销第 5 步：回到基线（节点/连线/快照完全一致，撤销禁用、重做可用）',
    undoSteps[4].snap === base && undoSteps[4].nodes === 8 && undoSteps[4].links === 10 && undoSteps[4].hist.undo === 0 && undoSteps[4].hist.redo === 5 && undoSteps[4].undoDisabled && !undoSteps[4].redoDisabled,
    `snapEq=${undoSteps[4].snap === base} nodes=${undoSteps[4].nodes} links=${undoSteps[4].links} hist=${JSON.stringify(undoSteps[4].hist)} undoDisabled=${undoSteps[4].undoDisabled} redoDisabled=${undoSteps[4].redoDisabled}`);

  // Five consecutive redos: back to the edited state
  const redoSteps = [];
  for (let i = 0; i < 5; i++) {
    await cdp.evaluate(`document.getElementById('btnRedo').click()`);
    await sleep(120);
    redoSteps.push(await cdp.evaluate(probeExpr));
  }
  check('重做 5 步：节点 / 连线 / 属性 / 手绘全部恢复，重做禁用',
    redoSteps[4].snap === afterEdits.snap && redoSteps[4].nodes === 10 && redoSteps[4].links === 10 && redoSteps[4].maskFrom === noiseId && redoSteps[4].grassKind === 5 && redoSteps[4].paintSum === 1 && redoSteps[4].hist.undo === 5 && redoSteps[4].hist.redo === 0 && redoSteps[4].redoDisabled && !redoSteps[4].undoDisabled,
    `snapEq=${redoSteps[4].snap === afterEdits.snap} nodes=${redoSteps[4].nodes} paintSum=${redoSteps[4].paintSum} hist=${JSON.stringify(redoSteps[4].hist)}`);

  // Undo twice, then perform a new edit: the redo stack is cleared
  await cdp.evaluate(`document.getElementById('btnUndo').click()`);
  await sleep(90);
  await cdp.evaluate(`document.getElementById('btnUndo').click()`);
  await sleep(120);
  const beforeNew = await cdp.evaluate(probeExpr);
  await cdp.evaluate(`(() => { const el = document.querySelector('.node[data-id="${baseInfo.grassId}"]'); const s = el.querySelector('select'); s.value = '1'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(160);
  const afterNew = await cdp.evaluate(probeExpr);
  check('撤销后执行新操作：redo 栈清空、重做按钮禁用、撤销栈 +1',
    beforeNew.hist.redo === 2 && !beforeNew.redoDisabled && afterNew.hist.redo === 0 && afterNew.redoDisabled && afterNew.hist.undo === beforeNew.hist.undo + 1 && afterNew.grassKind === 1 && afterNew.snap !== afterEdits.snap,
    `撤销 2 步后 hist=${JSON.stringify(beforeNew.hist)}；新操作后 hist=${JSON.stringify(afterNew.hist)} redoDisabled=${afterNew.redoDisabled} grassKind=${afterNew.grassKind}`);

  // Debounced autosave writes the latest graph
  const autoOk = await waitFor(`(() => { try { const s = JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null'); return !!(s && s.graph === ${JSON.stringify(afterNew.snap)}); } catch (e) { return false; } })()`);
  check('编辑后防抖自动保存：store.graph 与当前 snapshot() 同步', autoOk, autoOk ? 'store.graph === snapshot()' : '等待 8s 未同步');
}

/* ---- 8.3 Undo limit of 80 ---- */
{
  await appFresh();
  const noiseId = await addNodeViaMenu('噪声', '噪声掩码');
  const after = await cdp.evaluate(`(() => {
    const el = document.querySelector('.node[data-id="${noiseId}"]');
    const num = el.querySelector('input[type=number]');
    for (let i = 1; i <= 85; i++) { num.value = i; num.dispatchEvent(new Event('change', { bubbles: true })); }
    return { seed: window.__tc.G.nodes.find(n => n.id === ${noiseId}).data.seed, hist: window.__tc.histInfo(), undoDisabled: document.getElementById('btnUndo').disabled, redoDisabled: document.getElementById('btnRedo').disabled };
  })()`);
  check('撤销栈上限 80：添加节点后连续 85 次属性提交（共 86 次），栈内仅保留最近 80 步',
    after.seed === 85 && after.hist.limit === 80 && after.hist.undo === 80 && after.hist.redo === 0 && !after.undoDisabled && after.redoDisabled,
    `seed=${after.seed} hist=${JSON.stringify(after.hist)} undoDisabled=${after.undoDisabled} redoDisabled=${after.redoDisabled}`);

  const undone = await cdp.evaluate(`(() => {
    const b = document.getElementById('btnUndo');
    for (let i = 0; i < 80; i++) b.click();
    return { seed: window.__tc.G.nodes.find(n => n.id === ${noiseId}).data.seed, nodes: window.__tc.G.nodes.length, hist: window.__tc.histInfo(), undoDisabled: b.disabled, redoDisabled: document.getElementById('btnRedo').disabled };
  })()`);
  check('连续撤销 80 步：最早的 6 步被丢弃（停在 seed=5），撤销禁用、重做 80 步可用',
    undone.seed === 5 && undone.nodes === 9 && undone.hist.undo === 0 && undone.hist.redo === 80 && undone.undoDisabled && !undone.redoDisabled,
    `seed=${undone.seed}（期望 5） nodes=${undone.nodes} hist=${JSON.stringify(undone.hist)} undoDisabled=${undone.undoDisabled} redoDisabled=${undone.redoDisabled}`);

  await cdp.evaluate(`(() => { const el = document.querySelector('.node[data-id="${noiseId}"]'); const num = el.querySelector('input[type=number]'); num.value = 999; num.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(160);
  const afterNewOp = await cdp.evaluate(`(() => ({ seed: window.__tc.G.nodes.find(n => n.id === ${noiseId}).data.seed, hist: window.__tc.histInfo(), undoDisabled: document.getElementById('btnUndo').disabled, redoDisabled: document.getElementById('btnRedo').disabled }))()`);
  check('上限场景下新操作清空 redo（80 步重做栈被丢弃）',
    afterNewOp.seed === 999 && afterNewOp.hist.undo === 1 && afterNewOp.hist.redo === 0 && !afterNewOp.undoDisabled && afterNewOp.redoDisabled,
    `seed=${afterNewOp.seed} hist=${JSON.stringify(afterNewOp.hist)} redoDisabled=${afterNewOp.redoDisabled}`);
}

/* ---- 8.4 Autosave and boot restore: graph / view / splitter width / right panel collapsed ---- */
{
  await appFresh();
  // Switch to the coast sample (12 nodes / 14 links / 3 slots)
  await selectSample('coast');
  await waitFor(`window.__tc.G.nodes.length === 12 && window.__tc.getState().compiled && window.__tc.getState().compiled.slots.length === 3`);
  await sleep(260);
  // Drag the splitter to resize the preview
  const sp = await rectOfSel('#splitter');
  await dragPath([{ x: sp.cx, y: sp.cy }, { x: sp.cx - 83, y: sp.cy }]);
  await sleep(220);
  const pwAfterDrag = await cdp.evaluate(`Math.round(document.getElementById('preview').getBoundingClientRect().width)`);
  // Middle-button pan
  const gRect = await rectOfSel('#graph');
  const c0 = { x: gRect.x + gRect.w * 0.5, y: gRect.y + gRect.h * 0.5 };
  await dragPath([c0, { x: c0.x + 40, y: c0.y - 25 }], { button: 'middle' });
  await sleep(220);
  // Wheel zoom (checks debounced view save; timers may be throttled in an unfocused headless page, so waitFor the flush)
  await mouseMove(c0.x, c0.y);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: c0.x, y: c0.y, deltaX: 0, deltaY: -180 });
  const wheelSaved = await waitFor(`(() => { try { const s = JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null'); const m = /translate\\(([-0-9.]+)px,\\s*([-0-9.]+)px\\)\\s*scale\\(([-0-9.]+)\\)/.exec(document.getElementById('world').style.transform) || []; return !!(s && s.view && Math.abs(s.view.x - +m[1]) < 0.01 && Math.abs(s.view.y - +m[2]) < 0.01 && Math.abs(s.view.k - +m[3]) < 0.0005); } catch (e) { return false; } })()`, 4000);
  const afterWheel = await cdp.evaluate(`(() => { const s = JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null'); const w = document.getElementById('world'); const m = /translate\\(([-0-9.]+)px,\\s*([-0-9.]+)px\\)\\s*scale\\(([-0-9.]+)\\)/.exec(w.style.transform) || []; return { view: s ? s.view : null, tx: +m[1], ty: +m[2], tk: +m[3], pw: s ? s.pw : null }; })()`);
  check('滚轮缩放后视图防抖保存（store.view 与画布变换一致）',
    wheelSaved && afterWheel.view && Math.abs(afterWheel.view.x - afterWheel.tx) < 0.01 && Math.abs(afterWheel.view.y - afterWheel.ty) < 0.01 && Math.abs(afterWheel.view.k - afterWheel.tk) < 0.0005 && afterWheel.view.collapsed === false,
    `store.view=${JSON.stringify(afterWheel.view)} 画布=(${afterWheel.tx.toFixed(1)}, ${afterWheel.ty.toFixed(1)}, k=${afterWheel.tk.toFixed(3)})`);
  check('分隔条宽度保存到 store.pw', typeof afterWheel.pw === 'number' && afterWheel.pw === pwAfterDrag && afterWheel.pw >= 340,
    `store.pw=${afterWheel.pw} 实际预览宽=${pwAfterDrag}`);

  // Collapse the right panel (fitView changes the view and saves the collapsed flag)
  await cdp.evaluate(`document.getElementById('btnCollapse').click()`);
  await sleep(480);
  const savedOk = await waitFor(`(() => { try { const s = JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null'); if (!s || !s.view || !s.graph) return false; const g = JSON.parse(s.graph); return g.nodes.length === 12 && g.links.length === 14 && s.view.collapsed === true && typeof s.pw === 'number'; } catch (e) { return false; } })()`);
  const saved = await cdp.evaluate(`(() => {
    const s = JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null');
    return { graph: s.graph, snapEq: s.graph === window.__tc.snapshot(), view: s.view, pw: s.pw, zoom: document.getElementById('zoomTxt').textContent, collapsed: document.getElementById('workspace').classList.contains('pv-collapsed') };
  })()`);
  check('自动保存落盘：store 含 graph（海岸线 12/14）/ view（含 collapsed）/ pw',
    savedOk && saved.snapEq && saved.collapsed && saved.view.collapsed === true && saved.zoom === Math.round(saved.view.k * 100) + '%' && saved.pw === pwAfterDrag,
    `graphEq=${saved.snapEq} view=${JSON.stringify(saved.view)} pw=${saved.pw} zoom=${saved.zoom}`);

  // Reload without clearing the store: verify boot restore
  await cdp.send('Page.navigate', { url: baseUrl + '/' });
  const restoredOk = await waitFor(`!!(window.__tc && document.documentElement.dataset.ready === '1' && window.__tc.getState().compiled)`);
  await sleep(380);
  const restored = await cdp.evaluate(`(() => {
    const G = window.__tc.G, C = window.__tc.getState().compiled, ws = document.getElementById('workspace');
    const m = /translate\\(([-0-9.]+)px,\\s*([-0-9.]+)px\\)\\s*scale\\(([-0-9.]+)\\)/.exec(document.getElementById('world').style.transform) || [];
    return {
      nodes: G.nodes.length, links: G.links.length, domNodes: document.querySelectorAll('.node').length, wires: document.querySelectorAll('#wires path.w').length,
      slots: C.slots.length, legend: document.getElementById('legend').textContent, zoom: document.getElementById('zoomTxt').textContent,
      tx: +m[1], ty: +m[2], tk: +m[3], collapsed: ws.classList.contains('pv-collapsed'),
      pvDisplay: getComputedStyle(document.getElementById('preview')).display, btnExpand: getComputedStyle(document.getElementById('btnExpand')).display,
      hist: window.__tc.histInfo(), undoDisabled: document.getElementById('btnUndo').disabled, redoDisabled: document.getElementById('btnRedo').disabled,
      backend: window.__tc.storeBackend(), graphEq: window.__tc.snapshot() === ${JSON.stringify(saved.graph)},
    };
  })()`);
  check('重启恢复：图（海岸线 12 节点 / 14 连线 / 3 槽位 / 图例）与历史基线一致，撤销重做禁用',
    restoredOk && restored.nodes === 12 && restored.links === 14 && restored.domNodes === 12 && restored.wires === 14 && restored.slots === 3 && restored.legend.includes('浅水') && restored.graphEq && restored.hist.undo === 0 && restored.hist.redo === 0 && restored.undoDisabled && restored.redoDisabled,
    `nodes=${restored.nodes} links=${restored.links} slots=${restored.slots} legend="${restored.legend}" graphEq=${restored.graphEq} hist=${JSON.stringify(restored.hist)}`);
  check('重启恢复：视图（平移/缩放）与右侧栏收起状态一致',
    Math.abs(restored.tx - saved.view.x) < 0.01 && Math.abs(restored.ty - saved.view.y) < 0.01 && Math.abs(restored.tk - saved.view.k) < 0.0005 && restored.zoom === Math.round(saved.view.k * 100) + '%' && restored.collapsed && restored.pvDisplay === 'none' && restored.btnExpand !== 'none',
    `view=(${restored.tx.toFixed(1)}, ${restored.ty.toFixed(1)}, k=${restored.tk.toFixed(3)}) 期望=(${saved.view.x.toFixed(1)}, ${saved.view.y.toFixed(1)}, k=${saved.view.k.toFixed(3)}) zoom=${restored.zoom} collapsed=${restored.collapsed}`);

  // Expand the right panel: preview width returns to the saved pw; expanded state writes view.collapsed=false
  await cdp.evaluate(`document.getElementById('btnExpand').click()`);
  const expandedSaved = await waitFor(`(() => { try { const s = JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null'); return !!(s && s.view && s.view.collapsed === false); } catch (e) { return false; } })()`, 4000);
  await sleep(150);
  const expanded = await cdp.evaluate(`(() => {
    const s = JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null');
    return { collapsed: document.getElementById('workspace').classList.contains('pv-collapsed'), previewW: document.getElementById('preview').getBoundingClientRect().width, pw: s ? s.pw : null, viewCollapsed: s && s.view ? s.view.collapsed : null };
  })()`);
  check('重启后展开右侧栏：预览宽度恢复为保存的 pw，view.collapsed 写回 false',
    expandedSaved && !expanded.collapsed && Math.abs(expanded.previewW - saved.pw) <= 1.5 && expanded.pw === saved.pw && expanded.viewCollapsed === false,
    `previewW=${expanded.previewW.toFixed(1)} pw=${expanded.pw}/${saved.pw} view.collapsed=${expanded.viewCollapsed}`);

  // Editing continues after restart: autosave keeps working (switch to biome -> 20 nodes)
  await selectSample('biome');
  await waitFor(`window.__tc.G.nodes.length === 20`);
  const biomeSaved = await waitFor(storeHasExpr('g.nodes.length === 20 && g.links.length === 19'));
  check('重启后继续编辑：自动保存继续写入（生态区 20 节点 / 19 连线）', biomeSaved, biomeSaved ? 'store.graph 节点=20 连线=19' : '等待 8s 未同步');
}

/* ---- 8.5 JSON save / load / cancel / invalid content (test hook replaces path picking; browser mode uses the in-memory file table) ---- */
{
  await appFresh();
  const grassId = await nodeIdByTitle('地形 · 草地');
  await cdp.evaluate(`(() => { const el = document.querySelector('.node[data-id="${grassId}"]'); const s = el.querySelector('select'); s.value = '5'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(180);
  const expected = await cdp.evaluate(`window.__tc.snapshot()`);
  const SAVE_PATH = 'F:/tmp/tilecropper_s3_test.json';

  // Save: the hook records arguments and returns a path
  await cdp.evaluate(`(() => { window.__pickSaveArgs = []; window.__tilecropperTestHooks = { pickSavePath: (o) => { window.__pickSaveArgs.push({ defaultPath: o && o.defaultPath, filters: o && o.filters }); return ${JSON.stringify(SAVE_PATH)}; } }; })()`);
  await cdp.evaluate(`document.getElementById('btnSave').click()`);
  const savedOk = await waitFor(`(() => { const el = document.getElementById('notice'); return el.classList.contains('show') && el.textContent.indexOf('已保存节点图') >= 0 && window.__tc.readMemText(${JSON.stringify(SAVE_PATH)}) != null; })()`);
  await sleep(100);
  const saveRes = await cdp.evaluate(`(() => {
    const txt = window.__tc.readMemText(${JSON.stringify(SAVE_PATH)});
    const n = document.getElementById('notice');
    let parsed = null; try { parsed = JSON.parse(txt); } catch (e) {}
    return { txt, eq: txt === window.__tc.snapshot(), parsedKeys: parsed ? Object.keys(parsed) : [], nodes: parsed ? parsed.nodes.length : -1, links: parsed ? parsed.links.length : -1, notice: n.textContent, cls: n.className, args: window.__pickSaveArgs };
  })()`);
  check('JSON 保存：写入字节可解析且与 snapshot() 完全等价（nodes / links / nextId）',
    savedOk && saveRes.txt === expected && saveRes.eq && saveRes.parsedKeys.join(',') === 'nodes,links,nextId' && saveRes.nodes === 8 && saveRes.links === 10 && saveRes.notice.includes(SAVE_PATH) && saveRes.cls.includes('ok'),
    `bytes=${saveRes.txt ? saveRes.txt.length : 0} eqSnapshot=${saveRes.eq} keys=[${saveRes.parsedKeys.join(',')}] nodes=${saveRes.nodes} links=${saveRes.links} notice="${saveRes.notice}"`);
  check('JSON 保存：默认文件名 tilecropper_graph.json 与 json 过滤器',
    saveRes.args.length === 1 && saveRes.args[0].defaultPath === 'tilecropper_graph.json' && Array.isArray(saveRes.args[0].filters) && saveRes.args[0].filters[0].extensions.includes('json'),
    `args=${JSON.stringify(saveRes.args)}`);

  // Cancel save: no side effects
  await cdp.evaluate(`(() => { window.__tilecropperTestHooks = { pickSavePath: () => null }; })()`);
  await cdp.evaluate(`document.getElementById('btnSave').click()`);
  const cancelSaveOk = await waitFor(`document.getElementById('notice').textContent === '已取消保存'`);
  const cancelSave = await cdp.evaluate(`(() => { const n = document.getElementById('notice'); return { notice: n.textContent, cls: n.className, txt: window.__tc.readMemText(${JSON.stringify(SAVE_PATH)}), snap: window.__tc.snapshot() }; })()`);
  check('取消保存：应用内提示“已取消保存”，不写文件、图不变',
    cancelSaveOk && cancelSave.notice === '已取消保存' && cancelSave.cls.includes('info') && cancelSave.txt === saveRes.txt && cancelSave.snap === expected,
    `notice="${cancelSave.notice}" 文件未变=${cancelSave.txt === saveRes.txt} 图未变=${cancelSave.snap === expected}`);

  // Save failure: in-app error notice
  await cdp.evaluate(`(() => { window.__alertCount = 0; window.alert = function () { window.__alertCount++; }; window.__tilecropperTestHooks = { pickSavePath: () => { throw new Error('磁盘已满'); } }; })()`);
  await cdp.evaluate(`document.getElementById('btnSave').click()`);
  const saveErrOk = await waitFor(`document.getElementById('notice').textContent.indexOf('保存失败') >= 0`);
  const saveErr = await cdp.evaluate(`(() => { const n = document.getElementById('notice'); return { notice: n.textContent, cls: n.className, alertCount: window.__alertCount }; })()`);
  check('保存失败：应用内提示“保存失败：<原因>”，不弹 alert',
    saveErrOk && saveErr.notice === '保存失败：磁盘已满' && saveErr.cls.includes('err') && saveErr.alertCount === 0,
    `notice="${saveErr.notice}" cls="${saveErr.cls}" alert=${saveErr.alertCount}`);

  // Load round-trip: switch to biome (20 nodes) first, then load the saved file
  await selectSample('biome');
  await waitFor(`window.__tc.G.nodes.length === 20`);
  await sleep(260);
  await cdp.evaluate(`(() => { window.__pickOpenArgs = []; window.__tilecropperTestHooks = { pickOpenPath: (o) => { window.__pickOpenArgs.push({ defaultPath: o && o.defaultPath, filters: o && o.filters }); return ${JSON.stringify(SAVE_PATH)}; } }; })()`);
  await cdp.evaluate(`document.getElementById('btnLoad').click()`);
  const loadedOk = await waitFor(`(() => { const el = document.getElementById('notice'); return el.classList.contains('show') && el.textContent.indexOf('已载入节点图') >= 0 && window.__tc.G.nodes.length === 8; })()`);
  await sleep(220);
  const loadRes = await cdp.evaluate(`(() => {
    const tc = window.__tc, G = tc.G, n = document.getElementById('notice');
    return { snapEq: tc.snapshot() === ${JSON.stringify(expected)}, nodes: G.nodes.length, links: G.links.length, domNodes: document.querySelectorAll('.node').length, wires: document.querySelectorAll('#wires path.w').length, grassKind: G.nodes.find(x => x.type === 'terrain' && x.data.kind === 5) ? 5 : -1, sel: document.querySelectorAll('.node.sel').length, notice: n.textContent, cls: n.className, args: window.__pickOpenArgs, hist: tc.histInfo(), undoDisabled: document.getElementById('btnUndo').disabled };
  })()`);
  check('JSON 载入往返：图数据与保存前 snapshot() 完全一致（节点 / 连线 / 属性 / DOM / 选择清空）',
    loadedOk && loadRes.snapEq && loadRes.nodes === 8 && loadRes.links === 10 && loadRes.domNodes === 8 && loadRes.wires === 10 && loadRes.grassKind === 5 && loadRes.sel === 0 && loadRes.notice.includes(SAVE_PATH) && loadRes.cls.includes('ok'),
    `snapEq=${loadRes.snapEq} nodes=${loadRes.nodes} links=${loadRes.links} dom=${loadRes.domNodes} wires=${loadRes.wires} grassKind=${loadRes.grassKind} sel=${loadRes.sel} notice="${loadRes.notice}"`);
  check('JSON 载入：默认文件名与过滤器，载入作为可撤销操作（撤销可用）',
    loadRes.args.length === 1 && loadRes.args[0].defaultPath === 'tilecropper_graph.json' && loadRes.args[0].filters[0].extensions.includes('json') && loadRes.hist.undo >= 1 && !loadRes.undoDisabled,
    `args=${JSON.stringify(loadRes.args)} hist=${JSON.stringify(loadRes.hist)}`);
  const storeSynced = await waitFor(`(() => { try { const s = JSON.parse(localStorage.getItem('${STORE_KEY}') || 'null'); return !!(s && s.graph === ${JSON.stringify(expected)}); } catch (e) { return false; } })()`);
  check('JSON 载入后自动保存同步为新图', storeSynced, storeSynced ? 'store.graph === 载入的图' : '等待 8s 未同步');

  // Cancel load: no side effects
  await cdp.evaluate(`(() => { window.__tilecropperTestHooks = { pickOpenPath: () => null }; })()`);
  await cdp.evaluate(`document.getElementById('btnLoad').click()`);
  const cancelLoadOk = await waitFor(`document.getElementById('notice').textContent === '已取消载入'`);
  const cancelLoad = await cdp.evaluate(`(() => { const n = document.getElementById('notice'); return { notice: n.textContent, cls: n.className, snap: window.__tc.snapshot() }; })()`);
  check('取消载入：应用内提示“已取消载入”，图保持不变',
    cancelLoadOk && cancelLoad.notice === '已取消载入' && cancelLoad.cls.includes('info') && cancelLoad.snap === expected,
    `notice="${cancelLoad.notice}" 图未变=${cancelLoad.snap === expected}`);

  // Invalid JSON / wrong structure / missing file: localized in-app error, no alert, no crash, graph untouched
  await cdp.evaluate(`(async () => {
    const p = await import('/js/platform.js');
    await p.saveBytes({ defaultPath: 'F:/tmp/tc_bad_syntax.json', bytes: new TextEncoder().encode('{ not valid json') });
    await p.saveBytes({ defaultPath: 'F:/tmp/tc_bad_shape.json', bytes: new TextEncoder().encode(JSON.stringify({ nodes: [] })) });
    await p.saveBytes({ defaultPath: 'F:/tmp/tc_bad_node.json', bytes: new TextEncoder().encode(JSON.stringify({ nodes: [{ id: 1, type: 'nope', x: 0, y: 0, data: {} }], links: [] })) });
  })()`);
  const badCases = [
    ['F:/tmp/tc_bad_syntax.json', '不是有效的 JSON 文本'],
    ['F:/tmp/tc_bad_shape.json', '缺少 nodes 或 links 字段'],
    ['F:/tmp/tc_bad_node.json', '第 1 个节点数据无效'],
    ['F:/tmp/tc_missing_file.json', '文件不存在'],
  ];
  const badResults = [];
  for (const [p, kw] of badCases) {
    await cdp.evaluate(`(() => { window.__tilecropperTestHooks = { pickOpenPath: () => ${JSON.stringify(p)} }; document.getElementById('notice').textContent = ''; })()`);
    await cdp.evaluate(`document.getElementById('btnLoad').click()`);
    const got = await waitFor(`(() => { const el = document.getElementById('notice'); return el.classList.contains('show') && el.textContent.indexOf('载入失败') >= 0; })()`);
    await sleep(100);
    const r = await cdp.evaluate(`(() => { const n = document.getElementById('notice'); return { notice: n.textContent, cls: n.className, snap: window.__tc.snapshot(), nodes: window.__tc.G.nodes.length, alertCount: window.__alertCount, domNodes: document.querySelectorAll('.node').length }; })()`);
    badResults.push({ got, kw, ...r });
  }
  check('非法 JSON / 结构错误 / 缺失文件：应用内中文错误提示，不弹 alert、不崩溃、图不被破坏',
    badResults.every((r) => r.got && r.notice.includes('载入失败') && r.notice.includes(r.kw) && r.cls.includes('err') && r.snap === expected && r.nodes === 8 && r.domNodes === 8 && r.alertCount === 0),
    badResults.map((r) => r.notice || '（无提示）').join('；'));

  await cdp.evaluate(`delete window.__tilecropperTestHooks;`);
}

/* ---- 9. S4: desktop export (atlas PNG / tile ZIP encoding, size presets, cancel / failure, disabled buttons while exporting) ---- */
function refBitT(x, y) { return (REF_ROWS[y] >> x) & 1; }
function expectedTileNames() {
  const out = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    out.push('tile_' + x + y + '_' + refBitT(x, y) + refBitT(x + 1, y) + refBitT(x + 1, y + 1) + refBitT(x, y + 1) + '.png');
  }
  return out;
}
async function readMemB64(p) {
  return cdp.evaluate(`(() => {
    const u = window.__tc.readMemBytes(${JSON.stringify(p)});
    if (!u) return null;
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  })()`);
}
const b64Buf = (b64) => Buffer.from(b64, 'base64');
async function setAtlasSize(sel, tw) {
  await cdp.evaluate(`(() => {
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
    const s = n.querySelector('select');
    s.value = ${JSON.stringify(String(sel))};
    s.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  return waitFor(`(() => { const C = window.__tc.getState().compiled; return !!(C && C.atlas && C.atlas.size === ${tw}); })()`);
}
{
  await appFresh();
  const atlasId = await cdp.evaluate(`window.__tc.G.nodes.find(n => n.type === 'atlasout').id`);
  const nodeSel = `.node[data-id="${atlasId}"]`;
  const clickExport = (act) => cdp.evaluate(`(() => { const b = document.querySelector('${nodeSel} .nbtn[data-act="${act}"]'); if (!b) return false; b.click(); return true; })()`);

  /* ---- 9.1 128 atlas: 512x256 RGBA, transparent corners, opaque centers of 16 tiles, default file name, history unchanged ---- */
  const ATLAS128 = 'F:/tmp/s4_atlas_128.png';
  const snapBefore = await cdp.evaluate(`window.__tc.snapshot()`);
  const histBefore = await cdp.evaluate(`window.__tc.histInfo()`);
  await cdp.evaluate(`(() => { window.__pickSaveArgs = []; window.__tilecropperTestHooks = { pickSavePath: (o) => { window.__pickSaveArgs.push({ defaultPath: o && o.defaultPath, filters: o && o.filters }); return ${JSON.stringify(ATLAS128)}; } }; })()`);
  const atlasClicked = await clickExport('sheet');
  const atlasDone = await waitFor(`document.querySelector('${nodeSel} .nnote').textContent === '已导出图集：512×256 px · 透明背景'`);
  const atlasB64 = await readMemB64(ATLAS128);
  const atlasMeta = await cdp.evaluate(`({ args: window.__pickSaveArgs, note: document.querySelector('${nodeSel} .nnote').textContent, btns: Array.from(document.querySelectorAll('${nodeSel} .nbtn[data-act]')).map(b => b.disabled), hist: window.__tc.histInfo(), snap: window.__tc.snapshot() })`);
  const atlasPng = atlasB64 ? decodePng(b64Buf(atlasB64)) : null;
  let atlasCorners = [], atlasCenters = [];
  if (atlasPng) {
    atlasCorners = [[0, 0], [atlasPng.width - 1, 0], [0, atlasPng.height - 1], [atlasPng.width - 1, atlasPng.height - 1]].map(([x, y]) => pixelAt(atlasPng, x, y));
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) atlasCenters.push(pixelAt(atlasPng, x * 128 + 64, y * 64 + 32));
  }
  check('S4 图集 128：512×256 RGBA PNG（8 位、色彩类型 6），4 个角点全透明',
    atlasClicked && atlasDone && !!atlasPng && atlasPng.width === 512 && atlasPng.height === 256 && atlasPng.bitDepth === 8 && atlasPng.colorType === 6 && atlasCorners.length === 4 && atlasCorners.every(p => p[3] === 0),
    atlasPng ? `尺寸=${atlasPng.width}×${atlasPng.height} colorType=${atlasPng.colorType} 角点alpha=[${atlasCorners.map(p => p[3]).join(',')}] 字节=${b64Buf(atlasB64).length}` : '未取得导出文件');
  check('S4 图集 128：16 个瓦片中心均不透明（alpha=255）',
    !!atlasPng && atlasCenters.length === 16 && atlasCenters.every(p => p[3] === 255),
    atlasCenters.length ? `16 个中心 alpha=[${atlasCenters.map(p => p[3]).join(',')}]` : '未取得导出文件');
  check('S4 图集 128：默认名 tilecropper_atlas_128x64.png 与 png 过滤器；成功提示、按钮恢复、不改变历史与图',
    atlasMeta.args.length === 1 && atlasMeta.args[0].defaultPath === 'tilecropper_atlas_128x64.png' && atlasMeta.args[0].filters[0].extensions.includes('png') && atlasMeta.note === '已导出图集：512×256 px · 透明背景' && atlasMeta.btns.every(d => d === false) && atlasMeta.hist.undo === histBefore.undo && atlasMeta.hist.redo === histBefore.redo && atlasMeta.snap === snapBefore,
    `args=${JSON.stringify(atlasMeta.args)} 提示="${atlasMeta.note}" 按钮禁用=${JSON.stringify(atlasMeta.btns)} hist=${JSON.stringify(atlasMeta.hist)} 图未变=${atlasMeta.snap === snapBefore}`);

  /* ---- 9.2 128 tile ZIP: 16 entries, names match REF_ROWS, CRC, each a 128x64 transparent PNG, identical to atlas crops ---- */
  const ZIP128 = 'F:/tmp/s4_tiles_128.zip';
  await cdp.evaluate(`(() => { window.__pickSaveArgs = []; window.__tilecropperTestHooks = { pickSavePath: (o) => { window.__pickSaveArgs.push({ defaultPath: o && o.defaultPath, filters: o && o.filters }); return ${JSON.stringify(ZIP128)}; } }; })()`);
  const zipClicked = await clickExport('zip');
  const zipDone = await waitFor(`document.querySelector('${nodeSel} .nnote').textContent === '已导出 16 张单图：128×64 px · tile_坐标_掩码(上右下左).png'`);
  const zipB64 = await readMemB64(ZIP128);
  const zipMeta = await cdp.evaluate(`({ args: window.__pickSaveArgs, note: document.querySelector('${nodeSel} .nnote').textContent, btns: Array.from(document.querySelectorAll('${nodeSel} .nbtn[data-act]')).map(b => b.disabled) })`);
  let zip = null, zipErr = '';
  try { zip = zipB64 ? parseZip(b64Buf(zipB64)) : null; } catch (e) { zipErr = e.message; }
  const expNames = expectedTileNames();
  const zipNames = zip ? zip.entries.map(e => e.name) : [];
  const tileChecks = [];
  if (zip) {
    zip.entries.forEach((e, idx) => {
      const x = idx % 4, y = Math.floor(idx / 4);
      const png = decodePng(e.data);
      const cs = [[0, 0], [127, 0], [0, 63], [127, 63]].map(([px, py]) => pixelAt(png, px, py)[3]);
      const ctr = pixelAt(png, 64, 32)[3];
      let cropDiff = 0;
      if (atlasPng) {
        for (let r = 0; r < 64; r++) for (let c = 0; c < 128; c++) {
          const a = pixelAt(atlasPng, x * 128 + c, y * 64 + r), b = pixelAt(png, c, r);
          if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2] || a[3] !== b[3]) cropDiff++;
        }
      }
      tileChecks.push({ name: e.name, w: png.width, h: png.height, ct: png.colorType, cs, ctr, cropDiff });
    });
  }
  check('S4 单图 ZIP 128：16 个条目、store 模式 CRC 正确，文件名与 REF_ROWS 掩码一致（tile_<x><y>_<掩码>.png，顺序一致）',
    zipClicked && zipDone && !!zip && zip.total === 16 && zip.entries.length === 16 && new Set(zipNames).size === 16 && JSON.stringify(zipNames) === JSON.stringify(expNames),
    zip ? `条目=${zip.entries.length}/${zip.total} 名称一致=${JSON.stringify(zipNames) === JSON.stringify(expNames)} 名称=[${zipNames.join(' ')}]` : `ZIP 解析失败：${zipErr || '未取得导出文件'}`);
  check('S4 单图 ZIP 128：每张为 128×64 RGBA 透明 PNG（角点 alpha=0、中心 alpha=255），像素与图集对应裁剪逐字节一致',
    tileChecks.length === 16 && tileChecks.every(t => t.w === 128 && t.h === 64 && t.ct === 6 && t.cs.every(a => a === 0) && t.ctr === 255 && t.cropDiff === 0),
    tileChecks.length ? `16 张 尺寸=128×64 colorType=6 角点全透明=${tileChecks.every(t => t.cs.every(a => a === 0))} 中心alpha全255=${tileChecks.every(t => t.ctr === 255)} 与图集裁剪差异=${tileChecks.reduce((s, t) => s + t.cropDiff, 0)} 像素 字节=${b64Buf(zipB64).length}` : '无条目');
  check('S4 单图 ZIP 128：默认名 tilecropper_tiles_128x64.zip 与 zip 过滤器；成功提示、按钮恢复',
    zipMeta.args.length === 1 && zipMeta.args[0].defaultPath === 'tilecropper_tiles_128x64.zip' && zipMeta.args[0].filters[0].extensions.includes('zip') && zipMeta.note === '已导出 16 张单图：128×64 px · tile_坐标_掩码(上右下左).png' && zipMeta.btns.every(d => d === false),
    `args=${JSON.stringify(zipMeta.args)} 提示="${zipMeta.note}" 按钮禁用=${JSON.stringify(zipMeta.btns)}`);

  /* ---- 9.3 Size presets 64 / 256 / 512 ---- */
  const sizeResults = [];
  for (const [sel, tw] of [[0, 64], [2, 256], [3, 512]]) {
    const okSize = await setAtlasSize(sel, tw);
    const p = 'F:/tmp/s4_atlas_' + tw + '.png';
    await cdp.evaluate(`(() => { window.__pickSaveArgs = []; window.__tilecropperTestHooks = { pickSavePath: (o) => { window.__pickSaveArgs.push({ defaultPath: o && o.defaultPath, filters: o && o.filters }); return ${JSON.stringify(p)}; } }; })()`);
    await clickExport('sheet');
    const done = await waitFor(`document.querySelector('${nodeSel} .nnote').textContent === '已导出图集：${tw * 4}×${tw * 2} px · 透明背景'`, 15000);
    const b64 = await readMemB64(p);
    let png = null, err = '';
    try { png = b64 ? decodePng(b64Buf(b64)) : null; } catch (e) { err = e.message; }
    const meta = await cdp.evaluate(`({ args: window.__pickSaveArgs, btns: Array.from(document.querySelectorAll('${nodeSel} .nbtn[data-act]')).map(b => b.disabled) })`);
    let cornersOk = false, centersOk = false;
    if (png) {
      const th = tw / 2;
      cornersOk = [[0, 0], [png.width - 1, 0], [0, png.height - 1], [png.width - 1, png.height - 1]].map(([x, y]) => pixelAt(png, x, y)[3]).every(a => a === 0);
      centersOk = true;
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) if (pixelAt(png, x * tw + tw / 2, y * th + th / 2)[3] !== 255) centersOk = false;
    }
    sizeResults.push({ sel, tw, okSize, done, png, err, meta, cornersOk, centersOk, bytes: b64 ? b64Buf(b64).length : 0 });
  }
  check('S4 尺寸档位 64 / 256 / 512：图集为 256×128 / 1024×512 / 2048×1024 RGBA，角点透明、16 瓦片中心不透明',
    sizeResults.every(r => r.okSize && r.done && r.png && r.png.width === r.tw * 4 && r.png.height === r.tw * 2 && r.png.colorType === 6 && r.cornersOk && r.centersOk),
    sizeResults.map(r => r.png ? `${r.tw}→${r.png.width}×${r.png.height}（${r.bytes} 字节）` : `${r.tw} 失败：${r.err || '未导出'}`).join('；'));
  check('S4 尺寸档位：各档默认名 tilecropper_atlas_<w>x<h>.png 正确且按钮恢复可用',
    sizeResults.every(r => r.meta.args.length === 1 && r.meta.args[0].defaultPath === 'tilecropper_atlas_' + r.tw + 'x' + (r.tw / 2) + '.png' && r.meta.btns.every(d => d === false)),
    sizeResults.map(r => r.meta.args[0] ? r.meta.args[0].defaultPath : '（无参数）').join('；'));

  /* ---- 9.4 While exporting: buttons disabled + "Exporting…" ---- */
  const sizeBack = await setAtlasSize(1, 128);
  const BUSY_PATH = 'F:/tmp/s4_busy.png';
  await cdp.evaluate(`(() => {
    window.__busyProbe = null;
    window.__tilecropperTestHooks = { pickSavePath: () => new Promise((resolve) => {
      const n = document.querySelector('${nodeSel}');
      window.__busyProbe = { note: n.querySelector('.nnote').textContent, disabled: Array.from(n.querySelectorAll('.nbtn[data-act]')).map(b => b.disabled) };
      setTimeout(() => resolve(${JSON.stringify(BUSY_PATH)}), 260);
    }) };
  })()`);
  await clickExport('sheet');
  const busyDone = await waitFor(`(() => { const n = document.querySelector('${nodeSel} .nnote'); return n.textContent === '已导出图集：512×256 px · 透明背景' && !!window.__busyProbe; })()`, 12000);
  const busyRes = await cdp.evaluate(`({ probe: window.__busyProbe, btns: Array.from(document.querySelectorAll('${nodeSel} .nbtn[data-act]')).map(b => b.disabled), note: document.querySelector('${nodeSel} .nnote').textContent })`);
  check('S4 导出期间：两个导出按钮禁用并显示“正在导出…”，完成后恢复按钮并显示成功提示',
    sizeBack && busyDone && !!busyRes.probe && busyRes.probe.note === '正在导出…' && busyRes.probe.disabled.length === 2 && busyRes.probe.disabled.every(Boolean) && busyRes.btns.every(d => d === false) && busyRes.note === '已导出图集：512×256 px · 透明背景',
    `导出中：提示="${busyRes.probe ? busyRes.probe.note : '?'}" 禁用=${JSON.stringify(busyRes.probe ? busyRes.probe.disabled : null)}；完成后禁用=${JSON.stringify(busyRes.btns)}`);

  /* ---- 9.5 Cancel export: "Export cancelled" notice, nothing written, graph unchanged ---- */
  const snapBeforeCancel = await cdp.evaluate(`window.__tc.snapshot()`);
  await cdp.evaluate(`(() => { window.__pickSaveArgs = []; window.__tilecropperTestHooks = { pickSavePath: (o) => { window.__pickSaveArgs.push({ defaultPath: o && o.defaultPath, filters: o && o.filters }); return null; } }; })()`);
  await clickExport('sheet');
  const cancelDone = await waitFor(`document.querySelector('${nodeSel} .nnote').textContent === '已取消导出'`);
  const cancelRes = await cdp.evaluate(`({ note: document.querySelector('${nodeSel} .nnote').textContent, args: window.__pickSaveArgs, btns: Array.from(document.querySelectorAll('${nodeSel} .nbtn[data-act]')).map(b => b.disabled), fileDefault: window.__tc.readMemBytes('tilecropper_atlas_128x64.png'), fileCancel: window.__tc.readMemBytes('F:/tmp/s4_cancel.png'), snap: window.__tc.snapshot() })`);
  check('S4 取消导出：提示“已取消导出”，不写文件、图不变、按钮恢复',
    cancelDone && cancelRes.note === '已取消导出' && cancelRes.args.length === 1 && cancelRes.args[0].defaultPath === 'tilecropper_atlas_128x64.png' && cancelRes.fileDefault === null && cancelRes.fileCancel === null && cancelRes.snap === snapBeforeCancel && cancelRes.btns.every(d => d === false),
    `提示="${cancelRes.note}" 默认名未写=${cancelRes.fileDefault === null} 图未变=${cancelRes.snap === snapBeforeCancel} 按钮禁用=${JSON.stringify(cancelRes.btns)}`);

  /* ---- 9.6 Write failure: "Export failed: <reason>" notice, no alert, buttons restored ---- */
  await cdp.evaluate(`(() => { window.__alertCount = 0; window.alert = function () { window.__alertCount++; }; window.__tilecropperTestHooks = { pickSavePath: () => { throw new Error('磁盘已满'); } }; })()`);
  await clickExport('sheet');
  const failDone = await waitFor(`document.querySelector('${nodeSel} .nnote').textContent === '导出失败：磁盘已满'`);
  const failRes = await cdp.evaluate(`({ note: document.querySelector('${nodeSel} .nnote').textContent, btns: Array.from(document.querySelectorAll('${nodeSel} .nbtn[data-act]')).map(b => b.disabled), alertCount: window.__alertCount })`);
  check('S4 写入失败：提示“导出失败：磁盘已满”，不弹 alert，按钮恢复',
    failDone && failRes.note === '导出失败：磁盘已满' && failRes.alertCount === 0 && failRes.btns.every(d => d === false),
    `提示="${failRes.note}" alert=${failRes.alertCount} 按钮禁用=${JSON.stringify(failRes.btns)}`);

  /* ---- 9.7 Background/foreground terrains not connected (blank sample): clear failure reason, no save dialog ---- */
  await selectSample('blank');
  const blankOk = await waitFor(`window.__tc.G.nodes.length === 4 && window.__tc.getState().compiled && !window.__tc.getState().compiled.atlas`);
  const blankAtlasId = await cdp.evaluate(`window.__tc.G.nodes.find(n => n.type === 'atlasout').id`);
  const blankSel = `.node[data-id="${blankAtlasId}"]`;
  await cdp.evaluate(`(() => { window.__pickSaveArgs = []; window.__tilecropperTestHooks = { pickSavePath: (o) => { window.__pickSaveArgs.push({ defaultPath: o && o.defaultPath }); return 'F:/tmp/s4_blank.png'; } }; })()`);
  await cdp.evaluate(`document.querySelector('${blankSel} .nbtn[data-act="sheet"]').click()`);
  const noAtlasDone = await waitFor(`document.querySelector('${blankSel} .nnote').textContent === '导出失败：请先给图集输出连上背景与前景地形'`);
  const noAtlasRes = await cdp.evaluate(`({ note: document.querySelector('${blankSel} .nnote').textContent, args: window.__pickSaveArgs, btns: Array.from(document.querySelectorAll('${blankSel} .nbtn[data-act]')).map(b => b.disabled), file: window.__tc.readMemBytes('F:/tmp/s4_blank.png') })`);
  check('S4 未连接背景/前景地形：提示“导出失败：请先给图集输出连上背景与前景地形”，不弹保存对话框、按钮恢复',
    blankOk && noAtlasDone && noAtlasRes.note === '导出失败：请先给图集输出连上背景与前景地形' && noAtlasRes.args.length === 0 && noAtlasRes.file === null && noAtlasRes.btns.every(d => d === false),
    `提示="${noAtlasRes.note}" 保存对话框调用=${noAtlasRes.args.length} 按钮禁用=${JSON.stringify(noAtlasRes.btns)}`);

  await cdp.evaluate(`delete window.__tilecropperTestHooks;`);
}

// ============ 9.8 U2 full layout pass and visual refinement checks ============
{
  await appFresh();
  const u2 = await cdp.evaluate(`(() => {
    const rs = getComputedStyle(document.documentElement);
    const v = n => rs.getPropertyValue(n).trim();
    const tokens = {};
    ['--bg-canvas', '--bg-panel', '--bg-node', '--bg-slot', '--border', '--border-strong', '--text', '--text-muted', '--accent', '--slider-track', '--slider-active', '--slider-thumb', '--c-terrain', '--c-terrain-dot', '--c-mask', '--c-mask-dot', '--c-trans', '--c-trans-dot', '--c-tex', '--c-tex-dot', '--c-out', '--c-out-dot'].forEach(k => { tokens[k] = v(k); });
    const rules = []; try { Array.from(document.styleSheets[0].cssRules).forEach(r => rules.push(r.cssText)); } catch (e) {}
    const has = s => rules.some(r => r.indexOf(s) >= 0);
    const nodes = Array.from(document.querySelectorAll('.node'));
    const by = t => nodes.find(n => n.querySelector('.nt').textContent === t);
    const mapout = by('地图输出'), blend = by('掩码混合'), shape = by('形状掩码');
    const sel = shape ? shape.querySelector('select') : null, wrap = sel ? sel.closest('.selwrap') : null, chev = wrap ? wrap.querySelector('svg.chev') : null;
    const chk = mapout ? mapout.querySelector('.chk .box') : null, chkcs = chk ? getComputedStyle(chk) : null;
    const nbtnEl = document.querySelector('.node .nbtn:not(.pri):not(.danger)');
    const nbtncs = nbtnEl ? getComputedStyle(nbtnEl) : null;
    const bodyText = document.body.innerText || '';
    const emoji = /[\\u{1F000}-\\u{1FAFF}\\u{1F300}-\\u{1F5FF}\\u{1F600}-\\u{1F64F}\\u{1F900}-\\u{1F9FF}]/u.test(bodyText);
    const graphCs = getComputedStyle(document.getElementById('graph'));
    return {
      tokens: tokens, emoji: emoji,
      graphBg: graphCs.backgroundColor, graphImg: graphCs.backgroundImage,
      rules: {
        sliderTrack: has('::-webkit-slider-runnable-track') && has('height: 3px') && has('--slider-active: #56789E') && has('--slider-thumb: #C8CDD6'),
        rangeThumb: has('::-webkit-slider-thumb') && has('width: 10px'),
        toggle: has('.chk .box') && has('width: 28px') && has('height: 16px') && has('border-radius: 3px'),
        atlSlot: has('.atl-grid .slot') && has('fill: #1B1D23'),
      },
      sel: sel ? { h: sel.offsetHeight, bg: getComputedStyle(sel).backgroundColor, border: getComputedStyle(sel).borderTopColor, radius: getComputedStyle(sel).borderTopLeftRadius, wrap: !!wrap, chev: !!chev, chevW: chev ? chev.getAttribute('width') : '' } : null,
      chk: chkcs ? { w: chkcs.width, h: chkcs.height, radius: chkcs.borderTopLeftRadius, bg: chkcs.backgroundColor } : null,
      nbtn: nbtnEl ? { h: nbtnEl.offsetHeight, bg: nbtncs.backgroundColor, border: nbtncs.borderTopColor } : null,
      nodeNumMono: shape ? (function () { const el = shape.querySelector('input[type=number]'); return el ? getComputedStyle(el).textAlign : ''; })() : '',
      focusVar: v('--focus'),
    };
  })()`);
  const tk = u2.tokens;
  check('U2 设计变量（§7 去 AI 味调色板）：画布/面板/节点/槽位/边框/文本/强调/滑块/语义色全部落地',
    tk['--bg-canvas'] === '#15161A' && tk['--bg-panel'] === '#1B1D22' && tk['--bg-node'] === '#24262C' && tk['--bg-slot'] === '#191B20' &&
    tk['--border'] === '#2A2D35' && tk['--border-strong'] === '#353942' && tk['--text'] === '#D9DDE5' && tk['--text-muted'] === '#858C9A' && tk['--accent'] === '#4A73A8' &&
    tk['--slider-track'] === '#2B2E36' && tk['--slider-active'] === '#56789E' && tk['--slider-thumb'] === '#C8CDD6' &&
    tk['--c-terrain'] === '#4F735A' && tk['--c-terrain-dot'] === '#7BA388' && tk['--c-mask'] === '#6E4A52' && tk['--c-mask-dot'] === '#C08A95' &&
    tk['--c-trans'] === '#66523A' && tk['--c-trans-dot'] === '#C29B66' && tk['--c-tex'] === '#514761' && tk['--c-tex-dot'] === '#9C8BBC' &&
    tk['--c-out'] === '#663F3D' && tk['--c-out-dot'] === '#C9827C',
    `bg-canvas=${tk['--bg-canvas']} panel=${tk['--bg-panel']} node=${tk['--bg-node']} slot=${tk['--bg-slot']} border=${tk['--border']}/${tk['--border-strong']} text=${tk['--text']}/${tk['--text-muted']} accent=${tk['--accent']} 滑块=${tk['--slider-track']}/${tk['--slider-active']}/${tk['--slider-thumb']}`);
  check('画布底色 #15161A + 双层网格（#191B20 细网格 / #1E2026 粗网格）',
    u2.graphBg === 'rgb(21, 22, 26)' && u2.graphImg.includes('rgb(25, 27, 32)') && u2.graphImg.includes('rgb(30, 32, 38)'),
    `background-color=${u2.graphBg} 网格含 #191B20=${u2.graphImg.includes('rgb(25, 27, 32)')} 含 #1E2026=${u2.graphImg.includes('rgb(30, 32, 38)')}`);
  check('节点控件（§8）：下拉 28px 高 + #191B20 底 + #353942 边 + 12px 线性 chevron；滑块 3px 轨道 / #56789E 激活 / 10px #C8CDD6 滑块；开关为小矩形 28×16 r3；节点按钮 24px',
    !!u2.sel && u2.sel.h === 28 && u2.sel.bg === 'rgb(25, 27, 32)' && u2.sel.border === 'rgb(53, 57, 66)' && u2.sel.radius === '4px' && u2.sel.wrap && u2.sel.chev && u2.sel.chevW === '12' &&
    !!u2.chk && u2.chk.w === '28px' && u2.chk.h === '16px' && u2.chk.radius === '3px' &&
    u2.rules.sliderTrack && u2.rules.rangeThumb && u2.rules.toggle &&
    !!u2.nbtn && Math.round(u2.nbtn.h) === 24 && u2.nbtn.bg === 'rgb(35, 38, 45)' && u2.nbtn.border === 'rgb(53, 57, 66)',
    `下拉=${JSON.stringify(u2.sel)}；开关=${JSON.stringify(u2.chk)}；滑块规则=${u2.rules.sliderTrack}/${u2.rules.rangeThumb}；节点按钮=${JSON.stringify(u2.nbtn)}`);
  check('全局无彩色 emoji（随机种子 / 告警均改为 Tabler 线性 SVG 图标）', u2.emoji === false, `body 含 emoji=${u2.emoji}`);

  // Interface language switch in the top bar: .po catalogs (zh-CN base, en translation), real clicks,
  // document title and <html lang> sync, store persistence and reload restore.
  const lang0 = await cdp.evaluate(`(() => {
    const b = document.getElementById('btnLang'), m = document.getElementById('langMenu');
    const items = Array.from(m.querySelectorAll('.lang-item'));
    const r = b.getBoundingClientRect();
    const out = { inTop: !!b.closest('.topbar'), cls: b.className, text: b.textContent.replace(/\\s+/g, ' ').trim(), title: b.title, aria: b.getAttribute('aria-label'), expanded: b.getAttribute('aria-expanded'), hidden: m.hidden,
      icon: b.querySelector('svg') ? b.querySelector('svg').getAttribute('data-icon') : '', lang: window.__tc.getUi().lang, docLang: document.documentElement.lang, docTitle: document.title,
      i18n: window.__tc.i18n(), res: performance.getEntriesByType('resource').map(e => e.name).filter(n => /locales\\//.test(n)),
      items: items.map(el => ({ lang: el.dataset.lang, text: el.textContent.replace(/\\s+/g, ' ').trim(), selected: el.getAttribute('aria-selected'), disabled: el.disabled, on: el.classList.contains('on'), check: !!(el.querySelector('svg[data-icon="tabler:check"]')) })) };
    b.click();
    out.opened = !m.hidden; out.expandedAfter = b.getAttribute('aria-expanded'); out.menuRect = (() => { const q = m.getBoundingClientRect(); return { w: q.width, h: q.height, top: q.top, right: q.right }; })();
    out.btnRect = { right: r.right, bottom: r.bottom };
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    out.closedByEsc = m.hidden; out.expandedAfterEsc = b.getAttribute('aria-expanded');
    out.rules = (() => { const rules = []; try { Array.from(document.styleSheets[0].cssRules).forEach(x => rules.push(x.cssText)); } catch (e) {} return rules.some(x => x.indexOf('.lang-item') >= 0) && rules.some(x => x.indexOf('.lang-menu') >= 0); })();
    return out;
  })()`);
  check('顶栏界面语言选择：Ghost 按钮（Tabler language 图标 + 简体中文 + caret），下拉含简体中文（选中）与 English（可选），可开合 / Esc 关闭；启动加载 zh-CN.po',
    lang0.inTop && lang0.cls.includes('btn-ghost') && lang0.text.includes('简体中文') && lang0.title && lang0.aria && lang0.icon === 'tabler:language' &&
    lang0.hidden && lang0.expanded === 'false' && lang0.opened && lang0.expandedAfter === 'true' && lang0.menuRect.w >= 160 && lang0.menuRect.right <= lang0.btnRect.right + 1 && lang0.menuRect.top >= lang0.btnRect.bottom &&
    lang0.closedByEsc && lang0.expandedAfterEsc === 'false' &&
    lang0.lang === 'zh-CN' && lang0.docLang === 'zh-CN' && lang0.docTitle === 'TileCropper · 等距双网格地形编辑器' &&
    lang0.i18n.locale === 'zh-CN' && lang0.i18n.size === 287 && lang0.res.some(n => /locales\/zh-CN\.po$/.test(n)) &&
    lang0.items.length === 2 && lang0.items[0].lang === 'zh-CN' && lang0.items[0].selected === 'true' && lang0.items[0].on && lang0.items[0].check && !lang0.items[0].disabled &&
    lang0.items[1].lang === 'en' && !lang0.items[1].disabled && !lang0.items[1].on && lang0.items[1].text.includes('English') && !lang0.items[1].text.includes('即将支持') && lang0.rules,
    `按钮="${lang0.text}" icon=${lang0.icon} 菜单 ${Math.round(lang0.menuRect.w)}×${Math.round(lang0.menuRect.h)} 开合=${lang0.opened}/${lang0.expandedAfter} Esc关闭=${lang0.closedByEsc} 选项=${JSON.stringify(lang0.items)} i18n=${JSON.stringify(lang0.i18n)} 资源=${lang0.res.join(',')}`);

  // Real mouse click on the English option.
  const snapBeforeLang = await cdp.evaluate(`window.__tc.snapshot()`);
  await cdp.evaluate(`document.getElementById('btnLang').click()`);
  await sleep(80);
  const enItemPos = await cdp.evaluate(`(() => { const r = document.querySelector('#langMenu .lang-item[data-lang="en"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: enItemPos.x, y: enItemPos.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: enItemPos.x, y: enItemPos.y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: enItemPos.x, y: enItemPos.y, button: 'left', buttons: 0, clickCount: 1 });
  const enReady = await waitFor(`window.__tc.getUi().lang === 'en' && document.documentElement.lang === 'en' && document.title === 'TileCropper · Isometric Dual-Grid Terrain Editor'`);
  await sleep(250);
  const enUi = await cdp.evaluate(`(() => {
    const cjk = /[\\u4e00-\\u9fff]/;
    const txt = el => el ? el.textContent.replace(/\\s+/g, ' ').trim() : '';
    const nodeTitles = Array.from(document.querySelectorAll('.node .nt')).map(e => e.textContent);
    const insp = document.getElementById('panelInspector');
    const save = document.getElementById('sbSave');
    return {
      lang: window.__tc.getUi().lang, docLang: document.documentElement.lang, title: document.title, cur: txt(document.getElementById('langCur')),
      menuHidden: document.getElementById('langMenu').hidden, expanded: document.getElementById('btnLang').getAttribute('aria-expanded'),
      addText: txt(document.getElementById('btnAdd')), fitText: txt(document.getElementById('btnFit')), saveText: txt(document.getElementById('btnSave')), tabText: txt(document.getElementById('tabInspector')),
      opt0: document.getElementById('selSample').options[0].textContent, placeholder: document.getElementById('menuSearch').getAttribute('placeholder'),
      addTitle: document.getElementById('btnAdd').getAttribute('title'), statusText: txt(document.getElementById('status')), sbHover: txt(document.getElementById('sbHover')),
      sbNodes: txt(document.getElementById('sbNodes')), sbSave: txt(save),
      nodeTitles: nodeTitles, nodeTitlesClean: nodeTitles.length > 0 && nodeTitles.every(x => !cjk.test(x)),
      inspClean: !!insp && insp.textContent.length > 0 && !cjk.test(insp.textContent), inspText: txt(insp).slice(0, 120),
      i18n: window.__tc.i18n(), snap: window.__tc.snapshot(),
      res: performance.getEntriesByType('resource').map(e => e.name).filter(n => /locales\\//.test(n)),
      stored: (() => { try { return JSON.parse(localStorage.getItem('tilecropper.store.v3') || '{}').lang || ''; } catch (e) { return ''; } })(),
      selected: Array.from(document.querySelectorAll('#langMenu .lang-item')).map(el => ({ lang: el.dataset.lang, on: el.classList.contains('on'), selected: el.getAttribute('aria-selected') })),
    };
  })()`);
  check('界面语言切换（English）：真实鼠标点击下拉项，加载 en.po，顶栏 / 节点标题 / 检查器 / 状态栏 / 提示文本全部切换为英文且图数据不变',
    enReady && enUi.lang === 'en' && enUi.docLang === 'en' && enUi.title === 'TileCropper · Isometric Dual-Grid Terrain Editor' && enUi.cur === 'English' && enUi.menuHidden && enUi.expanded === 'false' &&
    enUi.addText === 'Add Node' && enUi.fitText === 'Fit View' && enUi.saveText === 'Save' && enUi.tabText === 'Inspector' &&
    enUi.opt0 === 'Current project · Load sample…' && enUi.placeholder === 'Search nodes… (e.g. terrain, mask, layer)' && enUi.addTitle === 'Add a node (or right-click / double-click empty canvas)' &&
    enUi.statusText === 'Move the pointer over the map cells or mask tiles for details' && enUi.sbHover === 'Ready' && /^Nodes \d+ · Links \d+$/.test(enUi.sbNodes) && ['Saved', 'Unsaved', 'Saving…'].includes(enUi.sbSave) &&
    enUi.nodeTitlesClean && enUi.inspClean && enUi.i18n.locale === 'en' && enUi.i18n.size === 287 && enUi.res.some(n => /locales\/en\.po$/.test(n)) &&
    enUi.snap === snapBeforeLang && enUi.stored === 'en' && enUi.selected[0].lang === 'zh-CN' && !enUi.selected[0].on && enUi.selected[1].on && enUi.selected[1].selected === 'true',
    `lang=${enUi.lang}/${enUi.docLang} title="${enUi.title}" 按钮=${enUi.addText}/${enUi.fitText}/${enUi.saveText} 选项="${enUi.opt0}" 占位="${enUi.placeholder}" 状态="${enUi.statusText}" 节点=${enUi.sbNodes} 节点标题=${enUi.nodeTitles.slice(0, 4).join(' | ')} 图未变=${enUi.snap === snapBeforeLang} i18n=${JSON.stringify(enUi.i18n)} 资源=${enUi.res.join(',')}`);

  // English UI at the 1024x640 minimum window must not overflow the top bar.
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 640, deviceScaleFactor: 1, mobile: false });
  await sleep(250);
  const enNarrow = await cdp.evaluate(`(() => { const tb = document.querySelector('.topbar'); const last = tb.querySelector('#btnCollapse').getBoundingClientRect(); return { sw: tb.scrollWidth, cw: tb.clientWidth, lastRight: last.right, vw: window.innerWidth }; })()`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await sleep(250);
  check('英文界面 1024×640 最小窗口：顶栏无横向溢出（全部按钮在视口内）',
    enNarrow.sw <= enNarrow.cw + 1 && enNarrow.lastRight <= enNarrow.vw + 1,
    `scrollWidth=${enNarrow.sw} clientWidth=${enNarrow.cw} 末按钮右缘=${enNarrow.lastRight.toFixed(1)} 视口=${enNarrow.vw}`);

  // Reload: boot reads lang=en from the store and renders English from the first frame.
  await cdp.send('Page.navigate', { url: baseUrl + '/' });
  const reloadReady = await waitFor(`!!(window.__tc && document.documentElement.dataset.ready === '1' && window.__tc.getUi().lang === 'en')`, 10000);
  await sleep(300);
  const enReload = await cdp.evaluate(`(() => { const cjk = /[\\u4e00-\\u9fff]/; const titles = Array.from(document.querySelectorAll('.node .nt')).map(e => e.textContent); return { lang: window.__tc.getUi().lang, docLang: document.documentElement.lang, title: document.title, cur: document.getElementById('langCur').textContent, add: document.getElementById('btnAdd').textContent.trim(), titlesClean: titles.length > 0 && titles.every(x => !cjk.test(x)), inspClean: !cjk.test(document.getElementById('panelInspector').textContent) }; })()`);
  check('语言持久化：刷新后从 store 读取 lang=en，首屏即以英文渲染（标题 / 按钮 / 节点 / 检查器）',
    reloadReady && enReload.lang === 'en' && enReload.docLang === 'en' && enReload.title === 'TileCropper · Isometric Dual-Grid Terrain Editor' && enReload.cur === 'English' && enReload.add === 'Add Node' && enReload.titlesClean && enReload.inspClean,
    `lang=${enReload.lang}/${enReload.docLang} title="${enReload.title}" 按钮=${enReload.add} 语言按钮=${enReload.cur} 节点全英文=${enReload.titlesClean} 检查器全英文=${enReload.inspClean}`);

  // Switch back to Simplified Chinese with real mouse clicks.
  await cdp.evaluate(`document.getElementById('btnLang').click()`);
  await sleep(80);
  const zhItemPos = await cdp.evaluate(`(() => { const r = document.querySelector('#langMenu .lang-item[data-lang="zh-CN"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: zhItemPos.x, y: zhItemPos.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: zhItemPos.x, y: zhItemPos.y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: zhItemPos.x, y: zhItemPos.y, button: 'left', buttons: 0, clickCount: 1 });
  const zhBack = await waitFor(`window.__tc.getUi().lang === 'zh-CN' && document.documentElement.lang === 'zh-CN' && document.title === 'TileCropper · 等距双网格地形编辑器'`);
  await sleep(250);
  const zhUi = await cdp.evaluate(`(() => { const cjk = /[\\u4e00-\\u9fff]/; const titles = Array.from(document.querySelectorAll('.node .nt')).map(e => e.textContent); return { lang: window.__tc.getUi().lang, docLang: document.documentElement.lang, title: document.title, cur: document.getElementById('langCur').textContent, add: document.getElementById('btnAdd').textContent.trim(), tab: document.getElementById('tabInspector').textContent.trim(), placeholder: document.getElementById('menuSearch').getAttribute('placeholder'), titlesZh: titles.filter(x => cjk.test(x)).length, titles: titles.length, inspHasZh: cjk.test(document.getElementById('panelInspector').textContent), stored: (() => { try { return JSON.parse(localStorage.getItem('tilecropper.store.v3') || '{}').lang || ''; } catch (e) { return ''; } })() }; })()`);
  check('界面语言切回简体中文：标题 / <html lang> / 顶栏 / 节点标题 / 检查器恢复中文并写回 store',
    zhBack && zhUi.lang === 'zh-CN' && zhUi.docLang === 'zh-CN' && zhUi.title === 'TileCropper · 等距双网格地形编辑器' && zhUi.cur === '简体中文' && zhUi.add === '添加节点' && zhUi.tab === '检查器' && zhUi.placeholder === '搜索节点…（如：地形、掩码、图层）' && zhUi.titlesZh === zhUi.titles && zhUi.inspHasZh && zhUi.stored === 'zh-CN',
    `lang=${zhUi.lang}/${zhUi.docLang} title="${zhUi.title}" 按钮=${zhUi.add}/${zhUi.tab} 占位="${zhUi.placeholder}" 中文节点标题=${zhUi.titlesZh}/${zhUi.titles} 检查器含中文=${zhUi.inspHasZh} stored=${zhUi.stored}`);

  // Danger button in use: the paint mask "Clear" button uses #5A3535 / #7A4646 / #F0D6D6
  const paintId2 = await addNodeViaMenu('手绘', '手绘掩码');
  const danger = await cdp.evaluate(`(() => {
    const n = document.querySelector('.node[data-id="${paintId2}"]');
    const b = Array.from(n.querySelectorAll('.nbtn')).find(e => e.textContent.trim() === '清空');
    const other = Array.from(n.querySelectorAll('.nbtn')).find(e => e.textContent.trim() === '填满');
    if (!b) return null;
    const cs = getComputedStyle(b), os = other ? getComputedStyle(other) : null;
    return { cls: b.className, bg: cs.backgroundColor, border: cs.borderTopColor, color: cs.color, otherBg: os ? os.backgroundColor : '' };
  })()`);
  check('Danger 按钮实装（手绘掩码「清空」）：#5A3535 底 + #7A4646 边 + #F0D6D6 文字，与普通节点按钮区分',
    !!danger && danger.cls.includes('danger') && danger.bg === 'rgb(90, 53, 53)' && danger.border === 'rgb(122, 70, 70)' && danger.color === 'rgb(240, 214, 214)' && danger.otherBg === 'rgb(35, 38, 45)',
    `清空=${danger ? danger.bg + ' / ' + danger.border + ' / ' + danger.color : '无'}；填满=${danger ? danger.otherBg : '无'}`);

  // Disabled state and keyboard focus-visible
  await appFresh();
  const dis = await cdp.evaluate(`(() => { const b = document.getElementById('btnUndo'); const cs = getComputedStyle(b); return { disabled: b.disabled, opacity: cs.opacity, cursor: cs.cursor }; })()`);
  check('按钮禁用态：opacity 0.42 + cursor not-allowed（初始撤销按钮禁用）',
    dis.disabled && Math.abs(parseFloat(dis.opacity) - 0.42) <= 0.01 && dis.cursor === 'not-allowed', `disabled=${dis.disabled} opacity=${dis.opacity} cursor=${dis.cursor}`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  await sleep(80);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  await sleep(120);
  const foc = await cdp.evaluate(`(() => { const el = document.activeElement; if (!el) return null; const cs = getComputedStyle(el); return { id: el.id || el.tagName, visible: el.matches(':focus-visible'), outlineW: cs.outlineWidth, outlineStyle: cs.outlineStyle, outlineColor: cs.outlineColor, offset: cs.outlineOffset }; })()`);
  check('键盘可达与焦点环：Tab 聚焦顶栏按钮时显示 focus-visible（2px solid #6B8FC4，offset 1px）',
    !!foc && foc.visible && foc.outlineW === '2px' && foc.outlineStyle === 'solid' && foc.outlineColor === 'rgb(107, 143, 196)' && foc.offset === '1px',
    `焦点=${foc ? foc.id : '无'} focus-visible=${foc ? foc.visible : false} outline=${foc ? foc.outlineW + ' ' + foc.outlineStyle + ' ' + foc.outlineColor + ' / ' + foc.offset : ''}`);

  // Preview layout values (75-80% width + vertical centering): modes 0 / 1 / 2
  const giU2 = await glInfo();
  const l0 = appLayout(giU2.W, giU2.H, 0, 1), l1 = appLayout(giU2.W, giU2.H, 1, 1), l2 = appLayout(giU2.W, giU2.H, 2, 1);
  const span0 = (l0.atl[0] + 2 * l0.atl[2]) - (l0.map[0] - 4 * l0.map[2]);
  const w1 = 4 * l1.atl[2], w2 = 8 * l2.map[2];
  const cyOk = Math.abs((l0.map[1] + 2 * l0.map[2]) - giU2.H / 2) <= 1 && Math.abs(l0.atl[1] - giU2.H / 2) <= 1 && Math.abs(l1.atl[1] - giU2.H / 2) <= 1 && Math.abs((l2.map[1] + 2 * l2.map[2]) - giU2.H / 2) <= 1;
  check('预览布局：三种视图内容宽度均占视口 78%~80%，整体垂直居中（变换对比 = 地图 + 箭头 + 16 掩码矩阵）',
    span0 / giU2.W >= 0.78 && span0 / giU2.W <= 0.80 && w1 / giU2.W >= 0.78 && w1 / giU2.W <= 0.80 && w2 / giU2.W >= 0.78 && w2 / giU2.W <= 0.80 && cyOk,
    `模式0=${(span0 / giU2.W * 100).toFixed(1)}% 模式1=${(w1 / giU2.W * 100).toFixed(1)}% 模式2=${(w2 / giU2.W * 100).toFixed(1)}% 垂直居中=${cyOk}（画布 ${giU2.rw.toFixed(0)}×${giU2.rh.toFixed(0)} CSS px）`);
  await shot('u2_app_final.png');
}

// ============ 10. No console errors ============
check('控制台无报错', consoleErrors.length === 0, consoleErrors.join('；') || '无异常与 console.error');

// ============ Summary output ============
const pass = results.filter((r) => r.status === '通过').length;
const fail = results.length - pass;
fs.writeFileSync(path.join(outDir, 'e2e_browser.json'), JSON.stringify({ stage: '0.3.0', time: new Date().toISOString(), pass, fail, results }, null, 2));
console.log(`\n0.3.0 浏览器验收（含 S4+U1+U2.1 回归）：${pass} 通过 / ${fail} 失败`);

cdp.close();
child.kill();
server.close();
process.exit(fail ? 1 : 0);
