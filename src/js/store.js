// Autosave storage: the desktop build uses plugin-store (app_data_dir/tilecropper.json, autoSave 200 ms);
// the browser build falls back to a single localStorage JSON key (or memory when unavailable).
// Keys are namespaced so they never collide with the prototype's localStorage keys.
import { load } from '../vendor/plugin-store/index.js';
import { isDesktopRuntime } from './platform.js';

const FILE = 'tilecropper.json';
const LS_KEY = 'tilecropper.store.v3';

let store = null; // Desktop plugin-store instance
let backend = 'memory';
let mem = {};
let lsAvailable = true;

function lsRead() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? (JSON.parse(raw) || {}) : {};
  } catch (e) {
    lsAvailable = false;
    return {};
  }
}

function lsWrite() {
  if (!lsAvailable) return;
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(mem));
  } catch (e) {
    lsAvailable = false;
  }
}

/** Initializes storage: plugin-store on desktop; localStorage or memory otherwise or on failure. */
export async function initStore() {
  if (isDesktopRuntime()) {
    try {
      store = await load(FILE, { autoSave: 200 });
      backend = 'plugin-store';
      return backend;
    } catch (e) {
      store = null;
    }
  }
  mem = lsRead();
  backend = lsAvailable ? 'localStorage' : 'memory';
  return backend;
}

export function storeBackend() { return backend; }

export async function storeGet(key) {
  if (store) {
    try { return await store.get(key); } catch (e) { return undefined; }
  }
  return mem[key];
}

export async function storeSet(key, value) {
  if (store) {
    try { await store.set(key, value); } catch (e) { /* keep the value in memory on write failure */ }
    return;
  }
  mem[key] = value;
  lsWrite();
}

/** Flushes immediately: desktop calls store.save() (cancelling the pending autoSave); browser writes localStorage. */
export async function storeFlush() {
  if (store) {
    try { await store.save(); } catch (e) { /* flush failures are non-fatal */ }
    return;
  }
  lsWrite();
}
