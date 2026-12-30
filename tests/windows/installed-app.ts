/**
 * Installs the built Windows app, uses it like a person would, and removes it again.
 *
 *   npx tsx tests/windows/installed-app.ts <folder for pictures and results>
 *
 * Every check is reported, also after an earlier one failed.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { buildExtension } from '../../scripts/build-extension';
import { check, closeWindow, copy, data, disconnect, evaluate, exe, failures, files, finish, folder, folderSize, install, installerOf, launch, megabytes, offerPage, offerState, openTab, page, picture, powershell, program, quit, registry, results, running, same, showWindow, sleep, tree, until, version, windowState } from './app';

const SONG = 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3';
const SECOND_SONG = 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3';
/** Only offered. Nothing is asked from these sites. */
const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'; const NEWER = 'https://vimeo.com/76979871';
/** The folder that one check chooses. Later files go there. */
const chosen = path.join(results, 'Chosen ទឹក');
/** As when a link is clicked in a browser. */
const openLink = (link: string) => execFileSync('cmd.exe', ['/c', 'start', '', link], { timeout: 20_000 });

await check('Installs for the current user', async () => {
  const seconds = install(); if (!fs.existsSync(exe)) throw new Error('Pullio.exe is missing');
  if (!registry('HKCU\\Software\\Classes\\pullio\\shell\\open\\command').includes(exe)) throw new Error('pullio:// links are not registered');
  if (!fs.existsSync(path.join(program, 'core', 'THIRD-PARTY-NOTICES.txt'))) throw new Error('the licenses are missing');
  return `installer ${(fs.statSync(installerOf(version)).size / 1024 / 1024).toFixed(1)} MB, on disk ${folderSize(program)} MB, ${seconds} s`;
});

await check('First start opens the window', async () => {
  const start = Date.now(); launch(); const win = await page(90_000); const seconds = (Date.now() - start) / 1000;
  await win.evaluate(() => { (window as any).stayed = true; }); await sleep(1500); picture('window'); await win.screenshot({ path: path.join(results, 'page.png') });
  return `${seconds.toFixed(1)} s`;
});

if (failures()) await finish('Installed Windows app'); // Everything else needs the window.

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
  const entry = (root = 'HKCU') => registry(`${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\Run`, 'Pullio');
  await box.check(); await until('the entry', () => entry().includes('--hidden')); if (!entry().includes(`"${exe}" --hidden`) && !entry().includes(`${exe} --hidden`)) throw new Error(entry());
  same(entry('HKLM'), '', 'an entry for everyone on the computer');
  await until('the box', () => box.isEnabled()); await box.uncheck(); await until('no entry', () => !entry());
});

await check('The folder dialog changes the folder', async () => {
  const win = await page(); await openTab(win, 'Settings'); fs.mkdirSync(chosen, { recursive: true });
  const card = win.getByRole('region', { name: 'Windows app' }); await card.getByRole('button', { name: 'Change folder' }).click(); await sleep(3000); picture('dialog');
  // SendKeys cannot type Khmer, so the path is pasted.
  powershell(`Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::SetText('${chosen}'); [Windows.Forms.SendKeys]::SendWait('^v')`); await sleep(1000); picture('dialog-path');
  const done = card.getByText('New files go to this folder');
  // The first Enter can go to the list of suggestions.
  for (let press = 0; press < 3 && !await done.isVisible(); press++) { powershell(`Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.SendKeys]::SendWait('{ENTER}')`); await sleep(1500); picture(`dialog-enter-${press + 1}`); }
  await done.waitFor({ timeout: 5000 }); if (!(await card.textContent())!.includes(chosen)) throw new Error('another folder is shown');
});

await check('A pullio:// link opens in the running window, which only looks it up', async () => {
  const win = await page(); const before = await win.evaluate(async () => (await (await fetch('/api/jobs')).json()).jobs.length);
  openLink(`pullio://open?url=${encodeURIComponent(SONG)}`);
  const field = win.getByRole('textbox', { name: 'Video, audio or playlist link' }); await until('the link', async () => await field.inputValue() === SONG);
  same(running('Pullio'), '1', 'copies of Pullio'); await sleep(2000); same(await win.evaluate(async () => (await (await fetch('/api/jobs')).json()).jobs.length), before, 'transfers');
  openLink('pullio://open?url=file%3A%2F%2F%2FC%3A%2FWindows%2Fwin.ini'); await sleep(1500); same(await field.inputValue(), SONG, 'the field after a file link');
});

await check('Smart copy offers a copied link next to the clock, and leaves everything else alone', async () => {
  let win = await page(); await openTab(win, 'Settings'); same(await win.getByLabel('Smart copy').isChecked(), false, 'Smart copy at first');
  closeWindow(); copy(VIDEO); await sleep(2000); same(offerState(), 'none', 'the small window while Smart copy is off');
  await showWindow(); win = await page(); const box = win.getByLabel('Smart copy'); await box.check(); await until('the setting', () => box.isEnabled());
  copy(VIDEO); await sleep(2000); same(offerState(), 'none', 'the small window for a link copied in Pullio itself');
  closeWindow(); for (const [text, isPrivate] of [['correct horse battery staple', false], ['https://www.youtube.com/@channel', false], [VIDEO, true]] as const) { copy(text, isPrivate); await sleep(1500); same(offerState(), 'none', `the small window for ${isPrivate ? 'a private copy' : text}`); }

  const start = Date.now(); copy(VIDEO); const state = await until('the small window', () => { const now = offerState(); return now !== 'none' && now; }); const seconds = ((Date.now() - start) / 1000).toFixed(1); picture('offer');
  const [right, bottom] = state.split(' ').map(Number); if (right < 0 || right > 40 || bottom < 0 || bottom > 40 || !state.includes('on top')) throw new Error(`the small window is at ${state}`);
  if (state.includes('in front')) throw new Error('the small window took the keyboard');
  await (await offerPage('YouTube video')).screenshot({ path: path.join(results, 'offer-page.png') });
  copy(NEWER); await offerPage('Vimeo video'); await disconnect(); await until('the end of the small window', () => offerState() === 'none', 30_000);
  // Copying in other programs must keep working while Pullio watches.
  copy('nothing to download here', false, 15); same(offerState(), 'none', 'the small window after other copies');
  same(windowState(), 'hidden', 'the window'); return `after ${seconds} s, ${right} and ${bottom} pixels from the corner`;
});

await check('The browser button is off until someone sets it up, and the steps open in the browser', async () => {
  // On a new computer, Edge first asks about colors and an account, in front of every page.
  execFileSync('reg.exe', ['add', 'HKLM\\Software\\Policies\\Microsoft\\Edge', '/v', 'HideFirstRunExperience', '/t', 'REG_DWORD', '/d', '1', '/f'], { stdio: 'ignore' });
  await showWindow(); const win = await page(); await openTab(win, 'Settings'); const box = win.getByLabel('Browser button'); await until('the settings', () => box.isEnabled()); same(await box.isChecked(), false, 'the browser button at first');
  openLink(`pullio://offer?url=${encodeURIComponent(VIDEO)}`); await sleep(2500); same(offerState(), 'none', 'the small window while the button is off');
  await win.getByRole('button', { name: 'Set it up' }).click(); const shown = `Get-Process | Where-Object { $_.MainWindowTitle -like '*Pullio button*' }`;
  const name = await until('the page in a browser', () => powershell(`(${shown}).Name`), 45_000); picture('bookmark'); powershell(`${shown} | ForEach-Object { $_.CloseMainWindow() }`);
  same(await box.isChecked(), true, 'the browser button after setting it up'); return name;
});

await check('The browser button offers the open page in Edge and Chrome', async () => {
  const code = /href="javascript:([^"]+)"/.exec(fs.readFileSync(path.join(program, 'core', 'bookmark.html'), 'utf8'))![1]; const versions: string[] = [];
  for (const [channel, policies, id] of [['msedge', 'Microsoft\\Edge', 'aaaaaaaaaaa'], ['chrome', 'Google\\Chrome', 'bbbbbbbbbbb']]) {
    // The question "Open Pullio?" belongs to the browser. A test cannot click it, so this computer always says yes.
    execFileSync('reg.exe', ['add', `HKLM\\Software\\Policies\\${policies}`, '/v', 'AutoLaunchProtocolsFromOrigins', '/t', 'REG_SZ', '/d', JSON.stringify([{ allowed_origins: ['*'], protocol: 'pullio' }]), '/f'], { stdio: 'ignore' });
    const other = await chromium.launch({ channel, headless: false }); versions.push(`${channel} ${other.version()}`);
    try {
      const tab = await other.newPage(); const link = `https://www.youtube.com/watch?v=${id}`;
      // A stand-in page at that address, with strict rules like the real one.
      await tab.route('**/*', (route) => route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': "script-src 'nonce-x'; require-trusted-types-for 'script'" }, body: '<title>Video</title>' }));
      await tab.goto(link); await tab.evaluate(code); const offer = await offerPage(id); same(tab.url(), link, 'the page in the browser'); picture(`offer-${channel}`);
      await offer.getByRole('button', { name: 'Close' }).click(); await until('the closed small window', () => offerState() === 'none');
    } finally { await other.close(); }
  }
  return versions.join(', ');
});

await check('The browser extension offers the page of a video in Edge and Chrome', async () => {
  const extension = await buildExtension('chrome'); const versions: string[] = [];
  // The check before this one has told both browsers to open Pullio without a question.
  for (const [channel, id] of [['msedge', '7300000000000000001'], ['chrome', '7300000000000000002']]) {
    const context = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'pullio-browser-')), { channel, headless: false, args: ['--enable-unsafe-extension-debugging'], ignoreDefaultArgs: ['--disable-extensions'] });
    const closeOffer = async () => { await (await offerPage(id)).getByRole('button', { name: 'Close' }).click(); await until('the closed small window', () => offerState() === 'none'); };
    try {
      const browser = context.browser()!; const installed = await (await browser.newBrowserCDPSession()).send('Extensions.loadUnpacked', { path: extension }); versions.push(`${channel} ${browser.version()}`);
      const tab = await context.newPage(); const link = `https://www.tiktok.com/@some.one/video/${id}`;
      await tab.route(/^https?:/, (route) => route.fulfill({ contentType: 'text/html', body: '<title>Video</title>' }));
      await tab.goto(link); await tab.getByRole('button', { name: 'Download', exact: true }).click(); await offerPage(id); same(tab.url(), link, 'the page in the browser'); picture(`extension-${channel}`); await closeOffer();
      // The toolbar menu, in a tab behind the page. A test cannot click the toolbar.
      const opened = context.waitForEvent('page'); await tab.bringToFront(); await (await context.newCDPSession(tab)).send('Target.createTarget', { url: `chrome-extension://${installed.id}/menu.html`, background: true });
      // Smart copy is on since an earlier check, so a link copied here is offered like every other one.
      // The menu must see the page in front before it comes to the front itself.
      const menu = await opened; const copyLink = menu.getByRole('button', { name: 'Copy clean link' }); await copyLink.waitFor(); await menu.bringToFront(); await copyLink.click(); await menu.getByText('Copied without tracking parts').waitFor(); await closeOffer();
      await tab.bringToFront(); await menu.getByRole('button', { name: 'Download with Pullio' }).dispatchEvent('click'); await closeOffer(); same(tab.url(), link, 'the page after the menu');
    } finally { await context.close(); }
  }
  return versions.join(', ');
});

await check('A download from the small window goes on when that closes at once', async () => {
  const before = files(chosen).length; openLink(`pullio://offer?url=${encodeURIComponent(SECOND_SONG)}`); const offer = await offerPage('Page on soundhelix.com');
  same(files(chosen).length, before, 'files before a click');
  await offer.getByRole('button', { name: 'Audio' }).click(); await offer.keyboard.press('Escape').catch(() => {}); await until('the closed small window', () => offerState() === 'none');
  await until('the file', () => files(chosen).length === before + 1, 90_000); await showWindow();
  const win = await page(); await openTab(win, 'Transfers'); await win.getByText('SoundHelix-Song-2').first().waitFor({ timeout: 10_000 }); return files(chosen).find((name) => name.includes('Song-2'));
});

await check('Closing the window keeps Pullio and its page, and opening is instant', async () => {
  await showWindow(); await (await page()).evaluate(() => { (window as any).stayed = true; }); const core = tree().find((row) => row.Name === 'pullio-core.exe')!.ProcessId;
  closeWindow(); await until('the hidden window', () => windowState() === 'hidden'); await sleep(1500); picture('closed');
  same(tree().find((row) => row.Name === 'pullio-core.exe')?.ProcessId, core, 'the server');
  const start = Date.now(); launch(); await until('the window again', () => windowState() === 'visible'); const seconds = ((Date.now() - start) / 1000).toFixed(1);
  same(await (await page()).evaluate(() => (window as any).stayed), true, 'the same page'); return `${seconds} s, including the test's own delay`;
});

await check('Uses little when idle', async () => {
  const measure = async () => { await sleep(4000); const first = tree(); await sleep(20_000); const last = tree(); const cpu = last.reduce((sum, row) => sum + row.Cpu, 0) - first.reduce((sum, row) => sum + row.Cpu, 0); return { memory: megabytes(last), cpu: cpu / 20_000 * 100, parts: last }; };
  await showWindow(); const win = await page(); await openTab(win, 'Downloader'); await disconnect(); const open = await measure();
  closeWindow(); const closed = await measure(); same(windowState(), 'hidden', 'the window'); launch(); await sleep(1000);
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

await check('The browser button starts Pullio, which then shows only the small window', async () => {
  await quit(); const start = Date.now(); openLink(`pullio://offer?url=${encodeURIComponent(SONG)}`); const offer = await offerPage('Page on soundhelix.com', 45_000); const seconds = ((Date.now() - start) / 1000).toFixed(1);
  same(windowState(), 'none', 'the window'); await offer.getByRole('button', { name: 'Open in Pullio' }).click();
  const win = await page(); const field = win.getByRole('textbox', { name: 'Video, audio or playlist link' }); await until('the link', async () => await field.inputValue() === SONG); same(offerState(), 'none', 'the small window');
  await openTab(win, 'Settings'); await until('Smart copy after a restart', () => win.getByLabel('Smart copy').isChecked(), 5000); return `${seconds} s`;
});


await check('A stopped server is started again, and the window follows', async () => {
  await page(); await disconnect(); powershell('Stop-Process -Name pullio-core -Force'); await sleep(1500);
  await (await page()).getByRole('navigation').waitFor(); same(running('pullio-core'), '1', 'servers');
});

await check('Nothing is left when Pullio is killed during a conversion', async () => {
  const win = await page(); const long = path.join(results, 'long.mp4');
  execFileSync(path.join(program, 'core', 'bin', 'ffmpeg.exe'), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1920x1080:rate=30:duration=60', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', long]);
  await openTab(win, 'Converter'); await win.locator('input[type="file"]').first().setInputFiles(long); await win.getByRole('button', { name: 'Customize format and quality for long.mp4' }).click();
  await win.getByRole('button', { name: 'Video Formats' }).click(); await win.getByRole('button', { name: /^WEBM/ }).click(); await win.getByRole('button', { name: 'Convert long.mp4' }).click();
  await until('FFmpeg', () => running('ffmpeg') !== '0', 30_000); await disconnect(); powershell('Stop-Process -Name Pullio -Force'); await until('the end of all parts', () => running('Pullio', 'pullio-core', 'ffmpeg', 'yt-dlp') === '0', 10_000);
});

await check('Installing over a running Pullio closes it first and keeps everything', async () => {
  launch(); await page(); await disconnect(); install(); same(running('Pullio', 'pullio-core'), '0', 'running parts');
  launch('--hidden'); await until('the server', () => running('pullio-core') === '1'); await sleep(3000); same(windowState(), 'none', 'the window after a hidden start');
  launch(); const win = await page(); await openTab(win, 'History'); await win.getByText('SoundHelix-Song-1').first().waitFor({ timeout: 10_000 });
});

await check('Quits completely', async () => { const start = Date.now(); await quit(); same(running('Pullio', 'pullio-core', 'ffmpeg', 'yt-dlp'), '0', 'running parts'); return `${((Date.now() - start) / 1000).toFixed(1)} s`; });

await check('Uninstalls, but keeps the downloaded files', async () => {
  execFileSync(path.join(program, 'uninstall.exe'), ['/S'], { timeout: 60_000 }); await until('the removed program', () => !fs.existsSync(program), 30_000);
  if (registry('HKCU\\Software\\Classes\\pullio\\shell\\open\\command')) throw new Error('pullio:// links are still registered');
  if (!files().length) throw new Error('the downloaded files are gone');
});

await finish('Installed Windows app');
