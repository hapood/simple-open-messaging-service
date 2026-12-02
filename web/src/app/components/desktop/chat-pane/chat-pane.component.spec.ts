import type { Mock } from 'vitest';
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
import { By } from '@angular/platform-browser';
import { ChatPaneComponent } from './chat-pane.component';
import { MessageThreadComponent } from '../../message-thread/friend-message.component';
import { ChatEmptyComponent } from '../../chat-empty/chat-empty.component';
import { ConversationListService } from '../../../services/conversation-list.service';
import { NavStateMachineService } from '../../../services/nav-state.service';
import { LayoutService } from '../../../services/layout.service';
import { InlineTranslocoLoader } from '../../../i18n/transloco.loader';
import { CspSafeIcuTranspiler } from '../../../i18n/csp-safe-icu.transpiler';
import {
  createP2PConversation,
  type ConversationItem,
} from '../../../services/model';

/**
 * The A/B coordinator keeps component infrastructure mounted, but closes business
 * bindings immediately on navigation. Only a compact closing foreground may keep
 * inert presentation, and only until the shell releases it. Readiness promotes a
 * matching target without an ordinary pane animation. Stubs isolate these host
 * commands from the kernel, item source, and virtual-scroll implementation.
 */
@Component({
  selector: 'app-message-thread',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
class StubThreadComponent {
  readonly lifecycle = { binding: undefined };
  readonly threadId = input<number>();
  readonly userMsgTrd = input<ConversationItem>();
  readonly nativeComposerActive = input(false);
  readonly ready = output<number>();
  /** A child-internal signal read by reset. The host must not accidentally subscribe to it merely because
   *  it invokes reset from its coordinator effect (the real reset reads several input/view signals). */
  readonly resetDependency = signal(0);
  readonly bind = vi
    .fn()
    .mockName('bind')
    .mockImplementation(() => void this.resetDependency());
  readonly unbind = vi.fn().mockName('unbind');
  readonly releasePresentation = vi.fn().mockName('releasePresentation');
  /** Defaults to WARM (the common post-promote / resident case); a test flips it false to simulate a close
   *  having idled the kernel, so the fg-resident branch's cold path can be exercised. */
  readonly isWarm = vi.fn().mockName('isWarm').mockReturnValue(true);
}

@Component({
  selector: 'app-chat-empty',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
class StubEmptyComponent {}

const item = (threadId: number, name: string) => {
  const thread = createP2PConversation({
    threadId,
    account: name,
    publisherNamespaceId: 0,
    profileRev: 1,
  });
  return thread;
};

describe('ChatPaneComponent A/B coordinator', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<ChatPaneComponent>>;
  let comp: ChatPaneComponent;
  let activeThreadId: WritableSignal<number | undefined>;
  let items: WritableSignal<ConversationItem[]>;
  let status: WritableSignal<string>;
  let mode: WritableSignal<'compact' | 'medium' | 'expanded'>;
  let loadSpy: Mock;
  let closeChatSpy: Mock;
  let transitionSpy: Mock;

  beforeEach(() => {
    activeThreadId = signal<number | undefined>(undefined);
    items = signal<ConversationItem[]>([
      item(1, 'alice'),
      item(2, 'bob'),
      item(3, 'carol'),
    ]);
    status = signal('READY');
    // Coordinator assertions are layout-agnostic; mobile retention and loading tests opt into compact.
    mode = signal<'compact' | 'medium' | 'expanded'>('expanded');
    loadSpy = vi.fn().mockName('load');
    closeChatSpy = vi.fn().mockName('closeChat');
    transitionSpy = vi.fn().mockReturnValue('standard');

    TestBed.configureTestingModule({
      imports: [ChatPaneComponent],
      providers: [
        provideZonelessChangeDetection(),
        // The pane-loading overlay renders `{{ 'chat.loading' | transloco }}` as its accessible name, so the
        // template needs the inline loader when the spinner branch is exercised by the gate tests below.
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
        // Minimal mock ConvList: real signals the coordinator reads, spy for the actions it takes.
        {
          provide: ConversationListService,
          useValue: { activeThreadId, items, status, load: loadSpy },
        },
        {
          provide: NavStateMachineService,
          useValue: {
            closeChat: closeChatSpy,
            consumeChatTransition: transitionSpy,
          },
        },
        { provide: LayoutService, useValue: { mode } },
      ],
    });
    // Swap the heavy real panes for stubs so the coordinator's routing can be asserted in isolation.
    TestBed.overrideComponent(ChatPaneComponent, {
      remove: { imports: [MessageThreadComponent, ChatEmptyComponent] },
      add: { imports: [StubThreadComponent, StubEmptyComponent] },
    });
    fixture = TestBed.createComponent(ChatPaneComponent);
    comp = fixture.componentInstance;
  });

  afterEach(() => fixture.destroy());

  /** Drive change detection + drain the zoneless scheduler (effects + microtasks). */
  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
  }

  /** Set the open thread id and let the coordinator effect run. */
  async function open(tid: number | undefined): Promise<void> {
    activeThreadId.set(tid);
    await settle();
  }

  /** The stub pane currently bound to `tid`, or undefined if none is mounted for it. */
  function pane(tid: number): StubThreadComponent | undefined {
    return fixture.debugElement
      .queryAll(By.directive(StubThreadComponent))
      .map((d) => d.componentInstance as StubThreadComponent)
      .find((s) => s.threadId() === tid);
  }

  /** Emit shell readiness (independent of history completion) and promote. */
  async function ready(tid: number): Promise<void> {
    const p = pane(tid);
    if (!p) throw new Error(`no pane bound to thread ${tid}`);
    p.ready.emit(tid);
    await settle();
  }

  it('switches composer ownership on shell readiness and ignores stale readiness', async () => {
    await open(1);
    const first = pane(1)!;
    expect(first.nativeComposerActive()).toBe(false);
    await ready(1);
    expect(first.nativeComposerActive()).toBe(true);
    await open(2);
    const second = pane(2)!;
    // The outgoing slot remains visually foreground until promotion. The real
    // thread additionally checks activeThreadId before activating its composer.
    expect(first.threadId()).not.toBe(activeThreadId());
    expect(second.nativeComposerActive()).toBe(false);
    await ready(2);
    expect(second.nativeComposerActive()).toBe(true);
    const foreground = comp.fgSlot();
    first.ready.emit(1);
    await settle();
    expect(comp.fgSlot()).toBe(foreground);
    expect(first.nativeComposerActive()).toBe(false);
    expect(second.nativeComposerActive()).toBe(true);
  });

  // ----------------------------- close -----------------------------

  it('close → idles the foreground kernel (teardownKernel); the component STAYS mounted', async () => {
    await open(1);
    const pane1 = pane(1)!;
    await ready(1); // promote → pane1 foreground (slot B)
    expect(comp.fgSlot()).toBe('B');

    await open(undefined);

    expect(pane1.unbind).toHaveBeenCalledTimes(1);
    expect(pane(1)).toBe(pane1); // SAME instance — not destroyed / recreated
  });

  it('unbinds both slots immediately on close, retaining only the inert foreground until the shell releases it', async () => {
    mode.set('compact');
    fixture.componentRef.setInput('retainOnClose', true);
    await open(1);
    await ready(1);
    await open(2); // A hidden loader must not survive the close.
    const foreground = pane(1)!;
    const loading = pane(2)!;
    foreground.unbind.mockClear();
    foreground.releasePresentation.mockClear();
    loading.releasePresentation.mockClear();
    await open(undefined);

    expect(foreground.unbind).toHaveBeenCalledExactlyOnceWith({
      retainPresentation: true,
    });
    expect(loading.unbind).toHaveBeenLastCalledWith({
      retainPresentation: false,
    });
    expect(foreground.nativeComposerActive()).toBe(false);
    expect(comp.retainingClose()).toBe(true);
    expect(comp.showLoading()).toBe(false);
    expect(fixture.debugElement.query(By.css('.pane-empty'))).toBeNull();
    expect(fixture.debugElement.query(By.css('.pane-loading'))).toBeNull();
    const layer = fixture.debugElement.query(By.css('.pane-fg'))
      .nativeElement as HTMLElement;
    expect(layer.inert).toBe(true);
    expect(getComputedStyle(layer).visibility).toBe('visible');
    loading.ready.emit(2);
    await settle();
    expect(comp.fgSlot()).toBe('B');
    expect(foreground.releasePresentation).not.toHaveBeenCalled();

    fixture.componentRef.setInput('retainOnClose', false);
    await settle();
    expect(foreground.releasePresentation).toHaveBeenCalledTimes(1);
    expect(loading.releasePresentation).toHaveBeenCalledTimes(1);
    expect(foreground.unbind).toHaveBeenCalledTimes(1);
    expect(comp.retainingClose()).toBe(false);
    expect(fixture.debugElement.query(By.css('.pane-empty'))).not.toBeNull();
  });

  it('does not retain desktop close presentation even if retention is requested', async () => {
    fixture.componentRef.setInput('retainOnClose', true);
    await open(1);
    await ready(1);
    await open(undefined);
    expect(pane(1)!.unbind).toHaveBeenLastCalledWith({
      retainPresentation: false,
    });
    expect(pane(1)!.releasePresentation).toHaveBeenCalled();
    expect(comp.retainingClose()).toBe(false);
  });

  it('rejects readiness immediately after navigation closes, before the close effect runs', async () => {
    await open(1);
    activeThreadId.set(undefined);
    pane(1)!.ready.emit(1);
    expect(comp.fgSlot()).toBe('A');
    await settle();
    expect(pane(1)!.unbind).toHaveBeenCalled();
  });

  it('unbinds the outgoing business scope before incoming readiness, without a teardown timer', async () => {
    await open(1);
    await ready(1);
    const outgoing = pane(1)!;
    await open(2);
    expect(outgoing.unbind).toHaveBeenCalledExactlyOnceWith();
    expect(outgoing.nativeComposerActive()).toBe(false);
    await ready(2);
    expect(outgoing.unbind).toHaveBeenCalledTimes(1);
    const layers = fixture.debugElement.queryAll(By.css('.pane-layer'));
    expect(
      layers.every(
        (layer) =>
          getComputedStyle(layer.nativeElement).transitionDuration === '0s',
      ),
    ).toBe(true);
  });

  it('rebinds a retained foreground on reopen without letting a later release unbind it', async () => {
    mode.set('compact');
    fixture.componentRef.setInput('retainOnClose', true);
    await open(1);
    await ready(1);
    await open(undefined);
    const resident = pane(1)!;
    resident.isWarm.mockReturnValue(false);
    await open(1);
    expect(resident.bind).toHaveBeenCalledTimes(2);
    expect(comp.retainingClose()).toBe(false);
    await ready(1);
    const calls = resident.unbind.mock.calls.length;
    fixture.componentRef.setInput('retainOnClose', false);
    await settle();
    expect(resident.unbind).toHaveBeenCalledTimes(calls);
    expect(resident.nativeComposerActive()).toBe(true);
  });

  it('releases a retained close immediately on a layout snap, even before the shell input changes', async () => {
    mode.set('compact');
    fixture.componentRef.setInput('retainOnClose', true);
    await open(1);
    await ready(1);
    await open(undefined);
    const foreground = pane(1)!;
    foreground.releasePresentation.mockClear();
    mode.set('expanded');
    await settle();
    expect(foreground.releasePresentation).toHaveBeenCalledTimes(1);
    expect(comp.retainingClose()).toBe(false);
    expect(fixture.debugElement.query(By.css('.pane-empty'))).not.toBeNull();
    mode.set('compact');
    await settle();
    expect(comp.retainingClose()).toBe(false);
  });

  it('does not revive released close presentation when retention becomes true again', async () => {
    mode.set('compact');
    fixture.componentRef.setInput('retainOnClose', true);
    await open(1);
    await ready(1);
    await open(undefined);
    fixture.componentRef.setInput('retainOnClose', false);
    await settle();
    fixture.componentRef.setInput('retainOnClose', true);
    items.set([...items()]);
    await settle();
    expect(comp.retainingClose()).toBe(false);
    expect(fixture.debugElement.query(By.css('.pane-empty'))).not.toBeNull();
    expect(pane(1)!.unbind).toHaveBeenCalledTimes(1);
  });

  it('finishes presentation teardown when close and layout change happen together', async () => {
    mode.set('compact');
    fixture.componentRef.setInput('retainOnClose', true);
    await open(1);
    await ready(1);
    mode.set('expanded');
    await open(undefined);
    expect(comp.retainingClose()).toBe(false);
    expect(pane(1)!.unbind).toHaveBeenLastCalledWith({
      retainPresentation: false,
    });
    expect(pane(1)!.releasePresentation).toHaveBeenCalled();
  });

  it('cancels an active group reveal on layout change and does not replay it', async () => {
    mode.set('compact');
    await settle();
    transitionSpy.mockReturnValue('group-joined');
    await open(1);
    const layer = fixture.debugElement.queryAll(By.css('.pane-layer'))[1]
      .nativeElement as HTMLElement;
    const cancel = vi.fn();
    const animate = vi
      .spyOn(layer, 'animate')
      .mockReturnValue({ cancel } as unknown as Animation);
    await ready(1);
    expect(animate).toHaveBeenCalledTimes(1);
    mode.set('medium');
    await settle();
    expect(cancel).toHaveBeenCalledTimes(1);
    mode.set('compact');
    await settle();
    expect(animate).toHaveBeenCalledTimes(1);
    expect(pane(1)!.unbind).not.toHaveBeenCalled();
  });

  it('does not animate a desktop group-join presentation', async () => {
    transitionSpy.mockReturnValue('group-joined');
    await open(1);
    const layer = fixture.debugElement.queryAll(By.css('.pane-layer'))[1]
      .nativeElement as HTMLElement;
    const animate = vi.spyOn(layer, 'animate');
    await ready(1);
    expect(animate).not.toHaveBeenCalled();
  });

  it('snaps pending group readiness after a layout change instead of starting an old reveal', async () => {
    transitionSpy.mockReturnValue('group-joined');
    await open(1);
    const layer = fixture.debugElement.queryAll(By.css('.pane-layer'))[1]
      .nativeElement as HTMLElement;
    const animate = vi.spyOn(layer, 'animate');
    mode.set('compact');
    await settle();
    await ready(1);
    expect(animate).not.toHaveBeenCalled();
    expect(comp.fgSlot()).toBe('B');
    expect(pane(1)!.bind).toHaveBeenCalledTimes(1);
  });

  // ----------------------------- compact loading gate (the mobile regression) -----------------------------

  it('compact close→open: shows the spinner while the new pane initializes, then hides it on promote', async () => {
    mode.set('compact');
    await open(1);
    // Compact uses the shell-owned slide and the spinner-to-pane readiness handoff.
    expect(
      fixture.debugElement
        .query(By.css('.chat-pane'))!
        .nativeElement.classList.contains('compact'),
    ).toBe(true);
    await ready(1); // promote → fg B (slot B = 1)
    expect(comp.fgSlot()).toBe('B');
    expect(comp.showLoading()).toBe(false);

    await open(undefined); // close: teardownKernel fg, but slot B KEEPS thread 1
    expect(comp.showLoading()).toBe(false); // !active → pane-empty, not the spinner

    await open(2); // re-open a different thread: fresh bind to slot A (hidden), fg stays B (still bound to 1)
    expect(comp.fgSlot()).toBe('B');
    // The foreground still holds the OUTGOING thread 1 while thread 2 initializes in the background — the
    // spinner must cover it so the mobile slide-in never reveals stale content.
    expect(comp.showLoading()).toBe(true);

    await ready(2); // promote → fg A (slot A = 2)
    expect(comp.fgSlot()).toBe('A');
    expect(comp.showLoading()).toBe(false); // foreground now matches the open thread
  });

  it('expanded close→open: keeps the cold-start-only spinner gate without a pane animation', async () => {
    mode.set('expanded');
    await open(1);
    await ready(1); // fg B (slot B = 1)
    await open(undefined);
    await open(2); // fg still B (slot B = 1, stale); thread 2 initializes in background slot A
    expect(comp.showLoading()).toBe(false); // The mounted foreground shell avoids a spinner flash.
    await ready(2);
    expect(comp.showLoading()).toBe(false);
  });

  it('compact direct switch (no close) also gates the spinner until promote', async () => {
    mode.set('compact');
    await open(1);
    await ready(1); // fg B (slot B = 1)
    await open(2); // direct switch 1→2 (e.g. a notification jump): fresh bind to slot A, fg stays B (stale 1)
    expect(comp.showLoading()).toBe(true); // stale fg 1 ≠ open thread 2
    await ready(2); // promote → fg A
    expect(comp.showLoading()).toBe(false);
  });

  it('compact re-open the SAME thread: NO spinner — the stale foreground IS the right thread', async () => {
    mode.set('compact');
    await open(1);
    await ready(1); // fg B (slot B = 1)
    await open(undefined); // close: teardownKernel fg → cold; slot B keeps 1
    pane(1)!.isWarm.mockReturnValue(false); // mirror the real cold pane so the fg-resident branch re-inits
    await open(1); // re-open same → fg-resident: bind() fg (slot B already = 1)
    expect(comp.showLoading()).toBe(false); // fg slot 1 === open thread 1 → no spinner, no wrong-chat reveal
    await ready(1);
    expect(comp.showLoading()).toBe(false);
  });

  // ----------------------------- fresh bind -----------------------------

  it('first open → binds the background slot and promotes on ready (reset NOT called: fresh, not resident)', async () => {
    expect(comp.fgSlot()).toBe('A');
    await open(1);
    const pane1 = pane(1);
    expect(pane1, 'bg pane mounted for the new thread').toBeTruthy();
    expect(pane1!.bind).toHaveBeenCalledTimes(1);
    await ready(1);
    expect(comp.fgSlot()).toBe('B');
  });

  it('switching to a different new thread alternates to the other slot', async () => {
    await open(1);
    await ready(1); // slot B, fg B
    await open(2); // alternates → slot A
    expect(pane(2)).toBeTruthy();
    expect(pane(2)!.bind).toHaveBeenCalledTimes(1); // explicit fresh binding
    await ready(2);
    expect(comp.fgSlot()).toBe('A');
  });

  // ----------------------------- resident re-select (the regression) -----------------------------

  it('REGRESSION: re-selecting a thread resident in the BACKGROUND slot routes to bind() (not a no-op bind)', async () => {
    await open(1);
    await ready(1); // slot B = 1, fg B
    await open(2);
    await ready(2); // slot A = 2, fg A → pane1 (thread 1) demoted to bg, still mounted
    const pane1 = pane(1)!;
    expect(pane1, 'demoted pane stays mounted — never destroyed').toBeTruthy();

    await open(1); // 1 is RESIDENT in the bg slot → must reset, not strand
    expect(pane1.bind).toHaveBeenCalledTimes(2);
    expect(pane(1)).toBe(pane1); // SAME instance — reset in place, not remounted

    await ready(1);
    expect(comp.fgSlot()).toBe('B');
  });

  it('REGRESSION: child signals read by reset do not retrigger the coordinator', async () => {
    await open(1);
    await ready(1); // slot B = 1
    await open(2);
    await ready(2); // slot A = 2; thread 1 is background-resident
    const pane1 = pane(1)!;

    await open(1);
    expect(pane1.bind).toHaveBeenCalledTimes(2);

    // The real scroller init updates child signals after reset. If the command escaped untracked(), this
    // write becomes a dependency of the host effect and starts the pane:init/scroller:init reset loop.
    pane1.resetDependency.update((value) => value + 1);
    await settle();
    expect(pane1.bind).toHaveBeenCalledTimes(2);
  });

  it('re-selecting the open WARM foreground thread is a no-op (no reset, no cross-fade)', async () => {
    await open(1);
    await ready(1); // fg B = thread 1, warm
    const pane1 = pane(1)!;

    await open(1); // fgTid === target AND warm → nothing to do
    expect(pane1.bind).toHaveBeenCalledTimes(1);
    expect(comp.fgSlot()).toBe('B'); // still foreground
  });

  it('reopen the SAME thread after a close (COLD fg) → bind() re-initializes in place', async () => {
    await open(1);
    await ready(1);
    const pane1 = pane(1)!;
    await open(undefined); // close → teardownKernel pane1 (kernel idled → cold)
    expect(pane1.unbind).toHaveBeenCalledTimes(1);
    pane1.isWarm.mockReturnValue(false); // simulate the idled (cold) kernel

    await open(1); // fg still bound to 1, now cold → reset re-initializes
    expect(pane1.bind).toHaveBeenCalledTimes(2);
    expect(pane(1)).toBe(pane1); // not destroyed
  });

  // ----------------------------- no-destroy invariant -----------------------------

  it('the two resident panes persist (never destroyed) while flipping between two threads', async () => {
    await open(1);
    await ready(1);
    const p1 = pane(1); // slot B
    await open(2);
    await ready(2);
    const p2 = pane(2); // slot A
    await open(1);
    await ready(1); // resident flip → slot B
    await open(2);
    await ready(2); // resident flip → slot A
    await open(1);
    await ready(1);

    expect(pane(1)).toBe(p1); // SAME instance across every flip — never destroyed
    expect(pane(2)).toBe(p2);
  });

  // ----------------------------- pending / ready semantics -----------------------------

  it('a stale `ready` (superseded target) is ignored; only the in-flight switch promotes', async () => {
    await open(1); // slot B = 1, pending {1,B}; NOT promoted yet
    const paneB = pane(1)!;
    await open(2); // supersedes → slot B = 2, pending {2,B}; paneB now shows 2
    expect(comp.fgSlot()).toBe('A'); // nothing promoted

    paneB.ready.emit(1); // stale ready for the OLD target 1
    await settle();
    expect(comp.fgSlot()).toBe('A'); // still not promoted — stale ready discarded

    await ready(2); // the in-flight target completes
    expect(comp.fgSlot()).toBe('B'); // NOW promoted
  });

  // ----------------------------- missing thread -----------------------------

  it('does not cancel or reload a target absent from an intermediate projection', async () => {
    await open(99);
    expect(pane(99)).toBeUndefined();
    items.set([item(1, 'alice'), item(2, 'bob')]);
    await settle();
    expect(closeChatSpy).not.toHaveBeenCalled();
    expect(loadSpy).not.toHaveBeenCalled();
    items.set([...items(), item(99, 'retained')]);
    await settle();
    expect(pane(99)).toBeDefined();
  });
});
