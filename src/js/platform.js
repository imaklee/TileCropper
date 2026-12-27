// Platform adapter: native save/open dialogs and file IO; browser mode falls back to an in-memory
// file table (development and automated tests only). Test hooks window.__tilecropperTestHooks
// .pickSavePath / .pickOpenPath only replace path selection; desktop IO still goes through the
// plugin-dialog / plugin-fs IPC and capability checks.
import { save, open } from '../vendor/plugin-dialog/index.js';
import { writeFile, readTextFile } from '../vendor/plugin-fs/index.js';
import { t } from './i18n.js';

const memFS = new Map(); // In-memory file table for browser mode: path -> Uint8Array.

export function isDesktopRuntime() {
  return typeof window !== 'undefined' && !!(window.__TAURI_INTERNALS__ || window.isTauri);
}

function testHooks() {
  return (typeof window !== 'undefined' && window.__tilecropperTestHooks) || {};
}

/** Reads text from the in-memory file table (tests/debug only). */
export function readMemText(path) {
  const b = memFS.get(String(path));
  return b ? new TextDecoder().decode(b) : null;
}

/** Reads bytes from the in-memory file table (tests/debug only, returns a copy). */
export function readMemBytes(path) {
  const b = memFS.get(String(path));
  return b ? b.slice() : null;
}

export function clearMemFS() { memFS.clear(); }

/**
 * Saves bytes to a user-selected path.
 * @param {{defaultPath?: string, filters?: {name: string, extensions: string[]}[], bytes: Uint8Array}} opts
 * @returns {Promise<{status: 'saved', path: string} | {status: 'cancelled'}>}
 */
export async function saveBytes({ defaultPath, filters, bytes }) {
  const h = testHooks();
  let path;
  if (typeof h.pickSavePath === 'function') path = await h.pickSavePath({ defaultPath, filters });
  else if (isDesktopRuntime()) path = await save({ defaultPath, filters });
  else path = defaultPath || 'untitled';
  if (path == null) return { status: 'cancelled' };
  path = String(path);
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (isDesktopRuntime()) await writeFile(path, data);
  else memFS.set(path, data.slice());
  return { status: 'saved', path: path };
}

/**
 * Lets the user pick a file and reads it as UTF-8 text.
 * @param {{defaultPath?: string, filters?: {name: string, extensions: string[]}[]}} [opts]
 * @returns {Promise<{status: 'opened', path: string, text: string} | {status: 'cancelled'}>}
 */
export async function openText({ defaultPath, filters } = {}) {
  const h = testHooks();
  let path;
  if (typeof h.pickOpenPath === 'function') path = await h.pickOpenPath({ defaultPath, filters });
  else if (isDesktopRuntime()) path = await open({ defaultPath, multiple: false, directory: false, filters });
  else path = defaultPath || null;
  if (path == null) return { status: 'cancelled' };
  if (Array.isArray(path)) path = path[0];
  if (path == null) return { status: 'cancelled' };
  path = String(path);
  let text;
  if (isDesktopRuntime()) text = await readTextFile(path);
  else {
    const b = memFS.get(path);
    if (!b) throw new Error(t('文件不存在：%s', path));
    text = new TextDecoder().decode(b);
  }
  return { status: 'opened', path: path, text: text };
}
