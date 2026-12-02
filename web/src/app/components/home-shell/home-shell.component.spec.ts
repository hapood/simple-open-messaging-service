import {
  Component,
  input,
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

@Component({ selector: 'app-motion-test-pane', template: '' })
class TestPane {
  readonly retainOnClose = input(false);
}

describe('HomeShell presentation lifecycle', () => {
  afterEach(() => vi.restoreAllMocks());
  it('opens business selection before arrival, closes before departure, and snaps on resize', async () => {
    const mode = signal<LayoutMode>('compact');
    const chatThreadId = signal<number | undefined>(undefined);
    const activeThreadId = signal<number | undefined>(undefined);
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    let freezes = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.set(++id, callback);
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((handle) => {
      frames.delete(handle);
    });
    const aside = signal([]);
    TestBed.configureTestingModule({
      imports: [HomeShellComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: LayoutService,
          useValue: {
            mode,
            freezeReflow: () => {
              freezes++;
            },
            thawReflow: () => {
              freezes--;
            },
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
        imports: [TestPane],
        template: `<div class="drawer" #drawerBody></div><div class="chat" #chatSlot><app-motion-test-pane [retainOnClose]="retainChatPresentation()" /></div><div #asideSlot></div>`,
      },
    });
    const fixture = TestBed.createComponent(HomeShellComponent);
    await fixture.whenStable();
    const chat = (fixture.nativeElement as HTMLElement)
      .children[1] as HTMLElement;
    expect(chat.style.visibility).toBe('hidden');
    chatThreadId.set(42);
    await fixture.whenStable();
    expect(activeThreadId()).toBe(42);
    expect(fixture.componentInstance.retainChatPresentation()).toBe(true);
    expect(freezes).toBe(1);
    const tick = [...frames.values()][0];
    frames.clear();
    tick(performance.now() + 80);
    expect(chat.style.transform).not.toBe('translate3d(0%, 0, 0)');
    chatThreadId.set(undefined);
    await fixture.whenStable();
    expect(activeThreadId()).toBeUndefined();
    expect(fixture.componentInstance.retainChatPresentation()).toBe(true);
    expect(freezes).toBe(1);
    mode.set('medium');
    await fixture.whenStable();
    expect(chat.style.transform).toBe('none');
    expect(chat.style.visibility).toBe('visible');
    expect(fixture.componentInstance.retainChatPresentation()).toBe(false);
    expect(frames.size).toBe(0);
    expect(freezes).toBe(0);
    mode.set('compact');
    await fixture.whenStable();
    expect(chat.style.visibility).toBe('hidden');
    expect(frames.size).toBe(0);
    mode.set('expanded');
    chatThreadId.set(42);
    await fixture.whenStable();
    mode.set('compact');
    await fixture.whenStable();
    const drawer = (fixture.nativeElement as HTMLElement).querySelector(
      '.drawer',
    ) as HTMLElement;
    expect(drawer.style.transform).toBe('translate3d(-12%, 0px, 0px)');
    expect(drawer.style.opacity).toBe('0.96');
    expect(frames.size).toBe(0);
    fixture.destroy();
  });
});
