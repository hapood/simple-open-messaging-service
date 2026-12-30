import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  OnDestroy,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';
import { ClientStorage } from '../../services/client-storage';
import { MessageRepository } from '../../services/message-repository.service';
import { MsgService } from '../../services/message.service';
import { SessionStateService } from '../../services/session-state.service';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { LayoutService } from '../../services/layout.service';
import { prefersReducedMotion } from '../../lib/motion-utils';
import { UnderlayMotion } from '../../lib/overlay-motion';
import { PanelDialogController } from '../../services/panel-dialog.service';
import { DialogService } from '../../services/dialog.service';
import { ToastService } from '../../services/toast.service';
import type { QuoteChainTabContent } from '../../services/workspace-tab';
import { PAGE_SIZE } from '../../lib/chat-box/chatbox-entry.contract';
import {
  toggleSelectedSeqs,
  excludeTombs,
} from '../../lib/chat-box/message-selection';
import { uuid } from '../../lib/uuid';
import { ChatboxPopupComponent } from '../chatbox-popup/chatbox-popup.component';
import { MessageGroupComponent } from '../message-thread/message-group.component';
import { MessageRowComponent } from '../message-cards/message-row.component';
import { MessageForwardController } from '../message-thread/message-forward.controller';
import { ChatboxCheckSchedule } from '../message-thread/chatbox-check-schedule';
import { ChatboxRelativePlayer } from '../message-thread/chatbox-relative-player';
import type { ChatboxHostRef } from '../message-thread/chatbox-host.contract';
import type { PaddingChange } from '../message-thread/chatbox-padding.contract';
import { ComposerActivation } from '../message-thread/composer-activation';
import * as geometry from '../message-thread/chatbox-geometry';
import { QuoteChainDemandComponent } from './quote-chain-demand.component';
import { QuoteChainSource } from './quote-chain-source';
import {
  QuoteChainEntries,
  type QuoteChainEntry,
  type QuoteChainChange,
} from './transform-quote-chain-entries';

@Component({
  selector: 'app-quote-chain-chatbox',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    QuoteChainDemandComponent,
    MessageGroupComponent,
    MessageRowComponent,
    ChatboxPopupComponent,
    TranslocoPipe,
  ],
  providers: [PanelDialogController, DialogService],
  host: {
    '[style.visibility]': "show() ? 'visible' : 'hidden'",
    '[inert]': '!show() || idle()',
  },
  styles: [
    `
      :host {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
      }
      .underlay {
        display: flex;
        flex-direction: column;
        flex: 1 1 auto;
        min-height: 0;
      }
      .underlay.underlay-moving {
        will-change: transform;
      }
      .viewport {
        position: relative;
        overflow: auto;
        overflow-anchor: none;
        min-height: 0;
        flex: 1;
      }
      .content {
        position: relative;
      }
      .row {
        display: flow-root;
        line-height: 24px;
      }
      .missing {
        box-sizing: border-box;
        height: 44px;
        min-height: 44px;
        padding: 8px var(--chat-timeline-inset-inline);
        display: flex;
        align-items: center;
        justify-content: center;
        line-height: 18px;
      }
      .missing-pill {
        box-sizing: border-box;
        max-width: 100%;
        height: 28px;
        padding: 0 12px;
        border-radius: var(--app-radius-pill);
        border: 1px solid var(--chat-timeline-danger-border);
        background: var(--chat-timeline-danger-bg);
        box-shadow: var(--chat-timeline-pill-shadow);
        color: var(--chat-timeline-danger-text);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 500;
        line-height: 18px;
      }
      .missing-ic {
        flex: 0 0 13px;
        width: 13px;
        height: 13px;
        display: block;
        stroke: currentColor;
        stroke-width: 2.1;
        stroke-linecap: round;
      }
      .missing-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        line-height: 18px;
      }
    `,
  ],
  template: ` <div #underlay class="underlay"><div
      class="viewport"
      #viewport
      (scroll)="onScroll()"
      (scrollend)="onScrollEnd()"
      (wheel)="interrupt()"
      (pointerdown)="interrupt()"
      (keydown)="interrupt()"
    >
      <div #content class="content">
        <div #top></div>
        <div #rows role="list">
          @for (entry of entries(); track entry.renderId) {
            <div
              class="row"
              role="listitem"
              [attr.data-render-id]="entry.renderId"
            >
              @switch (entry.kind) {
                @case ('message') {
                  <app-message-group [first]="entry" [last]="entry">
                  <app-message-row
                    [entry]="entry"
                    [selectionMode]="selected().size > 0"
                    [tombs]="source.tombs"
                    [bindingSignal]="lifetime"
                    (entryChange)="reqChange($event)"
                    (selectionChange)="toggle($event)"
                    (forward)="forward($event)"
                  />
                  </app-message-group>
                }
                @case ('missing') {
                  <div class="missing" role="status">
                    <span class="missing-pill">
                      <svg class="missing-ic" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                        <circle cx="12" cy="12" r="8.5" />
                        <line x1="6.3" y1="6.3" x2="17.7" y2="17.7" />
                      </svg>
                      <span class="missing-label">{{ 'chat.serverGapUnavailable' | transloco }}</span>
                    </span>
                  </div>
                }
                @default {
                  <app-quote-chain-demand
                    [entry]="entry"
                    [source]="source"
                    [bindingSignal]="lifetime"
                    [tombs]="source.tombs"
                    (change)="reqChange($event)"
                  />
                }
              }
            </div>
          }
        </div>
        <div #bottom></div>
      </div>
    </div>
    @if (selected().size) {
      <button type="button" (click)="forward()">
        {{ 'chat.selection.forward' | transloco }} ({{ selected().size }})
      </button>
    }
    </div>
    <app-chatbox-popup />`,
})
export class QuoteChainChatboxComponent implements ChatboxHostRef, OnDestroy {
  private readonly composer = inject(ComposerActivation);
  readonly kind = 'quote-chain';
  private readonly bound = signal<QuoteChainTabContent | null>(null);
  readonly info = this.bound.asReadonly();
  private readonly registration = inject(ChatboxActivationService).register(
    this.info,
  );
  readonly active = this.registration.active;
  readonly show = signal(false);
  readonly idle = signal(true);

  prepareFrame(signal: AbortSignal, ready: () => void): void {
    this.setPresentation(false, false);
    const frame = requestAnimationFrame(() => {
      if (signal.aborted || this.lifetime.aborted) return;
      this.cd.detectChanges();
      ready();
    });
    signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true });
  }

  setPresentation(show: boolean, idle: boolean): void {
    this.show.set(show);
    if (this.idle() === idle) return;
    this.idle.set(idle);
    if (idle) {
      this.scrolling = false;
      this.finishAnimation();
    } else {
      this.check();
      this.onScroll('top-spinner');
    }
  }
  private readonly owner = new AbortController();
  readonly lifetime = AbortSignal.any([
    this.owner.signal,
    inject(SessionLifecycleService).capture().signal,
  ]);
  private readonly database = inject(ClientStorage);
  private readonly messages = inject(MsgService);
  private readonly repo = inject(MessageRepository);
  source!: QuoteChainSource;
  private readonly account = inject(SessionStateService).account()?.account;
  private readonly dialogs = inject(PanelDialogController);
  private readonly forwarding = new MessageForwardController(
    this.messages,
    inject(DialogService),
    inject(ToastService),
    inject(TranslocoService),
    uuid,
  );
  private readonly layout = inject(LayoutService);
  private readonly underlay = viewChild<ElementRef<HTMLElement>>('underlay');
  private readonly underlayMotion = new UnderlayMotion({
    element: () => this.underlay()?.nativeElement,
    applyState: (state) => {
      this.underlay()?.nativeElement.classList.toggle('underlay-moving', state === 'moving');
    },
  });
  private readonly unregisterPanelBase = inject(PanelDialogController).registerBasePlane({
    rank: 0,
    active: true,
    occludesUnderlay: false,
    setCovered: (covered, animated, durationMs) => {
      const compact = this.layout.mode() === 'compact';
      this.underlayMotion.update(
        compact && covered,
        compact && animated && !prefersReducedMotion(),
        durationMs,
      );
    },
    holdUnderlay: () => this.underlayMotion.interrupt(),
  });
  private readonly cd = inject(ChangeDetectorRef);
  private readonly viewport =
    viewChild.required<ElementRef<HTMLElement>>('viewport');
  private readonly content =
    viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly rows = viewChild.required<ElementRef<HTMLElement>>('rows');
  private readonly top = viewChild.required<ElementRef<HTMLElement>>('top');
  private readonly bottom =
    viewChild.required<ElementRef<HTMLElement>>('bottom');
  readonly entries = signal<readonly QuoteChainEntry[]>([]);
  readonly selected = signal<ReadonlySet<number>>(new Set());
  private state!: QuoteChainEntries;
  private residual = 0;
  private rendering = false;
  private finishing = false;
  private readonly structure = new ChatboxCheckSchedule(this.lifetime, () =>
    this.check(),
  );
  private readonly padding = new ChatboxCheckSchedule(this.lifetime, () =>
    this.check(),
  );
  private readonly player = new ChatboxRelativePlayer({
    read: () => this.read(),
    write: (p) => this.position(p),
    reducedMotion: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
    settled: () => {
      if (!this.finishing) this.structure.request();
    },
  });
  private read() {
    return geometry.motionGeometry(
      this.viewport().nativeElement,
      this.content().nativeElement,
      this.residual,
    );
  }
  private position(p: number) {
    this.residual = geometry.positionGeometry(
      this.viewport().nativeElement,
      this.content().nativeElement,
      p,
    );
    return this.viewport().nativeElement.scrollTop + this.residual;
  }
  bind(page: QuoteChainTabContent) {
    this.lifetime.throwIfAborted();
    if (this.bound()) throw new Error('Quote-chain Chatbox is single-use');
    this.bound.set(page);
    this.dialogs.bind(this.lifetime);
    this.source = new QuoteChainSource(
      this.repo,
      this.messages,
      page.threadId,
      this.lifetime,
      this.database.tombstoneCommitted$,
    );
    this.source.tombs.subscribe((batch) => {
      this.selected.update((s) => excludeTombs(s, batch));
    });
    this.state = new QuoteChainEntries(
      {
        threadId: page.threadId,
        target: { kind: 'local', seq: page.seq },
        take: PAGE_SIZE,
      },
      this.selected.asReadonly(),
      (m) => m.creator.namespaceId === 0 && m.creator.account === this.account,
    );
    this.entries.set(this.state.entries);
    this.lifetime.addEventListener(
      'abort',
      () => {
        this.player.cancel();
        this.source.destroy();
        this.dialogs.closeAllDialogs();
        this.registration.release();
        this.bound.set(null);
      },
      { once: true },
    );
  }
  reqChange(change: QuoteChainChange) {
    if (this.lifetime.aborted) return;
    this.state.reqChange(change);
    if (change.kind === 'top-spinner') this.onScroll('top-spinner');
    else this.structure.request();
  }
  requestPadding(change: PaddingChange) {
    if (this.lifetime.aborted) return;
    this.state.requestPadding(change);
    this.padding.request();
  }
  private scrolling = false;
  onScroll(arrival?: 'top-spinner') {
    if (this.idle() || this.lifetime.aborted) return;
    if (!arrival) this.scrolling = true;
    const viewport = this.viewport().nativeElement;
    if (viewport.clientHeight > 0 && viewport.scrollTop <= viewport.clientHeight)
      this.check('top-spinner');
    else if (!arrival) this.check();
  }
  onScrollEnd() {
    this.scrolling = false;
    if (!this.idle() && !this.player.running) this.check();
  }
  check(trigger?: 'top-spinner') {
    if (
      this.idle() ||
      this.rendering ||
      this.lifetime.aborted ||
      !this.state?.hasPending
    )
      return;
    const rows = this.rows().nativeElement;
    const viewport = this.viewport().nativeElement;
    const previous = this.entries();
    const initial =
      previous.length === 1 && previous[0].kind === 'quote-chain-window';
    const position = viewport.scrollTop + this.residual;
    let anchor: geometry.RowBoundary | undefined;
    this.rendering = true;
    try {
      this.state.check(
        true,
        this.scrolling || this.player.running,
        false,
        () => {
          anchor = initial ? undefined : geometry.midpointBoundary(rows, position, viewport.clientHeight);
          const id = anchor?.renderId;
          return id ? previous.findIndex(row => row.renderId === id) : 0;
        },
        (next, split, heights, old) => {
          const set = (h: { top: number; bottom: number }) => {
            this.top().nativeElement.style.height = `${h.top}px`;
            this.bottom().nativeElement.style.height = `${h.bottom}px`;
          };
          try {
            if (heights) set(heights);
            if (next) {
              this.entries.set(next);
              this.cd.detectChanges();
            }
            this.lifetime.throwIfAborted();
            this.position(
              next
                ? anchor
                  ? geometry.boundaryPosition(rows, next[split]?.renderId, anchor.top)
                  : this.read().maximum
                : position + (heights && old ? heights.top - old.top : 0),
            );
          } catch (error) {
            if (!this.lifetime.aborted) {
              if (old) set(old);
              if (next) {
                this.entries.set(previous);
                this.cd.detectChanges();
              }
              this.position(position);
            }
            throw error;
          }
        },
        trigger,
      );
    } finally {
      this.rendering = false;
    }
    if (this.residual && !this.player.running) this.player.recover();
  }
  toggle(seqs: readonly number[]) {
    this.selected.update((s) =>
      toggleSelectedSeqs(
        s,
        seqs.filter((seq) => !this.source.isDeleted(seq)),
      ),
    );
  }
  forward(direct?: readonly number[]) {
    const page = this.bound();
    if (!page || this.idle()) return;
    const selected = direct ? new Set(direct) : this.selected();
    const messages = this.entries().flatMap((e) =>
      e.kind === 'message' &&
      selected.has(e.message.seq) &&
      !this.source.isDeleted(e.message.seq)
        ? [e.message]
        : [],
    );
    this.forwarding.open(
      {
        threadId: page.threadId,
        signal: this.lifetime,
        tombs: this.source.tombs,
        seqs: messages.map((m) => m.seq),
        read: async (signal) => {
          signal.throwIfAborted();
          return messages.filter((m) => !this.source.isDeleted(m.seq));
        },
      },
      direct ? 'DIRECT' : 'HISTORY',
      page.recordKind,
      () => this.selected.set(new Set()),
    );
  }
  handleBack() {
    if (this.dialogs.handleBack()) return true;
    if (!this.selected().size) return false;
    this.selected.set(new Set());
    return true;
  }
  interrupt() {
    this.player.cancel();
  }
  finishAnimation() {
    this.finishing = true;
    try {
      this.player.finishAnimation();
      if (this.residual) {
        const g = this.read();
        this.position(Math.max(0, Math.min(g.maximum, g.position)));
      }
    } finally {
      this.finishing = false;
    }
  }
  activate() {
    if (!this.bound()) return;
    this.registration.activate();
    this.composer.hide(this.info);
    this.setPresentation(true, false);
    this.cd.detectChanges();
  }
  deactivate() {
    if (!this.active()) return;
    this.composer.disable(this.info);
    this.registration.deactivate();
  }
  destroy() {
    this.unregisterPanelBase();
    this.underlayMotion.destroy();
    this.owner.abort();
    this.registration.release();
  }
  ngOnDestroy() {
    this.destroy();
  }
}
