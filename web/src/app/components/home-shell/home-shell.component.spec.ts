import {
  Component,
  computed,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { HomeShellComponent } from './home-shell.component';
import { LayoutService, type LayoutMode } from '../../services/layout.service';
import { ConversationService } from '../../services/conversation.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import { PreferenceStore } from '../../services/preference-store.service';
import { ToastService } from '../../services/toast.service';

@Component({ selector: 'app-chatbox-wrapper', template: '' })
class TestWrapper {}

describe('HomeShell presentation lifecycle', () => {
  afterEach(() => vi.restoreAllMocks());
  it('selects the thread without moving the list or the chat placeholder', async () => {
    const mode = signal<LayoutMode>('compact');
    const workspacePage = signal<import('../../services/workspace-page').WorkspacePage | undefined>(undefined);
    const chatThreadId = computed(() => {
      const page = workspacePage();
      return page?.kind === 'chat' ? page.threadId : undefined;
    });
    TestBed.configureTestingModule({
      imports: [HomeShellComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: LayoutService,
          useValue: {
            mode,
            freezeReflow: () => {},
            thawReflow: () => {},
          },
        },
        {
          provide: ConversationService,
          useValue: {
            navigationReady: () => false,
          },
        },
        {
          provide: NavStateMachineService,
          useValue: {
            chatThreadId,
            workspacePage,
            resetAdaptiveTopSection: vi.fn(),
          },
        },
        { provide: PreferenceStore, useValue: { get: async () => undefined } },
        { provide: ToastService, useValue: { warn: vi.fn() } },
        {
          provide: TranslocoService,
          useValue: { translate: (key: string) => key },
        },
      ],
    });
    TestBed.overrideComponent(HomeShellComponent, {
      set: {
        imports: [TestWrapper],
        template: `<div class="drawer" #drawerBody></div><div class="chat"><app-chatbox-wrapper /></div><div #asideSlot></div>`,
      },
    });
    const fixture = TestBed.createComponent(HomeShellComponent);
    await fixture.whenStable();
    const chat = (fixture.nativeElement as HTMLElement)
      .children[1] as HTMLElement;
    const drawer = (fixture.nativeElement as HTMLElement)
      .children[0] as HTMLElement;
    workspacePage.set({ kind: 'chat', threadId: 42 });
    await fixture.whenStable();
    expect(fixture.componentInstance.chatActive()).toBe(true);
    expect(fixture.nativeElement.children[0]).toBe(drawer);
    expect(chat.style.transform).toBe('');
    expect(drawer.style.transform).toBe('');
    workspacePage.set({ kind: 'forward', bundleId: 'nested', rootBundleId: 'root',
      accessContext: { threadId: 42, seq: 7 } });
    await fixture.whenStable();
    expect(chatThreadId()).toBeUndefined();
    expect(fixture.componentInstance.chatActive()).toBe(true);
    workspacePage.set(undefined);
    await fixture.whenStable();
    expect(fixture.componentInstance.chatActive()).toBe(false);
    expect(fixture.nativeElement.children[0]).toBe(drawer);
    expect(drawer.style.opacity).toBe('');
    fixture.destroy();
  });
});
