// Copies the official Tauri JS runtime into src/vendor and rewrites bare module specifiers to relative paths.
// The project constitution requires plain HTML/CSS/JS without a build framework, so the browser cannot resolve
// bare imports from node_modules (such as '@tauri-apps/api/core').
// Run: npm run sync-vendor (once after updating @tauri-apps/* dependencies)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcNm = path.join(root, 'node_modules', '@tauri-apps');
const outRoot = path.join(root, 'src', 'vendor');

// [path inside node_modules, destination under src/vendor, specifier rewrite table for that file]
const FILES = [
  ['api/core.js', 'tauri-api/core.js', []],
  ['api/event.js', 'tauri-api/event.js', []],
  ['api/path.js', 'tauri-api/path.js', []],
  ['api/external/tslib/tslib.es6.js', 'tauri-api/external/tslib/tslib.es6.js', []],
  ['plugin-dialog/dist-js/index.js', 'plugin-dialog/index.js', [
    ["from '@tauri-apps/api/core'", "from '../tauri-api/core.js'"],
  ]],
  ['plugin-fs/dist-js/index.js', 'plugin-fs/index.js', [
    ["from '@tauri-apps/api/core'", "from '../tauri-api/core.js'"],
    ["from '@tauri-apps/api/path'", "from '../tauri-api/path.js'"],
  ]],
  ['plugin-store/dist-js/index.js', 'plugin-store/index.js', [
    ["from '@tauri-apps/api/core'", "from '../tauri-api/core.js'"],
    ["from '@tauri-apps/api/event'", "from '../tauri-api/event.js'"],
  ]],
];

const pkgOf = (rel) => path.join(srcNm, rel, '..', '..', 'package.json');

let changed = 0;
for (const [from, to, rewrites] of FILES) {
  const srcPath = path.join(srcNm, from);
  let code = await readFile(srcPath, 'utf8');
  for (const [a, b] of rewrites) {
    if (!code.includes(a)) {
      throw new Error(`Sync failed: expected import ${a} not found in ${from}`);
    }
    code = code.split(a).join(b);
  }
  const destPath = path.join(outRoot, to);
  await mkdir(path.dirname(destPath), { recursive: true });
  await writeFile(destPath, code, 'utf8');
  changed++;
}

// Record version info to diagnose mismatches between the JS runtime and Rust plugin versions
const versions = {};
for (const name of ['api', 'plugin-dialog', 'plugin-fs', 'plugin-store']) {
  const pkg = JSON.parse(await readFile(path.join(srcNm, name, 'package.json'), 'utf8'));
  versions[pkg.name] = pkg.version;
}
await writeFile(
  path.join(outRoot, 'VERSIONS.json'),
  JSON.stringify({ syncedAt: new Date().toISOString(), packages: versions }, null, 2) + '\n',
  'utf8'
);
console.log(`Synced ${changed} vendor files:`, versions);
