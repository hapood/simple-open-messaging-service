import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import type { ActivityEntry, ActivityRequest, ActivityResult } from './activity-entry';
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
  imports: [DemandAvatarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) { <button type="button" (click)="retry()">Retry</button> }
    @if (entry().view.peerVisible) {
      <div class="peer" role="status" [class.continuation]="entry().view.peerContinuation">
        <span>New message activity</span>
        <span class="authors">
          @if (entry().view.primary; as primary) {
            @if (entry().view.mode === 'group' || !entry().view.peerContinuation) {
              <app-demand-avatar [type]="avatarType" [account]="primary.author.account" [name]="primary.author.account" [profile]="primary.profile" [domainSource]="primary.domainSource" />
            }
          }
          @for (peer of entry().view.trailing; track peer.key) {
            <app-demand-avatar [type]="avatarType" [account]="peer.author.account" [name]="peer.author.account" [profile]="peer.profile" [domainSource]="peer.domainSource" />
          }
          @if (entry().view.overflow) { <span>…</span> }
        </span>
      </div>
    }
    @if (entry().view.selfVisible) {
      <div class="self" role="status" [class.continuation]="entry().view.selfContinuation">
        {{ entry().self.status === 'failed' ? 'Sending failed' : 'Sending…' }}
      </div>
    }
  `,
  styles: `
    :host { display: block; }
    .peer, .self { display: flex; align-items: flex-end; gap: 8px; padding: 8px; line-height: 20px; min-height: 20px; }
    .self { justify-content: flex-end; }
    .authors { display: flex; gap: 4px; line-height: 20px; }
    .continuation { padding-top: 0px; }
  `,
})
export class ActivityEntryComponent {
  readonly entry = input.required<ActivityEntry>();
  readonly avatarType = UserAvatarType.OTHER;
  readonly source = input.required<ActivitySource>();
  readonly change = output<ActivityResult>();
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
      if (binding.aborted || !input.facts.length) return;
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
