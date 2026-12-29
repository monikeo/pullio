/**
 * Installs the built Windows app, uses it like a person would, and removes it again.
 *
 *   npx tsx tests/windows/installed-app.ts <installer.exe> <folder for pictures and results>
 *
 * It changes the computer it runs on (installs, autostart, files in Downloads\Pullio), so it only
 * runs on a test machine. Every check is reported, also after an earlier one failed.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import { WebSocket } from 'ws';

if (process.env.CI !== 'true') throw new Error('This installs and removes Pullio. It only runs on a test machine (CI=true).');
const installer = path.resolve(process.argv[2]); const results = path.resolve(process.argv[3]); fs.mkdirSync(results, { recursive: true });
const local = process.env.LOCALAPPDATA!; const program = path.join(local, 'Pullio'); const exe = path.join(program, 'Pullio.exe');
const data = path.join(local, 'io.github.monikeo.pullio'); const folder = path.join(os.homedir(), 'Downloads', 'Pullio');
const DEBUG_PORT = 9333; const SONG = 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, check: () => T | Promise<T>, timeoutMs = 20_000): Promise<NonNullable<T>> {
  let last: unknown;
  for (const end = Date.now() + timeoutMs; Date.now() < end;) { try { const value = await check(); if (value) return value; } catch (error) { last = error; } await sleep(100); }
  throw new Error(`${what} did not happen within ${timeoutMs / 1000} s${last ? ` (${last})` : ''}`);
}
const same = (actual: unknown, expected: unknown, what: string) => { if (actual !== expected) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); };
const powershell = (script: string) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim();
const registry = (key: string, name = '') => { try { return execFileSync('reg.exe', ['query', key, ...(name ? ['/v', name] : ['/ve'])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
const files = () => fs.existsSync(folder) ? fs.readdirSync(folder) : [];

interface Row { ProcessId: number; ParentProcessId: number; Name: string; Cpu: number; Memory: number }
/** Pullio and everything it started, with processor time in ms and private memory in bytes. */
function tree(): Row[] {
  const rows: Row[] = JSON.parse(powershell(`$m=@{}; Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object { $m[[int]$_.IDProcess]=[long]$_.WorkingSetPrivate }
    Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ProcessId=$_.ProcessId;ParentProcessId=$_.ParentProcessId;Name=$_.Name;Cpu=($_.KernelModeTime+$_.UserModeTime)/10000;Memory=$m[[int]$_.ProcessId]} } | ConvertTo-Json -Compress`));
  const found = rows.filter((row) => row.Name === 'Pullio.exe');
  for (const row of found) found.push(...rows.filter((child) => child.ParentProcessId === row.ProcessId && !found.includes(child)));
  return found;
}
const running = (...names: string[]) => powershell(`(Get-Process ${names.join(',')} -ErrorAction SilentlyContinue | Measure-Object).Count`);
const megabytes = (rows: Row[]) => Math.round(rows.reduce((sum, row) => sum + (row.Memory || 0), 0) / 1024 / 1024);
function picture(name: string) {
  powershell(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $i.Save('${path.join(results, `${name}.png`)}')`);
}

let browser: Browser | null = null;
function launch(...args: string[]) {
  spawn(exe, args, { detached: true, stdio: 'ignore', env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${DEBUG_PORT}` } }).unref();
}
/** The page in the app's window, once Pullio shows. */
async function page(timeoutMs = 45_000): Promise<Page> {
  return until('the window', async () => {
    if (!browser?.isConnected()) browser = await chromium.connectOverCDP(`http://127.0.0.1:${DEBUG_PORT}`, { timeout: 2000 });
    const found = browser.contexts().flatMap((context) => context.pages()).find((item) => /^http:\/\/127\.0\.0\.1:\d+\/$/.test(item.url()));
    if (!found) return null;
    await found.getByRole('navigation').getByRole('button').first().waitFor({ timeout: 1500 });
    return found;
  }, timeoutMs);
}
const disconnect = async () => { await browser?.close().catch(() => {}); browser = null; };
const openTab = async (win: Page, name: string) => { await win.evaluate(() => window.scrollTo(0, 0)); await win.getByRole('navigation').getByRole('button', { name }).first().click(); };
/** Runs code in the page without Playwright, which would take over the page's downloads. */
async function evaluate(expression: string): Promise<unknown> {
  const targets: any[] = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json();
  const target = targets.find((item) => item.type === 'page' && item.url.startsWith('http://127.0.0.1:')); if (!target) throw new Error('no page');
  const socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  try {
    return await new Promise((resolve, reject) => {
      socket.on('message', (raw) => { const message = JSON.parse(String(raw)); if (message.id === 1) message.result?.exceptionDetails ? reject(new Error(JSON.stringify(message.result.exceptionDetails).slice(0, 300))) : resolve(message.result?.result?.value); });
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }));
    });
  } finally { socket.close(); }
}
const quit = async () => { await disconnect(); execFileSync(exe, ['--quit']); await until('quitting', () => running('Pullio', 'pullio-core') === '0', 20_000); };

const report: string[] = []; let failed = 0;
async function check(name: string, work: () => Promise<string | void>) {
  const start = Date.now();
  try { const note = await work(); report.push(`| PASS | ${name} | ${note || ''} |`); console.log(`PASS ${name} (${((Date.now() - start) / 1000).toFixed(1)} s) ${note || ''}`); } catch (error) {
    failed++; const text = String(error instanceof Error ? error.message : error).replace(/\s+/g, ' ').slice(0, 500);
    report.push(`| FAIL | ${name} | ${text.replaceAll('|', '/')} |`); console.log(`FAIL ${name}: ${text}`); try { picture(`failed-${failed}`); } catch {}
  }
}

const install = () => { const start = Date.now(); execFileSync(installer, ['/S']); return ((Date.now() - start) / 1000).toFixed(1); };
const folderSize = (directory: string) => (fs.readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).reduce((sum, entry) => sum + fs.statSync(path.join(entry.parentPath, entry.name)).size, 0) / 1024 / 1024).toFixed(0);

await check('Installs without administrator rights', async () => {
  const seconds = install(); if (!fs.existsSync(exe)) throw new Error('Pullio.exe is missing');
  if (!registry('HKCU\\Software\\Classes\\pullio\\shell\\open\\command').includes(exe)) throw new Error('pullio:// links are not registered');
  if (!fs.existsSync(path.join(program, 'core', 'THIRD-PARTY-NOTICES.txt'))) throw new Error('the licenses are missing');
  return `installer ${(fs.statSync(installer).size / 1024 / 1024).toFixed(1)} MB, on disk ${folderSize(program)} MB, ${seconds} s`;
});

await check('First start opens the window', async () => {
  const start = Date.now(); launch(); const win = await page(90_000); const seconds = (Date.now() - start) / 1000;
  await win.evaluate(() => { (window as any).stayed = true; }); await sleep(1500); picture('window'); await win.screenshot({ path: path.join(results, 'page.png') });
  return `${seconds.toFixed(1)} s`;
});

await check('The page has no access to Windows, and others have no access to Pullio', async () => {
  const win = await page(); const origin = new URL(win.url()).origin;
  const answers = await win.evaluate(async () => {
    const tauri = (window as any).__TAURI_INTERNALS__; const commands: [string, object][] = [['plugin:dialog|message', { message: 'x' }], ['plugin:autostart|enable', {}], ['plugin:window|close', { label: 'main' }], ['plugin:path|resolve_directory', { directory: 1 }]];
    return Promise.all(commands.map(([name, args]) => tauri ? tauri.invoke(name, args).then(() => `${name} worked`, () => 'refused') : 'refused'));
  });
  same(answers.join(), 'refused,refused,refused,refused', 'commands from the page');
  for (const address of ['/', '/api/health', '/api/cookies', '/desktop/start?key=guess']) same((await fetch(origin + address)).status, 403, address);
  same(await win.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0, 'service workers');
  if (/:3000$/.test(origin)) throw new Error('the port is not random');
});

await check('Converts a file with the bundled FFmpeg and saves it to the folder', async () => {
  const win = await page(); const source = path.join(results, 'clip.mp4');
  execFileSync(path.join(program, 'core', 'bin', 'ffmpeg.exe'), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=5', '-f', 'lavfi', '-i', 'sine=duration=5', '-pix_fmt', 'yuv420p', '-shortest', source]);
  await openTab(win, 'Converter'); await win.locator('input[type="file"]').first().setInputFiles(source); await win.getByRole('button', { name: /^Convert clip/ }).click();
  await win.getByRole('button', { name: /^Show clip.* in its folder$/ }).waitFor({ timeout: 45_000 });
  const saved = files().find((name) => name.startsWith('clip')); if (!saved) throw new Error(`the folder has ${files()}`);
  return saved;
});

await check('Downloads with the bundled yt-dlp and saves to the folder', async () => {
  const win = await page(); const before = files().length;
  await openTab(win, 'Downloader'); await win.getByRole('textbox', { name: 'Video, audio or playlist link' }).fill(SONG);
  await win.getByRole('button', { name: 'Start Download' }).click({ timeout: 60_000 });
  await win.getByRole('button', { name: /^Show SoundHelix.* in its folder$/ }).waitFor({ timeout: 90_000 });
  same(files().length, before + 1, 'files in the folder'); picture('transfer');
  await win.getByRole('button', { name: /^Show SoundHelix.* in its folder$/ }).click(); await sleep(3000); picture('explorer');
  const shown = powershell(`(New-Object -ComObject Shell.Application).Windows() | ForEach-Object { $_.Document.Folder.Self.Path }`); if (!shown.includes(folder)) throw new Error(`Explorer shows "${shown}"`);
  powershell('(New-Object -ComObject Shell.Application).Windows() | ForEach-Object { $_.Quit() }');
  return files().find((name) => name.startsWith('SoundHelix'));
});

await check('Files the page makes are saved to the folder without a question', async () => {
  const win = await page(); await openTab(win, 'History'); await win.waitForTimeout(500); await disconnect();
  await evaluate(`window.addEventListener('pullio-saved', (event) => { window.savedFile = event.detail; }); [...document.querySelectorAll('button')].find((button) => /export/i.test(button.textContent + button.ariaLabel)).click()`);
  const saved = await until('the saved file', () => evaluate('window.savedFile')) as { name: string; ok: boolean };
  same(saved.ok, true, 'saved'); if (!files().includes(saved.name)) throw new Error(`${saved.name} is not in ${files()}`);
  JSON.parse(fs.readFileSync(path.join(folder, saved.name), 'utf8'));
  return saved.name;
});

await check('Starting with Windows can be turned on and off', async () => {
  const win = await page(); await openTab(win, 'Settings'); const box = win.getByLabel('Start with Windows');
  const entry = () => ['HKCU', 'HKLM'].map((root) => registry(`${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\Run`, 'Pullio')).join('');
  await box.check(); await until('the entry', () => entry().includes('--hidden')); if (!entry().includes(`"${exe}" --hidden`) && !entry().includes(`${exe} --hidden`)) throw new Error(entry());
  await until('the box', () => box.isEnabled()); await box.uncheck(); await until('no entry', () => !entry());
});

await check('The folder dialog changes the folder', async () => {
  const win = await page(); await openTab(win, 'Settings'); const chosen = path.join(results, 'Chosen ទឹក'); fs.mkdirSync(chosen, { recursive: true });
  const card = win.getByRole('region', { name: 'Windows app' }); await card.getByRole('button', { name: 'Change folder' }).click(); await sleep(3000); picture('dialog');
  // SendKeys cannot type Khmer, so the path is pasted.
  powershell(`Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::SetText([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(chosen).toString('base64')}'))); [Windows.Forms.SendKeys]::SendWait('^v'); Start-Sleep -Milliseconds 500; [Windows.Forms.SendKeys]::SendWait('{ENTER}')`);
  await card.getByText('New files go to this folder').waitFor({ timeout: 10_000 }); if (!(await card.textContent())!.includes(chosen)) throw new Error('another folder is shown');
});

await check('A pullio:// link opens in the running window, which only looks it up', async () => {
  const win = await page(); const before = await win.evaluate(async () => (await (await fetch('/api/jobs')).json()).jobs.length);
  execFileSync('cmd.exe', ['/c', 'start', '', `pullio://open?url=${encodeURIComponent(SONG)}`]);
  const field = win.getByRole('textbox', { name: 'Video, audio or playlist link' }); await until('the link', async () => await field.inputValue() === SONG);
  same(running('Pullio'), '1', 'copies of Pullio'); await sleep(2000); same(await win.evaluate(async () => (await (await fetch('/api/jobs')).json()).jobs.length), before, 'transfers');
  execFileSync('cmd.exe', ['/c', 'start', '', 'pullio://open?url=file%3A%2F%2F%2FC%3A%2FWindows%2Fwin.ini']); await sleep(1500); same(await field.inputValue(), SONG, 'the field after a file link');
});

await check('Closing the window keeps Pullio and its page, and opening is instant', async () => {
  await (await page()).evaluate(() => { (window as any).stayed = true; }); const core = tree().find((row) => row.Name === 'pullio-core.exe')!.ProcessId;
  same(powershell('(Get-Process Pullio).CloseMainWindow()'), 'True', 'close'); await until('the hidden window', () => powershell('(Get-Process Pullio).MainWindowHandle') === '0'); await sleep(1500); picture('closed');
  same(tree().find((row) => row.Name === 'pullio-core.exe')?.ProcessId, core, 'the server');
  const start = Date.now(); launch(); await until('the window again', () => powershell('(Get-Process Pullio).MainWindowHandle') !== '0'); const seconds = ((Date.now() - start) / 1000).toFixed(1);
  same(await (await page()).evaluate(() => (window as any).stayed), true, 'the same page'); return `${seconds} s, including the test's own delay`;
});

await check('Uses little when idle', async () => {
  const measure = async () => { await sleep(4000); const first = tree(); await sleep(20_000); const last = tree(); const cpu = last.reduce((sum, row) => sum + row.Cpu, 0) - first.reduce((sum, row) => sum + row.Cpu, 0); return { memory: megabytes(last), cpu: cpu / 20_000 * 100, parts: last }; };
  const win = await page(); await openTab(win, 'Downloader'); await disconnect(); const open = await measure();
  powershell('(Get-Process Pullio).CloseMainWindow()'); const closed = await measure(); launch(); await sleep(1000);
  const part = (name: string) => megabytes(open.parts.filter((row) => row.Name.toLowerCase() === name));
  const note = `window open: ${open.memory} MB (window ${part('pullio.exe')}, server ${part('pullio-core.exe')}, yt-dlp ${part('yt-dlp.exe')}, page ${part('msedgewebview2.exe')}), ${open.cpu.toFixed(2)}% of one processor core; closed: ${closed.memory} MB, ${closed.cpu.toFixed(2)}%`;
  if (open.cpu > 5 || closed.cpu > 5) throw new Error(note); return note;
});

await check('Cookies are encrypted, and everything is still there after a restart', async () => {
  let win = await page(); same(await win.evaluate(async () => (await fetch('/api/cookies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cookies: 'sid=secret-value', domain: '.example.com' }) })).status), 200, 'saving a cookie');
  await openTab(win, 'Settings'); await win.getByLabel('Embed Tags, Chapters & Cover Art').uncheck(); await sleep(1000); const port = new URL(win.url()).port; await quit();
  for (const entry of fs.readdirSync(data, { recursive: true, withFileTypes: true })) { const file = path.join(entry.parentPath, entry.name); if (entry.isFile() && entry.name !== 'yt-dlp.exe' && !file.includes('EBWebView') && fs.readFileSync(file).includes('secret-value')) throw new Error(`${file} shows the cookie`); }
  const start = Date.now(); launch(); win = await page(); const seconds = ((Date.now() - start) / 1000).toFixed(1);
  if (new URL(win.url()).port === port) throw new Error('the port did not change');
  same(await win.evaluate(async () => (await (await fetch('/api/cookies')).json()).configured), true, 'the cookie'); await win.evaluate(() => fetch('/api/cookies', { method: 'DELETE' }));
  await win.getByLabel('Embed Tags, Chapters & Cover Art').waitFor({ timeout: 10_000 }); same(await win.getByLabel('Embed Tags, Chapters & Cover Art').isChecked(), false, 'the setting');
  await openTab(win, 'History'); await win.getByText('SoundHelix-Song-1').first().waitFor({ timeout: 10_000 }); return `second start ${seconds} s`;
});

await check('A stopped server is started again, and the window follows', async () => {
  await page(); await disconnect(); powershell('Stop-Process -Name pullio-core -Force'); await sleep(1500);
  await (await page()).getByRole('navigation').waitFor(); same(running('pullio-core'), '1', 'servers');
});

await check('Nothing is left when Pullio is killed during a conversion', async () => {
  const win = await page(); const long = path.join(results, 'long.mp4');
  execFileSync(path.join(program, 'core', 'bin', 'ffmpeg.exe'), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=40', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', long]);
  await openTab(win, 'Converter'); await win.locator('input[type="file"]').first().setInputFiles(long); await win.getByRole('button', { name: 'Customize format and quality for long.mp4' }).click();
  await win.getByRole('button', { name: 'Video Formats' }).click(); await win.getByRole('button', { name: /^WEBM/ }).click(); await win.getByRole('button', { name: 'Convert long.mp4' }).click();
  await until('FFmpeg', () => running('ffmpeg') !== '0', 30_000); await disconnect(); powershell('Stop-Process -Name Pullio -Force'); await until('the end of all parts', () => running('Pullio', 'pullio-core', 'ffmpeg', 'yt-dlp') === '0', 10_000);
});

await check('Installing over a running Pullio closes it first and keeps everything', async () => {
  launch(); await page(); await disconnect(); install(); same(running('Pullio', 'pullio-core'), '0', 'running parts');
  launch('--hidden'); await until('the server', () => running('pullio-core') === '1'); await sleep(3000); same(powershell('(Get-Process Pullio).MainWindowHandle'), '0', 'a hidden start shows no window');
  launch(); const win = await page(); await openTab(win, 'History'); await win.getByText('SoundHelix-Song-1').first().waitFor({ timeout: 10_000 });
});

await check('Quits completely', async () => { const start = Date.now(); await quit(); same(running('Pullio', 'pullio-core', 'ffmpeg', 'yt-dlp'), '0', 'running parts'); return `${((Date.now() - start) / 1000).toFixed(1)} s`; });

await check('Uninstalls, but keeps the downloaded files', async () => {
  execFileSync(path.join(program, 'uninstall.exe'), ['/S']); await until('the removed program', () => !fs.existsSync(program), 30_000);
  if (registry('HKCU\\Software\\Classes\\pullio\\shell\\open\\command')) throw new Error('pullio:// links are still registered');
  if (!files().length) throw new Error('the downloaded files are gone');
});

await disconnect();
try { fs.copyFileSync(path.join(data, 'pullio.log'), path.join(results, 'pullio.log')); } catch {}
const table = `### Installed Windows app\n\n| Result | Check | Notes |\n| :--- | :--- | :--- |\n${report.join('\n')}\n`;
fs.writeFileSync(path.join(results, 'report.md'), table); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, table);
console.log(`${report.length - failed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
