import { ScrollerResource } from '../../lib/chat-box/scroller-resource';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  EnvironmentInjector,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { By } from '@angular/platform-browser';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { NEVER, Observable, of } from 'rxjs';
import { MessageThreadComponent } from './friend-message.component';
import { TailAuthorCache } from './tail-author-cache';
import {
  ChatBoxScroller,
  type CbElement,
  type CbItem,
} from '../../lib/chat-box/chat-box-scroller';
import type { ChatItemData } from '../message-cards/chat-item';
import { vi } from 'vitest';
import { ProfileNamespaceRepository } from '../../services/profile-namespace-store.service';
import { ProfileWatchService } from '../../services/profile-watch.service';
import { UserService } from '../../services/user.service';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { homeIdentity } from '../user-avatar/model';
import { TailActivityRowComponent } from './tail-activity-row.component';
import { SendingTaskPresentation } from '../../services/sending-task-presentation.service';
import { ThreadSendOutbox } from '../../services/thread-send-outbox.service';
import { ClientStorage } from '../../services/client-storage';
import {
  WebsocketService,
  ConnectionState,
} from '../../services/websocket.service';

describe('TailActivityRowComponent', () => {
  let fixture: ComponentFixture<TailActivityRowComponent>;
  const watchProfile = vi.fn();
  const connection = signal<ConnectionState>('open');

  beforeEach(async () => {
    connection.set('open');
    watchProfile.mockReset().mockReturnValue(of(null));
    await TestBed.configureTestingModule({
      imports: [
        TailActivityRowComponent,
        TranslocoTestingModule.forRoot({
          langs: { en: { transfer: { openDetails: 'Open details' } } },
          translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
        }),
      ],
      providers: [
        provideZonelessChangeDetection(),
        { provide: WebsocketService, useValue: { state: connection } },
        {
          provide: ClientStorage,
          useValue: {
            enqueuePendingSend: vi.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: ProfileWatchService,
          useValue: { watchProfile },
        },
        {
          provide: ProfileNamespaceRepository,
          useValue: {
            resolve: vi.fn(() =>
              of({
                publisherNamespaceId: 0,
                profileNamespaceId: 0,
                domain: null,
                status: 'ACTIVE',
              }),
            ),
          },
        },
        {
          provide: UserService,
          useValue: {
            sessionProfile: signal(undefined),
            selfAvatarProfile: signal(undefined),
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(TailActivityRowComponent);
  });

  it.each([
    {
      peer: true,
      self: false,
      peerContinuation: true,
      selfContinuation: false,
      height: 43,
    },
    {
      peer: false,
      self: true,
      peerContinuation: false,
      selfContinuation: true,
      height: 43,
    },
    {
      peer: true,
      self: true,
      peerContinuation: true,
      selfContinuation: false,
      height: 54,
    },
    {
      peer: true,
      self: true,
      peerContinuation: false,
      selfContinuation: true,
      height: 54,
    },
    {
      peer: true,
      self: false,
      peerContinuation: false,
      selfContinuation: false,
      height: 54,
    },
    {
      peer: false,
      self: true,
      peerContinuation: false,
      selfContinuation: false,
      height: 54,
    },
  ])('measures independent grouping gaps: %o', (state) => {
    const host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('hasPreviousMessage', true);
    fixture.componentRef.setInput('peerVisible', state.peer);
    fixture.componentRef.setInput('selfVisible', state.self);
    fixture.componentRef.setInput('peerContinuation', state.peerContinuation);
    fixture.componentRef.setInput('selfContinuation', state.selfContinuation);
    fixture.detectChanges();

    const row = host.querySelector<HTMLElement>('.tail-activity-row')!;
    expect(getComputedStyle(row).paddingTop).toBe('0px');
    expect(host.offsetHeight).toBe(state.height);
    for (const [side, visible, continuation] of [
      ['peer', state.peer, state.peerContinuation],
      ['self', state.self, state.selfContinuation],
    ] as const) {
      if (!visible) continue;
      const bubble = host.querySelector<HTMLElement>(
        `.tail-${side} .tail-bubble`,
      )!;
      expect(
        bubble.getBoundingClientRect().top - row.getBoundingClientRect().top,
      ).toBe(continuation ? 3 : 14);
    }
  });

  it('uses the ordinary item gap after a non-message boundary', () => {
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('selfVisible', true);
    fixture.componentRef.setInput('peerVisible', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.offsetHeight).toBe(46);
  });

  it('notifies the real kernel after bound peer exit, retargets bottom motion, and respects user interruption', async () => {
    // Exercise the production binding and native ResizeObserver, not a hook that
    // unconditionally marks the tail dirty on every measurement.
    const browserRaf = window.requestAnimationFrame.bind(window);
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    let now = performance.now();
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        frames.set(++nextFrame, callback);
        return nextFrame;
      });
    const cancel = vi
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation((id) => {
        frames.delete(id);
      });
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const viewport = document.createElement('div');
    viewport.style.cssText =
      'position:fixed;top:0;left:0;width:500px;height:600px;overflow:auto;overflow-anchor:none;scrollbar-width:none;--soms-content-bottom-reserve:0px';
    const content = document.createElement('div');
    content.style.cssText =
      'display:flex;flex-direction:column;justify-content:flex-end;min-height:100%';
    viewport.append(content);
    document.body.append(viewport);
    const cache = new TailAuthorCache(
      { account: 'self', namespaceId: 0 },
      true,
    );
    const thread = Object.create(MessageThreadComponent.prototype);
    Object.assign(thread, {
      envInjector: TestBed.inject(EnvironmentInjector),
      tailAuthorCache: cache,
      tailHasSelfTasks: true,
      tailSelfStatus: 'normal',
      tailCues: new Map(),
      tailCueVisible: signal(false),
      userMsgTrd: () => ({ type: 'GROUP', publisherNamespaceId: 0 }),
      convList: { items: () => [] },
      viewportRef: () => ({ nativeElement: viewport }),
    });
    const rows: CbItem<ChatItemData>[] = Array.from(
      { length: 12 },
      (_, id) => ({
        id,
        boundary: id === 0 ? 'oldest' : id === 11 ? 'newest' : undefined,
        data: {
          type: 'msg',
          msgId: id,
          creator: '[0,"self"]',
          isSelf: true,
          name: 'Self',
          text: 'Hello',
          time: '12:00',
          createdAtMs: 0,
          contentType: 'PURE_TEXT',
          images: null,
          file: null,
        },
      }),
    );
    const scroller = new ChatBoxScroller<ChatItemData>({ isActive: () => true,
      viewport,
      content,
      config: { thresholdFloor: 20000, initBatch: 12 },
      hooks: {
        createItem: (item) => {
          const el = document.createElement('div');
          el.style.flexShrink = '0';
          const body = document.createElement('div');
          body.style.height = '100px';
          el.append(body);
          const rendered: CbElement<ChatItemData> = {
            el,
            update: () => {},
            predestory: () => {},
            destroy: () => {},
          };
          if (item.id === 11) thread.bindTailCue(rendered, item);
          return rendered;
        },
        updateTailPresentation: (newest) => thread.syncTailCue(newest),
      },
    });
    thread.scrollerResource = new ScrollerResource<ChatItemData>();
    thread.scrollerResource.install(scroller, true);
    const notify = vi.spyOn(scroller, 'notifyTailHeightChange');
    const deliverLayout = async () => {
      TestBed.tick();
      await new Promise<void>((resolve) =>
        browserRaf(() => browserRaf(() => resolve())),
      );
    };
    const step = () => {
      now += 16;
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((callback) => callback(now));
      TestBed.tick();
    };
    const settle = async () => {
      // Angular rail occupancy, native resize delivery, and kernel motion may
      // each schedule the next stage after the previous stage's frames finish.
      for (let pass = 0; pass < 3; pass++) {
        TestBed.tick();
        for (let i = 0; i < 500 && frames.size; i++) step();
        await deliverLayout();
      }
      expect(frames.size).toBe(0);
    };
    const expectHeight = (height: number) => {
      const geometry = scroller.getMountedGeometry(11)!;
      expect(geometry.height).toBe(100 + height);
      expect(geometry.el.offsetHeight).toBe(100 + height);
    };
    try {
      scroller.bind({
        loadWindow: async () => rows,
        requestOlder: () => NEVER,
        requestNewer: () => NEVER,
        requestMessagesForEmptyWindow: () => NEVER,
        pushLive: () => {},
        destroy: () => {},
      });
      await scroller.openWindow({ kind: 'latest' });
      await settle();
      expectHeight(43);
      expect(viewport.scrollTop).toBe(643);

      cache.observe(12, { account: 'alice', namespaceId: 0 });
      scroller.refreshTailPresentation();
      expectHeight(54);
      expect(viewport.scrollTop).toBe(643);
      step();
      expect(viewport.scrollTop).toBeGreaterThan(643);
      await settle();
      expect(viewport.scrollTop).toBe(654);

      cache.consumeCoveredInterval(11, 12);
      scroller.refreshTailPresentation();
      expectHeight(54); // Peer is retained during the rail's fade.
      notify.mockClear();
      for (let i = 0; i < 20; i++) step();
      await deliverLayout();
      expect(notify).toHaveBeenCalled();
      expectHeight(43); // No explicit refresh after the fade completed.
      await settle();
      expect(viewport.scrollTop).toBe(643);
      expect(content.style.transform).toBe('');

      cache.observe(13, { account: 'bob', namespaceId: 0 });
      scroller.refreshTailPresentation();
      step();
      // Deliver the growth frame before starting a later exit; real RAF-driven
      // rail animation necessarily crosses a browser layout boundary here.
      await deliverLayout();
      const wheel = new WheelEvent('wheel', { deltaY: -100, cancelable: true });
      viewport.dispatchEvent(wheel);
      expect(wheel.defaultPrevented).toBe(false);
      viewport.scrollTop = 400;
      viewport.dispatchEvent(new Event('scroll'));
      cache.consumeCoveredInterval(12, 13);
      scroller.refreshTailPresentation();
      await settle();
      expectHeight(43);
      expect(viewport.scrollTop).toBe(400);
      expect(content.style.transform).toBe('');
    } finally {
      scroller.destroy();
      viewport.remove();
      raf.mockRestore();
      cancel.mockRestore();
      clock.mockRestore();
    }
  });

  it('uses normal message avatar geometry, timeline inset, and incoming bubble tokens', () => {
    const host = fixture.nativeElement as HTMLElement;
    host.style.setProperty('--chat-timeline-inset-inline', '16px');
    host.style.setProperty('--chat-bubble-incoming', 'rgb(220, 225, 230)');
    host.style.setProperty('--chat-text-incoming', 'rgb(30, 35, 40)');
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('peerVisible', true);
    fixture.detectChanges();

    const row = host.querySelector<HTMLElement>('.tail-activity-row')!;
    const avatar = host.querySelector<HTMLElement>('.tail-peer .msg-avatar')!;
    const bubble = host.querySelector<HTMLElement>('.tail-peer .tail-bubble')!;
    expect(avatar.offsetWidth).toBe(40);
    expect(avatar.offsetHeight).toBe(40);
    expect(getComputedStyle(avatar).alignSelf).toBe('flex-start');
    expect(getComputedStyle(row).paddingLeft).toBe('16px');
    expect(getComputedStyle(row).paddingRight).toBe('16px');
    expect(
      bubble.getBoundingClientRect().left - avatar.getBoundingClientRect().left,
    ).toBe(48);
    expect(getComputedStyle(bubble).backgroundColor).toBe('rgb(220, 225, 230)');
    expect(getComputedStyle(bubble).color).toBe('rgb(30, 35, 40)');

    const bubbleLeft = bubble.getBoundingClientRect().left;
    fixture.componentRef.setInput('peerContinuation', true);
    fixture.detectChanges();
    expect(bubble.getBoundingClientRect().left).toBe(bubbleLeft);
    expect(getComputedStyle(bubble).borderTopLeftRadius).toBe('6px');
    expect(host.offsetHeight).toBe(43);
  });

  it('reserves the self avatar column only when the normal message preference enables it', () => {
    const host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('selfVisible', true);
    fixture.detectChanges();

    const avatar = host.querySelector<HTMLElement>('.tail-self .msg-avatar')!;
    const bubble = host.querySelector<HTMLElement>('.tail-self .tail-bubble')!;
    const withoutAvatarRight = bubble.getBoundingClientRect().right;
    expect(avatar.offsetWidth).toBe(0);

    host.setAttribute('data-show-self-avatar', 'true');
    expect(avatar.offsetWidth).toBe(40);
    expect(withoutAvatarRight - bubble.getBoundingClientRect().right).toBe(48);
    fixture.componentRef.setInput('selfContinuation', true);
    fixture.detectChanges();
    expect(avatar.querySelector('app-demand-avatar')).toBeNull();
    expect(avatar.offsetWidth).toBe(40);
    expect(host.offsetHeight).toBe(43);

    host.setAttribute('data-show-self-avatar', 'false');
    expect(bubble.getBoundingClientRect().right).toBe(withoutAvatarRight);
  });

  it('renders only clickable self dots for owner-projected activity, never an extra status icon', () => {
    const host: HTMLElement = fixture.nativeElement;
    const open = vi.fn();
    fixture.componentInstance.openPanel.subscribe(open);
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('selfVisible', true);
    fixture.detectChanges();
    const dots = host.querySelector<HTMLButtonElement>('.tail-self .dots')!;
    expect(dots.querySelectorAll('i')).toHaveLength(3);
    expect(host.querySelectorAll('.tail-self button')).toHaveLength(1);
    expect(
      host.querySelector(
        'app-outbox-indicator, app-flip-count, .tail-self .tail-bubble svg, .cue-content',
      ),
    ).toBeNull();
    dots.click();
    expect(open).toHaveBeenCalledOnce();
    expect(host.offsetHeight).toBe(46);
    fixture.componentRef.setInput('selfVisible', false);
    fixture.detectChanges();
    expect(host.offsetHeight).toBe(0);
  });

  it.each(['multiple', 'failed', 'unavailable'] as const)(
    'keeps self dots and details without extra icons for %s owner tasks',
    async (phase) => {
      const outbox = TestBed.inject(ThreadSendOutbox);
      const presentation = TestBed.inject(SendingTaskPresentation);
      for (const clientMessageId of ['first', 'second']) {
        await outbox.enqueue({
          clientMessageId,
          threadId: 7,
          item: { type: 'PURE_TEXT', content: 'hello' },
        });
        if (phase === 'failed') outbox.setPhase(clientMessageId, 'failed');
      }
      if (phase === 'unavailable') connection.set('reconnecting');
      const summary = presentation.forThread(7);
      const open = vi.fn();
      fixture.componentInstance.openPanel.subscribe(open);
      fixture.componentRef.setInput('enabled', true);
      fixture.componentRef.setInput(
        'selfVisible',
        summary.messageCount > 0 ||
          summary.uploadCount > 0 ||
          summary.failedCount > 0,
      );
      fixture.detectChanges();
      const host: HTMLElement = fixture.nativeElement;
      expect(host.querySelectorAll('.tail-self .dots i')).toHaveLength(3);
      expect(
        host.querySelector(
          'app-outbox-indicator, app-flip-count, .tail-self .tail-bubble svg',
        ),
      ).toBeNull();
      host.querySelector<HTMLButtonElement>('.tail-self .dots')!.click();
      expect(open).toHaveBeenCalledOnce();
    },
  );

  it('colors only the existing self dots for normal, mixed and all-failed status', () => {
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('selfVisible', true);
    const host: HTMLElement = fixture.nativeElement;
    host.style.setProperty('--app-warning', 'rgb(200, 150, 0)');
    host.style.setProperty('--app-danger', 'rgb(200, 0, 0)');
    fixture.detectChanges();
    const dots = host.querySelector<HTMLElement>('.tail-self .dots')!;
    const normal = getComputedStyle(dots).color;
    fixture.componentRef.setInput('selfStatus', 'mixed');
    fixture.detectChanges();
    expect(getComputedStyle(dots).color).toBe('rgb(200, 150, 0)');
    fixture.componentRef.setInput('selfStatus', 'failed');
    fixture.detectChanges();
    expect(getComputedStyle(dots).color).toBe('rgb(200, 0, 0)');
    fixture.componentRef.setInput('selfStatus', 'normal');
    fixture.detectChanges();
    expect(getComputedStyle(dots).color).toBe(normal);
    expect(dots.querySelectorAll('i')).toHaveLength(3);
    expect(host.querySelector('app-icon, app-flip-count')).toBeNull();
  });

  it('retains peer avatar instances through exit and same-key revival including the wrapper', async () => {
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('peerVisible', true);
    fixture.componentRef.setInput('primaryPeerAccount', 'alice');
    const peers = [{ key: 'bob', account: 'bob', namespaceId: 0 }];
    fixture.componentRef.setInput('overlapPeers', peers);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const primary = host.querySelector('.tail-avatar-slot app-demand-avatar');
    const overlap = host.querySelector('.overlap-avatar app-demand-avatar');
    fixture.componentRef.setInput('overlapPeers', []);
    fixture.componentRef.setInput('peerVisible', false);
    fixture.detectChanges();
    expect(host.querySelector('.overlap-avatar app-demand-avatar')).toBe(
      overlap,
    );
    fixture.componentRef.setInput('overlapPeers', peers);
    fixture.componentRef.setInput('peerVisible', true);
    fixture.detectChanges();
    expect(host.querySelector('.overlap-avatar app-demand-avatar')).toBe(
      overlap,
    );
    expect(host.querySelector('.tail-avatar-slot app-demand-avatar')).toBe(
      primary,
    );
    fixture.componentRef.setInput('peerVisible', false);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        host.querySelectorAll('.tail-peer app-demand-avatar'),
      ).toHaveLength(0);
      expect(host.offsetHeight).toBe(0);
    });
  });

  it('releases disabled self demand immediately while retaining peer avatars until exit completes', async () => {
    const active = new Set<string>();
    const released: string[] = [];
    watchProfile.mockImplementation(
      ({ target }: { target: { account: string } }) =>
        new Observable((subscriber) => {
          active.add(target.account);
          subscriber.next(null);
          return () => {
            active.delete(target.account);
            released.push(target.account);
          };
        }),
    );
    TestBed.inject(UserService).sessionProfile.set({
      account: 'self',
      name: 'Self',
      profileRev: 1,
    } as NonNullable<ReturnType<UserService['sessionProfile']>>);
    const profile = (account: string) => ({
      account,
      publisherNamespaceId: 0,
      profileNamespaceId: 0,
      rev: 1,
      linked: true,
    });
    fixture.componentRef.setInput('selfVisible', true);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('.tail-self app-demand-avatar')).toBeNull();
    expect(active.size).toBe(0);
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('peerVisible', true);
    fixture.componentRef.setInput('primaryPeerAccount', 'alice');
    fixture.componentRef.setInput('primaryPeerProfile', profile('alice'));
    fixture.componentRef.setInput('overlapPeers', [
      {
        key: 'bob',
        account: 'bob',
        namespaceId: 0,
        profile: profile('bob'),
        identity: homeIdentity(0),
      },
    ]);
    fixture.detectChanges();
    expect(active).toEqual(new Set(['self', 'alice', 'bob']));
    const peers = [...host.querySelectorAll('.tail-peer app-demand-avatar')];
    fixture.componentRef.setInput('enabled', false);
    fixture.detectChanges();
    expect(host.querySelector('.tail-self app-demand-avatar')).toBeNull();
    expect(host.querySelector('.tail-self .dots')).toBeNull();
    expect(released).toEqual(['self']);
    expect(active).toEqual(new Set(['alice', 'bob']));
    expect([...host.querySelectorAll('.tail-peer app-demand-avatar')]).toEqual(
      peers,
    );
    expect(host.offsetHeight).toBe(0);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(host.querySelectorAll('app-demand-avatar')).toHaveLength(0);
      expect(active.size).toBe(0);
    });
    expect(released.sort()).toEqual(['alice', 'bob', 'self']);
  });

  it('renders up to 3 overlapping avatars and ellipsis overflow without +N', () => {
    const host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('peerVisible', true);
    fixture.componentRef.setInput('primaryPeerAccount', 'alice');
    fixture.componentRef.setInput('primaryPeerNamespaceId', 0);
    fixture.componentRef.setInput('overlapPeers', [
      { key: '0\0bob', account: 'bob', namespaceId: 0 },
      { key: '0\0carol', account: 'carol', namespaceId: 0 },
      { key: '0\0dave', account: 'dave', namespaceId: 0 },
    ]);
    fixture.componentRef.setInput('hasOverflow', true);
    fixture.detectChanges();

    expect(host.querySelectorAll('.overlap-avatar').length).toBe(3);
    expect(host.querySelector('.overlap-more')?.textContent?.trim()).toBe('…');
    expect(host.offsetHeight).toBe(46);
  });

  it('keeps group dots stable while trailing avatars animate and the next author is promoted', async () => {
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('groupConversation', true);
    fixture.componentRef.setInput('peerVisible', true);
    fixture.componentRef.setInput('primaryPeerAccount', 'alice');
    fixture.componentRef.setInput('primaryPeerNamespaceId', 0);
    fixture.componentRef.setInput('overlapPeers', [
      { key: '0\0bob', account: 'bob', namespaceId: 0 },
    ]);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const bubble = host.querySelector('.tail-peer .tail-bubble');
    const avatars = () =>
      fixture.debugElement.queryAll(By.directive(DemandAvatarComponent));
    const bob = avatars().find(
      (avatar) => avatar.componentInstance.account() === 'bob',
    )!.nativeElement;
    expect(
      host.querySelector('.tail-avatar-slot app-demand-avatar'),
    ).toBeNull();
    expect(host.querySelectorAll('.overlap-avatar')).toHaveLength(2);

    fixture.componentRef.setInput('peerContinuation', true);
    fixture.componentRef.setInput('primaryPeerAccount', 'bob');
    fixture.componentRef.setInput('overlapPeers', []);
    fixture.detectChanges();
    expect(host.querySelector('.tail-peer .tail-bubble')).toBe(bubble);
    expect(
      host.querySelector('.tail-avatar-slot app-demand-avatar'),
    ).toBeNull();
    // The outgoing avatar survives until its fade finishes; Bob retains its view.
    expect(host.querySelectorAll('.overlap-avatar')).toHaveLength(2);
    expect(
      avatars().find((avatar) => avatar.componentInstance.account() === 'bob')!
        .nativeElement,
    ).toBe(bob);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(host.querySelectorAll('.overlap-avatar')).toHaveLength(1);
    });
    expect(host.querySelector('.overlap-avatar app-demand-avatar')).toBe(bob);
    expect(host.querySelector('.tail-peer .tail-bubble')).toBe(bubble);
  });

  it('counts the primary group author toward the trailing avatar limit', () => {
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('groupConversation', true);
    fixture.componentRef.setInput('peerVisible', true);
    fixture.componentRef.setInput('primaryPeerAccount', 'alice');
    fixture.componentRef.setInput('primaryPeerNamespaceId', 0);
    fixture.componentRef.setInput('overlapPeers', [
      { key: '0\0bob', account: 'bob', namespaceId: 0 },
      { key: '0\0carol', account: 'carol', namespaceId: 0 },
      { key: '0\0dave', account: 'dave', namespaceId: 0 },
    ]);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelectorAll('.overlap-avatar')).toHaveLength(3);
    expect(host.querySelector('.overlap-more')?.textContent?.trim()).toBe('…');
    expect(
      host.querySelector('.tail-avatar-slot app-demand-avatar'),
    ).toBeNull();
  });

  it('hides grouped avatars independently per side when continuation is true', () => {
    const host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('peerVisible', true);
    fixture.componentRef.setInput('selfVisible', true);
    fixture.componentRef.setInput('peerContinuation', true);
    fixture.componentRef.setInput('selfContinuation', false);
    fixture.detectChanges();

    expect(
      host.querySelector('.tail-peer .tail-avatar-slot app-demand-avatar'),
    ).toBeNull();
    expect(
      host.querySelector('.tail-self .tail-avatar-slot app-demand-avatar'),
    ).not.toBeNull();
  });

  it('routes peer avatars through profile demand and distinguishes same account across namespaces', () => {
    fixture.componentRef.setInput('enabled', true);
    fixture.componentRef.setInput('peerVisible', true);
    fixture.componentRef.setInput('primaryPeerAccount', 'alice');
    fixture.componentRef.setInput('primaryPeerNamespaceId', 1);
    fixture.componentRef.setInput('primaryPeerProfile', {
      account: 'alice',
      publisherNamespaceId: 1,
      profileNamespaceId: 0,
      rev: 2,
      linked: true,
    });
    fixture.componentRef.setInput('overlapPeers', [
      { key: '2\0alice', account: 'alice', namespaceId: 2 },
    ]);
    fixture.detectChanges();

    expect(watchProfile).toHaveBeenCalledWith({
      publisherNamespaceId: 1,
      lookup: 'ACCOUNT_PROFILE',
      target: { profileNamespaceId: 0, account: 'alice', rev: 2 },
    });

    const avatars = fixture.debugElement
      .queryAll(By.directive(DemandAvatarComponent))
      .map((de) => de.componentInstance as DemandAvatarComponent);
    expect(avatars.length).toBe(2);
    expect(avatars[0].view().name).toBe('alice');
    expect(avatars[1].view().name).toBe('alice');
    expect(avatars[0].view().colorKey).not.toBe(avatars[1].view().colorKey);
  });
});
