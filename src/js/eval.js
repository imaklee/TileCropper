// Graph evaluation: mask generators and compile() (graph -> slots / map / atlas / warnings).
import { REF_ROWS, DEF_TRANS, DEF_TEX, SIZES } from './config.js';
import { G, getNode, linkTo, pinDef } from './graph.js';
import { t } from './i18n.js';

export function maskFor(i) {
  const m = new Uint8Array(25);
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
    let v = 0;
    if (i === 0) v = (REF_ROWS[y] >> x) & 1;
    if (i === 1) v = (x - y >= 0 && x - y <= 1) ? 1 : 0;
    if (i === 2) v = (Math.abs(x - 2) < 0.6 || Math.abs(y - 2) < 0.6) ? 1 : 0;
    if (i === 3) v = (Math.abs(x - 2) + Math.abs(y - 2) <= 1.6) ? 1 : 0;
    if (i === 4) v = (x + y) % 2 === 0 ? 1 : 0;
    if (i === 5) v = (x === 0 || x === 4 || y === 0 || y === 4) ? 1 : 0;
    m[y * 5 + x] = v;
  }
  return m;
}

export function rng(seed) {
  let a = (seed * 7919 + 13) | 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function noiseMask(seed, cover, smooth) {
  const r = rng(seed);
  let h = [], i, x, y, p;
  for (i = 0; i < 25; i++) h.push(r());
  for (p = 0; p < smooth; p++) {
    const nh = h.slice();
    for (y = 0; y < 5; y++) for (x = 0; x < 5; x++) {
      let s = 0, c = 0, dx, dy;
      for (dy = -1; dy <= 1; dy++) for (dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && xx < 5 && yy >= 0 && yy < 5) { s += h[yy * 5 + xx]; c++; }
      }
      nh[y * 5 + x] = s / c;
    }
    h = nh;
  }
  const order = h.map(function (v, k) { return k; }).sort(function (a, b) { return h[a] - h[b] || a - b; });
  const m = new Uint8Array(25), cnt = Math.round(cover * 25);
  for (i = 0; i < cnt; i++) m[order[i]] = 1;
  return m;
}

/** Evaluates the graph and returns everything the preview and exporters need. */
export function compile() {
  const cache = {}, warns = {};
  function warn(n, msg) { (warns[n.id] = warns[n.id] || []).push(msg); }
  function input(n, pid, required) {
    const l = linkTo(n.id, pid);
    if (!l) {
      if (required) warn(n, t('未连接「%s」', t(pinDef(n, pid, 'in').label)));
      return undefined;
    }
    return val(getNode(l.a));
  }
  function val(n) {
    if (cache[n.id] !== undefined) return cache[n.id];
    const v = evalNode(n);
    cache[n.id] = v;
    return v;
  }
  function fillMap(v) { const a = new Int16Array(25); for (let i = 0; i < 25; i++) a[i] = v; return a; }

  function evalNode(n) {
    const d = n.data;
    let i;
    switch (n.type) {
      case 'terrain': return n.id;
      case 'shape':   return maskFor(d.shape);
      case 'noise':   return noiseMask(d.seed, d.cover, d.smooth);
      case 'paint':   return Uint8Array.from(d.cells);
      case 'maskop': {
        const A = input(n, 'a', true) || new Uint8Array(25);
        let B = d.op === 4 ? null : input(n, 'b', true);
        B = B || new Uint8Array(25);
        const m = new Uint8Array(25);
        for (i = 0; i < 25; i++) {
          const a = A[i], b = B[i];
          m[i] = d.op === 0 ? (a | b) : d.op === 1 ? (a & b) : d.op === 2 ? (a & (b ^ 1)) : d.op === 3 ? (a ^ b) : (a ^ 1);
        }
        return m;
      }
      case 'fill': {
        const tt = input(n, 't', true);
        return fillMap(tt === undefined ? -1 : tt);
      }
      case 'layer': {
        const base = input(n, 'base', true), tt = input(n, 't', true), mk = input(n, 'mask', true);
        const out = base ? Int16Array.from(base) : fillMap(-1);
        if (tt !== undefined && mk) for (i = 0; i < 25; i++) if (mk[i]) out[i] = tt;
        return out;
      }
      case 'blend': {
        const bg = input(n, 'bg', true), fg = input(n, 'fg', true), mm = input(n, 'mask', true);
        const o2 = new Int16Array(25);
        for (i = 0; i < 25; i++) {
          const f = fg === undefined ? -1 : fg, b2 = bg === undefined ? -1 : bg;
          o2[i] = (mm && mm[i]) ? f : b2;
        }
        return o2;
      }
      case 'trans': return { real: d.real, blendW: d.blendW, wobble: d.wobble, hDepth: d.hDepth, edgeFx: d.edgeFx };
      case 'tex':   return { noiseScale: d.noiseScale, bump: d.bump };
    }
    return null;
  }

  // Evaluate every node so dangling nodes still get thumbnails and warnings.
  G.nodes.forEach(function (n) { if (n.type !== 'mapout' && n.type !== 'atlasout') val(n); });

  const res = { slots: [], map: null, atlas: null, mapNote: '', atlasNote: '', warns: warns, cache: cache, over: false };
  let firstTerrain = null;
  G.nodes.forEach(function (n) { if (n.type === 'terrain' && (!firstTerrain || n.id < firstTerrain.id)) firstTerrain = n; });

  const mapOut = G.nodes.filter(function (n) { return n.type === 'mapout'; })[0];
  const atlasOut = G.nodes.filter(function (n) { return n.type === 'atlasout'; })[0];

  function styleOf(n) {
    const tr = input(n, 'trans', false), tx = input(n, 'tex', false);
    return Object.assign({}, DEF_TRANS, tr || {}, DEF_TEX, tx || {});
  }

  const used = {};
  let mapRefs = null, mapStyle = null;
  if (!mapOut) res.mapNote = t('画布里没有「地图输出」节点');
  else {
    const lm = linkTo(mapOut.id, 'map');
    if (!lm) res.mapNote = t('把一个「地图」连到「地图输出」');
    else { mapRefs = val(getNode(lm.a)); mapStyle = styleOf(mapOut); }
  }
  let fgId, bgId, atlasStyle = null;
  if (!atlasOut) res.atlasNote = t('画布里没有「16 掩码图集输出」节点');
  else {
    const lb = linkTo(atlasOut.id, 'bg'), lf = linkTo(atlasOut.id, 'fg');
    if (!lb || !lf) res.atlasNote = t('给图集输出连上「背景」和「前景」地形');
    else { bgId = val(getNode(lb.a)); fgId = val(getNode(lf.a)); atlasStyle = styleOf(atlasOut); }
  }
  if (!firstTerrain && (mapRefs || atlasStyle)) {
    res.mapNote = res.mapNote || t('还没有「地形」节点'); res.atlasNote = res.atlasNote || t('还没有「地形」节点');
    mapRefs = null; atlasStyle = null;
  }
  if (mapRefs) for (let i = 0; i < 25; i++) used[mapRefs[i] >= 0 ? mapRefs[i] : firstTerrain.id] = 1;
  if (atlasStyle) { used[bgId] = 1; used[fgId] = 1; }

  const ids = Object.keys(used).map(Number).sort(function (a, b) { return a - b; });
  const slotOf = {};
  ids.forEach(function (id, k) {
    const tn2 = getNode(id), slot = Math.min(k, 7);
    if (k > 7) res.over = true;
    slotOf[id] = slot;
    if (k <= 7) res.slots[k] = { nodeId: id, kind: tn2.data.kind, color: tn2.data.color };
  });

  if (mapRefs) {
    const lat = new Uint8Array(25);
    for (let j = 0; j < 25; j++) lat[j] = slotOf[mapRefs[j] >= 0 ? mapRefs[j] : firstTerrain.id];
    res.map = { lat: lat, style: mapStyle, cut: mapOut.data.cut, label: mapOut.data.label };
  }
  if (atlasStyle) {
    res.atlas = { fg: slotOf[fgId], bg: slotOf[bgId], style: atlasStyle, size: SIZES[atlasOut.data.size], cut: atlasOut.data.cut, label: atlasOut.data.label };
  }
  return res;
}
