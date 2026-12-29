// Builds the installer once more with a higher version, for the update test. Run it after "npx tauri build".
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
const core = path.join(root, 'dist', 'desktop', 'package.json'); const before = fs.readFileSync(core, 'utf8');
const version = JSON.parse(before).version.replace(/\d+$/, (patch) => Number(patch) + 1);
const config = path.join(root, 'dist', 'next-version.json'); fs.writeFileSync(config, JSON.stringify({ version }));
try {
  fs.writeFileSync(core, JSON.stringify({ ...JSON.parse(before), version }));
  execFileSync(process.execPath, [path.join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), 'build', '--ci', '--config', config], { cwd: root, stdio: 'inherit' });
} finally { fs.writeFileSync(core, before); }
