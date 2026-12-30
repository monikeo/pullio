import fs from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, openTab, test } from './fixtures';

const addFiles = (page: Page, files: string | string[]) => page.getByLabel('Choose video or audio files to convert').setInputFiles(files);
const row = (page: Page, name: string) => page.locator('.converter-row').filter({ hasText: name });

test('converts files, keeps names in any language, and converts the same file again', async ({ app, media, browserName }) => {
  await openTab(app, 'Converter');
  await addFiles(app, [media.wav, media.mp4]);
  await expect(app.locator('.converter-row')).toHaveCount(2);
  await app.getByRole('button', { name: 'Convert All' }).click();
  await expect(app.getByRole('link', { name: 'Download' })).toHaveCount(2, { timeout: 30_000 });

  const audio = row(app, 'ទឹក tone.wav');
  const [download] = await Promise.all([app.waitForEvent('download'), audio.getByRole('link', { name: 'Download' }).click()]);
  // The server sends every browser the same name. On a Mac, Playwright's WebKit reads it like Safari. On Linux it replaces the space, and on Windows it reads the plain-text name.
  const inWebKit: Partial<Record<NodeJS.Platform, string>> = { linux: 'ទឹក_tone', win32: '??? tone' };
  expect(download.suggestedFilename()).toBe(`${browserName === 'webkit' && inWebKit[process.platform] || 'ទឹក tone'}_converted.mp3`);
  expect(fs.statSync(await download.path()).size).toBeGreaterThan(20_000);

  await audio.getByRole('button', { name: /to another format/ }).click();
  await expect(app.locator('.converter-row')).toHaveCount(3);
  const copy = app.locator('.converter-row').last();
  await copy.getByRole('button', { name: /^FLAC/ }).click();
  await expect(copy.getByText('FLAC keeps full quality')).toBeVisible();
  await copy.getByRole('button', { name: 'Done' }).click();
  await copy.getByRole('button', { name: /^Convert / }).click();
  await expect(app.getByRole('link', { name: 'Download' })).toHaveCount(3, { timeout: 30_000 });

  await app.getByRole('button', { name: 'Clear all queue items' }).click();
  await expect(app.locator('.converter-row')).toHaveCount(0);
});

test('offers a fast way to make H.264 videos, and only for those', async ({ app, media }) => {
  await openTab(app, 'Converter');
  await addFiles(app, media.mp4);
  const video = app.locator('.converter-row');
  await video.getByRole('button', { name: /^Customize format and quality/ }).click();
  await video.getByRole('button', { name: 'Video Formats' }).click();
  await video.getByRole('button', { name: /^WEBM/ }).click();
  await expect(video.getByRole('group', { name: 'Video encoding' })).toHaveCount(0);
  await video.getByRole('button', { name: /^MKV/ }).click();
  const choice = video.getByRole('group', { name: 'Video encoding' });
  await expect(choice.getByRole('button', { name: 'Smaller file' })).toHaveAttribute('aria-pressed', 'true');
  await choice.getByRole('button', { name: 'Fast' }).click();
  await expect(video.getByText('Uses the graphics chip if there is one.')).toBeVisible();
  await video.getByRole('button', { name: 'Done' }).click();
  const [request] = await Promise.all([app.waitForRequest('**/api/convert/process'), video.getByRole('button', { name: /^Convert / }).click()]);
  expect(request.postDataJSON().items[0]).toMatchObject({ targetFormat: 'mkv', videoMode: 'fast' });
  await expect(app.getByRole('link', { name: 'Download' })).toBeVisible({ timeout: 30_000 });
});

test('removing a file stops its upload', async ({ app, media }) => {
  await openTab(app, 'Converter');
  await app.route('**/api/convert/upload', () => { /* the upload never finishes */ });
  await addFiles(app, media.wav);
  const aborted = app.waitForEvent('requestfailed', (request) => request.url().endsWith('/api/convert/upload'));
  await app.getByRole('button', { name: /^Convert ទឹក/ }).click();
  await app.getByRole('button', { name: /^Cancel and remove/ }).click();
  await aborted;
  await expect(app.locator('.converter-row')).toHaveCount(0);
  await expect(app.getByRole('alert')).toHaveCount(0);
});

test('refuses files that are not media and shows why a conversion failed', async ({ app, media }) => {
  await openTab(app, 'Converter');
  await addFiles(app, [media.text, media.wav]);
  await expect(app.getByRole('alert')).toContainText(/not|unsupported/i);
  await expect(app.locator('.converter-row')).toHaveCount(1);
  await app.getByRole('button', { name: 'Dismiss messages' }).click();
  await app.route('**/api/convert/process', (route) => route.fulfill({ status: 503, json: { error: 'The server is busy. Try again in a minute.' } }));
  await app.getByRole('button', { name: /^Convert ទឹក/ }).click();
  await expect(app.getByRole('alert')).toContainText('The server is busy');
  await app.unroute('**/api/convert/process');
  await app.getByRole('button', { name: 'Retry' }).click();
  await expect(app.getByRole('link', { name: 'Download' })).toBeVisible({ timeout: 25_000 });
});

test('audio studio previews, trims and exports', async ({ app, media }) => {
  await openTab(app, 'Converter');
  await addFiles(app, media.wav);
  await app.getByRole('button', { name: 'Enhance audio' }).click();
  const studio = app.getByRole('dialog');
  await expect(studio.getByRole('heading', { name: 'Shape your sound' })).toBeVisible();
  const exportButton = studio.getByRole('button', { name: /^Export enhanced/ });
  await expect(exportButton).toBeEnabled({ timeout: 20_000 });

  await studio.getByRole('switch', { name: 'Noise reduction' }).check();
  await expect(exportButton).toBeEnabled({ timeout: 25_000 });
  await studio.getByRole('button', { name: /Compare/ }).click();
  await studio.getByRole('tab', { name: 'Trim & fades' }).click();
  const trimEnd = studio.getByRole('spinbutton', { name: /^Trim end/ });
  await trimEnd.fill('2');
  await trimEnd.press('Enter');
  await studio.getByRole('tab', { name: 'Export' }).click();
  await exportButton.click();
  await expect(studio.getByRole('link', { name: /download|save/i })).toBeVisible({ timeout: 30_000 });
  await studio.getByRole('button', { name: /close/i }).first().click();
  await expect(studio).toHaveCount(0);
});
