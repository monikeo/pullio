import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

test('the app settings fit a small window', async ({ win }) => {
  await win.setViewportSize({ width: 360, height: 640 }); await openTab(win, 'Settings');
  await expect(win.getByRole('region', { name: 'Windows app' }).getByRole('button', { name: 'Change folder' })).toBeEnabled();
  expect(await win.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});
