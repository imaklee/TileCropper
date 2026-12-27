// Undo/redo history and autosave (mirrors section 4 of the prototype; persists through plugin-store with debounce).
import { snapshot, restore } from './graph.js';
import { storeSet, storeFlush } from './store.js';

const LIMIT = 80;
const PERSIST_DEBOUNCE = 200;
const hist = { undo: [], redo: [], last: null };
let onRestore = function () {};
let onState = function () {};
let persistTimer = 0;

/** Injects the UI refresh callback (rebuild node DOM and evaluate) and the save-state callback (saved / dirty / saving). */
export function initHistory(restoreHandler, stateHandler) {
  onRestore = restoreHandler || function () {};
  onState = stateHandler || function () {};
}

/** Writes the current snapshot to the store (desktop plugin-store or browser localStorage) and flushes it. */
function writeNow() {
  persistTimer = 0;
  const s = hist.last;
  if (s == null) return Promise.resolve();
  onState('saving');
  return Promise.resolve(storeSet('graph', s)).then(function () { return storeFlush(); }).then(function () {
    onState('saved');
  });
}

/** Debounced persistence: continuous edits are written once, PERSIST_DEBOUNCE ms after the last commit. */
function persist() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(writeNow, PERSIST_DEBOUNCE);
}

/** Flushes a pending autosave immediately (called by the entry point before the page is hidden or closed). */
export function flushPersist() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = 0;
    return writeNow();
  }
  return Promise.resolve();
}

export function syncHistButtons() {
  const u = document.getElementById('btnUndo'), r = document.getElementById('btnRedo');
  if (u) u.disabled = !hist.undo.length;
  if (r) r.disabled = !hist.redo.length;
}

/** Records an undoable change: pushed only when the snapshot differs from the last one; new edits clear the redo stack. */
export function commit() {
  const s = snapshot();
  if (s !== hist.last) {
    if (hist.last !== null) hist.undo.push(hist.last);
    if (hist.undo.length > LIMIT) hist.undo.shift();
    hist.last = s;
    hist.redo = [];
  }
  persist();
  onState('dirty');
  syncHistButtons();
}

export function undo() {
  if (!hist.undo.length) return;
  hist.redo.push(hist.last);
  hist.last = hist.undo.pop();
  restore(hist.last);
  onRestore();
  persist();
  onState('dirty');
  syncHistButtons();
}

export function redo() {
  if (!hist.redo.length) return;
  hist.undo.push(hist.last);
  hist.last = hist.redo.pop();
  restore(hist.last);
  onRestore();
  persist();
  onState('dirty');
  syncHistButtons();
}

/** Resets the history baseline (boot restore, sample load, JSON load); does not persist, callers decide. */
export function resetHistory() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = 0;
  }
  hist.undo = [];
  hist.redo = [];
  hist.last = snapshot();
  syncHistButtons();
  onState('saved');
}

/** History stack state (for debugging and automated checks). */
export function histInfo() {
  return { undo: hist.undo.length, redo: hist.redo.length, limit: LIMIT, hasLast: hist.last !== null };
}
