import fs from 'node:fs';
import path from 'node:path';
import { DEMO, expect, linkField, openTab, test } from './fixtures';

test('settings are saved, and cookies are stored on the server without being shown again', async ({ app, server }) => {
  await openTab(app, 'Settings');
  await app.getByLabel('Default Quality Preset').selectOption('audio-320');
  await app.getByLabel('Target Domain').selectOption('.vimeo.com');
  await app.getByLabel(/Add a platform session cookie/).fill('session=test-value-123; other=1');
  await app.getByRole('button', { name: 'Save Cookies' }).click();
  await expect(app.getByRole('status').filter({ hasText: 'Session cookies saved' })).toBeVisible();
  expect(fs.readFileSync(path.join(server.storage, 'cookies.txt'), 'utf8')).toContain('test-value-123');
  const status = await (await app.request.get(`${server.url}/api/cookies`)).text();
  expect(status).toContain('vimeo.com');
  expect(status).not.toContain('test-value-123');

  await app.reload();
  await openTab(app, 'Settings');
  await expect(app.getByLabel('Default Quality Preset')).toHaveValue('audio-320');
  await expect(app.getByText('test-value-123')).toHaveCount(0);
  // Nothing is deleted before the second press.
  await app.getByRole('button', { name: 'Clear Cookies' }).click();
  await app.getByRole('button', { name: 'Cancel' }).click();
  expect(fs.existsSync(path.join(server.storage, 'cookies.txt'))).toBe(true);
  await app.getByRole('button', { name: 'Clear Cookies' }).click();
  await app.getByRole('button', { name: 'Remove all cookies' }).click();
  await expect(app.getByText('Not Configured')).toBeVisible();
});

test('history can be searched, exported and cleared', async ({ app }) => {
  await app.evaluate(() => localStorage.setItem('mediagrabber_history', JSON.stringify(Array.from({ length: 120 }, (_, index) => ({
    id: `h${index}`, jobId: `h${index}`, url: `https://www.youtube.com/watch?v=h${index}`, title: `Saved ${index}`, thumbnail: '', provider: 'youtube', format: '1080p', type: 'video', fileSize: '1 MB', timestamp: 1_700_000_000_000, downloadUrl: `/api/files/h${index}`,
  })))));
  await app.reload();
  await openTab(app, 'History');
  await app.getByRole('searchbox').fill('Saved 11');
  await expect(app.locator('.history-row')).toHaveCount(11);
  await app.getByRole('button', { name: 'Save Saved 11', exact: true }).click();
  await expect(app.getByRole('alert')).toContainText('no longer on the server');
  const [file] = await Promise.all([app.waitForEvent('download'), app.getByRole('button', { name: 'Export' }).click()]);
  expect(JSON.parse(fs.readFileSync(await file.path(), 'utf8')).length).toBeGreaterThanOrEqual(100);
  await app.getByRole('button', { name: 'Clear All' }).click();
  await app.getByRole('button', { name: /^Delete all/ }).click();
  await expect(app.getByText('No Download History Yet')).toBeVisible();
});

test('dialogs work with the keyboard alone', async ({ app, browserName }) => {
  test.skip(browserName === 'webkit', 'Safari moves focus to buttons only when its keyboard setting is on.');
  const opener = app.getByRole('button', { name: 'Engine information' });
  await opener.focus();
  await app.keyboard.press('Enter');
  const dialog = app.getByRole('dialog', { name: /About/ });
  await expect(dialog).toBeVisible();
  for (let step = 0; step < 8; step++) {
    await app.keyboard.press('Tab');
    expect(await app.evaluate(() => { const active = document.activeElement; return !active || active === document.body || Boolean(active.closest('dialog')); })).toBe(true);
  }
  await app.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await openTab(app, 'History');
  await app.keyboard.press('/');
  await expect(linkField(app)).toBeFocused();
});

test.describe('installed app', () => {
test.use({ serviceWorkers: 'allow' });

test('shortcuts, shared links and notifications open the right place', async ({ app, server }) => {
  for (const [tab, title] of [['transfers', 'Pullio Transfers'], ['history', 'Pullio History'], ['converter', 'Pullio Converter'], ['downloader', 'Download Media Instantly']]) {
    // WebKit can still be reporting the address cleanup of the previous page.
    await expect(async () => { await app.goto(`${server.url}/?tab=${tab}`); }).toPass();
    await expect(app.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect.poll(() => new URL(app.url()).search).toBe('');
  }
  await openTab(app, 'History');
  // Android puts the link in "text" together with other words.
  await expect(async () => { await app.goto(`${server.url}/?title=Look&text=${encodeURIComponent(`Watch this ${DEMO.video} now`)}`); }).toPass();
  await expect(app.getByRole('button', { name: 'Start Download' })).toBeVisible();
  await app.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'OPEN_TAB', tab: 'transfers' } })));
  await expect(app.getByRole('heading', { level: 1 })).toHaveText('Pullio Transfers');
});

test('the installed app opens without a connection', async ({ app, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Playwright can switch the network off for service workers only in Chromium.');
  await app.evaluate(async () => { await navigator.serviceWorker.ready; });
  await expect.poll(() => app.evaluate(async () => (await caches.keys()).length)).toBeGreaterThan(0);
  await context.setOffline(true);
  await app.reload();
  await expect(app.getByText('You are offline')).toBeVisible();
  await openTab(app, 'Converter');
  await expect(app.getByRole('heading', { name: 'Universal Media Converter' })).toBeVisible();
  await context.setOffline(false);
  await expect(app.getByText('You are online again')).toBeVisible();
});
});

for (const [width, height] of [[320, 640], [375, 812], [740, 360], [768, 1024], [1440, 900], [1920, 1080]]) {
  test(`nothing sticks out of the page at ${width}×${height}`, async ({ app }) => {
    await app.setViewportSize({ width, height });
    for (const tab of ['downloader', 'converter', 'transfers', 'history', 'settings']) {
      await app.goto(`/?tab=${tab}`.replace(/^/, new URL(app.url()).origin));
      await expect(app.getByRole('heading', { level: 1 })).toHaveCount(1);
      await app.waitForLoadState('networkidle');
      expect(await app.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), tab).toBeLessThanOrEqual(0);
    }
  });
}

test('nothing sits under the notch, the clock or the tab bar on a phone', async ({ app, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium can pretend to have a notch.');
  await app.setViewportSize({ width: 390, height: 844 });
  const session = await context.newCDPSession(app);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34, left: 0, right: 0 } });
  expect((await app.getByRole('banner').getByRole('button', { name: 'Batch download' }).boundingBox())!.y).toBeGreaterThanOrEqual(47);
  const tab = (await app.getByRole('navigation', { name: 'Mobile and tablet navigation' }).getByRole('button').first().boundingBox())!;
  expect(tab.y + tab.height).toBeLessThanOrEqual(844 - 34);

  // With the keyboard open there is little room left; a focused field must not end up behind the tab bar.
  await app.goto(`${new URL(app.url()).origin}/?tab=settings`);
  await app.setViewportSize({ width: 390, height: 420 });
  const field = app.locator('#filename-template');
  await field.evaluate((element: HTMLElement) => { element.focus({ preventScroll: true }); element.scrollIntoView({ block: 'nearest' }); });
  await expect.poll(() => field.evaluate((element) => { const box = element.getBoundingClientRect(); return document.elementFromPoint(box.left + 20, box.bottom - 4) === element; })).toBe(true);
});
