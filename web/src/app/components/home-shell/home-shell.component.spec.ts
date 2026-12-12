import {
  Component,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { HomeShellComponent } from './home-shell.component';
import { LayoutService, type LayoutMode } from '../../services/layout.service';
import { ConversationListService } from '../../services/conversation-list.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import { PreferenceStore } from '../../services/preference-store.service';
import { ToastService } from '../../services/toast.service';

@Component({ selector: 'app-chatbox-wrapper', template: '' })
class TestWrapper {}

describe('HomeShell presentation lifecycle', () => {
  afterEach(() => vi.restoreAllMocks());
  it('selects the thread without moving the list or the chat placeholder', async () => {
    const mode = signal<LayoutMode>('compact');
    const chatThreadId = signal<number | undefined>(undefined);
    const activeThreadId = signal<number | undefined>(undefined);
    const aside = signal([]);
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
          provide: ConversationListService,
          useValue: {
            activeThreadId,
            navigationReady: () => false,
            open: (tid: number) => activeThreadId.set(tid),
            close: () => activeThreadId.set(undefined),
          },
        },
        {
          provide: NavStateMachineService,
          useValue: {
            chatThreadId,
            aside,
            asideTop: () => undefined,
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
    chatThreadId.set(42);
    await fixture.whenStable();
    expect(activeThreadId()).toBe(42);
    expect(chat.style.transform).toBe('');
    expect(drawer.style.transform).toBe('');
    chatThreadId.set(undefined);
    await fixture.whenStable();
    expect(activeThreadId()).toBeUndefined();
    expect(drawer.style.opacity).toBe('');
    fixture.destroy();
  });
});
