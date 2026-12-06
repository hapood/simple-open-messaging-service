import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.argv[2] ?? 'http://127.0.0.1:4200';
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}),
});
try {
  for (const deviceScaleFactor of [1, 2]) {
    const page = await browser.newPage({ locale: 'en-US', deviceScaleFactor });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${origin}/#/interactions`);
    await page.getByRole('tab', { name: /Group Chat/ }).click();
    await page.waitForTimeout(1800);
    const result = await page.evaluate(async () => {
      const host = document.querySelector('app-showcase');
      const viewport = host.querySelector('.msg-viewport');
      let visibleFrames = 0;
      const failures = [];
      const images = new Set();
      const max = viewport.scrollHeight - viewport.clientHeight;
      const positions = [];
      for (let top = 0; top <= max; top += 2) positions.push(top);
      positions.push(...positions.slice().reverse(), max, 0, max, 0);
      for (const top of positions) {
        viewport.scrollTop = top;
        await new Promise(requestAnimationFrame);
        const overlays = [...host.querySelectorAll('.sa-avatar--visible')];
        if (overlays.length > 1) failures.push('multiple floating avatars');
        for (const overlay of overlays) {
          visibleFrames++;
          if (!overlay.querySelector('app-avatar')) failures.push('empty visible overlay');
          const image = overlay.querySelector('img');
          if (image) {
            if (!image.complete || image.naturalWidth === 0) failures.push('visible image not loaded');
            images.add(image);
          }
          for (const source of host.querySelectorAll('.cb-sticky-avatar-source')) {
            if (getComputedStyle(source).visibility !== 'hidden') failures.push('natural source still visible');
          }
        }
      }
      // Do not await decode inside frame sampling: doing so masks delayed paints.
      for (const image of images) {
        try { await image.decode(); }
        catch { failures.push('sampled image decode failed'); }
      }
      return { visibleFrames, failures };
    });
    assert.ok(result.visibleFrames > 0, 'exercise floating-avatar transitions');
    assert.deepEqual(result.failures, [], `avatar checks at device scale ${deviceScaleFactor}`);
    assert.deepEqual(errors, []);
    console.log(`Sticky-avatar checks passed at scale ${deviceScaleFactor}: ${result.visibleFrames} visible samples.`);
    await page.close();
  }
} finally {
  await browser.close();
}
