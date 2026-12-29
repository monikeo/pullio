/**
 * Updates the installed Windows app to a newer build, in all the ways a person can meet.
 *
 *   node tests/windows/build-next.mjs
 *   npx tsx tests/windows/app-update.ts <folder for pictures and results>
 *
 * A small server on this computer stands in for GitHub Releases, and the installed copy gets a key
 * that is made here. The update itself is a normal installer without that key.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { installerName, signRelease } from '../../src/lib/updater.server';
import { bundleServer } from '../../scripts/bundle-server.mjs';
import { check, data, disconnect, exe, files, finish, folder, install, installerOf, launch, openTab, page, picture, powershell, program, registry, running, same, sleep, until, version } from './app';

const next = version.replace(/\d+$/, (patch) => String(Number(patch) + 1));
const pair = () => crypto.generateKeyPairSync('ed25519'); const ours = pair(); const stranger = pair();
const update = fs.readFileSync(installerOf(next)); const changed = Buffer.from(update); changed[update.length >> 1] ^= 1;
const listFor = (key: crypto.KeyObject, number = next) => signRelease({ app: 'pullio-windows-x64', version: number, size: update.length, sha256: crypto.createHash('sha256').update(update).digest('hex') }, key);

const site = { list: null as string | null, file: update as Buffer, installers: 0 };
const server = http.createServer((req, res) => {
  if (req.url === '/latest/download/update.json' && site.list) res.end(site.list);
  else if (req.url === `/download/v${next}/${installerName(next)}`) { site.installers++; res.end(site.file); } else res.writeHead(404).end();
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

const updates = path.join(data, 'pullio-data', 'updates');
const waiting = () => fs.existsSync(updates) ? fs.readdirSync(updates).filter((name) => name.includes('setup')) : [];
const installed = () => powershell(`(Get-Item '${exe}').VersionInfo.ProductVersion`);
const shown = () => powershell('(Get-Process Pullio -ErrorAction SilentlyContinue).MainWindowHandle') !== '0';
/** The older version, with a server that trusts the key of this test. */
async function installOld() {
  site.list = null; site.file = update; install();
  await bundleServer(path.join(program, 'core', 'dist', 'server.cjs'), { keys: [ours.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')], base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, firstMs: 2000, quietMs: 3000 });
  same(installed(), version, 'the installed version');
}

await check('Updates that are not signed by Pullio, or were changed, are refused', async () => {
  await installOld(); launch(); const win = await page(90_000); await openTab(win, 'Settings');
  const card = win.getByRole('region', { name: 'Windows app' }); const look = card.getByRole('button', { name: 'Check for updates' });
  await card.getByText('You have the newest version.').waitFor({ timeout: 15_000 });
  site.list = listFor(stranger.privateKey); await look.click(); await card.getByText(/not signed by Pullio/).waitFor({ timeout: 10_000 }); same(site.installers, 0, 'downloaded installers');
  site.list = listFor(ours.privateKey, '0.0.1'); await look.click(); await card.getByText('You have the newest version.').waitFor({ timeout: 10_000 });
  site.list = listFor(ours.privateKey); site.file = changed; await look.click(); await card.getByText(/did not match its signature/).waitFor({ timeout: 30_000 });
  await card.scrollIntoViewIfNeeded(); picture('update-refused'); same(waiting().length, 0, 'installers on disk'); same(installed(), version, 'the installed version');
});

await check('"Restart and update" installs the new version and keeps settings', async () => {
  const win = await page(); site.file = update; await openTab(win, 'Settings');
  const card = win.getByRole('region', { name: 'Windows app' }); const autostart = win.getByLabel('Start with Windows');
  await autostart.check(); await until('the box', () => autostart.isEnabled()); await win.getByLabel('Embed Tags, Chapters & Cover Art').uncheck(); await sleep(1000);
  fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'kept.txt'), 'kept');
  await card.getByRole('button', { name: 'Check for updates' }).click(); const restart = card.getByRole('button', { name: 'Restart and update' }); await restart.waitFor({ timeout: 30_000 });
  await card.scrollIntoViewIfNeeded(); picture('update-ready');
  const start = Date.now(); await restart.click(); await disconnect(); await sleep(2500); picture('updating');
  await until('the new version', () => installed() === next, 60_000); await until('the end of the installer', () => !waiting().length, 30_000);
  const again = await page(60_000); const seconds = ((Date.now() - start) / 1000).toFixed(0);
  same(await again.evaluate(async () => (await (await fetch('/api/health')).json()).version), next, 'the running version'); same(running('Pullio'), '1', 'copies of Pullio'); picture('updated');
  await openTab(again, 'Settings'); const embed = again.getByLabel('Embed Tags, Chapters & Cover Art'); await embed.waitFor(); same(await embed.isChecked(), false, 'the setting'); same(await again.getByLabel('Start with Windows').isChecked(), true, 'starting with Windows');
  if (!registry('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'Pullio').includes('--hidden')) throw new Error('the entry for starting with Windows is gone');
  if (!files().includes('kept.txt')) throw new Error('a downloaded file is gone');
  return `${seconds} s from the click to the new window`;
});

await check('Quitting installs a waiting update, and Pullio stays closed', async () => {
  await disconnect(); await installOld(); site.list = listFor(ours.privateKey); launch(); const win = await page(60_000); await openTab(win, 'Settings');
  await win.getByRole('region', { name: 'Windows app' }).getByText(`Pullio ${next} is ready`, { exact: false }).waitFor({ timeout: 30_000 });
  const keep = win.getByLabel(/Keep running/i); await keep.uncheck(); await until('the box', () => keep.isEnabled()); await disconnect();
  powershell('(Get-Process Pullio).CloseMainWindow()'); await until('the new version', () => running('Pullio', 'pullio-core') === '0' && installed() === next, 60_000);
  await sleep(4000); same(running('Pullio', 'pullio-core'), '0', 'running parts');
});

await check('Without an open window, an update installs by itself and Pullio stays in the background', async () => {
  await installOld(); site.list = listFor(ours.privateKey); launch('--hidden');
  await until('the new version', () => installed() === next && running('pullio-core') === '1' && running('Pullio') === '1', 90_000);
  await sleep(4000); same(shown(), false, 'a visible window'); await until('no installer on disk', () => !waiting().length);
});

server.closeAllConnections(); server.close();
execFileSync(exe, ['--quit'], { timeout: 20_000 }); execFileSync(path.join(program, 'uninstall.exe'), ['/S'], { timeout: 60_000 });
await finish('Update of the Windows app');
