/**
 * The browser extension in a real browser. Every page is a stand-in at a real address: nothing here
 * contacts a website or opens Pullio.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { buildExtension } from '../../scripts/build-extension';

const ID = '7300000000000000000';
/** Rules like those of the strictest real websites. */
const STRICT = "default-src 'none'; script-src 'nonce-x'; style-src 'nonce-x'; require-trusted-types-for 'script'";
/** The page's own styles must not reach the button. */
const PAGE = '<!doctype html><title>Stand-in</title><style nonce="x">* { opacity: .1; font-size: 60px } button { display: none !important } pullio-button { display: none !important; position: static !important }</style><main>A page</main>';
const VIDEO = '<video></video>';

/** Firefox takes an unpacked extension only through its debugging connection. */
async function installInFirefox(port: number, addonPath: string) {
  const socket = net.connect(port, '127.0.0.1'); let received = Buffer.alloc(0); let next: ((message: any) => void) | undefined; const waiting: any[] = [];
  socket.on('data', (data) => {
    received = Buffer.concat([received, data]);
    for (let colon = received.indexOf(':'); colon > 0; colon = received.indexOf(':')) {
      const end = colon + 1 + Number(received.subarray(0, colon)); if (received.length < end) return;
      waiting.push(JSON.parse(received.subarray(colon + 1, end).toString())); received = received.subarray(end); next?.(waiting.shift());
    }
  });
  const answer = (wanted: (message: any) => boolean) => new Promise<any>((resolve, reject) => {
    const look = (message: any) => { if (message.error) reject(new Error(message.message || message.error)); else if (wanted(message)) resolve(message); };
    next = look; while (waiting.length) look(waiting.shift()); socket.once('error', reject);
  });
  const send = (message: object) => { const text = JSON.stringify(message); socket.write(`${Buffer.byteLength(text)}:${text}`); };
  await answer((message) => message.applicationType);
  send({ to: 'root', type: 'getRoot' }); const { addonsActor } = await answer((message) => message.addonsActor);
  send({ to: addonsActor, type: 'installTemporaryAddon', addonPath, openDevTools: false }); await answer((message) => message.addon);
  socket.destroy();
}

/** Firefox tells nobody about links for other programs. So it gets a program that writes them down. */
function standInForPullio(folder: string, profile: string) {
  const isWindows = process.platform === 'win32'; const log = path.join(folder, 'links.txt'); const program = path.join(folder, isWindows ? 'pullio.cmd' : 'pullio.sh');
  fs.writeFileSync(log, ''); fs.writeFileSync(program, isWindows ? `@echo %*>>"${log}"\r\n` : `#!/bin/sh\necho "$1" >> "${log}"\n`, { mode: 0o755 });
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'handlers.json'), JSON.stringify({ defaultHandlersVersion: {}, mimeTypes: {}, schemes: { pullio: { action: 2, handlers: [{ name: 'Pullio', path: program }] } } }));
  return log;
}

const test = base.extend<{ page: Page; sent: () => Promise<string[]> }, { context1: BrowserContext; links: { file: string } }>({
  links: [async ({}, use) => use({ file: '' }), { scope: 'worker' }],
  /** One browser with the extension for all tests of a worker. */
  context1: [async ({ playwright, browserName, links }, use) => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pullio-extension-'))); const isFirefox = browserName === 'firefox';
    const extension = await buildExtension(isFirefox ? 'firefox' : 'chrome', path.join(folder, 'extension')); const port = 20_000 + Math.floor(Math.random() * 20_000);
    const profile = path.join(folder, 'profile'); if (isFirefox) links.file = standInForPullio(folder, profile);
    const context = await playwright[browserName].launchPersistentContext(profile, isFirefox
      ? { args: ['-start-debugger-server', String(port)], firefoxUserPrefs: { 'devtools.debugger.remote-enabled': true, 'devtools.debugger.prompt-connection': false, 'network.protocol-handler.external.pullio': true, 'security.external_protocol_requires_permission': false } }
      : { channel: 'chromium', args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
    if (isFirefox) await installInFirefox(port, extension);
    // Everything that a page asks for is answered here.
    await context.route(/^https?:/, (route) => route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': STRICT }, body: PAGE + (/novideo/.test(route.request().url()) ? '' : VIDEO) + (/leftover/.test(route.request().url()) ? '<pullio-button></pullio-button>' : '') }));
    await context.addInitScript((stopLinks) => {
      const seen: string[] = []; Object.assign(window, { seen, keys: 0 });
      // The link stops here. Otherwise the browser can ask whether to open it, and no click reaches the page until someone answers.
      (window as any).navigation.addEventListener('navigate', (event: any) => { if (!event.destination.url.startsWith('pullio:')) return; seen.push(event.destination.url); if (stopLinks) event.preventDefault(); });
      document.addEventListener('keydown', () => { (window as any).keys++; });
    }, !isFirefox);
    await use(context);
    await context.close(); fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, { scope: 'worker' }],
  page: async ({ context1 }, use) => { const page = await context1.newPage(); await use(page); await page.close(); },
  /** The links that were opened in Pullio during this test. */
  sent: async ({ page, links }, use) => {
    if (links.file) fs.writeFileSync(links.file, '');
    await use(async () => links.file ? fs.readFileSync(links.file, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean) : page.evaluate(() => (window as any).seen));
  },
});

const download = (page: Page) => page.getByRole('button', { name: 'Download', exact: true });
const other = (page: Page) => page.locator('pullio-button');
/** Longer than the button needs to look at the page again. */
const settle = (page: Page) => page.waitForTimeout(2200);

test.skip(({ browserName }) => browserName === 'webkit', 'There is no version for Safari.');

test('the button is on the page of one video on every website', async ({ page, browserName }) => {
  const pages = [
    `https://www.tiktok.com/@some.one/video/${ID}`, 'https://www.facebook.com/watch/?v=123456789', 'https://www.facebook.com/reel/123456789', 'https://www.instagram.com/reels/CaBc/', 'https://x.com/someone/status/1234567890',
    'https://www.reddit.com/r/videos/comments/abc123/a_title/', 'https://vimeo.com/76979871', 'https://soundcloud.com/artist-name/track-name', 'https://www.bilibili.com/video/BV1xx411c7mD/', 'https://www.bilibili.tv/en/video/4786094886751232',
    'https://nl.pinterest.com/pin/123456789/', `https://www.douyin.com/video/${ID}`, 'https://www.xiaohongshu.com/explore/64b1f0c2000000001201a2b3',
  ];
  for (const address of pages) { await page.goto(address); await expect(download(page), address).toBeVisible({ timeout: 5000 }); }

  const youtube = ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RD1'];
  for (const address of youtube) {
    await page.goto(address);
    if (browserName === 'firefox') await expect(download(page), address).toBeVisible({ timeout: 5000 }); else { await settle(page); await expect(other(page), address).toHaveCount(0); }
  }
});

test('the button stays away from every other page', async ({ page }) => {
  for (const address of ['https://www.tiktok.com/foryou', 'https://soundcloud.com/artist/sets/album', 'https://x.com/someone/status/1?novideo', 'https://example.com/watch?v=dQw4w9WgXcQ']) {
    await page.goto(address); await settle(page); await expect(other(page), address).toHaveCount(0);
  }
});

test('a click sends the clean link, and the page stays as it is', async ({ page, sent }) => {
  const address = `https://www.tiktok.com/@some.one/video/${ID}?is_from_webapp=1&lang=en`;
  await page.goto(address); await download(page).waitFor();
  const [box, view] = [await download(page).boundingBox(), page.viewportSize()!];
  expect(box!.height, 'the styles of the page do not reach the button').toBe(44); expect(box!.x + box!.width).toBeGreaterThan(view.width - 60); expect(box!.y).toBeGreaterThan(view.height / 2);
  expect(await other(page).evaluate((host) => { const { opacity, position, display } = getComputedStyle(host); return `${opacity} ${position} ${display}`; })).toBe('1 fixed block');

  await page.evaluate(() => (document.querySelector('pullio-button')!.shadowRoot!.querySelector('button') as HTMLElement).click());
  expect(await sent(), 'the page itself cannot press the button').toEqual([]);

  await download(page).dblclick(); await expect(page.getByRole('status'), 'a double click counts once').toHaveText('Sent to Pullio');
  await expect.poll(async () => (await sent()).length).toBe(1); const [link] = await sent();
  expect(new URL(link).host).toBe('offer'); expect(new URL(link).searchParams.get('url')).toBe(`https://www.tiktok.com/@some.one/video/${ID}`);
  expect(page.url()).toBe(address); await expect(page.getByText('A page')).toBeAttached();
  await page.keyboard.press('Space'); expect(await page.evaluate(() => (window as any).keys), 'after a click, the keys belong to the page').toBe(1);

  await page.getByRole('button', { name: 'Nothing happened?' }).click();
  await expect(page.getByRole('link', { name: 'Get it for Windows' })).toHaveAttribute('href', 'https://github.com/monikeo/pullio/releases/latest');
  await page.getByRole('button', { name: 'Close' }).click(); await expect(download(page)).toBeVisible();
});

test('the keyboard works, and the page does not notice', async ({ page, sent }) => {
  await page.goto('https://vimeo.com/76979871'); await download(page).focus(); await page.keyboard.down('Enter'); await page.keyboard.down('Enter'); await page.keyboard.down('Enter'); await page.keyboard.up('Enter');
  await expect(page.getByRole('button', { name: 'Nothing happened?' })).toBeFocused(); await expect.poll(sent).toEqual(['pullio://offer?url=https%3A%2F%2Fvimeo.com%2F76979871']);
  await page.keyboard.press('Space'); await expect(page.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Enter'); await expect(download(page)).toBeFocused();
  expect(await page.evaluate(() => (window as any).keys)).toBe(0);
});

test('the button follows the address on websites that never load a new page', async ({ page, sent }) => {
  const go = (address: string) => page.evaluate((to) => history.pushState({}, '', to), address);
  await page.goto('https://x.com/home'); await settle(page); await expect(other(page)).toHaveCount(0);
  await go('/someone/status/1'); await expect(download(page)).toBeVisible();
  await page.evaluate(() => document.querySelector('video')!.remove()); await settle(page); await expect(download(page), 'the video was scrolled away').toBeVisible();
  await go('/someone/status/2'); await expect(other(page), 'a post without a video').toHaveCount(0); await settle(page); await expect(other(page)).toHaveCount(0);
  await page.evaluate(() => document.body.append(document.createElement('video'))); await expect(download(page)).toBeVisible();
  await download(page).click(); await expect.poll(sent).toEqual(['pullio://offer?url=https%3A%2F%2Fx.com%2Fsomeone%2Fstatus%2F2']);
  await go('/home'); await expect(other(page)).toHaveCount(0);
});

test('there is one button, and none during full screen', async ({ page }) => {
  await page.goto('https://vimeo.com/76979871?leftover'); await expect(download(page)).toBeVisible(); await expect(other(page), 'the button of an old version is gone').toHaveCount(1);
  await page.evaluate(() => document.documentElement.requestFullscreen()); await expect(other(page)).toHaveCount(0);
  await page.evaluate(() => document.exitFullscreen()); await expect(download(page)).toBeVisible();
});

test('the button can be hidden on one website, and shown again', async ({ page, context1 }) => {
  await page.goto('https://vimeo.com/76979871'); const hide = page.getByRole('button', { name: 'Hide the Pullio button on Vimeo' });
  await hide.click(); await expect(page.getByRole('status')).toHaveText('Hidden on Vimeo'); await page.getByRole('button', { name: 'Undo' }).click(); await expect(download(page)).toBeVisible();
  await settle(page); await expect(download(page)).toBeVisible();

  await hide.click(); await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible(); await expect(other(page)).toHaveCount(0);
  await page.reload(); await settle(page); await expect(other(page)).toHaveCount(0);
  const second = await context1.newPage(); await second.goto(`https://www.tiktok.com/@some.one/video/${ID}`); await expect(download(second), 'other websites keep it').toBeVisible(); await second.close();
});

test('the toolbar menu copies the clean link, sends it, and brings the button back', async ({ page, context1, browserName }) => {
  test.skip(browserName !== 'chromium', 'Playwright cannot open pages of a Firefox extension.');
  const address = `https://www.tiktok.com/@some.one/video/${ID}`;
  const session = await context1.newCDPSession(page); const extension = new Promise<string>((resolve) => session.on('Runtime.executionContextCreated', ({ context }) => { if (context.origin.startsWith('chrome-extension:')) resolve(context.origin); }));
  await session.send('Runtime.enable'); await page.goto(`${address}?is_from_webapp=1`); await download(page).waitFor(); const origin = await extension;
  /** Behind the open page, because the menu asks for the tab in front. */
  const openMenu = async () => {
    const opened = context1.waitForEvent('page'); await page.bringToFront(); await session.send('Target.createTarget', { url: `${origin}/menu.html`, background: true });
    const menu = await opened; await menu.waitForLoadState(); return menu;
  };
  let menu = await openMenu(); const box = menu.getByRole('checkbox', { name: 'Show the button on TikTok' });
  await menu.evaluate(() => { const calls: unknown[] = []; Object.assign(window, { calls, close: () => calls.push('closed') }); navigator.clipboard.writeText = async (text) => { calls.push(text); }; (chrome.tabs as any).update = async (_tab: number, changes: object) => { calls.push(changes); }; });
  await menu.getByRole('button', { name: 'Copy clean link' }).click(); await expect(menu.getByRole('status')).toHaveText('Copied without tracking parts');
  await menu.getByRole('button', { name: 'Download with Pullio' }).click();
  await expect.poll(() => menu.evaluate(() => (window as any).calls)).toEqual([address, { url: `pullio://offer?url=${encodeURIComponent(address)}` }, 'closed']);
  await box.uncheck(); await expect(other(page)).toHaveCount(0); await box.check(); await expect(download(page)).toBeVisible(); await menu.close();

  await page.goto('https://www.tiktok.com/foryou'); menu = await openMenu(); await expect(menu.getByText('Open the page of one video first.')).toBeVisible(); await expect(menu.getByRole('button')).toHaveCount(0); await menu.close();
  await page.goto('https://example.com/'); menu = await openMenu(); await expect(menu.getByText('Open a video on TikTok, Facebook,')).toBeVisible(); await expect(menu.getByRole('checkbox')).toHaveCount(0); await menu.close();
});
