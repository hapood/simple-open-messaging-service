import { test, expect } from '../fixtures/playground';

test('renders landing page and navigates to real effects without a backend', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Simple Open Messaging Service' }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Explore UI Effects' }).click();
  await expect(
    page.getByRole('heading', { name: 'A closer look at every interaction.' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Enter chat', exact: true }).click();
  await page.getByRole('button', { name: 'Leave chat', exact: true }).click();
  const messages = page.locator('#messages');
  await messages
    .getByRole('button', { name: 'Receive message', exact: true })
    .click();
  await expect(
    messages.locator('app-msg-text-row').filter({ hasText: 'Message 81' }),
  ).toBeVisible();
  const viewport = messages.locator('.viewport');
  await messages
    .getByRole('button', { name: 'Expand first mounted message' })
    .click();
  await expect
    .poll(() =>
      viewport.evaluate(
        (element) =>
          element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeLessThan(3);
  await messages
    .getByRole('button', { name: 'Toggle viewport height' })
    .click();
  await expect
    .poll(() =>
      viewport.evaluate(
        (element) =>
          element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeLessThan(3);
  await page.getByRole('button', { name: 'Message tasks' }).click();
  await expect(page.locator('#activity app-outbox-indicator')).toBeVisible();
  await page.getByRole('button', { name: 'Toggle incoming' }).click();
  await expect(page.locator('#activity .tail-peer .dots')).toBeVisible();
  await page.getByRole('button', { name: 'Failed', exact: true }).click();
  await expect(page.locator('#activity .dots.failed')).toBeVisible();
  await page.getByRole('button', { name: 'Overlapping authors' }).click();
  await expect(page.locator('#activity .overlap-avatar').first()).toBeVisible();
  await page.getByRole('button', { name: 'Open mention suggestions' }).click();
  await expect(page.locator('.cb-mention-popup')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('#editor .cb-mention')).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear editor' }).click();
  await expect(page.locator('#editor .cb-mention')).toHaveCount(0);
  const avatars = page.locator('#sticky-avatar');
  await avatars.getByRole('button', { name: 'Scroll through senders' }).click();
  const stickyAvatar = avatars.locator('.sa-avatar--visible');
  await expect(stickyAvatar).toBeVisible();
  const firstAvatar = await stickyAvatar.innerText();
  for (let i = 0; i < 6; i++)
    await avatars
      .getByRole('button', { name: 'Scroll through senders' })
      .click();
  await expect(stickyAvatar).not.toHaveText(firstAvatar);
  await avatars.getByRole('button', { name: 'Trim older rows' }).click();
  await expect(avatars.locator('[data-cb-id="1"]')).toHaveCount(0);
  await expect(avatars.locator('output')).not.toContainText('Mounted rows: 80');
  await expect(avatars.locator('.sa-avatar--visible')).toBeVisible();
  await avatars.getByRole('button', { name: 'Reset avatar scene' }).click();
  await expect(avatars.locator('.sa-avatar--visible')).toHaveCount(0);
  await avatars.getByRole('button', { name: 'Self message rows' }).click();
  await avatars.getByRole('button', { name: 'Scroll through senders' }).click();
  await expect(avatars.locator('.sa-avatar--visible')).toHaveCount(0);
  await avatars
    .getByRole('button', { name: 'Toggle self sticky avatar' })
    .click();
  await expect(
    avatars.locator('.sa-avatar--self.sa-avatar--visible'),
  ).toBeVisible();
  await avatars
    .getByRole('button', { name: 'Toggle self sticky avatar' })
    .click();
  await expect(avatars.locator('.sa-avatar--visible')).toHaveCount(0);
  const dates = page.locator('#sticky-date');
  await dates.getByRole('button', { name: 'Scroll through dates' }).click();
  await expect(dates.locator('.sd-pill')).toBeVisible();
  const firstDate = await dates.locator('.sd-pill').innerText();
  for (let i = 0; i < 4; i++)
    await dates.getByRole('button', { name: 'Scroll through dates' }).click();
  await expect(dates.locator('.sd-pill')).not.toHaveText(firstDate);
  await dates.getByRole('button', { name: 'Unread divider collision' }).click();
  await expect(dates.locator('.sd-pill')).toBeHidden();
  await dates.getByRole('button', { name: 'Move past unread divider' }).click();
  await expect(dates.locator('.sd-pill')).toBeVisible();
  await dates.getByRole('button', { name: 'Reset date scene' }).click();
  await expect(dates.locator('.sd-pill')).toBeHidden();
  const albums = page.locator('#album-scroll');
  const albumViewport = albums.locator('.viewport');
  await albums.getByRole('button', { name: 'Append album image' }).click();
  await expect(albums.locator('.msg-media-cell')).toHaveCount(2);
  await expect
    .poll(() =>
      albumViewport.evaluate(
        (element) =>
          element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeLessThan(3);
  const media = page.locator('#media');
  await media.getByRole('button', { name: 'Mixed media album' }).click();
  await expect(media.locator('.album-preview app-audio-player')).toBeVisible();
  await expect(media.locator('.album-preview app-file-icon')).toBeVisible();
  await media.getByRole('button', { name: 'Three-image album' }).click();
  await expect(media.locator('.album-preview .msg-media-cell')).toHaveCount(3);
  await media.getByRole('button', { name: 'Append album image' }).click();
  await expect(media.locator('.album-preview .msg-media-cell')).toHaveCount(4);
  await media.getByRole('button', { name: 'Download 25%' }).click();
  await expect(media.locator('output').last()).toContainText('downloading');
  await media.getByRole('button', { name: 'Stalled download' }).click();
  await expect(media.locator('.speed')).toHaveText('0 B/s');
  await media.getByRole('button', { name: 'Download failure' }).click();
  await expect(media.locator('app-media-download-overlay mat-icon')).toHaveText(
    'error_outline',
  );
  await media.getByRole('button', { name: 'Download complete' }).click();
  await expect(media.locator('app-media-download-overlay .mask')).toHaveCount(
    0,
  );
  await media.getByRole('button', { name: 'Broken thumbnail' }).click();
  await expect(media.locator('.thumbnail-preview .failure')).toBeVisible();
  await media.getByRole('button', { name: 'Restore thumbnail' }).click();
  await expect(media.locator('.thumbnail-preview img')).toBeVisible();
  const gate = page.locator('#login app-login-gate-scene');
  await expect(gate.locator('.auth-loading')).toBeVisible();
  await gate.getByRole('button', { name: 'Server unreachable' }).click();
  const unreachable = await gate.locator('.login-error__msg').innerText();
  await gate.locator('.login-error__actions button').nth(0).click();
  await expect(gate.locator('.auth-loading')).toBeVisible();
  await gate.getByRole('button', { name: 'Connection cancelled' }).click();
  await expect(gate.locator('.login-error__msg')).not.toHaveText(unreachable);
  await gate.locator('.login-error__actions button').nth(1).click();
  await expect(gate.locator('output')).not.toContainText('none');
  const login = page.locator('#login');
  await expect(login.locator('input[name="account"]')).toBeVisible();
  await login
    .getByRole('button', { name: 'Registration open / closed' })
    .click();
  await expect(login.locator('.link-btn')).toHaveCount(0);
  const windows = page.locator('#loading');
  await windows.getByRole('button', { name: 'History failed' }).click();
  await expect(windows.locator('.msg-load-retry')).toBeVisible();
  await windows.locator('.msg-load-retry').click();
  await expect(windows.locator('output')).toContainText('retry');
  await windows.getByRole('button', { name: 'Empty thread' }).click();
  await expect(windows.locator('app-empty-state')).toBeVisible();
  const order = page.locator('app-thread-order-scene');
  await order.getByRole('button', { name: 'Pin Sam' }).click();
  await expect(order.locator('output')).toContainText('Sam, Alex');
  await order.getByRole('button', { name: 'New activity on Jordan' }).click();
  await expect(order.locator('output')).toContainText('Sam, Jordan, Alex');
  const threadWindow = page.locator('app-thread-window-scene');
  await threadWindow
    .getByRole('button', { name: 'Scroll virtual window' })
    .click();
  await expect(threadWindow.locator('[data-thread-id="1"]')).toHaveCount(0);
  await expect(threadWindow.locator('[data-thread-id]')).not.toHaveCount(40);
  await threadWindow
    .getByRole('searchbox', { name: 'Search conversations' })
    .fill('Peer 40');
  await expect(threadWindow.locator('[data-thread-id]')).toHaveCount(1);
  await expect(threadWindow.locator('[data-thread-id="40"]')).toBeVisible();
  await threadWindow.getByRole('searchbox').fill('no matching conversation');
  await expect(threadWindow.locator('app-empty-state')).toBeVisible();
  await threadWindow.getByRole('button', { name: 'Failed list' }).click();
  await threadWindow.locator('app-empty-state button').click();
  await expect(threadWindow.locator('output')).toContainText(
    'Retry requests: 1',
  );
  await threadWindow.getByRole('button', { name: 'Loading list' }).click();
  await expect(threadWindow.locator('.thread-loading-status')).toBeVisible();
  await threadWindow
    .getByRole('button', { name: 'Show pinned last peer' })
    .click();
  await expect(threadWindow.locator('[data-thread-id="40"]')).toBeVisible();
  await expect(
    threadWindow.locator('[data-thread-id]').first(),
  ).toHaveAttribute('data-thread-id', '40');
  await threadWindow.getByRole('button', { name: 'Unpin last peer' }).click();
  await expect(
    threadWindow.locator('[data-thread-id]').first(),
  ).toHaveAttribute('data-thread-id', '1');
  await expect(threadWindow.locator('[data-thread-id="40"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'New unread' }).click();
  await expect(page.locator('#threads > .preview .thread-item')).toHaveClass(
    /unread/,
  );
  await page.getByRole('button', { name: 'Pin / unpin' }).click();
  await expect(page.locator('#threads > .preview .thread-item')).toHaveClass(
    /pinned/,
  );
  const transfers = page.locator('#transfer');
  await transfers.getByRole('button', { name: 'Local image preview' }).click();
  const transferImage = transfers.locator('.ud-preview img');
  await expect(transferImage).toBeVisible();
  await expect
    .poll(() =>
      transferImage.evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBe(160);
  const previewUrl = await transferImage.getAttribute('src');
  expect(previewUrl).toMatch(/^blob:/);
  await transfers.getByRole('button', { name: 'Uploading file' }).click();
  await expect(transferImage).toHaveCount(0);
  await expect(transfers.locator('.ud-file-icon')).toBeVisible();
  await transfers.getByRole('button', { name: 'Failed upload' }).click();
  await expect(transfers.locator('.ud-item--failed')).toBeVisible();
  await transfers.getByRole('button', { name: 'Sending message' }).click();
  await transfers
    .getByRole('button', { name: 'Hold transfer actions' })
    .click();
  const cancelMessage = transfers.locator('.ud-message-actions button').last();
  await cancelMessage.click();
  await expect(cancelMessage).toBeDisabled();
  await transfers.getByRole('button', { name: 'Reject held action' }).click();
  await expect(cancelMessage).toBeEnabled();
  await expect(transfers.locator('.ud-item [role="status"]')).toBeVisible();
  await cancelMessage.click();
  await expect(transfers.locator('.ud-item [role="status"]')).toHaveCount(0);
  await transfers.getByRole('button', { name: 'Resolve held action' }).click();
  await expect(cancelMessage).toBeEnabled();
  await transfers.getByRole('button', { name: 'No active transfers' }).click();
  await expect(transfers.locator('.ud-empty')).toBeVisible();
  await page.getByRole('button', { name: 'Dark theme' }).click();
  await expect(page.locator('.shell')).toHaveAttribute('data-theme', 'dark');
  expect(errors).toEqual([]);
});

test('keeps the sticky date after its original separator is trimmed', async ({
  page,
}) => {

  const avatars = page.locator('#sticky-avatar');
  await avatars.getByRole('button', { name: 'Scroll through senders' }).click();
  const date = avatars.locator('.sd-pill');
  await expect(date).toBeVisible();
  const before = await date.innerText();
  await avatars.getByRole('button', { name: 'Trim older rows' }).click();
  await expect(avatars.locator('[data-cb-id="1"]')).toHaveCount(0);
  await expect(date).toBeVisible();
  await expect(date).toHaveText(before);
});

test('holds an unpinned row until its real badge exit animation finishes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const scene = page.locator('app-thread-window-scene');
  await scene.getByRole('button', { name: 'Show pinned last peer' }).click();
  await expect(scene.locator('[data-thread-id]').first()).toHaveAttribute('data-thread-id', '40');
  await page.evaluate(() => {
    const original = Element.prototype.animate;
    Element.prototype.animate = function (...args: Parameters<Element['animate']>) {
      const animation = original.apply(this, args);
      if (this.getAttribute('data-pin-exit') === '40') {
        animation.pause();
        animation.currentTime = 150;
      }
      return animation;
    };
  });
  await scene.getByRole('button', { name: 'Unpin last peer' }).click();
  const badge = page.locator('[data-pin-exit="40"]');
  await expect(badge).toBeVisible();
  const intermediate = await badge.evaluate(element => {
    const style = getComputedStyle(element);
    return { opacity: Number(style.opacity), transform: style.transform, position: style.position };
  });
  expect(intermediate.opacity).toBeGreaterThan(0);
  expect(intermediate.opacity).toBeLessThan(1);
  expect(intermediate.transform).not.toBe('none');
  expect(intermediate.position).toBe('fixed');
  await expect(scene.locator('[data-thread-id]').first()).toHaveAttribute('data-thread-id', '40');
  await badge.evaluate(element => {
    for (const animation of element.getAnimations()) animation.finish();
  });
  await expect(badge).toHaveCount(0);
  await expect(scene.locator('[data-thread-id]').first()).toHaveAttribute('data-thread-id', '1');
  await expect(scene.locator('[data-thread-id="40"]')).toHaveCount(0);
});

test('restores the earlier date while paging back through a trimmed window', async ({ page }) => {
  test.setTimeout(60_000);
  const scene = page.locator('#sticky-avatar');
  const viewport = scene.locator('.viewport');
  const date = scene.locator('.sd-pill');
  await scene.getByRole('button', { name: 'Scroll through senders' }).click();
  await expect(date).toBeVisible();
  const firstDay = await date.innerText();
  for (let step = 0; step < 30; step++) {
    await viewport.evaluate(element => {
      element.scrollTop += 220;
      element.dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(120);
    if (await date.innerText() !== firstDay) break;
  }
  await expect(date).not.toHaveText(firstDay);
  await expect(date).toBeVisible();
  await expect(scene.locator('[data-cb-id="1"]')).toHaveCount(0);
  for (let step = 0; step < 40; step++) {
    await viewport.evaluate(element => {
      element.scrollTop = Math.max(0, element.scrollTop - 220);
      element.dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(120);
    if (await scene.locator('[data-cb-id="1"]').count()) break;
  }
  await expect(scene.locator('[data-cb-id="1"]')).toHaveCount(1);
  // Move below the restored first separator so its date is floating again.
  await viewport.evaluate(element => {
    element.scrollTop = 220;
    element.dispatchEvent(new Event('scroll'));
  });
  await expect(date).toBeVisible();
  await expect(date).toHaveText(firstDay);
});

test('revokes transfer preview URLs on replacement and scene destruction', async ({ page }) => {
  await page.evaluate(() => {
    const revoked: string[] = [];
    const original = URL.revokeObjectURL.bind(URL);
    Object.assign(window, { transferPreviewRevocations: revoked });
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
      original(url);
    };
  });
  const transfers = page.locator('#transfer');
  const image = transfers.locator('.ud-preview img');
  await transfers.getByRole('button', { name: 'Local image preview' }).click();
  await expect(image).toBeVisible();
  const first = await image.getAttribute('src');
  expect(first).toMatch(/^blob:/);
  await transfers.getByRole('button', { name: 'Uploading file' }).click();
  await expect(image).toHaveCount(0);
  const revocations = () => page.evaluate(() =>
    (window as unknown as { transferPreviewRevocations: string[] }).transferPreviewRevocations,
  );
  await expect.poll(revocations).toContain(first);
  await transfers.getByRole('button', { name: 'Local image preview' }).click();
  await expect(image).toBeVisible();
  const second = await image.getAttribute('src');
  expect(second).toMatch(/^blob:/);
  expect(second).not.toBe(first);
  // Same-document navigation destroys the scene without resetting the observer.
  await page.evaluate(() => { window.location.hash = '/'; });
  await expect(page.locator('app-effects-page')).toHaveCount(0);
  await expect.poll(revocations).toContain(second);
});
