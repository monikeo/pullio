import fs from 'node:fs';
import { DEMO, expect, linkField, openTab, pasteLinks, test, transferCard } from './fixtures';

const analyzed = (extra: object = {}) => ({
  provider: 'youtube', url: 'https://www.youtube.com/watch?v=abc12345678', title: 'Mock video <img src=x onerror=alert(1)>', thumbnail: '', author: 'Creator', duration: 90, isPlaylist: false,
  formats: [{ itag: 'yt:merge:137', quality: '1080p · merge best audio', type: 'video', height: 1080, ext: 'mp4' }, { itag: 'audio-320', quality: 'MP3 · 320 kbps target', type: 'audio', ext: 'mp3' }],
  subtitles: [{ lang: 'en', name: 'English', auto: false }, { lang: 'km', name: 'Khmer', auto: true }], ...extra,
});

test('analyzes a link, downloads it, saves the file and remembers it', async ({ app }, info) => {
  await linkField(app).fill(DEMO.video);
  await expect(app.getByRole('heading', { level: 2, name: /Sample|Demo/i })).toBeVisible();
  await app.getByRole('button', { name: /^720p HD/ }).first().click();
  await app.getByRole('button', { name: 'Start Download' }).click();
  await expect(app.getByRole('heading', { level: 1 })).toHaveText('Pullio Transfers');
  const card = transferCard(app, /Sample|Demo/i);
  await expect(card.getByText('Completed')).toBeVisible({ timeout: 25_000 });

  const [download] = await Promise.all([app.waitForEvent('download'), card.getByRole('link', { name: 'Save File' }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.(mp4|mkv)$/);
  const file = info.outputPath('saved');
  await download.saveAs(file);
  expect(fs.statSync(file).size).toBeGreaterThan(10_000);

  await openTab(app, 'History');
  const row = app.locator('.history-row');
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: /from history/ }).click();
  await expect(app.getByText('No Download History Yet')).toBeVisible();
  // A deleted entry must not come back when the transfer list loads again.
  await app.reload();
  await openTab(app, 'Transfers');
  await expect(transferCard(app, /Sample|Demo/i)).toBeVisible();
  await openTab(app, 'History');
  await expect(app.getByText('No Download History Yet')).toBeVisible();
});

test('shows media titles as plain text and saves subtitles in the chosen format', async ({ app }) => {
  await app.route('**/api/analyze', (route) => route.fulfill({ json: analyzed() }));
  const requests: string[] = [];
  await app.route('**/api/subtitles?**', (route) => { requests.push(route.request().url()); return route.fulfill({ contentType: 'text/vtt', body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello', headers: { 'Content-Disposition': 'attachment; filename="Mock.en.vtt"' } }); });
  await linkField(app).fill('https://www.youtube.com/watch?v=abc12345678');
  await expect(app.getByRole('heading', { name: 'Mock video <img src=x onerror=alert(1)>' })).toBeVisible();
  expect(await app.locator('img[src="x"]').count()).toBe(0);

  await app.getByLabel('Subtitle language').selectOption({ label: 'English' });
  await app.getByRole('button', { name: 'vtt' }).click();
  const [download] = await Promise.all([app.waitForEvent('download'), app.getByRole('main').getByRole('button', { name: 'Download', exact: true }).click()]);
  expect(download.suggestedFilename()).toContain('.vtt');
  expect(new URL(requests[0]).searchParams.get('format')).toBe('vtt');
  expect(new URL(requests[0]).searchParams.get('lang')).toBe('en');
});

test('explains failures and lets the user retry', async ({ app }) => {
  let answer: { status: number; json: object } = { status: 400, json: { provider: 'vimeo', error: 'Vimeo requires a signed-in session for this media. Save its cookies in Settings.' } };
  await app.route('**/api/analyze', (route) => route.fulfill(answer));
  await linkField(app).fill('https://vimeo.com/76979871');
  const alert = app.getByRole('alert');
  await expect(alert).toContainText('Vimeo requires a signed-in session');
  answer = { status: 200, json: analyzed({ provider: 'vimeo', title: 'Second try works' }) };
  await alert.getByRole('button', { name: 'Try Again' }).click();
  await expect(app.getByRole('heading', { name: 'Second try works' })).toBeVisible();
  await expect(alert).toHaveCount(0);

  await app.route('**/api/analyze', (route) => route.abort('connectionrefused'));
  await linkField(app).fill('https://vimeo.com/1');
  await expect(app.getByRole('alert')).toContainText('The Pullio server did not answer');
  await linkField(app).fill('not a link');
  await linkField(app).press('Enter');
  await expect(app.getByRole('alert')).toContainText('Enter a valid');
});

test('typing a new link stops the old analysis', async ({ app }) => {
  await app.route('**/api/analyze', async (route) => {
    const { url } = route.request().postDataJSON() as { url: string };
    if (url.endsWith('/slow')) return; // never answers
    await route.fulfill({ json: analyzed({ title: 'Fast link', url }) });
  });
  await linkField(app).fill('https://example.com/slow');
  await expect(app.getByText('Extracting available media streams')).toBeVisible();
  await linkField(app).fill('https://example.com/fast');
  await expect(app.getByRole('heading', { name: 'Fast link' })).toBeVisible();
  await app.getByRole('button', { name: /Clear link/ }).click();
  await expect(linkField(app)).toHaveValue('');
  await expect(app.getByRole('heading', { level: 1, name: 'Download Media Instantly' })).toBeVisible();
});

test('several pasted links become a batch, and repeated ones are recognized', async ({ app }) => {
  const links = ['one', 'two', 'three'].map((name) => `${DEMO.audio}?item=${name}-${Date.now()}`);
  await pasteLinks(app, `Look at these:\n${links.join('\n')}\n${links[0]}`);
  await expect(app.getByRole('heading', { name: 'Links found (3 links)' })).toBeVisible();
  await app.getByRole('button', { name: 'Download All' }).click();
  await expect(app.locator('.transfer-card')).toHaveCount(3);
  await expect(app.locator('.transfer-card').getByText('Completed')).toHaveCount(3, { timeout: 25_000 });

  await app.getByRole('button', { name: 'Batch download' }).first().click();
  const dialog = app.getByRole('dialog');
  await dialog.getByRole('textbox').fill(links.slice(0, 2).join('\n'));
  await dialog.getByRole('button', { name: 'Queue All (2)' }).click();
  await expect(app.getByText(/already in your transfers/).first()).toBeVisible();
  await expect(app.locator('.transfer-card')).toHaveCount(3);
});

test('queues only the chosen tracks of a playlist', async ({ app }) => {
  await linkField(app).fill(DEMO.playlist);
  await expect(app.getByRole('heading', { name: /Playlist/ }).first()).toBeVisible();
  const tracks = app.locator('.track-row').getByRole('checkbox');
  await expect(tracks).toHaveCount(3);
  await tracks.nth(1).uncheck();
  await app.getByRole('button', { name: 'Queue Selected (2 of 3)' }).click();
  await expect(app.getByRole('heading', { level: 1 })).toHaveText('Pullio Transfers');
  await expect(app.locator('.transfer-card')).toHaveCount(2);
  await expect(app.locator('.transfer-card').filter({ hasText: 'Track 2' })).toHaveCount(0);
});

test('a playlist with 400 tracks scrolls without jumping', async ({ app }) => {
  const playlistItems = Array.from({ length: 400 }, (_, index) => ({ id: `t${index}`, title: `Track ${index}${index % 3 ? '' : ' with a much longer title that needs a second line on small screens and even on wide ones when it goes on'}`, thumbnail: '', duration: 100, url: `https://www.youtube.com/watch?v=v${index}` }));
  await app.route('**/api/analyze', (route) => route.fulfill({ json: analyzed({ isPlaylist: true, playlistItems }) }));
  await linkField(app).fill('https://www.youtube.com/playlist?list=PL1');
  await expect(app.locator('.track-row')).toHaveCount(400);
  const moved = await app.locator('.track-row').nth(350).evaluate(async (row) => {
    row.scrollIntoView({ block: 'end' });
    const before = row.getBoundingClientRect().top;
    await new Promise((resolve) => setTimeout(resolve, 250));
    return Math.abs(row.getBoundingClientRect().top - before);
  });
  expect(moved).toBeLessThan(2);
  await app.getByRole('checkbox', { name: 'Select Track 350', exact: true }).uncheck();
  await expect(app.getByRole('button', { name: 'Queue Selected (399 of 400)' })).toBeVisible();
});

test('direct download starts with the default quality', async ({ app }) => {
  await openTab(app, 'Settings');
  await app.getByRole('checkbox', { name: /Auto-Analyze/ }).uncheck();
  await openTab(app, 'Downloader');
  await linkField(app).fill(`${DEMO.video}?direct=${Date.now()}`);
  await app.waitForTimeout(1200); // With auto-analyze off, nothing may start by itself.
  await expect(app.getByText('Extracting available media streams')).toHaveCount(0);
  await app.getByRole('button', { name: /Direct download/ }).click();
  await expect(app.locator('.transfer-card')).toHaveCount(1);
  await expect(app.locator('.transfer-card').getByText('Completed')).toBeVisible({ timeout: 25_000 });
});
