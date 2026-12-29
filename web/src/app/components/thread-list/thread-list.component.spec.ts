import { CdkVirtualScrollViewport } from '@angular/cdk/scrolling';
import { provideHttpClient, withXhr } from '@angular/common/http';
import {
  DestroyRef,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  provideTransloco,
  provideTranslocoTranspiler,
  TranslocoService,
} from '@jsverse/transloco';
import { EMPTY, of } from 'rxjs';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';
import { LanguageService } from '../../services/language.service';
import type { Mock } from 'vitest';
import { CspSafeIcuTranspiler } from '../../i18n/csp-safe-icu.transpiler';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { ConversationService } from '../../services/conversation.service';
import { ForegroundPresentation } from '../../services/foreground-presentation.service';
import {
  ConversationItem,
  createGroupConversation,
  createP2PConversation,
  P2PConversationItem,
} from '../../services/model';
import { ProfileNamespaceRepository } from '../../services/profile-namespace-store.service';
import { ProfileRepository } from '../../services/profile-store.service';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { SessionStateService } from '../../services/session-state.service';
import { ConversationLoadStatus } from '../../services/conversation-load-status';
import { SendingTaskPresentation } from '../../services/sending-task-presentation.service';
import { UserService } from '../../services/user.service';
import { ClientStorage } from '../../services/client-storage';
import { BrowserClientStorage } from '../../services/browser-client-storage';
import { AppIconType, IconComponent } from '../icon/icon.component';
import { OutboxIndicatorComponent } from '../message-header/outbox-indicator.component';
import { UnreadCountComponent } from '../unread-count/unread-count.component';
import { ThreadListItemComponent } from './thread-list-item.component';
import { ThreadListComponent } from './thread-list.component';

/**
 * ThreadListComponent is a thin view over the shared ConversationService. This spec covers the
 * component's OWN logic only: the ngOnInit load-trigger guard, manual retry, local search filtering,
 * and the empty-state hint. The list state machine itself (boot success / non-zero-code / network error
 * → status transitions, retry-clears-error) lives in ThreadRepository and is covered by
 * thread-store.service.spec.ts — driving it through the component would couple this spec to the repo's
 * boot choreography (IDB cache read + multiple HTTP requests).
 *
 * ConversationService is stubbed with controllable signals so assertions stay at the component
 * boundary. This also avoids instantiating the real repo → ClientStorage → WebsocketService chain: the
 * SSE worker is a `file://` cross-origin Worker that Karma cannot load from its `localhost:9876` origin.
 * Rendering tests cover row semantics and the bounded virtual window with deterministic viewport
 * measurements. Badge exit events release presentation ordering without mutating the shared list.
 */
describe('ThreadListComponent', () => {
  let fixture: ComponentFixture<ThreadListComponent>;
  let comp: ThreadListComponent;
  let loadSpy: Mock;
  let items: ReturnType<typeof signal<ConversationItem[]>>;
  let status: ReturnType<typeof signal<ConversationLoadStatus>>;
  const focused = signal(true);
  const activeThreadId = signal<number | undefined>(undefined);

  const sendingId = signal(0);
  beforeEach(() => {
    sendingId.set(0);
    activeThreadId.set(undefined);
    focused.set(true);
    loadSpy = vi.fn().mockName('load').mockResolvedValue(undefined);
    items = signal<ConversationItem[]>([]);
    status = signal<ConversationLoadStatus>(ConversationLoadStatus.LOADING);
    TestBed.configureTestingModule({
      imports: [ThreadListComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: ProfileRepository,
          useValue: { resolve: vi.fn(() => of({ name: 'Sender profile' })) },
        },
        { provide: ForegroundPresentation, useValue: { focused } },
        { provide: SendingTaskPresentation, useValue: {
          forThread: (id: number) => ({ messageCount: sendingId() === id ? 1 : 0, uploadCount: 0, failedCount: 0, unavailable: false }),
        } },
        {
          provide: ProfileNamespaceRepository,
          useValue: {
            resolve: () => of({ domain: 'remote.example', status: 'ACTIVE' }),
          },
        },
        provideHttpClient(withXhr()),
        provideTransloco({
          config: {
            availableLangs: [
              { id: 'en', label: 'English' },
              { id: 'zh-CN', label: 'Simplified Chinese' },
            ],
            defaultLang: 'en',
            reRenderOnLangChange: true,
          },
          loader: InlineTranslocoLoader,
        }),
        provideTranslocoTranspiler(CspSafeIcuTranspiler),
        // Stub the facade with the signals/methods the component reads. status starts at LOADING (the
        // fresh-store state) so the ngOnInit guard can be exercised.
        {
          provide: ConversationService,
          useValue: {
            items,
            status,
            error: signal(''),
            operationEvents$: EMPTY,
            load: loadSpy,
          },
        },
        { provide: ChatboxActivationService, useValue: { activeThreadId } },
        {
          provide: SessionStateService,
          useValue: { account: () => ({ userId: 1, account: 'myself', namespaceId: 0 }) },
        },
        {
          provide: UserService,
          useValue: {
            sessionUserId: signal(null),
          },
        },
        {
          provide: ClientStorage,
          useFactory: () => {
            const storage = new BrowserClientStorage(
              () => null,
              TestBed.inject(SessionLifecycleService),
            );
            vi.spyOn(storage, 'writeComposerDrafts').mockResolvedValue(
              undefined,
            );
            return storage as ClientStorage;
          },
        },
      ],
    });
    TestBed.inject(LanguageService).setLang('en');
    fixture = TestBed.createComponent(ThreadListComponent);
    comp = fixture.componentInstance;
    const host: HTMLElement = fixture.nativeElement;
    host.style.height = '720px';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function viewport(): CdkVirtualScrollViewport {
    return fixture.debugElement
      .query(By.directive(CdkVirtualScrollViewport))
      .injector.get(CdkVirtualScrollViewport);
  }

  // CDK audits native scroll events on animation frames, outside Angular's
  // stability tracking. Wait for those frames before checking committed rows.
  async function settleViewport() {
    await fixture.whenStable();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    await fixture.whenStable();
  }

  async function renderLargeList() {
    items.set(
      Array.from({ length: 5000 }, (_, index) => {
        const item = p2p(index + 1, index + 1);
        return {
          ...item,
          profile: { ...item.profile, name: `User ${index + 1}` },
        };
      }),
    );
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    return viewport();
  }

  it('mounts only the viewport and buffer rows for 5000 conversations', async () => {
    const list = await renderLargeList();
    const element = list.elementRef.nativeElement;
    expect(list.getViewportSize()).toBe(720);
    expect(list.getDataLength()).toBe(5000);
    expect(element.querySelectorAll('.thread-item')).toHaveLength(16);
    list.scrollToIndex(2000);
    await settleViewport();
    expect(element.querySelectorAll('.thread-item')).toHaveLength(22);
    expect(element.querySelector('[data-thread-id="2001"]')).not.toBeNull();
    expect(element.querySelector('[data-thread-id="1"]')).toBeNull();
    expect(element.getAttribute('role')).toBe('list');
    const slots = element.querySelectorAll('.thread-slot');
    slots.forEach((slot, index) => {
      expect(slot.getAttribute('role')).toBe('listitem');
      expect(slot.getAttribute('aria-posinset')).toBe(
        String(list.getRenderedRange().start + index + 1),
      );
      expect(slot.getAttribute('aria-setsize')).toBe('5000');
    });
    list.scrollToIndex(4999);
    await settleViewport();
    expect(list.getRenderedRange().end).toBe(5000);
    expect(element.querySelectorAll('.thread-item').length).toBeLessThanOrEqual(
      22,
    );
  });

  it('resets search to the top and clamps the window after the list shrinks', async () => {
    const list = await renderLargeList();
    const element = list.elementRef.nativeElement;
    list.scrollToIndex(4000);
    await settleViewport();
    // Still longer than the viewport: this must reset, not merely clamp.
    fixture.componentRef.setInput('searchText', 'User 4');
    await settleViewport();
    expect(list.measureScrollOffset()).toBe(0);
    expect(element.querySelector('[data-thread-id="4"]')).not.toBeNull();
    fixture.componentRef.setInput('searchText', 'User 4999');
    await settleViewport();
    expect(list.measureScrollOffset()).toBe(0);
    expect(element.querySelectorAll('.thread-item')).toHaveLength(1);
    expect(element.querySelector('[data-thread-id="4999"]')).not.toBeNull();
    fixture.componentRef.setInput('searchText', '');
    await settleViewport();
    list.scrollToIndex(4000);
    await settleViewport();
    items.set(items().slice(0, 30));
    await settleViewport();
    expect(list.measureScrollOffset()).toBe(20 * 72);
    expect(element.querySelector('[data-thread-id="30"]')).not.toBeNull();
    items.set(items().slice(0, 3));
    await settleViewport();
    expect(list.measureScrollOffset()).toBe(0);
    expect(element.querySelectorAll('.thread-item')).toHaveLength(3);
    fixture.componentRef.setInput('searchText', 'missing');
    await settleViewport();
    expect(
      fixture.debugElement.query(By.directive(CdkVirtualScrollViewport)),
    ).toBeNull();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.textContent).toContain(
      TestBed.inject(TranslocoService).translate('threadList.noMatchTitle'),
    );
    fixture.componentRef.setInput('searchText', '');
    await settleViewport();
    expect(viewport().measureScrollOffset()).toBe(0);
    expect(viewport().getDataLength()).toBe(3);
  });

  it('moves keyboard focus beyond the mounted window without selecting a conversation', async () => {
    const list = await renderLargeList();
    const select = vi.fn();
    comp.onSelect.subscribe(select);
    list.elementRef.nativeElement
      .querySelector<HTMLElement>('[data-thread-id="1"]')!
      .dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'End',
          bubbles: true,
          cancelable: true,
        }),
      );
    await settleViewport();
    expect(list.measureScrollOffset()).toBe(359280);
    expect(document.activeElement?.getAttribute('data-thread-id')).toBe('5000');
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Home',
        bubbles: true,
        cancelable: true,
      }),
    );
    await settleViewport();
    expect(list.measureScrollOffset()).toBe(0);
    expect(document.activeElement?.getAttribute('data-thread-id')).toBe('1');
    for (let index = 2; index <= 25; index++) {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
      await settleViewport();
      expect(document.activeElement?.getAttribute('data-thread-id')).toBe(
        String(index),
      );
    }
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
    );
    await settleViewport();
    expect(document.activeElement?.getAttribute('data-thread-id')).toBe('24');
    expect(select).not.toHaveBeenCalled();
  });

  it('checks CDK on panel resize and hidden-to-visible changes and disconnects on destroy', async () => {
    const NativeResizeObserver = ResizeObserver;
    const disconnects: Mock[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class extends NativeResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          super(callback);
          const observer: ResizeObserver = this;
          const disconnect = vi.spyOn(observer, 'disconnect');
          disconnects.push(disconnect);
        }
      },
    );
    const list = await renderLargeList();
    const host: HTMLElement = fixture.nativeElement;
    const check = vi.spyOn(list, 'checkViewportSize');
    host.style.height = '144px';
    await vi.waitFor(() => expect(list.getViewportSize()).toBe(144));
    host.style.display = 'none';
    await vi.waitFor(() => expect(list.getViewportSize()).toBe(0));
    host.style.height = '1440px';
    host.style.display = 'block';
    await vi.waitFor(() => expect(list.getViewportSize()).toBe(1440));
    await settleViewport();
    expect(
      list.elementRef.nativeElement.querySelectorAll('.thread-item'),
    ).toHaveLength(26);
    expect(check).toHaveBeenCalled();
    fixture.destroy();
    expect(disconnects.length).toBeGreaterThan(0);
    disconnects.forEach((disconnect) =>
      expect(disconnect).toHaveBeenCalledOnce(),
    );
  });

  it('destroys offscreen row state instead of recycling pin and count animations across thread IDs', async () => {
    const list = await renderLargeList();
    items.update((threads) =>
      threads.map((thread, index) =>
        index === 0
          ? { ...thread, pinned: true, unreadCount: 8, unreadCueFeedId: 10 }
          : thread,
      ),
    );
    await settleViewport();
    const first = fixture.debugElement.query(
      By.directive(ThreadListItemComponent),
    );
    const originalRow = first.injector.get(ThreadListItemComponent);
    const originalCount = first
      .query(By.directive(UnreadCountComponent))
      .injector.get(UnreadCountComponent);
    const destroyed = vi.fn();
    first.injector.get(DestroyRef).onDestroy(destroyed);
    expect(originalRow.pinVisible()).toBe(true);
    list.scrollToIndex(2000);
    await settleViewport();
    expect(destroyed).toHaveBeenCalledOnce();
    const next = fixture.debugElement.query(
      By.directive(ThreadListItemComponent),
    );
    expect(next.injector.get(ThreadListItemComponent)).not.toBe(originalRow);
    expect(next.injector.get(ThreadListItemComponent).pinVisible()).toBe(false);
    expect(
      next
        .query(By.directive(UnreadCountComponent))
        .injector.get(UnreadCountComponent),
    ).not.toBe(originalCount);
    expect(
      list.elementRef.nativeElement.querySelector('.pin-corner-badge.visible'),
    ).toBeNull();
    list.scrollToIndex(0);
    await settleViewport();
    const returned = fixture.debugElement.query(
      By.directive(ThreadListItemComponent),
    );
    expect(returned.injector.get(ThreadListItemComponent)).not.toBe(
      originalRow,
    );
    expect(returned.injector.get(ThreadListItemComponent).pinVisible()).toBe(
      true,
    );
    const returnedHost: HTMLElement = returned.nativeElement;
    const returnedPin =
      returnedHost.querySelector<HTMLElement>('.pin-corner-badge');
    expect(returnedPin).not.toBeNull();
    expect(getComputedStyle(returnedPin!).opacity).toBe('1');
    expect(returnedPin!.getAnimations()).toHaveLength(0);
    expect(
      returnedHost.querySelector('.unread-badge')!.getAnimations(),
    ).toHaveLength(0);
    expect(
      list.elementRef.nativeElement
        .querySelector('.unread-badge')
        ?.textContent?.trim(),
    ).toBe('8');
  });

  it('holds an unpin in presentation order until badge exit without changing canonical items', async () => {
    const pinned = { ...p2p(1, 1), pinned: true };
    const other = p2p(2, 2);
    items.set([pinned, other]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    const host: HTMLElement = fixture.nativeElement;
    const row = host.querySelector('[data-thread-id="1"]');
    items.set([other, { ...pinned, pinned: false }]);
    fixture.detectChanges();
    expect(items().map((item) => item.threadId)).toEqual([2, 1]);
    expect(comp.filteredThreadList().map((item) => item.threadId)).toEqual([
      1, 2,
    ]);
    expect(host.querySelector('[data-thread-id="1"]')).toBe(row);
    const overlay = document.body.querySelector<HTMLElement>(
      '[data-pin-exit="1"]',
    )!;
    expect(overlay.parentElement).toBe(document.body);
    expect(getComputedStyle(overlay).position).toBe('fixed');
    expect(row?.contains(overlay)).toBe(false);
    const anchor = row
      ?.querySelector('.pin-corner-badge')
      ?.getBoundingClientRect();
    expect(Number.parseFloat(overlay.style.left)).toBe(anchor?.left);
    expect(Number.parseFloat(overlay.style.top)).toBe(anchor?.top);
    const originalTop = overlay.style.top;
    viewport().elementRef.nativeElement.style.transform = 'translateY(30px)';
    expect(overlay.style.top).toBe(originalTop);
    expect(overlay.closest('cdk-virtual-scroll-viewport')).toBeNull();
    viewport().elementRef.nativeElement.style.transform = '';
    overlay.getAnimations().forEach((animation) => animation.finish());
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    fixture.detectChanges();
    expect(document.body.contains(overlay)).toBe(false);
    expect(comp.filteredThreadList().map((item) => item.threadId)).toEqual([
      2, 1,
    ]);
  });

  it.each([1, 2])(
    'holds overlapping unpins in their displayed slots until badge %s exits',
    async (firstExit) => {
      const a = { ...p2p(1, 1), pinned: true };
      const b = { ...p2p(2, 2), pinned: true };
      const c = p2p(3, 3);
      items.set([a, b, c]);
      status.set(ConversationLoadStatus.READY);
      fixture.detectChanges();
      await settleViewport();
      const host: HTMLElement = fixture.nativeElement;
      const displayedIds = () =>
        Array.from(
          host.querySelectorAll<HTMLElement>('[data-thread-id]'),
          (row) => Number(row.dataset['threadId']),
        );
      const exitBadge = async (id: number) => {
        const badge = document.body.querySelector<HTMLElement>(
          `[data-pin-exit="${id}"]`,
        );
        expect(badge).not.toBeNull();
        badge?.getAnimations().forEach((animation) => animation.finish());
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        fixture.detectChanges();
      };

      items.set([b, c, { ...a, pinned: false }]);
      fixture.detectChanges();
      expect(displayedIds()).toEqual([1, 2, 3]);
      const canonical = [c, { ...a, pinned: false }, { ...b, pinned: false }];
      items.set(canonical);
      fixture.detectChanges();
      // B was canonical index 0, but must retain its displayed index 1.
      expect(displayedIds()).toEqual([1, 2, 3]);
      expect(items()).toBe(canonical);
      expect(items().map((item) => item.threadId)).toEqual([3, 1, 2]);
      await exitBadge(firstExit);
      expect(displayedIds()).toEqual(firstExit === 1 ? [3, 2, 1] : [1, 3, 2]);
      await exitBadge(firstExit === 1 ? 2 : 1);
      expect(displayedIds()).toEqual([3, 1, 2]);
      expect(items()).toBe(canonical);
    },
  );

  it('cancels an unpin hold on rapid repin and never transforms the row', async () => {
    const pinned = { ...p2p(1, 1), pinned: true };
    const other = p2p(2, 2);
    items.set([pinned, other]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    items.set([other, { ...pinned, pinned: false }]);
    fixture.detectChanges();
    items.set([pinned, other]);
    fixture.detectChanges();
    await settleViewport();
    const host: HTMLElement = fixture.nativeElement;
    const row = host.querySelector<HTMLElement>('[data-thread-id="1"]');
    expect(
      row?.querySelector('.pin-corner-badge')?.classList.contains('visible'),
    ).toBe(true);
    expect(row && getComputedStyle(row).transform).toBe('none');
    expect(row?.offsetHeight).toBe(72);
    expect(items().map((item) => item.threadId)).toEqual([1, 2]);
    // A delayed exit event from the interrupted unpin must not release the repin.
    row?.querySelector('.pin-corner-badge')?.dispatchEvent(
      new TransitionEvent('transitionend', {
        propertyName: 'opacity',
        bubbles: true,
      }),
    );
    fixture.detectChanges();
    expect(comp.filteredThreadList().map((item) => item.threadId)).toEqual([
      1, 2,
    ]);
    expect(
      row?.querySelector('.pin-corner-badge')?.classList.contains('visible'),
    ).toBe(true);
  });

  it('releases a running pin exit when reduced motion becomes enabled', async () => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const matches = vi.spyOn(media, 'matches', 'get').mockReturnValue(false);
    vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    const pinned = { ...p2p(1, 1), pinned: true };
    const other = p2p(2, 2);
    items.set([pinned, other]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    items.set([other, { ...pinned, pinned: false }]);
    fixture.detectChanges();
    expect(document.body.querySelector('[data-pin-exit="1"]')).not.toBeNull();
    matches.mockReturnValue(true);
    media.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(document.body.querySelector('[data-pin-exit="1"]')).toBeNull();
    expect(comp.filteredThreadList().map((item) => item.threadId)).toEqual([
      2, 1,
    ]);
    expect(comp.pinExitTokens().size).toBe(0);
  });

  it('hides zero without a numeric flip and removes obsolete status icons immediately', async () => {
    const thread: ConversationItem = {
      ...p2p(1, 1),
      muted: true,
      unreadCount: 8,
    };
    items.set([thread]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    const host: HTMLElement = fixture.nativeElement;
    const badge = host.querySelector<HTMLElement>('.unread-badge')!;
    const mute = host.querySelector('[data-motion-key="mute"]');
    expect(host.querySelector('[data-motion-key="mention"]')).toBeNull();
    items.set([{ ...thread, muted: false, unreadCount: 0 }]);
    fixture.detectChanges();
    expect(badge.classList.contains('visible')).toBe(false);
    expect(badge.querySelector('app-flip-count')).toBeNull();
    expect(getComputedStyle(badge).visibility).toBe('hidden');
    expect(badge.getAnimations()).toHaveLength(0);
    expect(host.querySelector('[data-motion-key="mute"]')).toBeNull();
    expect(host.querySelector('[data-motion-key="mention"]')).toBeNull();
    items.set([thread]);
    fixture.detectChanges();
    expect(host.querySelector('[data-motion-key="mute"]')).not.toBeNull();
    expect(host.querySelector('[data-motion-key="mute"]')).not.toBe(mute);
    expect(host.querySelector('[data-motion-key="mention"]')).toBeNull();
  });

  it('rejects an obsolete exit token after repin and a new unpin', async () => {
    const pinned = { ...p2p(1, 1), pinned: true };
    const other = p2p(2, 2);
    items.set([pinned, other]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    items.set([other, { ...pinned, pinned: false }]);
    fixture.detectChanges();
    const oldToken = comp.pinExitTokens().get(1)!;
    items.set([pinned, other]);
    fixture.detectChanges();
    expect(document.body.querySelector('[data-pin-exit="1"]')).toBeNull();
    const host: HTMLElement = fixture.nativeElement;
    const entry = host
      .querySelector('.pin-corner-badge')
      ?.getAnimations()[0]?.effect;
    expect(
      entry instanceof KeyframeEffect && entry.getKeyframes()[0]['transform'],
    ).toBe('scale(2)');
    items.set([other, { ...pinned, pinned: false }]);
    fixture.detectChanges();
    comp.releasePin(1, oldToken);
    expect(comp.filteredThreadList().map((item) => item.threadId)).toEqual([
      1, 2,
    ]);
    fixture.componentRef.setInput('searchText', 'not-a-match');
    fixture.detectChanges();
    expect(comp.pinExitTokens().has(1)).toBe(false);
    expect(document.body.querySelector('[data-pin-exit="1"]')).toBeNull();
  });

  it('never holds a buffered offscreen unpin and releases a mounted exit when scrolled out', async () => {
    const list = await renderLargeList();
    const first = items()[0];
    const offscreen = items()[15];
    items.update((threads) =>
      threads.map((thread) =>
        thread === first || thread === offscreen
          ? { ...thread, pinned: true }
          : thread,
      ),
    );
    fixture.detectChanges();
    items.update((threads) =>
      threads.map((thread) => ({ ...thread, pinned: false })),
    );
    fixture.detectChanges();
    expect(comp.pinExitTokens().has(offscreen.threadId)).toBe(false);
    expect(comp.pinExitTokens().has(first.threadId)).toBe(true);
    list.scrollToIndex(2000);
    await settleViewport();
    expect(comp.pinExitTokens().has(first.threadId)).toBe(false);
    expect(document.body.querySelector('[data-pin-exit]')).toBeNull();
  });

  it('keeps server unread visible and announced even in the active focused thread', async () => {
    const item = { ...p2p(1, 1), unreadCount: 8 };
    items.set([item]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    focused.set(true);
    activeThreadId.set(1);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(
      host.querySelector('.thread-item')?.classList.contains('unread'),
    ).toBe(true);
    expect(comp.accessibleLabel(item)).toContain(
      TestBed.inject(TranslocoService).translate('threadList.unreadCount', {
        count: 8,
      }),
    );
    expect(items()[0].unreadCount).toBe(8);
    focused.set(false);
    fixture.detectChanges();
    expect(
      host.querySelector('.thread-item')?.classList.contains('unread'),
    ).toBe(true);
    focused.set(true);
  });

  it('scales only after a committed live cue, not historical head/count advances or syncing completion', async () => {
    const thread = { ...p2p(1, 1), unreadCount: 1, messageEndSeq: 1 };
    items.set([thread]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    const badge: HTMLElement =
      fixture.nativeElement.querySelector('.unread-badge');
    expect(badge.getAnimations()).toHaveLength(0);
    items.set([{ ...thread, unreadCount: 2, messageEndSeq: 2 }]);
    fixture.detectChanges();
    expect(badge.getAnimations()).toHaveLength(0);
    // Admission is driven by the cue even when the count and head stay unchanged.
    items.set([
      { ...thread, unreadCount: 2, messageEndSeq: 2, unreadCueFeedId: 10 },
    ]);
    expect(badge.getAnimations()).toHaveLength(0);
    fixture.detectChanges();
    expect(badge.getAnimations()).toHaveLength(1);
    const previousAnimation = badge.getAnimations()[0];
    items.set([
      { ...thread, unreadCount: 2, messageEndSeq: 2, unreadCueFeedId: 11 },
    ]);
    fixture.detectChanges();
    expect(previousAnimation.playState).toBe('idle');
    expect(badge.getAnimations()).toHaveLength(1);
    expect(
      fixture.nativeElement.querySelector('.thread-item').getAnimations(),
    ).toHaveLength(0);
    items.set([{ ...thread, unreadCount: 3, messageEndSeq: 2 }]);
    fixture.detectChanges();
    expect(badge.getAnimations()).toHaveLength(0);
    items.set([{ ...thread, unreadCount: -1 }]);
    fixture.detectChanges();
    expect(badge.textContent?.trim()).toBe('···');
    expect(comp.accessibleLabel(items()[0])).not.toContain('-1');
    items.set([{ ...thread, unreadCount: 4, messageEndSeq: 4 }]);
    fixture.detectChanges();
    expect(badge.getAnimations()).toHaveLength(0);
  });

  it('matches own P2P and remote group previews by publisher-relative identity', async () => {
    const own = {
      lastMessageSenderAccount: 'myself',
      lastMessageSenderNamespaceId: 0,
      lastMessageStatus: 'LIVE' as const,
      lastMessagePreview: { kind: 'text' as const, text: 'Hello' },
    };
    const group = createGroupConversation({
      threadId: 2, account: 'team', publisherNamespaceId: 7, profileRev: 0,
    });
    items.set([
      { ...p2p(1, 11), ...own },
      { ...group, ...own, selfMentionNamespaceId: 9, lastMessageSenderNamespaceId: 9 },
      { ...group, ...own, threadId: 3, selfMentionNamespaceId: 9 },
      { ...p2p(4, 12), ...own, lastMessageSenderAccount: 'u12' },
    ]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    const rows = fixture.debugElement.queryAll(By.directive(ThreadListItemComponent));
    const previews = () => rows.map(row => row.componentInstance.senderPreview());
    expect(previews()).toEqual(['Me: Hello', 'Me: Hello', 'myself@remote.example: Hello', 'Hello']);
    TestBed.inject(LanguageService).setLang('zh-CN');
    fixture.detectChanges();
    expect(previews()).toEqual(['我：Hello', '我：Hello', 'myself@remote.example：Hello', 'Hello']);
  });

  it('uses the exact group sender revision without conversation aliases and suppresses the prefix while syncing', async () => {
    const resolve = TestBed.inject(ProfileRepository).resolve;
    const group = {
      ...createGroupConversation({
        threadId: 1,
        account: 'team',
        publisherNamespaceId: 7,
        profileRev: 0,
      }),
      alias: 'Conversation alias',
      lastMessagePreview: { kind: 'text' as const, text: 'Hello' },
      lastMessageSenderAccount: 'sender',
      lastMessageSenderNamespaceId: 9,
      lastMessageSenderProfileRev: 12,
    };
    items.set([group]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    const row = fixture.debugElement.query(
      By.directive(ThreadListItemComponent),
    ).componentInstance as ThreadListItemComponent;
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({
        publisherNamespaceId: 7,
        groupAccount: 'team',
        target: { profileNamespaceId: 9, account: 'sender', rev: 12 },
      }),
    );
    expect(row.senderPreview()).toBe('Sender profile: Hello');
    vi.mocked(resolve).mockClear();
    for (const rev of [undefined, null, 0]) {
      items.set([{ ...group, lastMessageSenderProfileRev: rev }]);
      fixture.detectChanges();
      expect(row.senderRef()?.rev).toBe(rev);
      expect(row.senderPreview()).toBe('sender@remote.example: Hello');
      expect(resolve).not.toHaveBeenCalled();
    }
    items.set([{ ...group, unreadCount: -1 }]);
    fixture.detectChanges();
    expect(row.senderPreview()).not.toContain('Sender profile');
  });

  it('disables unread scale and syncing breathing for reduced motion', async () => {
    const realMatchMedia = window.matchMedia.bind(window);
    vi.stubGlobal('matchMedia', (query: string) =>
      query === '(prefers-reduced-motion: reduce)'
        ? {
            matches: true,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          }
        : realMatchMedia(query),
    );
    const thread = { ...p2p(1, 1), unreadCount: 1, messageEndSeq: 1 };
    items.set([thread]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    items.set([
      { ...thread, unreadCount: 2, messageEndSeq: 2, unreadCueFeedId: 10 },
    ]);
    fixture.detectChanges();
    const badge: HTMLElement =
      fixture.nativeElement.querySelector('.unread-badge');
    expect(badge.getAnimations()).toHaveLength(0);
    // CSS owns breathing; verify its reduced-motion rule independently of the JS media stub.
    const styles = [...document.querySelectorAll('style')]
      .map((style) => style.textContent)
      .join('');
    expect(styles).toMatch(
      /prefers-reduced-motion: reduce[\s\S]*syncing[\s\S]*animation: none/,
    );
  });

  it.each([9999, 10000])('caps only visual unread at %s', async (count) => {
    items.set([{ ...p2p(1, 1), unreadCount: count }]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    expect(
      fixture.nativeElement.querySelector('.unread-badge').textContent.trim(),
    ).toBe(count === 9999 ? '9999' : '9999+');
    expect(comp.accessibleLabel(items()[0])).toContain(String(count));
    expect(items()[0].unreadCount).toBe(count);
  });

  it('prioritizes syncing and localizes semantic previews and unavailable fallbacks', () => {
    const tr = TestBed.inject(TranslocoService);
    for (const lang of ['en', 'zh-CN']) {
      tr.setActiveLang(lang);
      const thread = p2p(1, 1);
      thread.unreadCount = 4;
      expect(comp.previewText(thread)).toBe(
        tr.translate('threadList.unreadCount', { count: 4 }),
      );
      thread.lastMessagePreview = { kind: 'file-set', count: 3 };
      expect(comp.previewText(thread)).toBe(
        tr.translate('chat.preview.fileGroupCount', { count: 3 }),
      );
      thread.lastMessagePreview = null;
      thread.lastMessageStatus = 'USER_RETRACTION';
      expect(comp.previewText(thread)).toBe(tr.translate('chat.messageRetracted'));
      thread.lastMessageStatus = 'MODERATION_REMOVAL';
      expect(comp.previewText(thread)).toBe(tr.translate('chat.messageRemovedByAdmin'));
      thread.unreadCount = -1;
      expect(comp.previewText(thread)).toBe(tr.translate('threadList.syncing'));
      thread.lastMessageStatus = null;
      thread.unreadCount = 0;
      thread.lastMessagePreview = null;
      expect(comp.previewText(thread)).toBe('');
    }
  });

  /** Empty profile projection; identity coordinates are available before profile hydration. */
  function p2p(threadId: number, peerId: number): P2PConversationItem {
    const item = createP2PConversation({
      threadId,
      account: `u${peerId}`,
      publisherNamespaceId: 0,
      profileRev: 1,
    });
    return item;
  }

  it('leaves the preview blank until a message body is available', async () => {
    fixture.detectChanges();
    await settleViewport();
    const thread = p2p(1, 2);
    thread.messageEndSeq = 5;
    expect(comp.previewText(thread)).toBe('');
    thread.messageEndSeq = 0;
    expect(comp.previewText(thread)).toBe('');
    thread.lastMessagePreview = { kind: 'text', text: 'previous preview' };
    thread.messageEndSeq = 6;
    expect(comp.previewText(thread)).toBe('previous preview');
  });

  it.each(['Latest message', ''])(
    'keeps canonical preview %s and timestamp when a draft is added or removed',
    async (preview) => {
      const thread = {
        ...p2p(1, 11),
        lastMessagePreview: { kind: 'text' as const, text: preview },
        lastMessageAt: Date.now() - 86400000,
      };
      items.set([thread]);
      status.set(ConversationLoadStatus.READY);
      fixture.detectChanges();
      await settleViewport();
      await comp.composerDrafts.save({
        threadId: 1,
        text: 'Private unfinished text',
        updatedAt: Date.now(),
      });
      fixture.detectChanges();
      const row: HTMLElement =
        fixture.nativeElement.querySelector('.thread-item');
      const draft = row.querySelector<HTMLElement>(
        '.thread-status-icon--draft',
      )!;
      const label =
        TestBed.inject(TranslocoService).translate('threadList.draft');
      expect(draft.title).toBe(label);
      expect(row.getAttribute('aria-label')).toContain(label);
      const expected = 'Me: [Draft] Private unfinished text';
      expect(row.getAttribute('aria-label')).toContain(expected);
      const face = row.querySelector('.thread-msg-text .text[aria-hidden="false"]')!;
      expect(face.querySelector('.sender')?.textContent).toBe('Me: ');
      expect(face.querySelector('.draft')?.textContent).toBe('[Draft] ');
      expect(face.textContent).toBe(expected);
      expect(comp.previewText(thread)).toBe(preview);
      expect(row.querySelector('.thread-time')?.textContent).toBe(
        comp.fmtTime(thread.lastMessageAt),
      );
      expect(face.parentElement?.offsetHeight).toBe(20);
      const icon = draft.querySelector('svg')!;
      expect(icon.getBoundingClientRect().width).toBe(14);
      expect(icon.getBoundingClientRect().height).toBe(14);
      expect(icon.querySelector('path')?.getAttribute('stroke')).toBe(
        'currentColor',
      );
      const draftColor = getComputedStyle(draft).color;
      row.style.setProperty('--app-text-muted', 'rgb(123, 124, 125)');
      expect(getComputedStyle(draft).color).toBe('rgb(123, 124, 125)');
      row.style.removeProperty('--app-text-muted');
      expect(getComputedStyle(draft).color).toBe(draftColor);
      await comp.composerDrafts.clear(1);
      fixture.detectChanges();
      expect(comp.hasDraft(thread)).toBe(false);
      expect(row.getAttribute('aria-label')).not.toContain(label);
      expect(comp.previewText(thread)).toBe(preview);
      expect(row.querySelector('.thread-time')?.textContent).toBe(
        comp.fmtTime(thread.lastMessageAt),
      );
      await vi.waitFor(() => {
        expect(row.querySelector('.thread-status-icon--draft')).toBeNull();
        expect(row.querySelector('.thread-msg-text .text[aria-hidden="false"]')?.textContent).toBe(preview);
      });
    },
  );

  it('ngOnInit triggers load() on first mount (LOADING + empty list) — the initial-boot trigger', () => {
    comp.ngOnInit();
    expect(loadSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps initial loading visually quiet while exposing an accessible status', async () => {
    fixture.detectChanges();
    await settleViewport();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('.thread-list')?.getAttribute('aria-busy')).toBe(
      'true',
    );
    expect(host.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      TestBed.inject(TranslocoService).translate('common.loading'),
    );
    expect(host.querySelector('.tl-skeleton')).toBeNull();
  });

  it('ngOnInit skips load() when the list is already loaded (READY)', () => {
    status.set(ConversationLoadStatus.READY);
    items.set([p2p(1, 11)]);
    comp.ngOnInit();
    expect(loadSpy).not.toHaveBeenCalled();
  });

  it('ngOnInit skips load() when items already exist even while still LOADING (shared store, mid-boot cache paint)', () => {
    items.set([p2p(1, 11)]);
    comp.ngOnInit();
    expect(loadSpy).not.toHaveBeenCalled();
  });

  it('genThreadList always triggers load() (manual retry, regardless of state)', () => {
    status.set(ConversationLoadStatus.READY);
    comp.genThreadList();
    expect(loadSpy).toHaveBeenCalledTimes(1);
  });

  it('isSearchEmpty is true when a search term matches no thread', () => {
    items.set([p2p(1, 11)]);
    fixture.componentRef.setInput('searchText', 'nonexistent');
    expect(comp.isSearchEmpty()).toBe(true);
  });

  it('isSearchEmpty is false when a search term matches a hydrated profile name', () => {
    const thread = p2p(1, 11);
    items.set([
      {
        ...thread,
        profile: { ...thread.profile, name: 'User 11' },
      },
    ]);
    fixture.componentRef.setInput('searchText', 'user 11');
    expect(comp.isSearchEmpty()).toBe(false);
  });

  it('isSearchEmpty is false with no search term, even on an empty list (no false "no results" state)', () => {
    items.set([]);
    fixture.componentRef.setInput('searchText', '');
    expect(comp.isSearchEmpty()).toBe(false);
  });

  it.each([
    ['[Photo]', '[Photo]'],
    ['[System message]', '[System message]'],
    ['[Missed call]', '[Missed call]'],
    ['[Contact] Alice', '[Contact] Alice'],
  ])('preserves literal marker text %s', (preview, expected) => {
    TestBed.inject(TranslocoService).setActiveLang('zh-CN');
    expect(
      comp.previewText({
        ...p2p(1, 11),
        lastMessagePreview: { kind: 'text' as const, text: preview },
      }),
    ).toBe(expected);
  });

  it('renders a quiet empty hint without logo or CTA button when there are no chats', async () => {
    items.set([]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();

    const host = fixture.nativeElement as HTMLElement;
    const hint = host.querySelector('.thread-empty-hint');
    expect(hint?.textContent?.trim()).toBe(
      TestBed.inject(TranslocoService).translate('threadList.emptyTitle'),
    );
    expect(host.querySelector('app-empty-state')).toBeNull();
    expect(host.querySelector('img[src="logo.svg"]')).toBeNull();
    expect(host.querySelector('button')).toBeNull();
  });

  it('renders each conversation as a native button with current and accessible state', async () => {
    const thread = {
      ...p2p(1, 11),
      unreadCount: 1000,
      muted: true,
      pinned: true,
      blocked: true,
      lastMessagePreview: { kind: 'text' as const, text: 'Latest message' },
      profile: {
        ...p2p(1, 11).profile,
        name: 'A very long conversation name',
      },
    };
    items.set([thread]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();

    const row = fixture.nativeElement.querySelector(
      '.thread-item',
    ) as HTMLButtonElement;
    const blockedLabel =
      TestBed.inject(TranslocoService).translate('threadList.blocked');
    expect(row.tagName).toBe('BUTTON');
    expect(row.type).toBe('button');
    expect(row.getAttribute('aria-label')).toContain(
      'A very long conversation name',
    );
    expect(row.getAttribute('aria-label')).toContain('remote.example');
    expect(row.getAttribute('aria-label')).toContain(blockedLabel);
    expect(row.getAttribute('aria-label')).toContain(
      TestBed.inject(TranslocoService).translate('threadList.unreadCount', {
        count: 1000,
      }),
    );
    expect(row.querySelector('.unread-badge')?.textContent?.trim()).toBe(
      '1000',
    );
    expect(row.querySelector('.thread-blocked')?.textContent?.trim()).toContain(
      blockedLabel,
    );
    expect(row.querySelector('.thread-msg')).toBeNull();
    const rows = row.querySelectorAll('.thread-row');
    expect(rows[0].querySelectorAll('.thread-status-icon')).toHaveLength(0);
    expect(rows[1].querySelectorAll('.thread-status-icon')).toHaveLength(0);
    expect(row.querySelector('.pin-corner-badge')).not.toBeNull();
    expect(row.getAttribute('aria-label')).not.toContain(
      TestBed.inject(TranslocoService).translate('threadList.muted'),
    );
  });

  it('native row activation emits the selected conversation', async () => {
    const thread = p2p(1, 11);
    items.set([thread]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    const selected: ConversationItem[] = [];
    comp.onSelect.subscribe((item) => selected.push(item));

    (
      fixture.nativeElement.querySelector('.thread-item') as HTMLButtonElement
    ).click();

    expect(selected).toEqual([thread]);
  });

  it('marks group avatars with a groups icon but leaves P2P avatars unbadged', async () => {
    items.set([
      createGroupConversation({
        threadId: 1,
        account: 'team',
        publisherNamespaceId: 0,
        profileRev: 0,
        profile: { name: 'Team', bio: '', avatarDigest: null },
      }),
      p2p(2, 12),
    ]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();

    const rows = fixture.nativeElement.querySelectorAll(
      '.thread-item',
    ) as NodeListOf<HTMLElement>;
    expect(rows[0].querySelector('.group-avatar-badge')).not.toBeNull();
    expect(rows[1].querySelector('.group-avatar-badge')).toBeNull();
  });

  it('shows outbox activity only for the sending thread regardless of selection', async () => {
    sendingId.set(1);
    items.set([p2p(1, 11), p2p(2, 12)]);
    status.set(ConversationLoadStatus.READY);
    activeThreadId.set(1);
    fixture.detectChanges();
    await settleViewport();
    const indicators = fixture.debugElement.queryAll(
      By.directive(OutboxIndicatorComponent),
    );
    const active = () => indicators.map(i => i.componentInstance.active());
    expect(active()).toEqual([true, false]);
    activeThreadId.set(2);
    fixture.detectChanges();
    expect(active()).toEqual([true, false]);
    sendingId.set(2);
    fixture.detectChanges();
    expect(active()).toEqual([false, true]);
  });

  it('renders muted icon in second row preview for unblocked muted conversation', async () => {
    items.set([
      {
        ...p2p(1, 11),
        muted: true,
        blocked: false,
        pinned: true,
        lastMessagePreview: { kind: 'text', text: 'Hello there' },
      },
    ]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();

    const row = fixture.nativeElement.querySelector(
      '.thread-item',
    ) as HTMLElement;
    const rows = row.querySelectorAll('.thread-row');
    expect(rows[0].querySelectorAll('.thread-status-icon')).toHaveLength(0);
    expect(row.querySelector('.pin-corner-badge')).not.toBeNull();
    expect(rows[1].querySelectorAll('.thread-status-icon--muted')).toHaveLength(
      1,
    );
    expect(
      row
        .querySelector('.thread-msg-text .text[aria-hidden="false"]')
        ?.textContent?.trim(),
    ).toBe('Hello there');
  });

  it('never shows unread mention attention', async () => {
    items.set([
      {
        ...p2p(1, 11),
        unreadCount: 2,
      },
    ]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();

    const row = fixture.nativeElement.querySelector(
      '.thread-item',
    ) as HTMLElement;
    expect(row.querySelector('.thread-status-icon--mention')).toBeNull();
    expect(row.querySelector('.unread-badge')?.textContent?.trim()).toBe('2');
    expect(row.getAttribute('aria-label')).not.toContain('Mentioned you');
  });

  it('fits requests and draft icons above a localized draft in a narrow row', async () => {
    TestBed.inject(LanguageService).setLang('zh-CN');
    const host: HTMLElement = fixture.nativeElement;
    host.style.width = '320px';
    const group = createGroupConversation({
      threadId: 1,
      account: 'team',
      publisherNamespaceId: 0,
      profileRev: 0,
      profile: {
        name: 'Design review team with a long title',
        bio: '',
        avatarDigest: null,
      },
    });
    items.set([
      {
        ...group,
        role: 'OWNER',
        joinRequestReadFeedId: 4,
        joinRequestEndFeedId: 5,
        unreadCount: 2,
        lastMessagePreview: { kind: 'text', text: 'Canonical message preview' },
        lastMessageAt: Date.now(),
      },
    ]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();
    await comp.composerDrafts.save({
      threadId: 1,
      text: 'Unfinished draft',
      updatedAt: Date.now(),
    });
    fixture.detectChanges();
    const row = host.querySelector<HTMLElement>('.thread-item')!;
    const icons = [
      ...row.querySelectorAll<HTMLElement>(
        '.thread-status-group .thread-status-icon',
      ),
    ];
    expect(icons).toHaveLength(2);
    await vi.waitFor(() =>
      expect(getComputedStyle(icons[1].parentElement!).opacity).toBe('1'),
    );
    const time = row.querySelector<HTMLElement>('.thread-time')!;
    const bounds = icons.map((icon) => icon.getBoundingClientRect());
    for (let i = 0; i < bounds.length - 1; i++)
      expect(bounds[i].right).toBeLessThanOrEqual(bounds[i + 1].left);
    expect(bounds[1].right).toBeLessThanOrEqual(
      time.getBoundingClientRect().left,
    );
    expect(time.getBoundingClientRect().right).toBeLessThanOrEqual(
      row.getBoundingClientRect().right,
    );
    expect(row.offsetHeight).toBe(72);
    expect(row.scrollWidth).toBe(row.clientWidth);
    expect(
      row.querySelector('.thread-msg-text .text[aria-hidden="false"]')
        ?.textContent,
    ).toBe('我：[草稿] Unfinished draft');
  });

  it('shows unread group join requests as a secondary member-add badge', async () => {
    const group = {
      ...createGroupConversation({
        threadId: 1,
        account: 'team',
        publisherNamespaceId: 0,
        profileRev: 0,
        profile: { name: 'Team', bio: '', avatarDigest: null },
      }),
      role: 'OWNER' as const,
    };
    items.set([
      {
        ...group,
        joinRequestReadFeedId: 4,
        joinRequestEndFeedId: 5,
        unreadCount: 2,
      },
    ]);
    status.set(ConversationLoadStatus.READY);
    fixture.detectChanges();
    await settleViewport();

    const badge = fixture.nativeElement.querySelector(
      '.thread-status-icon--warning',
    ) as HTMLElement;
    expect(badge).not.toBeNull();
    const icon = fixture.debugElement.query(
      By.css('.thread-status-icon--warning app-icon'),
    ).componentInstance as IconComponent;
    expect(icon.type()).toBe(AppIconType.GROUP_JOIN_REQUESTS);
    expect(badge.textContent?.trim()).toBe('');
    const statusGroup = badge.closest('.thread-status-group')!;
    expect(statusGroup).not.toBeNull();
    expect(statusGroup.getAttribute('aria-hidden')).toBe('true');
    expect(statusGroup.querySelectorAll('.thread-status-icon')).toHaveLength(1);
    expect(
      statusGroup.querySelector('.thread-status-icon--mention'),
    ).toBeNull();
    await comp.composerDrafts.save({
      threadId: 1,
      text: 'Draft text',
      updatedAt: Date.now(),
    });
    fixture.detectChanges();
    expect(
      [...statusGroup.querySelectorAll('[data-motion-key]')].map((element) =>
        element.getAttribute('data-motion-key'),
      ),
    ).toEqual(['requests', 'draft']);
    const pencil = fixture.debugElement.query(
      By.css('.thread-status-icon--draft app-icon'),
    ).componentInstance as IconComponent;
    expect(pencil.type()).toBe(AppIconType.PENCIL);
    const original = items()[0];
    items.set([{ ...original, joinRequestReadFeedId: 5 }]);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('.thread-status-icon--warning'),
    ).toBeNull();
    items.set([original]);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('.thread-status-icon--warning'),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('.thread-status-icon--warning'),
    ).not.toBe(badge);
  });
});
