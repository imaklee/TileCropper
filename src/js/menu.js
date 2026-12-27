// Add-node menu: opened by right-click, double-click or the top bar button.
// Supports search filtering, category grouping and keyboard navigation (Up/Down/Enter/Esc).
import { DEFS, MENU_ORDER, CATS, CAT_DOT, PTYPES } from './config.js';
import { addNode, addLink } from './graph.js';
import { hooks } from './hooks.js';
import { toWorld, setSelection, rebuildAll } from './graph-view.js';
import { t } from './i18n.js';

const $ = function (id) { return document.getElementById(id); };

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

let menuOpen = false, menuCtx = null, menuItems = [], menuCur = 0;

export function isMenuOpen() { return menuOpen; }

export function openMenu(cx, cy, ctx) {
  menuCtx = ctx || {};
  menuCtx.world = toWorld(cx, cy);
  menuOpen = true;
  const m = $('menu');
  m.classList.add('open');
  const W = window.innerWidth, H = window.innerHeight;
  m.style.left = Math.min(cx, W - 312) + 'px';
  m.style.top = Math.min(cy, H - 480) + 'px';
  const anchor = menuCtx.anchor;
  $('menuTitle').textContent = anchor ? t('只显示可连接「%s」的节点', t(PTYPES[anchor.type])) : '';
  $('menuTitle').style.display = anchor ? 'block' : 'none';
  $('menuSearch').value = '';
  renderMenu('');
  setTimeout(function () { $('menuSearch').focus(); }, 0);
}

export function closeMenu() {
  menuOpen = false;
  $('menu').classList.remove('open');
}

function renderMenu(q) {
  const list = $('menuList'), anchor = menuCtx && menuCtx.anchor;
  list.innerHTML = '';
  menuItems = [];
  q = q.trim().toLowerCase();
  MENU_ORDER.forEach(function (cat) {
    const items = Object.keys(DEFS).filter(function (type) {
      const d = DEFS[type];
      if (d.menuCat !== cat) return false;
      if (anchor) {
        const pins = anchor.dir === 'out' ? d.ins : d.outs;
        if (!pins.some(function (p) { return p.type === anchor.type; })) return false;
      }
      if (q) {
        // Search matches localized titles/descriptions and the bilingual keyword list.
        const hay = (d.title + ' ' + d.desc + ' ' + t(d.title) + ' ' + t(d.desc) + ' ' + d.kw).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
    if (!items.length) return;
    list.appendChild(el('div', 'mc', t(CATS[cat])));
    items.forEach(function (type) {
      const d = DEFS[type], row = el('div', 'mi');
      const dot = el('i'); dot.style.background = CAT_DOT[d.cat];
      const txt = el('div');
      const b = el('b', null, t(d.title)), small = el('small', null, t(d.desc));
      txt.appendChild(b); txt.appendChild(small);
      row.appendChild(dot); row.appendChild(txt);
      row.dataset.type = type;
      row.addEventListener('click', function () { pickMenu(type); });
      list.appendChild(row);
      menuItems.push({ type: type, el: row });
    });
  });
  if (!menuItems.length) list.appendChild(el('div', 'none', t('没有匹配的节点')));
  menuCur = 0;
  markCur();
}

function markCur() {
  menuItems.forEach(function (m, i) { m.el.classList.toggle('cur', i === menuCur); });
  if (menuItems[menuCur]) menuItems[menuCur].el.scrollIntoView({ block: 'nearest' });
}

function pickMenu(type) {
  const ctx = menuCtx, w = ctx.world;
  closeMenu();
  const n = addNode(type, w.x - 20, w.y - 12);
  if (ctx.anchor) {
    const a = ctx.anchor, def = DEFS[type];
    if (a.dir === 'out') {
      const pi = def.ins.filter(function (p) { return p.type === a.type; })[0];
      if (pi) addLink(a.node, a.pin, n.id, pi.id);
    } else {
      const po = def.outs.filter(function (p) { return p.type === a.type; })[0];
      if (po) addLink(n.id, po.id, a.node, a.pin);
    }
  }
  setSelection(n.id);
  rebuildAll();
  hooks.markDirty();
  hooks.commit();
}

$('menuSearch').addEventListener('input', function () { renderMenu(this.value); });
$('menuSearch').addEventListener('keydown', function (e) {
  if (e.key === 'ArrowDown') { e.preventDefault(); menuCur = Math.min(menuItems.length - 1, menuCur + 1); markCur(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); menuCur = Math.max(0, menuCur - 1); markCur(); }
  else if (e.key === 'Enter') { e.preventDefault(); if (menuItems[menuCur]) pickMenu(menuItems[menuCur].type); }
  else if (e.key === 'Escape') { closeMenu(); $('graph').focus(); }
});
document.addEventListener('pointerdown', function (e) {
  if (menuOpen && !$('menu').contains(e.target) && !$('graph').contains(e.target)) closeMenu();
}, true);
