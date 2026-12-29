import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { FakeShell } from '../fakeShell';
import { DEMO, expect, linkField, openTab, test as base, transferCard } from './fixtures';

/** The page as the Windows app shows it: the same server, started by a stand-in for the app. */
const test = base.extend<{ shell: FakeShell; folder: string; win: Page }>({
  shell: async ({}, use) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pullio-e2e-desktop-'));
    const shell = new FakeShell(directory); await shell.start();
    await use(shell);
    await shell.dispose(); fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  },
  folder: async ({ shell }, use) => use(path.join(shell.data, '..', 'Downloads', 'Pullio')),
  win: async ({ page, shell }, use) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => { if (!/due to access control checks/.test(error.message)) problems.push(String(error)); });
    page.on('console', (message) => { if (/content security policy/i.test(message.text())) problems.push(message.text()); });
    await page.goto(`${shell.url}/desktop/start?key=${shell.secret}`);
    await use(page);
    expect(problems).toEqual([]);
  },
});

test('a download goes to the folder, and the buttons show it there', async ({ win, shell, folder }) => {
  expect(new URL(win.url()).pathname + new URL(win.url()).search).toBe('/');
  const downloads: string[] = []; win.on('download', (download) => downloads.push(download.url()));
  await linkField(win).fill(DEMO.video);
  await win.getByRole('button', { name: /^720p HD/ }).first().click(); await win.getByRole('button', { name: 'Start Download' }).click();
  const show = win.getByRole('button', { name: /^Show .* in its folder$/ });
  await expect(show).toBeVisible({ timeout: 45_000 });
  await expect(win.getByRole('link', { name: 'Save File' })).toHaveCount(0);
  const [name] = fs.readdirSync(folder);
  await show.click();
  await expect.poll(() => shell.messages.find((message) => message.type === 'show-file')?.path).toBe(path.join(folder, name));
  await openTab(win, 'History');
  shell.messages.length = 0; await win.getByRole('button', { name: /^Show .* in its folder$/ }).click();
  await expect.poll(() => shell.messages.length).toBe(1);
  // A file that is gone everywhere is explained in place.
  fs.rmSync(path.join(folder, name)); await openTab(win, 'Transfers'); await transferCard(win, /./).getByRole('button', { name: /^Remove/ }).click();
  await openTab(win, 'History'); await win.getByRole('button', { name: /^Show .* in its folder$/ }).click();
  await expect(win.getByRole('alert')).toContainText('Download it again');
  expect(downloads).toEqual([]);
});

test('conversions use Fast, and their files go to the folder too', async ({ win, folder, media }) => {
  await openTab(win, 'Converter');
  await win.locator('input[type="file"]').first().setInputFiles(media.mp4);
  await win.getByRole('button', { name: /^Customize format/ }).click();
  await win.getByRole('button', { name: 'Video Formats' }).click(); await win.getByRole('button', { name: /^MKV/ }).click();
  await expect(win.getByRole('button', { name: 'Fast', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await win.getByRole('button', { name: 'Convert clip.mp4' }).click();
  await expect(win.getByRole('button', { name: /^Show clip.*\.mkv in its folder$/ })).toBeVisible({ timeout: 45_000 });
  await expect(win.getByRole('button', { name: 'Open folder' })).toBeVisible();
  expect(fs.readdirSync(folder)).toEqual([expect.stringMatching(/^clip.*\.mkv$/)]);
});

test('settings live in the Windows app card and survive a new address', async ({ win, shell }) => {
  await openTab(win, 'Settings');
  await expect(win.getByRole('heading', { name: /Progressive Web App/ })).toHaveCount(0); await expect(win.getByRole('button', { name: 'Install PWA' })).toHaveCount(0);
  const card = win.getByRole('region', { name: 'Windows app' }); await expect(card).toContainText(path.join('Downloads', 'Pullio'));
  const chosen = path.join(shell.data, '..', 'Chosen folder'); fs.mkdirSync(chosen); shell.nextFolder = chosen;
  await card.getByRole('button', { name: 'Change folder' }).click(); await expect(card).toContainText(chosen); await expect(card.getByRole('status').filter({ hasText: 'New files go to this folder' })).toBeVisible();
  await card.getByLabel('Start with Windows').check(); await expect.poll(() => shell.autostart).toBe(true);
  await card.getByLabel('Keep running when the window is closed').uncheck();
  shell.refuseAutostart = true; await card.getByText('Start with Windows').click(); await expect(card.getByRole('alert')).toContainText('Windows did not change'); await expect(card.getByLabel('Start with Windows')).toBeChecked();
  await win.getByLabel('Embed Tags, Chapters & Cover Art').uncheck();
  expect(await win.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);

  await win.waitForTimeout(600); const before = shell.port; await shell.stop(); await shell.start(); expect(shell.port).not.toBe(before);
  await win.goto(`${shell.url}/desktop/start?key=${shell.secret}`);
  await expect(card).toContainText(chosen); // The Settings tab was open, so it opens again.
  await expect(win.getByLabel('Embed Tags, Chapters & Cover Art')).not.toBeChecked(); await expect(card.getByLabel('Keep running when the window is closed')).not.toBeChecked();
  // A reload keeps what changed since the start.
  await win.getByLabel('Embed Tags, Chapters & Cover Art').check(); await win.reload(); await expect(win.getByLabel('Embed Tags, Chapters & Cover Art')).toBeChecked();
});

test('links from other programs and saved files are announced', async ({ win }) => {
  await openTab(win, 'Settings');
  await win.evaluate((url) => window.dispatchEvent(new CustomEvent('pullio-link', { detail: url })), DEMO.audio);
  await expect(linkField(win)).toHaveValue(DEMO.audio); await expect(win.getByRole('button', { name: 'Start Download' })).toBeVisible();
  await win.evaluate(() => window.dispatchEvent(new CustomEvent('pullio-saved', { detail: { name: 'Pullio.zip', ok: true } })));
  await expect(win.getByText('Saved Pullio.zip to your download folder')).toBeVisible();
});

/** The small window next to the clock, with a page that was sent to it. */
const openOffer = async (page: Page, shell: FakeShell, link = DEMO.video) => {
  const next = async (type: string) => { await expect.poll(() => shell.messages.map((message) => message.type)).toEqual([type]); shell.messages.length = 0; };
  shell.messages.length = 0; await page.request.post(`${shell.url}/api/desktop/settings`, { data: { browserButton: true } }); await next('settings');
  shell.send({ type: 'offer', link }); await next('offer');
  await page.setViewportSize({ width: 360, height: 176 }); await page.goto(`${shell.url}/desktop/start?key=${shell.secret}&offer=1`);
};
const fits = (page: Page) => page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight].every((extra) => extra <= 0));

test('the small window downloads a link with the keyboard, and then goes away', async ({ win, shell, folder }) => {
  await openOffer(win, shell);
  const offer = win.getByRole('dialog', { name: 'Page on demo.pullio.invalid' }); await expect(offer).toContainText('demo.pullio.invalid/video'); expect(await fits(win)).toBe(true);
  for (const button of await win.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(shell.messages).toEqual([]);
  await offer.getByRole('button', { name: 'Video' }).press('Enter');
  await expect(win.getByRole('dialog', { name: 'Added to your downloads' })).toBeVisible(); await expect(offer.getByRole('button', { name: 'Video' })).toHaveCount(0);
  await expect.poll(() => shell.messages.map((message) => message.type).filter((type) => type !== 'notify'), { timeout: 10_000 }).toEqual(['transfers', 'offer-close']);
  await expect.poll(() => fs.existsSync(folder) && fs.readdirSync(folder).length, { timeout: 45_000 }).toBe(1);
  await expect.poll(() => shell.messages.some((message) => message.type === 'notify')).toBe(true);
});

test('the small window explains problems, and closes by itself when nobody uses it', async ({ win, shell }) => {
  await win.addInitScript(() => { document.hasFocus = () => false; }); await win.clock.install();
  await openOffer(win, shell); await win.route('**/api/queue/direct', (route) => route.fulfill({ status: 429, json: { error: 'The queue is full. Clear finished downloads before adding more.' } }));
  await win.getByRole('button', { name: 'Audio' }).press('Enter'); await expect(win.getByRole('status')).toContainText('The queue is full'); await expect(win.getByRole('button', { name: 'Open in Pullio' })).toBeEnabled(); expect(await fits(win)).toBe(true);
  await win.clock.runFor(8000); expect(shell.messages).toEqual([]); await win.clock.runFor(6000); await expect.poll(() => shell.messages.map((message) => message.type)).toEqual(['offer-close']);

  await openOffer(win, shell, `${DEMO.video}?again`); await win.getByRole('button', { name: 'Open in Pullio' }).click(); await expect.poll(() => shell.messages.map((message) => message.type)).toEqual(['open', 'offer-close']);
  await openOffer(win, shell, `${DEMO.video}?${'long'.repeat(200)}`); expect(await fits(win)).toBe(true); await win.keyboard.press('Escape'); await expect.poll(() => shell.messages.map((message) => message.type)).toEqual(['offer-close']);
  await openOffer(win, shell, 'https://www.youtube.com/'); await expect(win.getByRole('dialog', { name: 'No video on this page' })).toContainText('Open the page of one video first'); await expect(win.getByRole('button')).toHaveCount(1);
});

test('Smart copy and the browser button have switches, and the open page shows what the small window added', async ({ win, shell }) => {
  await openTab(win, 'Settings'); const card = win.getByRole('region', { name: 'Windows app' }); const box = card.getByLabel('Smart copy');
  await expect(box).toBeEnabled(); await expect(box).not.toBeChecked(); await box.check(); await expect.poll(() => shell.messages.find((message) => message.type === 'settings')?.smartCopy).toBe(true);
  await card.getByRole('button', { name: 'Set it up' }).click(); await expect(card.getByRole('status').filter({ hasText: 'open in your browser' })).toBeVisible(); await expect.poll(() => shell.messages.some((message) => message.type === 'open-bookmark')).toBe(true);
  const button = card.getByLabel('Browser button'); await expect(button).toBeChecked(); await button.uncheck(); await expect(button).toBeEnabled(); await expect(button).not.toBeChecked();
  shell.send({ type: 'offer', link: DEMO.video }); await expect.poll(() => shell.messages.some((message) => message.type === 'notify' && message.title === 'The browser button is off')).toBe(true); expect(shell.messages.some((message) => message.type === 'offer')).toBe(false);
  await openTab(win, 'Transfers'); await expect(win.locator('.transfer-card')).toHaveCount(0);
  await shell.open(); const added = await shell.request('/api/queue/direct', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: DEMO.video, type: 'video', background: true, filenameTemplate: '{title}' }) }); expect(added.status).toBe(200);
  await win.evaluate(() => window.dispatchEvent(new CustomEvent('pullio-transfers')));
  await expect(win.locator('.transfer-card')).toHaveCount(1); await expect(win.getByRole('button', { name: /^Show .* in its folder$/ })).toBeVisible({ timeout: 45_000 });
});

test('the page with the browser button explains itself on every size', async ({ page }) => {
  await page.goto(pathToFileURL(path.resolve('src-tauri/bookmark.html')).href);
  const button = page.getByRole('link', { name: 'Download with Pullio' }); await button.click(); await expect(page.getByRole('status')).toContainText('drag it up'); expect(page.url()).toContain('bookmark.html');
  await page.getByText('Dragging does not work?').click(); await expect(page.getByText(/^javascript:void/)).toHaveText((await button.getAttribute('href'))!);
  await page.getByRole('button', { name: 'Copy the text' }).click(); await expect(page.getByRole('button', { name: /Copied|Selected/ })).toBeVisible();
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { value: undefined }); document.getElementById('copy')!.click(); }); await expect(page.getByRole('button', { name: 'Selected. Press Ctrl+C' })).toBeVisible();
  expect(await page.evaluate(() => String(getSelection()))).toBe(await button.getAttribute('href'));
  for (const width of [320, 768, 1440]) { await page.setViewportSize({ width, height: 700 }); expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0); }
});

test('the app settings fit a small window', async ({ win }) => {
  await win.setViewportSize({ width: 360, height: 640 }); await openTab(win, 'Settings');
  await expect(win.getByRole('region', { name: 'Windows app' }).getByRole('button', { name: 'Change folder' })).toBeEnabled();
  expect(await win.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});
