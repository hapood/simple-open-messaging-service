import { signal } from '@angular/core';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { TestBed } from '@angular/core/testing';
import type { ScrollerApi } from '../../../lib/chat-box/chat-box-scroller';
import { writeStickyAvatarIdentity } from '../../../lib/sticky-avatar';
import type { AvatarView } from '../../user-avatar/avatar-view';
import { UserAvatarType } from '../../user-avatar/model';
import { ChatSurfacePresentation } from '../../message-thread/chat-surface-presentation.service';
import type { ChatItemData } from '../chat-item';
import {
  ChatboxStickyOverlaysComponent,
  type ChatboxStickyOverlayElements,
} from './chatbox-sticky-overlays.component';

describe('ChatboxStickyOverlaysComponent retained presentation', () => {
  const observe = vi.fn();
  const disconnect = vi.fn();
  let resize: () => void;

  beforeEach(() => {
    observe.mockClear();
    disconnect.mockClear();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe = observe;
        disconnect = disconnect;
      },
    );
    TestBed.configureTestingModule({
      imports: [ChatboxStickyOverlaysComponent, TranslocoTestingModule.forRoot({ langs: { en: {} }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    }).overrideComponent(ChatboxStickyOverlaysComponent, {
      add: { providers: [ChatSurfacePresentation] },
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function mount(bottom = 200) {
    const fixture = TestBed.createComponent(ChatboxStickyOverlaysComponent);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    const surface = fixture.debugElement.injector.get(ChatSurfacePresentation);
    const viewport = document.createElement('div');
    const content = document.createElement('div');
    const header = document.createElement('div');
    const container = document.createElement('div');
    const viewportRect = vi
      .spyOn(viewport, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 300, 400));
    const headerRect = vi
      .spyOn(header, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 300, 0));
    const containerRect = vi
      .spyOn(container, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 300, 400));
    const host = document.createElement('div');
    host.dataset['messageCreator'] = 'alice';
    host.dataset['messageSide'] = 'other';
    host.innerHTML = `
      <div class="msg-date">Today</div>
      <div class="msg-has-avatar"><div class="msg-avatar"></div></div>
      <div class="msg-avatar msg-avatar-tail"></div>
    `;
    content.append(host);
    const date = host.querySelector<HTMLElement>('.msg-date')!;
    const head = host.querySelector<HTMLElement>(
      '.msg-has-avatar > .msg-avatar',
    )!;
    const tail = host.querySelector<HTMLElement>('.msg-avatar-tail')!;
    const presentation = signal<AvatarView>({
      name: 'Alice',
      imageUrl: null,
      type: UserAvatarType.OTHER,
    });
    writeStickyAvatarIdentity(host, { presentation, identityId: 'alice' });
    const geometry = { index: 0, item: { id: 1, data: { createdAtMs: new Date(2020, 0, 1, 12).getTime() } }, el: host, top: -20, bottom };
    const visitMountedGeometry = vi.fn((visit) => visit(geometry));
    const elements: ChatboxStickyOverlayElements = {
      viewport,
      content,
      header,
      container,
      scroller: {
        visitMountedGeometry,
      } as unknown as ScrollerApi<ChatItemData>,
    };
    component.refresh(elements, false);
    fixture.detectChanges();
    return {
      fixture,
      component,
      surface,
      elements,
      geometry,
      date,
      head,
      tail,
      presentation,
      visitMountedGeometry,
      viewportRect,
      headerRect,
      containerRect,
    };
  }

  it('derives the leading day from kernel data when its separator was trimmed', () => {
    const state = mount();
    state.date.remove();
    state.component.refresh(state.elements, false);
    expect(state.surface.date()).toContain('2020');
    state.geometry.top = 100;
    state.component.refresh(state.elements, false);
    expect(state.surface.date()).toBeNull();
    state.fixture.destroy();
  });

  it('lets a real next-day separator override trimmed context only after crossing the top', () => {
    const state = mount();
    state.date.remove();
    const nextHost = document.createElement('div');
    nextHost.innerHTML = '<div class="msg-date">Next day</div>';
    const next = { ...state.geometry, index: 1, el: nextHost, top: 100, bottom: 200 };
    state.visitMountedGeometry.mockImplementation(visit => {
      visit(state.geometry);
      visit(next);
    });
    state.component.refresh(state.elements, false);
    expect(state.surface.date()).toContain('2020');
    next.top = -20;
    state.component.refresh(state.elements, false);
    expect(state.surface.date()).toBe('Next day');
    next.top = 100;
    state.component.refresh(state.elements, false);
    expect(state.surface.date()).toContain('2020');
    // Prepending the real separator restores its authoritative display label.
    state.geometry.el.prepend(state.date);
    state.component.refresh(state.elements, false);
    expect(state.surface.date()).toBe('Today');
    state.fixture.destroy();
  });

  it('restores trimmed context after unread obstruction and clears it for an empty window', () => {
    const state = mount();
    state.date.remove();
    const divider = document.createElement('div');
    divider.className = 'cb-unread-entry';
    const unread = { ...state.geometry, index: 1, el: divider, top: 0, bottom: 40 };
    state.visitMountedGeometry.mockImplementation(visit => {
      visit(state.geometry);
      visit(unread);
    });
    state.component.refresh(state.elements, false);
    expect(state.surface.date()).toBeNull();
    unread.top = 200;
    state.component.refresh(state.elements, false);
    expect(state.surface.date()).toContain('2020');
    state.visitMountedGeometry.mockImplementation(() => undefined);
    state.component.refresh(state.elements, false);
    expect(state.surface.date()).toBeNull();
    state.fixture.destroy();
  });

  it('does not carry a previous window date into a leading gap', () => {
    const state = mount();
    state.date.remove();
    state.component.refresh(state.elements, false);
    expect(state.surface.date()).toContain('2020');
    const gap = { ...state.geometry, item: { id: 2, data: { type: 'serverGap', msgId: 2, left: 1, right: 3, state: 'SERVER_PENDING' } } };
    state.visitMountedGeometry.mockImplementation(visit => visit(gap));
    state.component.refresh(state.elements, false);
    expect(state.surface.date()).toBeNull();
    state.fixture.destroy();
  });

  it.each(['fixed', 'tail'] as const)(
    'disconnects observation and freezes the %s handoff until the surface releases it',
    (phase) => {
      const state = mount(phase === 'fixed' ? 200 : 40);
      const { component, surface, fixture, elements, date, head, tail } = state;
      expect(surface.date()).toBe('Today');
      expect(surface.avatar() !== null).toBe(phase === 'fixed');
      expect(date.style.opacity).toBe('0');
      expect(head.classList.contains('cb-sticky-avatar-source')).toBe(true);
      expect(tail.classList.contains('cb-sticky-avatar-tail-visible')).toBe(
        phase === 'tail',
      );
      expect(observe.mock.calls.map(([element]) => element)).toEqual([
        elements.viewport,
        elements.container,
        elements.header,
      ]);
      disconnect.mockClear();
      observe.mockClear();

      surface.beginExit();
      expect(disconnect).toHaveBeenCalledOnce();
      const avatar = surface.avatar();
      const painted = fixture.nativeElement.innerHTML;
      const source = elements.content.innerHTML;
      state.geometry.top = 100;
      state.geometry.bottom = 300;
      state.visitMountedGeometry.mockClear();
      state.viewportRect.mockClear();
      state.headerRect.mockClear();
      state.containerRect.mockClear();
      resize();
      component.invalidateLayout();
      component.refresh(elements, true);
      // A new binding must not steal the retained source references either.
      component.refresh(
        { ...elements, content: document.createElement('div') },
        false,
      );
      surface.beginExit();
      surface.clearSticky();
      fixture.detectChanges();

      expect(surface.date()).toBe('Today');
      expect(surface.avatar()).toBe(avatar);
      expect(fixture.nativeElement.innerHTML).toBe(painted);
      expect(elements.content.innerHTML).toBe(source);
      expect(state.visitMountedGeometry).not.toHaveBeenCalled();
      expect(state.viewportRect).not.toHaveBeenCalled();
      expect(state.headerRect).not.toHaveBeenCalled();
      expect(state.containerRect).not.toHaveBeenCalled();
      expect(observe).not.toHaveBeenCalled();
      expect(disconnect).toHaveBeenCalledOnce();

      surface.release();
      fixture.detectChanges();
      expect(surface.date()).toBeNull();
      expect(surface.avatar()).toBeNull();
      expect(date.style.opacity).toBe('1');
      expect(head.classList.contains('cb-sticky-avatar-source')).toBe(false);
      expect(tail.classList.contains('cb-sticky-avatar-tail-visible')).toBe(
        false,
      );
      expect(
        fixture.nativeElement.querySelector('.sa-avatar--visible'),
      ).toBeNull();
      expect(disconnect).toHaveBeenCalledTimes(2);

      state.geometry.top = -20;
      state.geometry.bottom = 200;
      date.textContent = 'Yesterday';
      component.refresh(elements, false);
      fixture.detectChanges();
      expect(surface.date()).toBe('Yesterday');
      expect(surface.avatar()?.presentation).toBe(state.presentation);
      expect(date.style.opacity).toBe('0');
      expect(head.classList.contains('cb-sticky-avatar-source')).toBe(true);
      expect(observe).toHaveBeenCalledTimes(3);
      expect(state.viewportRect).toHaveBeenCalledOnce();
      expect(state.headerRect).toHaveBeenCalledOnce();
      expect(state.containerRect).toHaveBeenCalledOnce();
      expect(state.visitMountedGeometry).toHaveBeenCalledOnce();
    },
  );

  it('clears live sticky paint and source handoff through the surface', () => {
    const { component, surface, fixture, elements, date, head } = mount();
    surface.clearSticky();
    fixture.detectChanges();
    expect(surface.date()).toBeNull();
    expect(surface.avatar()).toBeNull();
    expect(date.style.opacity).toBe('1');
    expect(head.classList.contains('cb-sticky-avatar-source')).toBe(false);
    expect(
      fixture.nativeElement.querySelector('.sa-avatar--visible'),
    ).toBeNull();

    observe.mockClear();
    component.refresh(elements, false);
    expect(observe).toHaveBeenCalledTimes(3);
    expect(surface.date()).toBe('Today');
    expect(surface.avatar()).not.toBeNull();
    // A late release must not erase a resumed live presentation.
    surface.release();
    expect(surface.date()).toBe('Today');
    expect(head.classList.contains('cb-sticky-avatar-source')).toBe(true);
  });

  it('commits the fixed avatar before hiding its natural source', () => {
    const { component, fixture, elements, head, geometry } = mount();
    geometry.top = 100;
    component.refresh(elements, false);
    expect(head.classList.contains('cb-sticky-avatar-source')).toBe(false);
    expect(
      fixture.nativeElement.querySelector('.sa-avatar--visible'),
    ).toBeNull();

    const preparedNode = fixture.nativeElement.querySelector('.sa-avatar--other app-avatar');
    expect(preparedNode).not.toBeNull();

    const add = head.classList.add.bind(head.classList);
    vi.spyOn(head.classList, 'add').mockImplementation((...tokens) => {
      if (tokens.includes('cb-sticky-avatar-source')) {
        expect(
          fixture.nativeElement.querySelector('.sa-avatar--visible'),
        ).not.toBeNull();
      }
      add(...tokens);
    });
    geometry.top = -20;
    component.refresh(elements, false);
    expect(head.classList.add).toHaveBeenCalledWith('cb-sticky-avatar-source');
    expect(fixture.nativeElement.querySelector('.sa-avatar--other app-avatar')).toBe(preparedNode);
    geometry.top = 100;
    component.refresh(elements, false);
    expect(fixture.nativeElement.querySelector('.sa-avatar--visible')).toBeNull();
    expect(fixture.nativeElement.querySelector('.sa-avatar--other app-avatar')).toBe(preparedNode);
  });

  it('updates delayed avatar data on the prepared node without recreating it at handoff', () => {
    const { component, fixture, elements, geometry, presentation } = mount();
    geometry.top = 100;
    component.refresh(elements, false);
    const node = fixture.nativeElement.querySelector('.sa-avatar--other app-avatar');
    expect(node.querySelector('svg')).not.toBeNull();
    geometry.top = -20;
    component.refresh(elements, false);
    presentation.set({ name: 'Alice', imageUrl: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/%3E', type: UserAvatarType.OTHER });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.sa-avatar--visible app-avatar')).toBe(node);
    expect(node.querySelector('img')?.getAttribute('aria-label')).toBe('Alice avatar');
    node.querySelector('img').dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(node.querySelector('svg')).not.toBeNull();
    expect(node.querySelector('img')).toBeNull();
  });

  it('ignores late previous-author data after the floating identity switches', () => {
    const { component, fixture, elements, geometry, presentation } = mount();
    const next = signal<AvatarView>({ name: 'Bob', imageUrl: null, type: UserAvatarType.OTHER });
    geometry.el.dataset['messageCreator'] = 'bob';
    writeStickyAvatarIdentity(geometry.el, { presentation: next, identityId: 'bob' });
    component.refresh(elements, false);
    presentation.set({ name: 'Stale Alice', imageUrl: 'old-image', type: UserAvatarType.OTHER });
    fixture.detectChanges();
    const node = fixture.nativeElement.querySelector('.sa-avatar--visible app-avatar');
    expect(node.querySelector('[aria-label]')?.getAttribute('aria-label')).toBe('Bob avatar');
    expect(node.querySelector('img')).toBeNull();
  });

  it('drops prepared row references when the mounted window becomes empty', () => {
    const { component, fixture, elements, geometry, visitMountedGeometry } = mount();
    geometry.top = 100;
    component.refresh(elements, false);
    expect(component.preparedAvatar()).not.toBeNull();
    visitMountedGeometry.mockImplementation(() => {});
    component.refresh(elements, false);
    expect(component.preparedAvatar()).toBeNull();
    expect(fixture.nativeElement.querySelector('.sa-avatar app-avatar')).toBeNull();
  });

  it('freezes hidden preparation when the pane exits and releases it with the surface', () => {
    const { component, surface, elements, geometry } = mount();
    geometry.top = 100;
    component.refresh(elements, false);
    const prepared = component.preparedAvatar()!;
    expect(prepared).not.toBeNull();
    surface.beginExit();
    expect(component.preparedAvatar()?.presentation).not.toBe(prepared.presentation);
    expect(component.preparedAvatar()?.presentation()).toEqual(prepared.presentation());
    surface.release();
    expect(component.preparedAvatar()).toBeNull();
  });

  it('unregisters the owner and clears source handoff on destroy', () => {
    const { surface, fixture, date, head, tail } = mount(40);
    fixture.destroy();
    expect(date.style.opacity).toBe('1');
    expect(head.classList.contains('cb-sticky-avatar-source')).toBe(false);
    expect(tail.classList.contains('cb-sticky-avatar-tail-visible')).toBe(
      false,
    );
    disconnect.mockClear();

    surface.beginExit();
    surface.release();
    surface.clearSticky();
    expect(disconnect).not.toHaveBeenCalled();
  });

  it('scopes presentation to each fixture', () => {
    const first = mount();
    const second = mount();
    expect(first.surface).not.toBe(second.surface);
    first.surface.beginExit();
    second.surface.clearSticky();
    expect(first.surface.date()).toBe('Today');
    expect(second.surface.date()).toBeNull();
  });

  it('stops following the live avatar presentation while retained', () => {
    const { component, surface, fixture, presentation, elements } = mount();
    surface.beginExit();
    const painted = fixture.nativeElement.innerHTML;
    presentation.set({ ...presentation(), name: 'Bob' });
    fixture.detectChanges();
    expect(surface.avatar()?.presentation().name).toBe('Alice');
    expect(fixture.nativeElement.innerHTML).toBe(painted);

    surface.release();
    component.refresh(elements, false);
    fixture.detectChanges();
    expect(surface.avatar()?.presentation().name).toBe('Bob');
    expect(fixture.nativeElement.innerHTML).not.toBe(painted);
  });
});
