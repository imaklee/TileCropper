// S4 fidelity comparison (`npm run test:parity`): headless Chrome loads the v3 prototype and the refactored build,
// exports atlas PNG and tile ZIP for the reference (ref) and biome (biome + 16-mask atlas output) samples at 128 and 256 sizes,
// decodes and compares pixels byte by byte (must differ by 0 bytes), and checks file names and masks.
// The prototype side captures download bytes by patching URL.createObjectURL / HTMLAnchorElement.prototype.click;
// the refactored side sets a path via window.__tilecropperTestHooks.pickSavePath and reads the in-memory file table.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { launchHeadlessChrome } from './cdp.mjs';
import { decodePng, parseZip } from './formats.mjs';
import { G, addNode, addLink, snapshot } from '../src/js/graph.js';
import { buildSample } from '../src/js/samples.js';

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
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.ttf': 'font/ttf' };
const BLANK_HTML = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>parity blank</title></head><body></body></html>';

fs.mkdirSync(outDir, { recursive: true });

/* ---- Builds the "biome + 16-mask atlas output" graph snapshot (both builds load the same snapshot) ---- */
buildSample('biome');
{
  const ts = G.nodes.filter((n) => n.type === 'terrain');
  const tr = G.nodes.find((n) => n.type === 'trans');
  const tx = G.nodes.find((n) => n.type === 'tex');
  const ao = addNode('atlasout', 1400, 640, { size: 1 });
  const linksOk = [
    addLink(ts[0].id, 'out', ao.id, 'bg'),
    addLink(ts[4].id, 'out', ao.id, 'fg'),
    addLink(tr.id, 'out', ao.id, 'trans'),
    addLink(tx.id, 'out', ao.id, 'tex')
  ];
  if (!linksOk.every(Boolean)) throw new Error('构造生态区图集示例失败：连线被拒绝 ' + JSON.stringify(linksOk));
  if (G.nodes.length !== 21 || G.links.length !== 23) throw new Error(`生态区图集示例规模不符：nodes=${G.nodes.length} links=${G.links.length}`);
}
const BIOME_GRAPH = snapshot();

// Local static server: /proto/* -> doc/, /__blank -> blank page (for same-origin localStorage seeding), everything else -> src/
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/__blank') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(BLANK_HTML);
    return;
  }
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
const PROTO_URL = baseUrl + '/proto/terrain_tilecropper_v3.html';
const APP_URL = baseUrl + '/';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, status: ok ? '通过' : '失败', detail: detail || '' });
  console.log(`${ok ? '通过' : '失败'} | ${name}${detail ? ' | ' + detail : ''}`);
}

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-parity-'));
const { child, cdp } = await launchHeadlessChrome(chrome, { port: 9334, userDataDir, width: 1440, height: 920 });
const consoleErrors = [];
cdp.on((msg) => {
  if (msg.method === 'Runtime.exceptionThrown') consoleErrors.push('异常：' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') consoleErrors.push('console.error：' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
});
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });

async function waitFor(expr, timeoutMs = 20000, step = 120) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { if (await cdp.evaluate(expr)) return true; } catch { /* Navigating */ }
    await sleep(step);
  }
  return false;
}

async function gotoBlank() {
  await cdp.send('Page.navigate', { url: baseUrl + '/__blank' });
  const ok = await waitFor(`location.pathname === '/__blank' && document.readyState === 'complete'`, 8000);
  if (!ok) throw new Error('无法进入空白页');
}

const SIZE_INDEX = { 128: 1, 256: 2 };

/* ---- Prototype side ---- */
async function loadProto(sample) {
  await gotoBlank();
  if (sample === 'ref') {
    await cdp.evaluate(`(() => { const K = 'tilecropper.nodegraph.v3'; localStorage.removeItem(K); localStorage.removeItem(K + '.view'); localStorage.removeItem(K + '.pw'); })()`);
  } else {
    await cdp.evaluate(`(() => { const K = 'tilecropper.nodegraph.v3'; localStorage.setItem(K, ${JSON.stringify(BIOME_GRAPH)}); localStorage.removeItem(K + '.view'); localStorage.removeItem(K + '.pw'); })()`);
  }
  await cdp.send('Page.navigate', { url: PROTO_URL });
  const wantNodes = sample === 'ref' ? 8 : 21;
  const ok = await waitFor(`!!(window.__tc && window.__tc.getState().compiled && window.__tc.G.nodes.length === ${wantNodes})`);
  const atlasOk = await waitFor(`(() => { const C = window.__tc.getState().compiled; return !!(C && C.atlas); })()`);
  if (!ok || !atlasOk) throw new Error(`原型加载示例 ${sample} 失败`);
  await sleep(350);
  // Capture download: patch createObjectURL to record the Blob and anchor.click to record the download file name
  await cdp.evaluate(`(() => {
    window.__cap = { blob: null, name: null };
    URL.createObjectURL = function (blob) { window.__cap.blob = blob; return 'blob:parity-captured'; };
    URL.revokeObjectURL = function () {};
    HTMLAnchorElement.prototype.click = function () { window.__cap.name = this.download || null; };
  })()`);
}

async function protoSetSize(tw) {
  await cdp.evaluate(`(() => {
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
    const s = n.querySelector('select');
    s.value = ${JSON.stringify(String(SIZE_INDEX[tw]))};
    s.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const ok = await waitFor(`(() => { const C = window.__tc.getState().compiled; return !!(C && C.atlas && C.atlas.size === ${tw}); })()`);
  if (!ok) throw new Error(`原型切换尺寸 ${tw} 失败`);
}

async function protoExport(tw, act) {
  await protoSetSize(tw);
  const label = act === 'sheet' ? '导出图集 PNG' : '单图 ZIP';
  const noteWant = act === 'sheet' ? '已导出图集：' : '已导出 16 张单图：';
  await cdp.evaluate(`(() => {
    window.__cap.blob = null; window.__cap.name = null;
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
    const b = Array.from(n.querySelectorAll('.nbtn')).find(x => x.textContent === ${JSON.stringify(label)});
    if (!b) throw new Error('未找到导出按钮');
    b.click();
  })()`);
  const done = await waitFor(`(() => {
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
    const note = n && n.querySelector('.nnote') ? n.querySelector('.nnote').textContent : '';
    return note.indexOf(${JSON.stringify(noteWant)}) === 0 && !!window.__cap.blob && !!window.__cap.name;
  })()`, 30000);
  if (!done) throw new Error(`原型导出等待超时：${act} @${tw}`);
  const res = await cdp.evaluate(`(async () => {
    const u = new Uint8Array(await window.__cap.blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return { name: window.__cap.name, b64: btoa(s) };
  })()`);
  return { name: res.name, bytes: Buffer.from(res.b64, 'base64') };
}

/* ---- Refactored side ---- */
async function loadApp(sample) {
  await gotoBlank();
  await cdp.evaluate(`localStorage.removeItem('tilecropper.store.v3')`);
  if (sample === 'biome') {
    await cdp.evaluate(`localStorage.setItem('tilecropper.store.v3', JSON.stringify({ graph: ${JSON.stringify(BIOME_GRAPH)} }))`);
    await cdp.send('Page.navigate', { url: APP_URL });
  } else {
    await cdp.send('Page.navigate', { url: APP_URL + '?fresh=1' });
  }
  const wantNodes = sample === 'ref' ? 8 : 21;
  const ok = await waitFor(`!!(window.__tc && document.documentElement.dataset.ready === '1' && window.__tc.getState().compiled && window.__tc.G.nodes.length === ${wantNodes})`);
  const atlasOk = await waitFor(`(() => { const C = window.__tc.getState().compiled; return !!(C && C.atlas); })()`);
  if (!ok || !atlasOk) throw new Error(`重构版加载示例 ${sample} 失败`);
  await sleep(350);
}

async function appSetSize(tw) {
  await cdp.evaluate(`(() => {
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
    const s = n.querySelector('select');
    s.value = ${JSON.stringify(String(SIZE_INDEX[tw]))};
    s.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const ok = await waitFor(`(() => { const C = window.__tc.getState().compiled; return !!(C && C.atlas && C.atlas.size === ${tw}); })()`);
  if (!ok) throw new Error(`重构版切换尺寸 ${tw} 失败`);
}

async function appExport(tw, act) {
  await appSetSize(tw);
  const fileName = act === 'sheet'
    ? 'tilecropper_atlas_' + tw + 'x' + (tw / 2) + '.png'
    : 'tilecropper_tiles_' + tw + 'x' + (tw / 2) + '.zip';
  const memPath = 'F:/tmp/parity/' + fileName;
  const noteWant = act === 'sheet' ? '已导出图集：' : '已导出 16 张单图：';
  await cdp.evaluate(`(() => {
    window.__pickSaveArgs = [];
    window.__tilecropperTestHooks = { pickSavePath: (o) => { window.__pickSaveArgs.push({ defaultPath: o && o.defaultPath, filters: o && o.filters }); return ${JSON.stringify(memPath)}; } };
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
    const b = n.querySelector('.nbtn[data-act="${act}"]');
    if (!b) throw new Error('未找到导出按钮');
    b.click();
  })()`);
  const done = await waitFor(`(() => {
    const n = Array.from(document.querySelectorAll('.node')).find(e => e.querySelector('.nt').textContent === '16 掩码图集输出');
    const note = n && n.querySelector('.nnote') ? n.querySelector('.nnote').textContent : '';
    return note.indexOf(${JSON.stringify(noteWant)}) === 0;
  })()`, 30000);
  if (!done) throw new Error(`重构版导出等待超时：${act} @${tw}`);
  const res = await cdp.evaluate(`(() => {
    const u = window.__tc.readMemBytes(${JSON.stringify(memPath)});
    if (!u) return null;
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return { b64: btoa(s), args: window.__pickSaveArgs };
  })()`);
  if (!res) throw new Error(`重构版未写入导出文件：${memPath}`);
  return { defaultPath: res.args[0] && res.args[0].defaultPath, filters: res.args[0] && res.args[0].filters, bytes: Buffer.from(res.b64, 'base64') };
}

/* ---- Comparison ---- */
function diffBytes(a, b) {
  if (a.length !== b.length) return Math.max(a.length, b.length);
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

const cases = [];
let fatal = null;
try {
  for (const sample of ['ref', 'biome']) {
    const protoEx = {}, appEx = {};
    await loadProto(sample);
    for (const tw of [128, 256]) for (const act of ['sheet', 'zip']) protoEx[act + '_' + tw] = await protoExport(tw, act);
    await loadApp(sample);
    for (const tw of [128, 256]) for (const act of ['sheet', 'zip']) appEx[act + '_' + tw] = await appExport(tw, act);

    for (const tw of [128, 256]) {
      // Atlas
      const p = protoEx['sheet_' + tw], a = appEx['sheet_' + tw];
      const pPng = decodePng(p.bytes), aPng = decodePng(a.bytes);
      const pixDiff = diffBytes(pPng.data, aPng.data);
      const pngByteDiff = diffBytes(p.bytes, a.bytes);
      const atlasName = 'tilecropper_atlas_' + tw + 'x' + (tw / 2) + '.png';
      const nameOk = p.name === atlasName && a.defaultPath === p.name;
      check(`保真度 ${sample} · ${tw} 图集：解码像素逐字节一致（差异 0 字节）`,
        pPng.width === tw * 4 && pPng.height === tw * 2 && aPng.width === pPng.width && aPng.height === pPng.height && pixDiff === 0 && nameOk,
        `尺寸=${aPng.width}×${aPng.height} 像素差异=${pixDiff} 字节 原型PNG=${p.bytes.length} 字节 重构PNG=${a.bytes.length} 字节 PNG原始字节差异=${pngByteDiff} 文件名一致=${nameOk}（${a.defaultPath}）`);

      // Tile ZIP
      const pz = protoEx['zip_' + tw], az = appEx['zip_' + tw];
      const pZip = parseZip(pz.bytes), aZip = parseZip(az.bytes);
      const pNames = pZip.entries.map((e) => e.name), aNames = aZip.entries.map((e) => e.name);
      const namesOk = pZip.entries.length === 16 && aZip.entries.length === 16 && JSON.stringify(pNames) === JSON.stringify(aNames) && new Set(aNames).size === 16;
      let tilePixDiff = 0, dimsOk = true;
      for (let i = 0; i < Math.min(pZip.entries.length, aZip.entries.length); i++) {
        const pTile = decodePng(pZip.entries[i].data), aTile = decodePng(aZip.entries[i].data);
        if (pTile.width !== tw || pTile.height !== tw / 2 || aTile.width !== pTile.width || aTile.height !== pTile.height) dimsOk = false;
        tilePixDiff += diffBytes(pTile.data, aTile.data);
      }
      const zipByteDiff = diffBytes(pz.bytes, az.bytes);
      const zipName = 'tilecropper_tiles_' + tw + 'x' + (tw / 2) + '.zip';
      const zipNameOk = pz.name === zipName && az.defaultPath === pz.name;
      check(`保真度 ${sample} · ${tw} 单图 ZIP：16 条目文件名一致，每张单图解码像素逐字节一致（差异 0 字节）`,
        namesOk && dimsOk && tilePixDiff === 0 && zipNameOk && pZip.entries.length === 16 && aZip.entries.length === 16,
        `条目=${aZip.entries.length}/16 尺寸=${tw}×${tw / 2} 文件名一致=${namesOk} 16 张像素差异合计=${tilePixDiff} 字节 原型ZIP=${pz.bytes.length} 字节 重构ZIP=${az.bytes.length} 字节 ZIP原始字节差异=${zipByteDiff} 文件名一致=${zipNameOk}（${az.defaultPath}）`);

      cases.push({
        sample, size: tw,
        atlas: { protoName: p.name, appName: a.defaultPath, protoBytes: p.bytes.length, appBytes: a.bytes.length, width: aPng.width, height: aPng.height, pixelDiffBytes: pixDiff, pngByteDiff },
        zip: { protoName: pz.name, appName: az.defaultPath, protoBytes: pz.bytes.length, appBytes: az.bytes.length, entries: aZip.entries.length, names: aNames, tilePixelDiffBytes: tilePixDiff, zipByteDiff }
      });
    }
  }
} catch (err) {
  fatal = String(err && err.stack || err);
  check('保真度对照流程执行完成（无未捕获异常）', false, fatal.split('\n').slice(0, 3).join(' | '));
}

check('保真度对照控制台无报错', consoleErrors.length === 0, consoleErrors.join('；') || '无异常与 console.error');

const pass = results.filter((r) => r.status === '通过').length;
const fail = results.length - pass;
fs.writeFileSync(path.join(outDir, 'parity.json'), JSON.stringify({ stage: 'S4', time: new Date().toISOString(), pass, fail, cases, results, fatal }, null, 2));
console.log(`\nS4 保真度对照：${pass} 通过 / ${fail} 失败`);

cdp.close();
child.kill();
server.close();
process.exit(fail ? 1 : 0);
