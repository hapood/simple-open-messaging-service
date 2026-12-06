import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Run against the presentation server, never an authenticated production origin.
const origin = process.argv[2] ?? 'http://127.0.0.1:4200';
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}),
});
const page = await browser.newPage({ locale: 'en-US' });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.goto(`${origin}/#/interactions`);
  await page.getByRole('tab', { name: /Group Chat/ }).click();
  const positions = await page.evaluate(async () => {
    const positions = [];
    const start = performance.now();
    while (performance.now() - start < 2100) {
      await new Promise(requestAnimationFrame);
      const viewport = document.querySelector('app-showcase .msg-viewport');
      if (viewport && document.querySelector('app-showcase .view--active')) positions.push(viewport.scrollTop);
    }
    return positions;
  });
  assert.ok(positions.length > 1, 'sample the visible entrance');
  assert.equal(new Set(positions).size, 1, 'entrance must not scroll after reveal');

  await page.getByRole('tab', { name: /Direct Chat/ }).click();
  await page.locator('.msg-content').getByText(/Deploying now/).waitFor({ timeout: 12000 });
  await page.getByRole('button', { name: 'Replay' }).click();
  await page.waitForTimeout(1000);
  assert.equal(await page.locator('.msg-content').getByText(/Deploying now/).count(), 0);

  await page.getByRole('tab', { name: /Manage Active Uploads/ }).click();
  const activeTransfers = page.locator('[data-transfer-id]:not([data-transfer-exiting])');
  const failedZip = activeTransfers.filter({ hasText: 'design-system.zip' });
  await failedZip.locator('.tp-icon-btn--retry').waitFor({ timeout: 10000 });
  assert.equal(await activeTransfers.count(), 4);
  const retryId = await failedZip.getAttribute('data-transfer-id');
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('[data-transfer-id]:not([data-transfer-exiting])')).some(row => row.textContent.includes('raw-footage.mov')), undefined, { timeout: 10000 });
  await page.waitForFunction(id => {
    const row = Array.from(document.querySelectorAll('[data-transfer-id]')).find(row => row.getAttribute('data-transfer-id') === id);
    return row && !row.classList.contains('tp-row--failed') && !row.querySelector('.tp-icon-btn--retry');
  }, retryId, { timeout: 10000 });
  await page.locator('.msg-content').getByText('design-system.zip', { exact: true }).waitFor({ timeout: 10000 });
  assert.equal(await page.locator('app-message-thread app-msg-file-row').count(), 3);
  assert.equal(await page.locator('.msg-content').getByText('raw-footage.mov').count(), 0);

  await page.getByRole('tab', { name: /Send Files & Photos/ }).click();
  await page.waitForTimeout(18000);
  assert.equal(await page.locator('app-message-thread app-msg-contact-card-row').count(), 1);
  assert.deepEqual(errors, []);
  console.log('Showcase entrance, replay, cancellation, retry and contact publication passed.');
} finally {
  await browser.close();
}
