import {
  Component,
  input,
  output,
  signal,
  type WritableSignal,
  ChangeDetectionStrategy,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import {
  provideTransloco,
  provideTranslocoTranspiler,
} from '@jsverse/transloco';
import { WorkspaceBackScope } from '../../../services/workspace-back';
import type { TabId } from '../../../services/workspace-pool';
import { By } from '@angular/platform-browser';
import {
  ChatPaneComponent,
  type ChatPaneSlot,
} from './chat-pane.component';
import { MessageThreadComponent } from '../../message-thread/friend-message.component';
import { ChatEmptyComponent } from '../../chat-empty/chat-empty.component';
import { ConversationListService } from '../../../services/conversation-list.service';
import { NavStateMachineService } from '../../../services/nav-state.service';
import { LayoutService } from '../../../services/layout.service';
import { ComposerDraftService } from '../../../services/composer-draft.service';
import { InlineTranslocoLoader } from '../../../i18n/transloco.loader';
import { CspSafeIcuTranspiler } from '../../../i18n/csp-safe-icu.transpiler';
import {
  createP2PConversation,
  type ConversationItem,
} from '../../../services/model';

@Component({
  selector: 'app-message-thread',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
class StubThreadComponent {
  readonly threadId = input<number>();
  readonly userMsgTrd = input<ConversationItem>();
  readonly nativeComposerActive = input(false);
  readonly workspaceActive = input(true);
  readonly composerMounted = input(true);
  readonly draftSource = input<'internal' | 'host'>('internal');
  readonly seedDraft = input<unknown>(null);
  readonly draftChange = output<unknown>();
  readonly ready = output<number>();
  readonly handleBack = vi.fn(() => false);
  readonly bind = vi.fn().mockName('bind');
  readonly unbind = vi.fn().mockName('unbind');
  readonly releasePresentation = vi.fn().mockName('releasePresentation');
  readonly isWarm = vi.fn().mockName('isWarm').mockReturnValue(true);
  readonly viewportChanged = vi.fn().mockName('viewportChanged');
}

@Component({
  selector: 'app-chat-empty',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
class StubEmptyComponent {}

const item = (threadId: number, name: string) =>
  createP2PConversation({
    threadId,
    account: name,
    publisherNamespaceId: 0,
    profileRev: 1,
  });

describe('ChatPaneComponent pool host', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<ChatPaneComponent>>;
  let activeThreadId: WritableSignal<number | undefined>;
  let items: WritableSignal<ConversationItem[]>;
  let mode: WritableSignal<'compact' | 'medium' | 'expanded'>;
  let slots: ChatPaneSlot[];
  let frontSlotId: number | undefined;
  let suspended = false;
  let retainOnClose = false;

  beforeEach(() => {
    activeThreadId = signal<number | undefined>(undefined);
    items = signal<ConversationItem[]>([
      item(1, 'alice'),
      item(2, 'bob'),
    ]);
    mode = signal<'compact' | 'medium' | 'expanded'>('expanded');
    slots = [];
    frontSlotId = undefined;
    suspended = false;
    retainOnClose = false;
    TestBed.configureTestingModule({
      imports: [ChatPaneComponent],
      providers: [
        provideZonelessChangeDetection(),
        WorkspaceBackScope,
        provideTransloco({
          config: {
            availableLangs: ['en'],
            defaultLang: 'en',
            reRenderOnLangChange: true,
          },
          loader: InlineTranslocoLoader,
        }),
        provideTranslocoTranspiler(CspSafeIcuTranspiler),
        {
          provide: ConversationListService,
          useValue: { activeThreadId, items, status: signal('READY'), load: vi.fn() },
        },
        {
          provide: NavStateMachineService,
          useValue: { consumeChatTransition: vi.fn().mockReturnValue('standard') },
        },
        { provide: LayoutService, useValue: { mode } },
        {
          provide: ComposerDraftService,
          useValue: { get: () => undefined, save: vi.fn(), clear: vi.fn() },
        },
      ],
    });
    TestBed.overrideComponent(ChatPaneComponent, {
      remove: { imports: [MessageThreadComponent, ChatEmptyComponent] },
      add: { imports: [StubThreadComponent, StubEmptyComponent] },
    });
    fixture = TestBed.createComponent(ChatPaneComponent);
  });

  afterEach(() => fixture.destroy());

  async function show(): Promise<void> {
    fixture.componentRef.setInput('slots', slots);
    fixture.componentRef.setInput('frontSlotId', frontSlotId);
    fixture.componentRef.setInput('suspended', suspended);
    fixture.componentRef.setInput('retainOnClose', retainOnClose);
    fixture.detectChanges();
    await fixture.whenStable();
  }

  function pane(threadId: number): StubThreadComponent | undefined {
    return fixture.debugElement
      .queryAll(By.directive(StubThreadComponent))
      .map((debug) => debug.componentInstance as StubThreadComponent)
      .find((stub) => stub.threadId() === threadId);
  }

  it('binds the front instance and keeps an existing one mounted behind it', async () => {
    activeThreadId.set(1);
    slots = [{ id: 1, threadId: 1, instance: { tabId: 'one' as TabId, state: 'active', usedAt: 1 } }];
    frontSlotId = 1;
    await show();
    const first = pane(1)!;
    expect(first.bind).toHaveBeenCalledTimes(1);

    activeThreadId.set(2);
    slots = [
      { id: 1, threadId: 1, instance: { tabId: 'one' as TabId, state: 'active', usedAt: 1 } },
      { id: 2, threadId: 2, instance: { tabId: 'two' as TabId, state: 'active', usedAt: 2 } },
    ];
    frontSlotId = 2;
    await show();
    expect(pane(1)).toBe(first);
    expect(first.unbind).not.toHaveBeenCalled();
    expect(pane(2)!.bind).toHaveBeenCalledTimes(1);

    frontSlotId = 1;
    activeThreadId.set(1);
    await show();
    expect(first.bind).toHaveBeenCalledTimes(1);
    expect(first.nativeComposerActive()).toBe(true);
  });

  it('retain-unbinds the front instance while the leave slide is up', async () => {
    mode.set('compact');
    activeThreadId.set(1);
    slots = [{ id: 1, threadId: 1, instance: { tabId: 'one' as TabId, state: 'active', usedAt: 1 } }];
    frontSlotId = 1;
    await show();
    const first = pane(1)!;

    activeThreadId.set(undefined);
    suspended = true;
    slots = slots.map(slot => ({ ...slot, instance: { ...slot.instance, state: 'preDestroy' } }));
    retainOnClose = true;
    await show();
    expect(first.unbind).toHaveBeenCalledWith({ retainPresentation: true });
    expect(first.releasePresentation).not.toHaveBeenCalled();

    retainOnClose = false;
    await show();
    expect(first.releasePresentation).toHaveBeenCalled();
  });

  it('keeps an idle tab bound when hidden and grants permission only from its instance', async () => {
    activeThreadId.set(1);
    slots = [{ id: 1, threadId: 1, instance: { tabId: 'one' as TabId, state: 'initializing', usedAt: 1 } }];
    frontSlotId = 1;
    await show();
    const first = pane(1)!;
    expect(first.bind).toHaveBeenCalledTimes(1);
    expect(first.workspaceActive()).toBe(false);
    slots = slots.map(slot => ({ ...slot, instance: { ...slot.instance, state: 'idle' } }));
    suspended = true;
    await show();
    expect(first.unbind).not.toHaveBeenCalled();
    expect(first.releasePresentation).not.toHaveBeenCalled();
    suspended = false;
    slots = slots.map(slot => ({ ...slot, instance: { ...slot.instance, state: 'active' } }));
    await show();
    expect(first.bind).toHaveBeenCalledTimes(1);
    expect(first.workspaceActive()).toBe(true);
  });

  it('remembers readiness when returning to an already mounted instance', async () => {
    mode.set('compact');
    activeThreadId.set(1);
    slots = [{ id: 1, threadId: 1, instance: { tabId: 'one' as TabId, state: 'active', usedAt: 1 } }];
    frontSlotId = 1;
    await show();
    pane(1)!.ready.emit(1);
    await show();
    expect(fixture.componentInstance.showLoading()).toBe(false);
    slots = [...slots, { id: 2, threadId: 2, instance: { tabId: 'two' as TabId, state: 'initializing', usedAt: 2 } }];
    frontSlotId = 2;
    activeThreadId.set(2);
    await show();
    pane(2)!.ready.emit(2);
    await show();
    frontSlotId = 1;
    activeThreadId.set(1);
    await show();
    expect(fixture.componentInstance.showLoading()).toBe(false);
  });

  it('does not mount a slot whose conversation is not in the list yet', async () => {
    activeThreadId.set(99);
    slots = [{ id: 1, threadId: 99, instance: { tabId: 'missing' as TabId, state: 'initializing', usedAt: 1 } }];
    frontSlotId = 1;
    await show();
    expect(pane(99)).toBeUndefined();
    items.set([...items(), item(99, 'retained')]);
    await show();
    expect(pane(99)?.bind).toHaveBeenCalledTimes(1);
  });

  it('unbinds a chat that leaves the pool', async () => {
    activeThreadId.set(1);
    slots = [
      { id: 1, threadId: 1, instance: { tabId: 'one' as TabId, state: 'active', usedAt: 1 } },
      { id: 2, threadId: 2, instance: { tabId: 'two' as TabId, state: 'active', usedAt: 2 } },
    ];
    frontSlotId = 2;
    await show();
    const first = pane(1)!;
    first.bind.mockClear();
    slots = [{ id: 2, threadId: 2, instance: { tabId: 'two' as TabId, state: 'active', usedAt: 2 } }];
    await show();
    expect(first.unbind).toHaveBeenCalled();
    expect(pane(2)?.unbind).not.toHaveBeenCalled();
  });

  it('notifies every instance of viewport changes so idle kernels can defer them', async () => {
    activeThreadId.set(1);
    slots = [
      { id: 1, threadId: 1, instance: { tabId: 'one' as TabId, state: 'active', usedAt: 1 } },
      { id: 2, threadId: 2, instance: { tabId: 'two' as TabId, state: 'active', usedAt: 2 } },
    ];
    frontSlotId = 2;
    await show();
    pane(1)!.viewportChanged.mockClear();
    pane(2)!.viewportChanged.mockClear();
    fixture.componentRef.setInput('workspaceTabsVisible', true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(pane(1)!.viewportChanged).toHaveBeenCalledTimes(1);
    expect(pane(2)!.viewportChanged).toHaveBeenCalledTimes(1);
  });
});
