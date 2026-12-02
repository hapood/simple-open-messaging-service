import type { Locator } from '@playwright/test';
import { test, expect } from '../fixtures/playground';

async function expectShellBounds(panel: Locator) {
  await expect
    .poll(() =>
      panel.evaluate((element) => {
        const shell = element.closest('.shell')!.getBoundingClientRect();
        const bounds = element.getBoundingClientRect();
        return Math.max(
          Math.abs(bounds.top - shell.top),
          Math.abs(bounds.bottom - shell.bottom),
          Math.abs(bounds.left - shell.left),
          Math.abs(bounds.right - shell.right),
        );
      }),
    )
    .toBeLessThan(1);
}

type CloseProbe = {
  stopped?: boolean;
  rowsAtStop?: number;
  rowsBeforeRelease?: number;
  hiddenAtRelease?: boolean;
  rowsAfterRelease?: number;
  chromeRetained?: boolean;
  placeholderHeight?: number;
  editorHidden?: boolean;
};
type InspectedThread = {
  lifecycle: { binding?: { signal: AbortSignal } };
  unbind(options?: { retainPresentation?: boolean }): void;
  releasePresentation(): void;
};
type ProbeWindow = Window & {
  ng: { getComponent(element: Element): InspectedThread };
  closeProbe: CloseProbe;
};

test('compact close revokes business before departure and releases rows only when hidden', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: /^Playground Team, chat/ }).click();
  const chat = page.locator('.chat-slot');
  const announcement = chat.locator('app-group-announcement');
  await expect(announcement).toBeVisible();
  await announcement
    .getByRole('button', { name: 'Confirm', exact: true })
    .click();
  await expectShellBounds(chat);
  const pane = chat.locator('.pane-fg app-message-thread');
  await expect(pane.locator('.msg-row').first()).toBeAttached();
  await pane.evaluate((element) => {
    const win = window as unknown as ProbeWindow;
    const probe = (win.closeProbe = {} as CloseProbe);
    const component = win.ng.getComponent(element);
    const binding = component.lifecycle.binding!;
    const placeholder = element.querySelector<HTMLElement>(
      '.msg-composer-placeholder',
    )!;
    const header = element.querySelector('app-message-header')!;
    const overlays = element.querySelector('app-chatbox-sticky-overlays')!;
    // Seed a deterministic visible date through the development inspector.
    const sticky = win.ng.getComponent(overlays) as unknown as {
      presentation: { setDate(value: string): void };
    };
    sticky.presentation.setDate('Retained date');
    const placeholderHeight = placeholder.offsetHeight;
    const unbind = component.unbind.bind(component);
    const release = component.releasePresentation.bind(component);
    component.unbind = (options) => {
      unbind(options);
      if (options?.retainPresentation) {
        probe.stopped = binding.signal.aborted && !component.lifecycle.binding;
        probe.rowsAtStop = element.querySelectorAll('.msg-row').length;
      }
    };
    component.releasePresentation = () => {
      if (probe.rowsAtStop && probe.rowsAfterRelease === undefined) {
        probe.rowsBeforeRelease = element.querySelectorAll('.msg-row').length;
        probe.chromeRetained =
          element.querySelector('.msg-composer-placeholder') === placeholder &&
          element.querySelector('app-message-header') === header &&
          overlays.textContent!.includes('Retained date');
        probe.placeholderHeight = placeholder.offsetHeight;
        probe.editorHidden =
          getComputedStyle(element.querySelector('app-chat-input')!).display ===
          'none';
        if (probe.placeholderHeight !== placeholderHeight)
          probe.chromeRetained = false;
        probe.hiddenAtRelease =
          getComputedStyle(element.closest('.chat-slot')!).visibility ===
          'hidden';
        release();
        probe.rowsAfterRelease = element.querySelectorAll('.msg-row').length;
      } else release();
    };
  });
  await pane.getByRole('button', { name: /^Back to chats/ }).click();
  await expect(chat).toBeHidden();
  const result = await page.evaluate(
    () => (window as unknown as ProbeWindow).closeProbe,
  );
  expect(result.stopped).toBe(true);
  expect(result.rowsAtStop).toBeGreaterThan(0);
  expect(result.rowsBeforeRelease).toBe(result.rowsAtStop);
  expect(result.hiddenAtRelease).toBe(true);
  expect(result.rowsAfterRelease).toBe(0);
  expect(result.chromeRetained).toBe(true);
  expect(result.placeholderHeight).toBeGreaterThan(0);
  expect(result.editorHidden).toBe(true);
});

for (const fullWindow of [false, true]) {
  test(`compact overlays fill their shell with ${fullWindow ? 'full-window' : 'embedded'} bounds`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    if (fullWindow) {
      // Exercise the production geometry as well as the demo's offset shell.
      await page.locator('.project-bar').evaluate((bar) => {
        (bar as HTMLElement).style.display = 'none';
      });
      await page.locator('.playground-viewport').evaluate((root) => {
        (root as HTMLElement).style.height = '100dvh';
      });
    }
    const shell = page.locator('.shell.mode-compact');
    await expect(shell).toBeVisible();
    expect((await shell.boundingBox())!.y).toBe(fullWindow ? 0 : 56);
    await page.getByRole('button', { name: /^Playground Team, chat/ }).click();
    const chat = shell.locator('.chat-slot');
    // The seeded group has an unread announcement that must be acknowledged before navigation.
    const announcement = chat.locator('app-group-announcement');
    await expect(announcement).toBeVisible();
    await announcement
      .getByRole('button', { name: 'Confirm', exact: true })
      .click();
    await expect(announcement).toHaveCount(0);
    // Off-screen overlays must not turn the shell into a scroll container.
    // Focus/scrollIntoView can otherwise shift every panel without changing its transform.
    await shell.evaluate((element) => {
      element.scrollLeft = 276;
    });
    await expect
      .poll(() => shell.evaluate((element) => element.scrollLeft))
      .toBe(0);
    await expectShellBounds(chat);
    const header = chat.locator('.pane-layer.pane-fg .msg-header');
    const more = header.getByRole('button', {
      name: 'More options',
      exact: true,
    });
    await expect(more).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('compact-chat.png') });
    const composer = chat.locator('.pane-layer.pane-fg app-chat-input');
    const composerBounds = (await composer.boundingBox())!;
    const shellBounds = (await shell.boundingBox())!;
    expect(composerBounds.y).toBeGreaterThanOrEqual(shellBounds.y);
    expect(composerBounds.y + composerBounds.height).toBeLessThanOrEqual(
      shellBounds.y + shellBounds.height,
    );
    await more.click();
    const aside = shell.locator('.aside-slot');
    await expect(aside.locator('app-group-info')).toBeVisible();
    await expectShellBounds(aside);
    await aside.locator('.member-overview-row').click();
    await expect(aside.locator('.member')).not.toHaveCount(0);
    await expectShellBounds(aside);
    await aside.locator('.member-manager .page-header__back').click();
    await expect(aside.locator('app-group-info:visible')).toHaveCount(0);
    await header.getByRole('button', { name: /^Back to chats/ }).click();
    await expect(
      page.getByRole('button', { name: /^Playground Team, chat/ }),
    ).toBeVisible();
  });
}
