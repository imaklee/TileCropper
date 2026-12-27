// Launches a dev instance with a debug port (used by tests/real.mjs).
// TILECROPPER_DEBUG_PORT tells the Rust side to append --remote-debugging-port to WebView2.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.TILECROPPER_DEBUG_PORT || '9222';
const cli = path.join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');

const child = spawn(process.execPath, [cli, 'dev'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, TILECROPPER_DEBUG_PORT: port },
});
child.on('exit', (code) => process.exit(code ?? 0));
