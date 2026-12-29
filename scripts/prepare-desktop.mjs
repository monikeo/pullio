// Gathers everything the Windows app needs next to its window, in dist/desktop.
// Run "npm run build" first, on 64-bit Windows, because the tools are copied from this computer.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import ffmpeg from 'ffmpeg-static';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'dist', 'desktop');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('The desktop app can only be prepared on 64-bit Windows.');
if (!fs.existsSync(path.join(root, 'dist', 'client', 'index.html'))) throw new Error('Run "npm run build" first.');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'bin'), { recursive: true });
fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({ name: 'pullio', version, private: true }));
fs.cpSync(path.join(root, 'dist', 'client'), path.join(out, 'dist', 'client'), { recursive: true });

// The server with its packages in one file, so the app needs no node_modules folder.
await build({
  entryPoints: [path.join(root, 'server.ts')], outfile: path.join(out, 'dist', 'server.cjs'),
  bundle: true, platform: 'node', target: 'node22', format: 'cjs', minifySyntax: true, legalComments: 'none',
  external: ['vite', 'bufferutil', 'utf-8-validate'], define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning',
});

const tools = { 'pullio-core.exe': process.execPath, 'ffmpeg.exe': ffmpeg, 'yt-dlp.exe': path.join(root, 'node_modules', 'youtube-dl-exec', 'bin', 'yt-dlp.exe') };
for (const [name, source] of Object.entries(tools)) fs.copyFileSync(source, path.join(out, 'bin', name));
const run = (name, ...args) => execFileSync(path.join(out, 'bin', name), args, { encoding: 'utf8' }).split('\n')[0].trim();
const versions = { node: run('pullio-core.exe', '--version'), ffmpeg: run('ffmpeg.exe', '-version'), ytDlp: run('yt-dlp.exe', '--version') };

// ── Licenses of everything inside ────────────────────────────────────────────

const LICENSE_FILE = /^(?:licen[sc]e|copying|notice|copyright)(?:$|[-._])/i;
const texts = new Map();
function addLicenses(name, directory, declared) {
  const files = fs.existsSync(directory) ? fs.readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name)) : [];
  if (!files.length) files.push(null);
  for (const file of files) {
    const text = file ? fs.readFileSync(path.join(directory, file.name), 'utf8').replace(/\r\n/g, '\n').trim() : `License: ${declared || 'see the project page'}`;
    const id = crypto.createHash('sha256').update(text).digest('hex');
    const known = texts.get(id) || { text, names: new Set() }; known.names.add(name); texts.set(id, known);
  }
}

const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
for (const [folder, item] of Object.entries(lock.packages)) if (folder && !item.dev && fs.existsSync(path.join(root, folder))) addLicenses(`${folder.replace(/^.*node_modules\//, '')} ${item.version}`, path.join(root, folder), item.license);
const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', 'x86_64-pc-windows-msvc', '--manifest-path', path.join(root, 'src-tauri', 'Cargo.toml')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
for (const item of metadata.packages) if (item.source) addLicenses(`${item.name} ${item.version}`, path.dirname(item.manifest_path), item.license);
addLicenses(`Node.js ${versions.node}`, path.dirname(process.execPath), 'MIT, see https://github.com/nodejs/node/blob/main/LICENSE');

const gpl = fs.readFileSync(`${ffmpeg}.LICENSE`, 'utf8').trim();
const line = '='.repeat(80);
fs.writeFileSync(path.join(out, 'THIRD-PARTY-NOTICES.txt'), [
  `Pullio ${version} contains the following software.`,
  `${line}\nFFmpeg (bin/ffmpeg.exe)\n${versions.ffmpeg}\n\nThis build is licensed under the GNU General Public License, version 3, printed below.\nIt is a separate program that Pullio starts. Its source: https://ffmpeg.org and https://github.com/eugeneware/ffmpeg-static/releases`,
  `${line}\nyt-dlp ${versions.ytDlp} (bin/yt-dlp.exe)\n\nyt-dlp is in the public domain (Unlicense). Its Windows program also contains parts under other licenses,\nincluding the GNU General Public License, version 3 or later, printed below. It is a separate program that Pullio starts.\nSource and the full list: https://github.com/yt-dlp/yt-dlp (THIRD_PARTY_LICENSES.txt)`,
  `${line}\nGNU General Public License, version 3\n\n${gpl}`,
  ...[...texts.values()].map(({ names, text }) => `${line}\n${[...names].join('\n')}\n\n${text}`),
].join('\n\n'));

const size = (file) => `${(fs.statSync(path.join(out, file)).size / 1024 / 1024).toFixed(1)} MB`;
console.log(`Pullio ${version}: server ${size('dist/server.cjs')}, Node ${versions.node} ${size('bin/pullio-core.exe')}, ${versions.ffmpeg.split(' Copyright')[0]} ${size('bin/ffmpeg.exe')}, yt-dlp ${versions.ytDlp} ${size('bin/yt-dlp.exe')}, licenses of ${texts.size} kinds ${size('THIRD-PARTY-NOTICES.txt')}`);
