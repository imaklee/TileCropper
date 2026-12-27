// Localization runtime for gettext-style .po catalogs loaded from ./locales/<locale>.po.
// Message IDs are the Simplified Chinese source strings; missing entries fall back to the msgid.

export const LOCALES = ['zh-CN', 'en'];
const ENDONYMS = { 'zh-CN': '简体中文', en: 'English' };
const PLURAL_RULES = { 'zh-CN': function () { return 0; }, en: function (n) { return n === 1 ? 0 : 1; } };

let locale = 'zh-CN';
let messages = new Map();
const cache = new Map();
const listeners = [];

function unquote(s) {
  const m = /^\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(s);
  if (!m) return '';
  return m[1].replace(/\\(.)/g, function (_, c) {
    if (c === 'n') return '\n';
    if (c === 't') return '\t';
    if (c === 'r') return '\r';
    return c;
  });
}

/**
 * Parses a .po file into a Map keyed by msgid (or "context\u0004msgid" when msgctxt is set).
 * @param {string} text
 * @returns {{ header: Object<string,string>, messages: Map<string, {msgid: string, msgstr: string, plural: string[]}> }}
 */
export function parsePo(text) {
  const header = {};
  const messages = new Map();
  let cur = null;
  let field = null;

  function flush() {
    if (!cur || cur.msgid == null) { cur = null; field = null; return; }
    if (cur.msgid === '' && cur.msgctxt == null) {
      String(cur.msgstr || '').split('\n').forEach(function (line) {
        const i = line.indexOf(':');
        if (i > 0) header[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      });
    } else {
      const key = cur.msgctxt != null ? cur.msgctxt + '\u0004' + cur.msgid : cur.msgid;
      messages.set(key, { msgid: cur.msgid, msgstr: cur.msgstr || '', plural: cur.plural || [] });
    }
    cur = null;
    field = null;
  }

  function append(value) {
    if (!cur || !field) return;
    if (field.kind === 'msgstr') cur.msgstr += value;
    else if (field.kind === 'msgid') cur.msgid += value;
    else if (field.kind === 'msgctxt') cur.msgctxt += value;
    else if (field.kind === 'plural-id') cur.msgidPlural += value;
    else if (field.kind === 'plural') cur.plural[field.index] = (cur.plural[field.index] || '') + value;
  }

  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) { flush(); continue; }
    if (raw.charAt(0) === '#') {
      if (cur && cur.msgid != null && raw.charAt(1) !== '.') flush();
      continue;
    }
    if (raw.indexOf('msgctxt ') === 0) {
      if (cur && cur.msgid != null) flush();
      if (!cur) cur = { msgctxt: '', msgid: null, msgidPlural: '', msgstr: '', plural: [] };
      cur.msgctxt = unquote(raw.slice(8));
      field = { kind: 'msgctxt' };
    } else if (raw.indexOf('msgid_plural ') === 0) {
      cur.msgidPlural = unquote(raw.slice(13));
      field = { kind: 'plural-id' };
    } else if (raw.indexOf('msgid ') === 0) {
      if (cur && cur.msgid != null) flush();
      if (!cur) cur = { msgctxt: null, msgid: '', msgidPlural: '', msgstr: '', plural: [] };
      cur.msgid = unquote(raw.slice(6));
      field = { kind: 'msgid' };
    } else if (raw.indexOf('msgstr[') === 0) {
      const close = raw.indexOf(']');
      const idx = parseInt(raw.slice(7, close), 10) || 0;
      cur.plural[idx] = unquote(raw.slice(close + 1));
      field = { kind: 'plural', index: idx };
    } else if (raw.indexOf('msgstr ') === 0) {
      cur.msgstr = unquote(raw.slice(7));
      field = { kind: 'msgstr' };
    } else if (raw.charAt(0) === '"') {
      append(unquote(raw));
    }
  }
  flush();
  return { header: header, messages: messages };
}

function format(str, args) {
  if (!args.length) return str;
  let i = 0;
  return String(str).replace(/%[sd%]/g, function (m) {
    if (m === '%%') return '%';
    const v = args[i++];
    return v == null ? '' : String(v);
  });
}

function lookup(key, fallback) {
  const e = messages.get(key);
  if (e && e.msgstr) return e.msgstr;
  return fallback;
}

/** Translates a message ID, replacing %s / %d placeholders with the remaining arguments. */
export function t(msgid) {
  const args = Array.prototype.slice.call(arguments, 1);
  return format(lookup(String(msgid), String(msgid)), args);
}

/** Translates a message ID with an explicit gettext context. */
export function tp(ctx, msgid) {
  const args = Array.prototype.slice.call(arguments, 2);
  return format(lookup(ctx + '\u0004' + msgid, String(msgid)), args);
}

/** Translates a plural message; n selects the plural form and is not injected automatically. */
export function tn(singular, plural, n) {
  const args = Array.prototype.slice.call(arguments, 3);
  const e = messages.get(String(singular));
  let str;
  if (e && e.plural && e.plural.length) {
    const rule = PLURAL_RULES[locale] || PLURAL_RULES['zh-CN'];
    str = e.plural[Math.min(e.plural.length - 1, rule(n))] || e.plural[0];
  } else {
    str = e && e.msgstr ? e.msgstr : String(singular);
  }
  return format(str, args);
}

export function getLocale() { return locale; }
export function localeEndonym(code) { return ENDONYMS[code] || code; }
export function onLocaleChange(fn) { if (typeof fn === 'function') listeners.push(fn); }

/** Loads (and caches) the catalog for the given locale code and makes it current. */
export async function loadLocale(code) {
  const target = LOCALES.indexOf(code) >= 0 ? code : 'zh-CN';
  let map = cache.get(target);
  if (!map) {
    try {
      const res = await fetch('./locales/' + target + '.po', { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const parsed = parsePo(await res.text());
      map = parsed.messages;
    } catch (err) {
      console.warn('i18n: failed to load locale', target, err);
      map = new Map();
    }
    cache.set(target, map);
  }
  locale = target;
  messages = map;
  listeners.forEach(function (fn) { try { fn(locale); } catch (e) { /* ignore listener errors */ } });
  return locale;
}

/** Applies translations to static DOM: data-i18n text and title / aria-label / placeholder attributes. */
export function applyI18n(root) {
  const scope = root || document;
  const textEls = scope.querySelectorAll('[data-i18n]');
  for (let i = 0; i < textEls.length; i++) {
    const el = textEls[i];
    el.textContent = t(el.getAttribute('data-i18n'));
  }
  const attrEls = scope.querySelectorAll('[title], [aria-label], [placeholder]');
  for (let i = 0; i < attrEls.length; i++) {
    const el = attrEls[i];
    if (el.closest && el.closest('#nodes, #panelInspector, #panelExport, #panelStats, #menuList')) continue;
    for (let a = 0; a < ATTRS.length; a++) {
      const attr = ATTRS[a];
      if (!el.hasAttribute(attr)) continue;
      const key = 'i18n' + attr.replace(/(^|-)([a-z])/g, function (_, dash, ch) { return ch.toUpperCase(); });
      if (!(key in el.dataset)) el.dataset[key] = el.getAttribute(attr);
      const src = el.dataset[key];
      if (src) el.setAttribute(attr, t(src));
    }
  }
}

const ATTRS = ['title', 'aria-label', 'placeholder'];

/** Exposed for diagnostics and tests. */
export function i18nInfo() {
  return { locale: locale, size: messages.size, locales: LOCALES.slice() };
}
