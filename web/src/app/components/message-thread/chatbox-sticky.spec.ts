import { TestBed } from '@angular/core/testing';
import { it, expect } from 'vitest';
import { playgroundConfig } from '../../../playground/playground.config';
import { showcaseProviders } from '../../../playground/showcase-providers';
import { ShowcaseRuntime } from '../../../playground/showcase-runtime';
import { thread } from '../../../playground/fixtures';
import { showcaseMessage } from '../../../playground/showcase-fixtures';
import { GlobalDialogController } from '../../services/dialog-controller';
import { ChatboxComponent } from './chatbox.component';
import { ComposerActivation } from './composer-activation';

it('sticks the real date and avatar only within their day and sender group', async () => {
  TestBed.configureTestingModule({
    imports: [ChatboxComponent],
    providers: [
      ...playgroundConfig.providers,
      ...showcaseProviders,
      GlobalDialogController,
      ComposerActivation,
    ],
  });
  TestBed.inject(ShowcaseRuntime).reset(
    thread,
    Array.from({ length: 36 }, (_, i) => ({
      ...showcaseMessage(i + 1, i < 9 ? 'Maya' : 'Nora', `Text ${i}`, '10:00'),
      createdAt: new Date(2025, 0, i < 18 ? 1 : 2, 10, i).getTime(),
    })),
  );
  const fixture = TestBed.createComponent(ChatboxComponent);
  fixture.nativeElement.style.height = '360px';
  fixture.detectChanges();
  const host = fixture.componentInstance;
  host.bind({ kind: 'chat', threadId: thread.threadId, readSeq: 0 });
  host.activate();
  await fixture.whenStable();
  const viewport: HTMLElement =
    fixture.nativeElement.querySelector('.msg-viewport');
  const dates = viewport.querySelectorAll<HTMLElement>('app-msg-date-row');
  const avatars = viewport.querySelectorAll<HTMLElement>('.msg-avatar');
  expect(dates.length).toBe(2);
  expect(avatars.length).toBe(3);
  const rows = Array.from(
    viewport.querySelectorAll<HTMLElement>('.msg-entry[data-render-id]'),
  );
  expect(rows.map((row) => row.dataset['renderId'])).toEqual(
    host.entries().map((entry) => entry.renderId),
  );
  rows.forEach((row, index) => {
    expect(row.dataset['entryIndex']).toBe(String(index));
    expect(row.offsetParent).toBe(viewport.querySelector('.msg-content'));
  });
  expect(
    viewport.querySelector<HTMLElement>('.msg-entries')!.offsetHeight,
  ).toBe(rows.reduce((height, row) => height + row.offsetHeight, 0));
  const y = (el: HTMLElement) =>
    Math.round(
      el.getBoundingClientRect().top - viewport.getBoundingClientRect().top,
    );
  const scroll = async (pos: number) => {
    viewport.scrollTop = pos;
    await new Promise(requestAnimationFrame);
  };
  await scroll(0);
  const next = y(avatars[1]);
  const day = y(dates[1]);
  const top = parseInt(getComputedStyle(dates[0].parentElement!).top, 10);
  await scroll(y(avatars[0]) + 90);
  expect(y(dates[0])).toBe(top);
  expect(y(avatars[0])).toBe(top);
  await scroll(next - 20);
  expect(y(avatars[0]) + avatars[0].offsetHeight).toBeLessThanOrEqual(
    y(avatars[1]),
  );
  await scroll(next + 80);
  expect(y(avatars[1])).toBe(top);
  expect(y(dates[0])).toBe(top);
  await scroll(day - 10);
  expect(y(dates[0]) + dates[0].offsetHeight).toBeLessThanOrEqual(y(dates[1]));
  await scroll(day + 90);
  expect(y(dates[1])).toBe(top);
  expect(y(avatars[2])).toBe(top);
});
