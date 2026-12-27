// Graph data model: node/link creation and removal, type and cycle checks, snapshots and restore
// (mirrors sections 2 and 4 of the prototype).
import { DEFS } from './config.js';

export const G = { nodes: [], links: [], nextId: 1 };

export function getNode(id) {
  for (let i = 0; i < G.nodes.length; i++) if (G.nodes[i].id === id) return G.nodes[i];
  return null;
}

export function pinDef(n, pid, dir) {
  const d = DEFS[n.type];
  const list = dir === 'out' ? d.outs : d.ins;
  for (let i = 0; i < list.length; i++) if (list[i].id === pid) return list[i];
  return null;
}

export function linkTo(nid, pid) {
  for (let i = 0; i < G.links.length; i++) {
    const l = G.links[i];
    if (l.b === nid && l.bp === pid) return l;
  }
  return null;
}

export function linksFrom(nid) {
  return G.links.filter(function (l) { return l.a === nid; });
}

export function addNode(type, x, y, data) {
  const def = DEFS[type];
  const n = { id: G.nextId++, type: type, x: Math.round(x), y: Math.round(y), data: Object.assign(def.init(), data || {}) };
  G.nodes.push(n);
  return n;
}

export function removeLinkById(id) {
  G.links = G.links.filter(function (l) { return l.id !== id; });
}

export function removeNode(id) {
  G.links = G.links.filter(function (l) { return l.a !== id && l.b !== id; });
  G.nodes = G.nodes.filter(function (n) { return n.id !== id; });
}

/** True when startId already depends on targetId, i.e. linking targetId -> startId would form a cycle. */
export function reaches(startId, targetId, seen) {
  if (startId === targetId) return true;
  seen = seen || {};
  if (seen[startId]) return false;
  seen[startId] = 1;
  const out = linksFrom(startId);
  for (let i = 0; i < out.length; i++) if (reaches(out[i].b, targetId, seen)) return true;
  return false;
}

export function canLink(an, ap, bn, bp) {
  if (an === bn) return false;
  const A = getNode(an), B = getNode(bn);
  if (!A || !B) return false;
  const po = pinDef(A, ap, 'out'), pi = pinDef(B, bp, 'in');
  if (!po || !pi || po.type !== pi.type) return false;
  if (reaches(bn, an)) return false; // would form a cycle
  return true;
}

export function addLink(an, ap, bn, bp) {
  if (!canLink(an, ap, bn, bp)) return false;
  const old = linkTo(bn, bp);
  if (old) removeLinkById(old.id);
  G.links.push({ id: G.nextId++, a: an, ap: ap, b: bn, bp: bp });
  return true;
}

export function clearGraph() {
  G.nodes = [];
  G.links = [];
  G.nextId = 1;
}

/** Graph snapshot (used by the undo stack, autosave and JSON export). */
export function snapshot() {
  return JSON.stringify({
    nodes: G.nodes.map(function (n) { return { id: n.id, type: n.type, x: n.x, y: n.y, data: n.data }; }),
    links: G.links,
    nextId: G.nextId
  });
}

/** Restores a graph from a snapshot without refreshing the UI; callers handle rebuildAll/markDirty. */
export function restore(s) {
  const o = JSON.parse(s);
  G.nodes = o.nodes;
  G.links = o.links;
  G.nextId = o.nextId;
}
