// Validates the gettext-style .po catalogs under src/locales and their coverage of the UI sources.
// Run with: npm run i18n:check
// Exits with code 1 when any check fails.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localeDir = path.join(root, 'src/locales');
const LOCALES = ['zh-CN', 'en'];
const failures = [];
const warnings = [];

function fail(msg) { failures.push(msg); }
function warn(msg) { warnings.push(msg); }

function unquote(raw) {
  const m = /^\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(raw);
  if (!m) return null;
  return m[1].replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c));
}

/** Parses a .po file into { header, entries } where entries preserves file order and duplicates. */
function parsePo(text, file) {
  const header = {};
  const entries = [];
  const lines = String(text).split(/\r?\n/);
  let cur = null;
  let field = null;

  function flush() {
    if (!cur || cur.msgid == null) { cur = null; field = null; return; }
    if (cur.msgid === '' && !cur.msgctxt) {
      cur.msgstr.split('\n').forEach((line) => {
        const i = line.indexOf(':');
        if (i > 0) header[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      });
    } else {
      entries.push(cur);
    }
    cur = null;
    field = null;
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    const ln = i + 1;
    if (!raw) { flush(); continue; }
    if (raw[0] === '#') { continue; }
    if (raw.startsWith('msgctxt ')) {
      if (cur && cur.msgid != null) flush();
      if (!cur) cur = { msgctxt: '', msgid: null, msgstr: '', line: ln };
      const v = unquote(raw.slice(8));
      if (v == null) { fail(file + ':' + ln + ' invalid msgctxt line'); continue; }
      cur.msgctxt = v; field = 'msgctxt';
    } else if (raw.startsWith('msgid ')) {
      if (cur && cur.msgid != null) flush();
      if (!cur) cur = { msgctxt: null, msgid: '', msgstr: '', line: ln };
      const v = unquote(raw.slice(6));
      if (v == null) { fail(file + ':' + ln + ' invalid msgid line'); continue; }
      cur.msgid = v; field = 'msgid';
    } else if (raw.startsWith('msgstr ')) {
      if (!cur) { fail(file + ':' + ln + ' msgstr without msgid'); continue; }
      const v = unquote(raw.slice(7));
      if (v == null) { fail(file + ':' + ln + ' invalid msgstr line'); continue; }
      cur.msgstr = v; field = 'msgstr';
    } else if (raw[0] === '"') {
      const v = unquote(raw);
      if (v == null) { fail(file + ':' + ln + ' invalid continuation line'); continue; }
      if (cur && field === 'msgstr') cur.msgstr += v;
      else if (cur && field === 'msgid') cur.msgid += v;
      else if (cur && field === 'msgctxt') cur.msgctxt += v;
      else fail(file + ':' + ln + ' continuation line without a field');
    } else {
      fail(file + ':' + ln + ' unrecognized line: ' + raw.slice(0, 40));
    }
  }
  flush();
  return { header, entries };
}

function placeholders(s) {
  const out = [];
  const re = /%[sd%]/g;
  let m;
  while ((m = re.exec(s))) out.push(m[0]);
  return out.join(' ');
}

const catalogs = {};
for (const loc of LOCALES) {
  const file = loc + '.po';
  const full = path.join(localeDir, file);
  if (!fs.existsSync(full)) { fail('missing catalog: src/locales/' + file); continue; }
  const { header, entries } = parsePo(fs.readFileSync(full, 'utf8'), file);
  if (header.Language !== loc) fail(file + ': header Language must be "' + loc + '" (got "' + (header.Language || '') + '")');
  if (!/^text\/plain;\s*charset=UTF-8$/i.test(header['Content-Type'] || '')) fail(file + ': header Content-Type must be "text/plain; charset=UTF-8"');
  if (!header['Plural-Forms']) fail(file + ': missing Plural-Forms header');
  if (!entries.length) fail(file + ': no entries');

  const map = new Map();
  for (const e of entries) {
    const key = e.msgctxt ? e.msgctxt + '\u0004' + e.msgid : e.msgid;
    if (map.has(key)) fail(file + ':' + e.line + ' duplicate msgid ' + JSON.stringify(e.msgid));
    map.set(key, e);
    if (!e.msgstr) fail(file + ':' + e.line + ' empty msgstr for ' + JSON.stringify(e.msgid));
    if (placeholders(e.msgid) !== placeholders(e.msgstr)) {
      fail(file + ':' + e.line + ' placeholder mismatch for ' + JSON.stringify(e.msgid) + ' (' + placeholders(e.msgid) + ' vs ' + placeholders(e.msgstr) + ')');
    }
  }
  catalogs[loc] = map;
}

if (catalogs['zh-CN']) {
  for (const [key, e] of catalogs['zh-CN']) {
    if (e.msgstr !== e.msgid) fail('zh-CN.po:' + e.line + ' base catalog msgstr must equal msgid: ' + JSON.stringify(e.msgid));
  }
}

if (catalogs['zh-CN'] && catalogs.en) {
  for (const key of catalogs['zh-CN'].keys()) {
    if (!catalogs.en.has(key)) fail('en.po: missing translation for ' + JSON.stringify(key));
  }
  for (const key of catalogs.en.keys()) {
    if (!catalogs['zh-CN'].has(key)) fail('en.po: entry not present in zh-CN.po: ' + JSON.stringify(key));
  }
  const cjkOrFullwidth = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;
  for (const [key, e] of catalogs.en) {
    if (cjkOrFullwidth.test(e.msgstr)) fail('en.po:' + e.line + ' translation still contains CJK or fullwidth punctuation: ' + JSON.stringify(e.msgstr));
  }
}

/* ---------------- Source coverage scan ---------------- */

const nonAscii = /[^\x00-\x7f]/;
const sourceIds = new Map();
function addId(s, src) {
  if (!s || !nonAscii.test(s)) return;
  if (!sourceIds.has(s)) sourceIds.set(s, new Set());
  sourceIds.get(s).add(src);
}
function literalsIn(text) {
  const res = [];
  for (const m of text.matchAll(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g)) {
    const raw = m[0];
    try {
      res.push(JSON.parse(raw[0] === "'" ? JSON.stringify(eval(raw)) : raw));
    } catch (e) { /* skip malformed literal */ }
  }
  return res;
}
function firstArgsOfTCalls(code) {
  const calls = [];
  const re = /\bt\(/g;
  let m;
  while ((m = re.exec(code))) {
    let i = m.index + 2, depth = 1;
    const start = i;
    while (i < code.length && depth > 0) {
      const ch = code[i];
      if (ch === "'" || ch === '"') {
        const q = ch; i++;
        while (i < code.length && code[i] !== q) { if (code[i] === '\\') i++; i++; }
      } else if (ch === '(') depth++;
      else if (ch === ')') depth--;
      i++;
    }
    const args = code.slice(start, i - 1);
    let d = 0, j = 0, first = args;
    for (; j < args.length; j++) {
      const ch = args[j];
      if (ch === "'" || ch === '"') { const q = ch; j++; while (j < args.length && args[j] !== q) { if (args[j] === '\\') j++; j++; } }
      else if (ch === '(' || ch === '[' || ch === '{') d++;
      else if (ch === ')' || ch === ']' || ch === '}') d--;
      else if (ch === ',' && d === 0) { first = args.slice(0, j); break; }
    }
    calls.push(first);
  }
  return calls;
}

const htmlPath = path.join(root, 'src/index.html');
if (fs.existsSync(htmlPath)) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  for (const m of html.matchAll(/(data-i18n|title|aria-label|placeholder)="([^"]*)"/g)) addId(m[2], 'index.html:' + m[1]);
}
const jsDir = path.join(root, 'src/js');
for (const f of fs.readdirSync(jsDir)) {
  if (!f.endsWith('.js') || f === 'i18n.js' || f === 'shaders.js') continue;
  let code = fs.readFileSync(path.join(jsDir, f), 'utf8');
  if (f === 'config.js') code = code.replace(/kw:\s*'(?:[^'\\]|\\.)*'/g, "kw: ''");
  for (const first of firstArgsOfTCalls(code)) {
    for (const s of literalsIn(first)) addId(s, f);
  }
  if (f === 'config.js' || f === 'node-dom.js') {
    code.split('\n').forEach((line, idx) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      if (f === 'node-dom.js' && !/d\.cells\[i\]/.test(line)) return;
      for (const m of line.matchAll(/'((?:[^'\\]|\\.)*)'/g)) addId(m[1], f + ':' + (idx + 1));
    });
  }
  if (f === 'main.js') {
    const m = /const APP_TITLE = '([^']+)'/.exec(code);
    if (m) addId(m[1], 'main.js:APP_TITLE');
  }
}

for (const loc of LOCALES) {
  const map = catalogs[loc];
  if (!map) continue;
  for (const [id, where] of sourceIds) {
    if (!map.has(id)) fail(loc + '.po: missing msgid used at ' + [...where].slice(0, 2).join(', ') + ': ' + JSON.stringify(id));
  }
  for (const key of map.keys()) {
    if (!sourceIds.has(key)) warn(loc + '.po: unused msgid ' + JSON.stringify(key));
  }
}

for (const w of warnings) console.warn('warning: ' + w);
if (failures.length) {
  for (const f of failures) console.error('error: ' + f);
  console.error('\ni18n check failed: ' + failures.length + ' error(s), ' + warnings.length + ' warning(s)');
  process.exit(1);
}
const count = catalogs['zh-CN'] ? catalogs['zh-CN'].size : 0;
console.log('i18n check passed: ' + LOCALES.length + ' locales, ' + count + ' messages each, ' + sourceIds.size + ' source msgids covered, ' + warnings.length + ' warning(s)');
