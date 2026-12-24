import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { MotionRailComponent, type MotionRailItem } from '../motion-rail/motion-rail.component';
import type { ActivityEntry, ActivityPeer, ActivityRequest, ActivityResult } from './activity-entry';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { UserAvatarType } from '../user-avatar/model';

import { defer } from 'rxjs';
import { uuid } from '../../lib/uuid';
import { MessageEntryDirective } from '../message-cards/message-entry.directive';
import { MessageSubscription } from '../../lib/chat-box/message-subscription';
import { EntryResult } from '../message-cards/entry-result';

export interface ActivitySource {
  requestActivity(request: ActivityRequest, signal: AbortSignal): Promise<ActivityResult>;
}

/** Mounted Entry owns descending demand and tomb-aware change publication. */
@Component({
  selector: 'app-activity-entry',
  standalone: true,
  hostDirectives: [{ directive: MessageEntryDirective, inputs: ['tombs', 'bindingSignal'] }],
  imports: [DemandAvatarComponent, TranslocoPipe, MotionRailComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let view = entry().view;
    @if (failed()) {
      <button type="button" (click)="retry()">{{ 'common.retry' | transloco }}</button>
    }
    <div class="tail-activity-row">
      <div
        class="tail-peer"
        [class.tail-group-start]="view.hasPrevious"
        [class.tail-continuation]="view.peerContinuation"
        [style.display]="
          view.peerVisible || overlapOccupied() ? null : 'none'
        "
      >
        @if (view.peerVisible) {
          <div class="tail-side">
            <div class="msg-avatar tail-avatar-slot">
              @if (view.mode === 'direct' && !view.peerContinuation && view.primary) {
                <app-demand-avatar
                  [profile]="view.primary.profile"
                  [account]="view.primary.author.account"
                  [domainSource]="view.primary.domainSource"
                  [type]="avatarType"
                />
              }
            </div>
            <div
              class="msg-bubble msg-other tail-bubble"
              role="status"
              [attr.aria-label]="'settings.notifNewMessage' | transloco"
              [class.msg-tail]="view.peerContinuation"
              [class.msg-single]="!view.peerContinuation"
            >
              <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
            </div>
          </div>
        }
        <ng-template #overlapContent let-peer>
          @if (peer) {
            <span class="overlap-avatar">
              <app-demand-avatar
                [profile]="peer.profile"
                [account]="peer.author.account"
                [domainSource]="peer.domainSource"
                [type]="avatarType"
              />
            </span>
          } @else {
            <span class="overlap-more">⋯</span>
          }
        </ng-template>
        <app-motion-rail
          class="overlap-avatars"
          aria-hidden="true"
          [items]="overlapItems()"
          [template]="overlapContent"
          [gap]="-8"
          [leading]="8"
          [height]="24"
          (occupied)="overlapOccupied.set($event)"
        />
      </div>

      <div
        class="tail-side tail-self"
        [class.tail-group-start]="view.hasPrevious"
        [class.tail-continuation]="view.selfContinuation"
        [style.display]="view.selfVisible ? null : 'none'"
      >
        @if (view.selfVisible) {
          <div
            class="msg-bubble msg-self tail-bubble"
            [class.msg-tail]="view.selfContinuation"
            [class.msg-single]="!view.selfContinuation"
          >
            <button
              type="button"
              (click)="openPanel.emit()"
              class="dots"
              [class.mixed]="entry().self.status === 'mixed'"
              [class.failed]="entry().self.status === 'failed'"
              [attr.aria-label]="'transfer.openDetails' | transloco"
              [attr.title]="(entry().self.status === 'failed' ? 'transfer.statusFailed' : 'transfer.statusSending') | transloco"
            >
              <i></i><i></i><i></i>
            </button>
          </div>
          @if (view.showSelfAvatar) {
            <div class="msg-avatar tail-avatar-slot">
              @if (!view.selfContinuation) {
                <app-demand-avatar [type]="selfType" />
              }
            </div>
          }
        }
      </div>
    </div>
  `,
  styles: `
    @use '../message-cards/row-base';
    :host {
      display: block;
    }
    .tail-activity-row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      line-height: 20px;
      padding: 0 var(--chat-timeline-inset-inline);
      box-sizing: border-box;
    }
    .tail-avatar-slot {
      width: 40px;
      height: 40px;
      flex: 0 0 auto;
    }
    .tail-side {
      display: flex;
      align-items: center;
      gap: 8px;
      height: 40px;
      min-width: 0;
    }
    .tail-peer {
      display: flex;
      align-items: center;
      min-width: 0;
    }
    .tail-peer,
    .tail-self {
      padding-top: var(--chat-timeline-gap-item);
      box-sizing: content-box;
      &.tail-group-start {
        padding-top: var(--chat-timeline-gap-group);
      }
      &.tail-continuation {
        padding-top: var(--chat-timeline-gap-compact);
      }
    }
    .dots.mixed {
      color: var(--app-warning);
    }
    .dots.failed {
      color: var(--app-danger);
    }
    .tail-self {
      margin-left: auto;
      justify-content: flex-end;
    }
    .tail-bubble {
      width: max-content;
      overflow: hidden;
      box-sizing: border-box;
      height: 40px;
      padding: 10px 12px;
      line-height: 20px;
    }
    .dots {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 20px;
      border: 0;
      padding: 0;
      background: transparent;
      color: inherit;
    }
    button.dots { cursor: pointer; }
    .dots i {
      display: block;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
      animation: tail-dot-pulse 1100ms ease-in-out infinite;
    }
    .dots i:nth-child(2) {
      animation-delay: 140ms;
    }
    .dots i:nth-child(3) {
      animation-delay: 280ms;
    }
    .overlap-avatars {
      display: inline-flex;
      align-items: center;
      height: 24px;
      line-height: 24px;
    }
    .overlap-avatar {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      flex: 0 0 24px;

      app-demand-avatar {
        display: block;
        width: 24px;
        height: 24px;
        --avatar-size: 24px;
        font-size: 11px;
      }
    }
    .overlap-more {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      border-radius: 20%;
      box-sizing: border-box;
      border: 1px solid var(--app-border-strong);
      background: var(--app-bg-muted);
      color: var(--app-text-muted);
      box-shadow: 0 0 0 2px var(--app-bg);
      font-size: 12px;
      font-weight: 600;
      line-height: 22px;
    }
    @keyframes tail-dot-pulse {
      0%,
      100% {
        transform: scale(0.65);
        opacity: 0.45;
      }
      50% {
        transform: scale(1);
        opacity: 1;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .dots i {
        animation: none;
      }
    }
  `,
})
export class ActivityEntryComponent {
  readonly entry = input.required<ActivityEntry>();
  readonly avatarType = UserAvatarType.OTHER;
  readonly selfType = UserAvatarType.SELF;
  readonly overlapOccupied = signal(false);
  readonly overlapItems = computed<MotionRailItem<ActivityPeer | null>[]>(() => {
    const view = this.entry().view;
    if (!view.peerVisible) return [];
    // Keep group authors in one keyed rail across primary author changes.
    const peers = view.mode === 'group' && view.primary
      ? [view.primary, ...view.trailing]
      : view.trailing;
    return [
      ...peers.map((peer) => ({ key: peer.key, width: 24, data: peer })),
      ...(view.overflow ? [{ key: 'overflow', width: 24, data: null }] : []),
    ];
  });
  readonly source = input.required<ActivitySource>();
  readonly change = output<ActivityResult>();
  readonly openPanel = output<void>();
  readonly failed = signal(false);
  private readonly messages = inject(MessageEntryDirective);
  private readonly delivery = new EntryResult<ActivityResult>((result) => this.change.emit(result));
  private consumer: MessageSubscription<ActivityResult> | null = null;
  private readonly identity = computed(() => {
    const entry = this.entry();
    return { renderId: entry.renderId, start: entry.start, end: entry.end, facts: entry.facts };
  }, { equal: (a, b) => a.renderId === b.renderId && a.start === b.start && a.end === b.end && a.facts === b.facts });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.delivery.destroy());
    this.messages.tomb.subscribe((batch) => {
      if (!this.messages.bindingSignal().aborted) this.delivery.tombs(batch);
    });
    effect((onCleanup) => {
      const input = this.identity();
      const source = this.source();
      const binding = this.messages.bindingSignal();
      if (binding.aborted || input.start <= input.end) return;
      const cancellation = new AbortController();
      const signal = AbortSignal.any([binding, cancellation.signal]);
      const request: ActivityRequest = { ...input, requestId: uuid() };
      const consumer = new MessageSubscription<ActivityResult>('arrival',
        () => defer(() => source.requestActivity(request, signal)),
        (result) => { if (!signal.aborted) { this.failed.set(false); this.delivery.receive(result); } },
        () => { if (!signal.aborted) this.failed.set(true); },
      );
      this.consumer = consumer;
      const stop = () => { cancellation.abort(); consumer.destroy(); this.consumer = null; };
      binding.addEventListener('abort', stop, { once: true });
      onCleanup(() => { binding.removeEventListener('abort', stop); stop(); });
      consumer.mount();
    });
  }

  retry(): void {
    if (this.messages.bindingSignal().aborted) return;
    this.failed.set(false);
    this.consumer?.retry();
  }
}
