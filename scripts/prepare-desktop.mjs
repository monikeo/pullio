// Gathers everything the Windows app needs next to its window, in dist/desktop.
// Run "npm run build" first, on 64-bit Windows, because the tools are copied from this computer.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';
import { bundleServer } from './bundle-server.mjs';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'dist', 'desktop');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('The desktop app can only be prepared on 64-bit Windows.');
if (!fs.existsSync(path.join(root, 'dist', 'client', 'index.html'))) throw new Error('Run "npm run build" first.');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'bin'), { recursive: true });
fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({ name: 'pullio', version, private: true }));
fs.cpSync(path.join(root, 'dist', 'client'), path.join(out, 'dist', 'client'), { recursive: true });

await bundleServer(path.join(out, 'dist', 'server.cjs'));

const tools = { 'pullio-core.exe': process.execPath, 'ffmpeg.exe': ffmpeg, 'yt-dlp.exe': path.join(root, 'node_modules', 'youtube-dl-exec', 'bin', 'yt-dlp.exe') };
for (const [name, source] of Object.entries(tools)) fs.copyFileSync(source, path.join(out, 'bin', name));
const run = (name, ...args) => execFileSync(path.join(out, 'bin', name), args, { encoding: 'utf8' }).split('\n')[0].trim();

// ── These programs go to other people's computers, so each has to prove that it is the original ──────

// GitHub's checksum of ffmpeg-win32-x64 in the release b6.1.1 of eugeneware/ffmpeg-static. A new version needs a new one.
const FFMPEG_SHA256 = '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00';
if (crypto.createHash('sha256').update(fs.readFileSync(path.join(out, 'bin', 'ffmpeg.exe'))).digest('hex') !== FFMPEG_SHA256) throw new Error('ffmpeg.exe is not the expected file. After updating ffmpeg-static, put the checksum from its release page in this script.');
// Newer PowerShell versions leave a module path behind that this one cannot use.
const { PSModulePath, ...environment } = process.env;
const signer = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$s = Get-AuthenticodeSignature -LiteralPath $env:PULLIO_CHECK; \"$($s.Status) $($s.SignerCertificate.Subject)\""], { encoding: 'utf8', env: { ...environment, PULLIO_CHECK: path.join(out, 'bin', 'pullio-core.exe') } }).trim();
if (!signer.startsWith('Valid CN=OpenJS Foundation,')) throw new Error(`Node.js is not signed by the OpenJS Foundation: ${signer}`);
const versions = { node: run('pullio-core.exe', '--version'), ffmpeg: run('ffmpeg.exe', '-version') };
// yt-dlp locks its releases, and GitHub signs a list of their files. This needs the GitHub command line tool.
const ytDlpRelease = JSON.parse(execFileSync('gh', ['api', 'repos/yt-dlp/yt-dlp/releases/latest'], { encoding: 'utf8' })).tag_name;
execFileSync('gh', ['release', 'verify-asset', ytDlpRelease, path.join(out, 'bin', 'yt-dlp.exe'), '--repo', 'yt-dlp/yt-dlp'], { stdio: ['ignore', 'ignore', 'inherit'] });
versions.ytDlp = run('yt-dlp.exe', '--version');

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
const ffmpegSource = /^Source Code: (https:\S+)/m.exec(fs.readFileSync(`${ffmpeg}.README`, 'utf8'))?.[1];
if (!ffmpegSource) throw new Error('The note next to ffmpeg.exe does not say where its source code is.');
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(out, 'LICENSE.txt'));
// Opened in the person's own browser, from where the button goes to the bookmarks bar.
fs.copyFileSync(path.join(root, 'src-tauri', 'bookmark.html'), path.join(out, 'bookmark.html'));
const line = '='.repeat(80);
fs.writeFileSync(path.join(out, 'THIRD-PARTY-NOTICES.txt'), [
  `Pullio ${version} is licensed under the MIT License (LICENSE.txt). It contains the following software.`,
  `${line}\nFFmpeg (bin/ffmpeg.exe)\n${versions.ffmpeg}\n\nThis build is licensed under the GNU General Public License, version 3, printed below.\nIt is a separate program that Pullio starts. Its source code: ${ffmpegSource}\nThe build and its libraries: https://www.gyan.dev/ffmpeg/builds and https://github.com/eugeneware/ffmpeg-static/releases`,
  `${line}\nyt-dlp ${versions.ytDlp} (bin/yt-dlp.exe)\n\nyt-dlp is in the public domain (Unlicense). Its Windows program also contains parts under other licenses,\nincluding the GNU General Public License, version 3 or later, printed below. It is a separate program that Pullio starts.\nSource and the full list: https://github.com/yt-dlp/yt-dlp (THIRD_PARTY_LICENSES.txt)`,
  `${line}\nGNU General Public License, version 3\n\n${gpl}`,
  ...[...texts.values()].map(({ names, text }) => `${line}\n${[...names].join('\n')}\n\n${text}`),
].join('\n\n'));

const size = (file) => `${(fs.statSync(path.join(out, file)).size / 1024 / 1024).toFixed(1)} MB`;
console.log(`Pullio ${version}: server ${size('dist/server.cjs')}, Node ${versions.node} ${size('bin/pullio-core.exe')}, ${versions.ffmpeg.split(' Copyright')[0]} ${size('bin/ffmpeg.exe')}, yt-dlp ${versions.ytDlp} ${size('bin/yt-dlp.exe')}, licenses of ${texts.size} kinds ${size('THIRD-PARTY-NOTICES.txt')}`);
