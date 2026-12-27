// Constants, node definitions and export file names (mirrors sections 1 of the v3 prototype doc/terrain_tilecropper_v3.html).
// Node titles, descriptions, pin labels and option labels are Simplified Chinese message IDs translated at render time via t().

export const KINDS = ['草地', '泥土', '沙地', '岩石', '雪地', '浅水'];
export const KCOL = ['#5f8f42', '#b88a58', '#d9c38b', '#7f7a72', '#e8eff5', '#3d7fa6'];
export const REF_ROWS = [4, 29, 14, 8, 4]; // Reference grid rows: row y is a bitmask, column x is (REF_ROWS[y] >> x) & 1
export const SHAPES = ['参考图', '对角带', '十字带', '孤岛', '棋盘', '边框'];
export const OPS = ['并集  A ∪ B', '交集  A ∩ B', '差集  A − B', '异或  A ⊕ B', '反相  ¬A'];
export const SIZES = [64, 128, 256, 512];
export const PTYPES = { terrain: '地形', mask: '掩码', map: '地图', trans: '过渡', tex: '质感' };
export const CATS = { terrain: '地形', mask: '掩码', map: '地图', style: '样式', out: '输出' };
// Low-saturation semantic category dots; keep in sync with the --c-*-dot variables in app.css
export const CAT_DOT = { terrain: '#7BA388', mask: '#C08A95', map: '#7F9AB8', trans: '#C29B66', tex: '#9C8BBC', out: '#C9827C' };
export const DEF_TRANS = { real: 1, blendW: 0.22, wobble: 1.4, hDepth: 0.14, edgeFx: 0.7 };
export const DEF_TEX = { noiseScale: 6, bump: 1 };

function range(k, label, min, max, step, dec) {
  return { k, t: 'range', label, min, max, step, dec: dec == null ? 2 : dec };
}

export const DEFS = {
  terrain: {
    title: '地形', cat: 'terrain', menuCat: 'terrain', w: 214, kw: 'terrain grass dirt sand rock snow water 草 土 沙 岩 雪 水 材质',
    desc: '定义一种地表材质与颜色',
    ins: [], outs: [{ id: 'out', type: 'terrain', label: '地形' }],
    props: [{ k: 'kind', t: 'select', label: '材质', opts: KINDS }, { k: 'color', t: 'color', label: '颜色' }],
    init: function () { return { kind: 0, color: KCOL[0] }; }
  },
  shape: {
    title: '形状掩码', cat: 'mask', menuCat: 'mask', w: 214, kw: 'shape mask 形状 图案 参考图',
    desc: '预设图案：参考图、对角带、十字带……',
    ins: [], outs: [{ id: 'out', type: 'mask', label: '掩码' }],
    props: [{ k: 'shape', t: 'select', label: '图案', opts: SHAPES }], thumb: 'mask',
    init: function () { return { shape: 0 }; }
  },
  noise: {
    title: '噪声掩码', cat: 'mask', menuCat: 'mask', w: 224, kw: 'noise random 噪声 随机',
    desc: '按种子生成的随机斑块',
    ins: [], outs: [{ id: 'out', type: 'mask', label: '掩码' }],
    props: [{ k: 'seed', t: 'seed', label: '种子' }, range('cover', '覆盖率', 0.05, 0.95, 0.01), range('smooth', '平滑', 0, 3, 1, 0)], thumb: 'mask',
    init: function () { return { seed: 3, cover: 0.4, smooth: 1 }; }
  },
  paint: {
    title: '手绘掩码', cat: 'mask', menuCat: 'mask', w: 224, kw: 'paint draw 手绘 绘制',
    desc: '在节点里点击 / 拖动格点自己画',
    ins: [], outs: [{ id: 'out', type: 'mask', label: '掩码' }],
    props: [{ t: 'paint' }],
    init: function () { const c = []; for (let i = 0; i < 25; i++) c.push(0); return { cells: c }; }
  },
  maskop: {
    title: '掩码运算', cat: 'mask', menuCat: 'mask', w: 214, kw: 'op union intersect invert 并集 交集 差集 反相 运算',
    desc: '并集、交集、差集、异或、反相',
    ins: [{ id: 'a', type: 'mask', label: 'A' }, { id: 'b', type: 'mask', label: 'B', optional: true }],
    outs: [{ id: 'out', type: 'mask', label: '掩码' }],
    props: [{ k: 'op', t: 'select', label: '运算', opts: OPS }], thumb: 'mask',
    init: function () { return { op: 0 }; }
  },
  fill: {
    title: '填充', cat: 'map', menuCat: 'map', w: 200, kw: 'fill base 填充 底图 整张',
    desc: '整张地图铺同一种地形，作为底图',
    ins: [{ id: 't', type: 'terrain', label: '地形' }], outs: [{ id: 'out', type: 'map', label: '地图' }],
    props: [], thumb: 'map', init: function () { return {}; }
  },
  layer: {
    title: '图层', cat: 'map', menuCat: 'map', w: 214, kw: 'layer stack 图层 叠加 覆盖',
    desc: '在底图上，把掩码为 1 的格点换成某种地形',
    ins: [{ id: 'base', type: 'map', label: '底图' }, { id: 't', type: 'terrain', label: '地形' }, { id: 'mask', type: 'mask', label: '掩码' }],
    outs: [{ id: 'out', type: 'map', label: '地图' }],
    props: [], thumb: 'map', init: function () { return {}; }
  },
  blend: {
    title: '掩码混合', cat: 'map', menuCat: 'map', w: 214, kw: 'blend mix 混合 两种地形 背景 前景',
    desc: '背景 / 前景两种地形，按掩码生成地图',
    ins: [{ id: 'bg', type: 'terrain', label: '背景' }, { id: 'fg', type: 'terrain', label: '前景' }, { id: 'mask', type: 'mask', label: '掩码' }],
    outs: [{ id: 'out', type: 'map', label: '地图' }],
    props: [], thumb: 'map', init: function () { return {}; }
  },
  trans: {
    title: '地形过渡', cat: 'trans', menuCat: 'style', w: 238, kw: 'transition 过渡 衔接 边界 咬合',
    desc: '过渡带宽度、边界蜿蜒、高度混合……',
    ins: [], outs: [{ id: 'out', type: 'trans', label: '过渡' }],
    props: [{ k: 'real', t: 'select', label: '模式', opts: ['硬裁剪', '写实过渡'] },
            range('blendW', '过渡带宽度', 0.03, 0.5, 0.01), range('wobble', '边界蜿蜒', 0, 3, 0.05),
            range('hDepth', '咬合软硬', 0, 0.5, 0.01), range('edgeFx', '接缝润色', 0, 1, 0.05)],
    init: function () { return { real: 1, blendW: 0.22, wobble: 1.4, hDepth: 0.14, edgeFx: 0.7 }; }
  },
  tex: {
    title: '地表质感', cat: 'tex', menuCat: 'style', w: 224, kw: 'texture 质感 纹理 凹凸',
    desc: '纹理尺度与凹凸强度',
    ins: [], outs: [{ id: 'out', type: 'tex', label: '质感' }],
    props: [range('noiseScale', '纹理尺度', 1, 18, 0.1, 1), range('bump', '凹凸强度', 0, 2.5, 0.05)],
    init: function () { return { noiseScale: 6, bump: 1 }; }
  },
  mapout: {
    title: '地图输出', cat: 'out', menuCat: 'out', w: 224, kw: 'output map 输出 地图 预览',
    desc: '把地图渲染到预览窗口',
    ins: [{ id: 'map', type: 'map', label: '地图' }, { id: 'trans', type: 'trans', label: '过渡', optional: true }, { id: 'tex', type: 'tex', label: '质感', optional: true }],
    outs: [],
    props: [{ k: 'label', t: 'check', label: '显示编号' }, { k: 'cut', t: 'check', label: '四象限裁剪线' }],
    init: function () { return { label: 0, cut: 0 }; }
  },
  atlasout: {
    title: '16 掩码图集输出', cat: 'out', menuCat: 'out', w: 232, kw: 'output atlas export 图集 导出 掩码 png',
    desc: '按参考图生成 16 张掩码瓦片并导出 PNG',
    ins: [{ id: 'bg', type: 'terrain', label: '背景' }, { id: 'fg', type: 'terrain', label: '前景' },
          { id: 'trans', type: 'trans', label: '过渡', optional: true }, { id: 'tex', type: 'tex', label: '质感', optional: true }],
    outs: [],
    props: [{ k: 'size', t: 'select', label: '瓦片尺寸', opts: ['64 × 32', '128 × 64', '256 × 128', '512 × 256'] },
            { k: 'label', t: 'check', label: '显示编号' }, { k: 'cut', t: 'check', label: '四象限裁剪线' },
            { t: 'buttons', list: [{ label: '导出图集 PNG', act: 'sheet', pri: true }, { label: '单图 ZIP', act: 'zip' }] },
            { t: 'note' }],
    init: function () { return { size: 1, label: 0, cut: 0 }; }
  }
};

export const MENU_ORDER = ['terrain', 'mask', 'map', 'style', 'out'];

/** Reference grid cell (column x, row y in 0..4): returns 0 or 1. */
export function refBit(x, y) {
  return (REF_ROWS[y] >> x) & 1;
}

/** Mask tile file name: tile_<x><y>_<mask(top,right,bottom,left)>.png */
export function tileFileName(x, y) {
  return 'tile_' + x + y + '_' + refBit(x, y) + refBit(x + 1, y) + refBit(x + 1, y + 1) + refBit(x, y + 1) + '.png';
}

/** Default atlas file name: tilecropper_atlas_<w>x<h>.png */
export function atlasFileName(tw) {
  return 'tilecropper_atlas_' + tw + 'x' + (tw / 2) + '.png';
}

/** Default per-tile ZIP file name: tilecropper_tiles_<w>x<h>.zip */
export function zipFileName(tw) {
  return 'tilecropper_tiles_' + tw + 'x' + (tw / 2) + '.zip';
}
