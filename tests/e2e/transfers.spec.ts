import fs from 'node:fs';
import { DEMO, expect, openTab, queueDemo, runOneAtATime, test, transferCard } from './fixtures';

test('pauses, resumes, cancels and exports transfers', async ({ app, server }) => {
  await runOneAtATime(app);
  const run = Date.now();
  // The first transfer runs in real time and holds the only slot while the others wait.
  await queueDemo(server, `Item A ${run}`, `${DEMO.video}?realtime&t=${run}`);
  for (const name of ['B', 'C', 'D']) await queueDemo(server, `Item ${name} ${run}`);
  await openTab(app, 'Transfers');
  const card = (name: string) => transferCard(app, `Item ${name} ${run}`);
  const says = (name: string, status: string) => expect(card(name).getByText(status, { exact: true })).toBeVisible({ timeout: 30_000 });

  await card('D').getByRole('button', { name: /^Pause/ }).click();
  await says('D', 'Paused');
  await card('C').getByRole('button', { name: /^Cancel download/ }).click();
  await expect(card('C')).toHaveCount(0);
  // Pausing the running one frees its slot for the next in line.
  await card('A').getByRole('button', { name: /^Pause/ }).click();
  await says('A', 'Paused');
  await says('B', 'Completed');
  await says('D', 'Paused');
  await card('A').getByRole('button', { name: /^Resume/ }).click();
  await card('D').getByRole('button', { name: /^Resume/ }).click();
  await expect(card('A').getByRole('progressbar')).toBeVisible();
  await card('A').getByRole('button', { name: /^Cancel download/ }).click();
  await expect(card('A')).toHaveCount(0);
  await says('D', 'Completed');
  await expect(app.locator('.transfer-card')).toHaveCount(2);

  const [zip] = await Promise.all([app.waitForEvent('download', { timeout: 20_000 }), app.getByRole('button', { name: /^Save all as ZIP/i }).click()]);
  expect(zip.suggestedFilename()).toMatch(/\.zip$/);
  const file = await zip.path();
  expect(fs.readFileSync(file).subarray(0, 2).toString()).toBe('PK');

  await app.getByRole('button', { name: 'Clear Finished' }).click();
  await expect(app.locator('.transfer-card')).toHaveCount(0);
});

test('moves a waiting transfer up in the queue, and cancels one', async ({ app }) => {
  // Fixed answers: with real downloads the queue would empty while the test is clicking.
  const job = (id: string, queuePosition: number) => ({ jobId: id, title: `Waiting ${id}`, status: 'queued', stage: 'queued', progress: 0, queuePosition, url: DEMO.video, provider: 'generic', type: 'video', createdAt: queuePosition, updatedAt: queuePosition });
  await app.route('**/api/jobs', (route) => route.fulfill({ json: { jobs: [job('one', 1), job('two', 2)] } }));
  let moved = '';
  await app.route('**/api/jobs/two/reorder', (route) => { moved = route.request().postData() || ''; return route.fulfill({ json: { success: true, jobs: [job('two', 1), job('one', 2)], queue: ['two', 'one'] } }); });
  await app.reload();
  await openTab(app, 'Transfers');
  await expect(app.locator('.transfer-card')).toHaveCount(2);
  await expect(app.getByRole('button', { name: 'Move Waiting one earlier in queue' })).toBeDisabled();
  await app.getByRole('button', { name: 'Move Waiting two earlier in queue' }).click();
  await expect.poll(() => moved).toContain('up');

  let cancelled = 0;
  await app.route('**/api/jobs/one', (route) => { if (route.request().method() === 'DELETE') cancelled++; return route.fulfill({ json: { success: true } }); });
  await app.getByRole('button', { name: 'Cancel download: Waiting one' }).click();
  await expect(app.locator('.transfer-card')).toHaveCount(1);
  expect(cancelled).toBe(1);
});

test('downloads continue after a server crash, and the open page reconnects by itself', async ({ app, server }) => {
  const run = Date.now();
  await runOneAtATime(app);
  await queueDemo(server, `Item 1 of ${run}`, `${DEMO.video}?realtime&t=${run}`);
  await queueDemo(server, `Item 2 of ${run}`);
  await openTab(app, 'Transfers');
  await expect(transferCard(app, `Item 1 of ${run}`).getByRole('progressbar')).toBeVisible();
  await expect(transferCard(app, `Item 2 of ${run}`).getByText(/^Queued/)).toBeVisible();
  await server.stop();
  await server.start();
  await expect(app.locator('.transfer-card').getByText('Completed', { exact: true })).toHaveCount(2, { timeout: 60_000 });
});

test('stays responsive with 150 transfers', async ({ app }) => {
  const statuses = ['completed', 'failed', 'paused', 'queued'];
  const jobs = Array.from({ length: 150 }, (_, index) => ({ jobId: `job-${index}`, title: `Transfer ${index}`, status: statuses[index % 4], stage: statuses[index % 4], progress: 50, url: `${DEMO.video}?${index}`, provider: 'generic', type: 'video', createdAt: index, updatedAt: index, error: index % 4 === 1 ? 'The site did not answer.' : undefined, queuePosition: index % 4 === 3 ? index : undefined }));
  await app.route('**/api/jobs', (route) => route.fulfill({ json: { jobs } }));
  await app.reload();
  await openTab(app, 'Transfers');
  await expect(app.locator('.transfer-card')).toHaveCount(150);
  // A press far down the list must reach its button, so cards may not move when they come into view.
  for (const name of ['Transfer 147', 'Transfer 75', 'Transfer 2']) {
    const moved = await transferCard(app, new RegExp(`${name}(?!\\d)`)).evaluate(async (card) => {
      card.scrollIntoView({ block: 'end' });
      const before = card.getBoundingClientRect().top;
      await new Promise((resolve) => setTimeout(resolve, 250));
      return Math.abs(card.getBoundingClientRect().top - before);
    });
    expect(moved, name).toBeLessThan(2);
  }
  let paused = '';
  await app.route('**/api/jobs/*/pause', (route) => { paused = route.request().url(); return route.fulfill({ status: 409, json: { error: 'Test answer' } }); });
  await app.getByRole('button', { name: 'Pause Transfer 147' }).click();
  await expect.poll(() => paused).toContain('job-147');
  await app.getByRole('button', { name: 'Failed 38' }).click();
  await expect(app.locator('.transfer-card')).toHaveCount(38);
  await app.locator('.transfer-card').last().scrollIntoViewIfNeeded();
  await expect(app.locator('.transfer-card').last().getByRole('button', { name: /^Retry/ })).toBeVisible();
});
