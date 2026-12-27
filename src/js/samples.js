// Built-in sample graphs: ref (reference), coast (coastline), biome (6 terrains) and blank,
// mirroring section 9 of the prototype.
import { KCOL } from './config.js';
import { addNode, addLink, clearGraph } from './graph.js';

function T(kind, x, y, color) {
  return addNode('terrain', x, y, { kind: kind, color: color || KCOL[kind] });
}
function L(a, b, bp) {
  addLink(a.id, 'out', b.id, bp);
}

/** Modifies graph data only; UI refresh, selection reset, view fit and history commit are handled by the caller (main). */
export function buildSample(name) {
  clearGraph();
  let i;
  if (name === 'ref') {
    const g = T(0, 40, 30), d = T(1, 40, 210), sh = addNode('shape', 40, 400, { shape: 0 });
    const bl = addNode('blend', 330, 150), tr = addNode('trans', 330, 380), tx = addNode('tex', 330, 650);
    const mo = addNode('mapout', 650, 90), ao = addNode('atlasout', 650, 330);
    L(g, bl, 'bg'); L(d, bl, 'fg'); L(sh, bl, 'mask'); L(bl, mo, 'map');
    L(g, ao, 'bg'); L(d, ao, 'fg');
    L(tr, mo, 'trans'); L(tx, mo, 'tex'); L(tr, ao, 'trans'); L(tx, ao, 'tex');
  } else if (name === 'coast') {
    const gr = T(0, 40, 20), sa = T(2, 40, 200), wa = T(5, 40, 380);
    const pa = addNode('paint', 40, 560), pb = addNode('paint', 40, 860);
    for (i = 0; i < 25; i++) {
      const x = i % 5, y = Math.floor(i / 5);
      pa.data.cells[i] = x + y >= 3 ? 1 : 0;
      pb.data.cells[i] = x + y >= 6 ? 1 : 0;
    }
    const fl = addNode('fill', 340, 40), l1 = addNode('layer', 340, 220), l2 = addNode('layer', 620, 300);
    const tr2 = addNode('trans', 340, 520), tx2 = addNode('tex', 340, 800);
    const mo2 = addNode('mapout', 920, 200), ao2 = addNode('atlasout', 920, 470);
    L(gr, fl, 't'); L(fl, l1, 'base'); L(sa, l1, 't'); L(pa, l1, 'mask');
    L(l1, l2, 'base'); L(wa, l2, 't'); L(pb, l2, 'mask'); L(l2, mo2, 'map');
    L(sa, ao2, 'bg'); L(wa, ao2, 'fg');
    L(tr2, mo2, 'trans'); L(tx2, mo2, 'tex'); L(tr2, ao2, 'trans'); L(tx2, ao2, 'tex');
  } else if (name === 'biome') {
    const BIOME = [4, 4, 3, 0, 0, 4, 3, 3, 0, 1, 3, 0, 0, 1, 2, 0, 0, 1, 2, 5, 0, 1, 2, 5, 5];
    const ts = [];
    for (i = 0; i < 6; i++) ts.push(T(i, 40, 20 + i * 165));
    let prev = addNode('fill', 320, 20);
    L(ts[0], prev, 't');
    // Two rows of layers; each layer's paint-mask node sits directly below it
    [1, 2, 3, 4, 5].forEach(function (k, j) {
      const col = j < 3 ? j : j - 3, rowY = j < 3 ? 40 : 600, lx = 600 + col * 250;
      const ly = addNode('layer', lx, rowY);
      const pm = addNode('paint', lx, rowY + 215);
      for (let c = 0; c < 25; c++) pm.data.cells[c] = BIOME[c] === k ? 1 : 0;
      L(prev, ly, 'base'); L(ts[k], ly, 't'); L(pm, ly, 'mask');
      prev = ly;
    });
    const trB = addNode('trans', 1400, 40), txB = addNode('tex', 1400, 330);
    const moB = addNode('mapout', 1130, 620);
    L(prev, moB, 'map'); L(trB, moB, 'trans'); L(txB, moB, 'tex');
  } else {
    const trC = addNode('trans', 60, 40), txC = addNode('tex', 60, 330);
    const moC = addNode('mapout', 380, 80), aoC = addNode('atlasout', 380, 320);
    L(trC, moC, 'trans'); L(txC, moC, 'tex'); L(trC, aoC, 'trans'); L(txC, aoC, 'tex');
  }
  return name;
}
