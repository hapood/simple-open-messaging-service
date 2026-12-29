import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { ThreadListItemComponent } from '../app/components/thread-list/thread-list-item.component';
import type { ConversationItem } from '../app/services/model';
import { mergeThreadItems } from '../app/services/thread-list-order';
import { thread } from './fixtures';

function row(id: number, name: string, feed: number): ConversationItem {
  return {
    ...thread,
    threadId: id,
    account: name.toLowerCase(),
    profile: { name, bio: '', avatarDigest: null },
    threadFeedId: feed,
    threadOrderId: feed,
    pinned: false,
    pinnedAt: null,
    visible: true,
  };
}

@Component({
  selector: 'app-thread-order-scene',
  imports: [ThreadListItemComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button type="button" (click)="pinSam()">Pin Sam</button>
      <button type="button" (click)="activity()">New activity on Jordan</button>
      <button type="button" (click)="reset()">Reset order</button>
    </div>
    <p>
      Production row components ordered by mergeThreadItems. This is list
      ordering, not the virtual scroll viewport or conversation service.
    </p>
    <div class="rows">
      @for (item of items(); track item.threadId) {
        <app-thread-list-item
          [thread]="item"
          [name]="item.profile?.name ?? item.account"
          preview="Ordered by the production thread merge."
          time="10:24"
          [unreadCount]="0"
        />
      }
    </div>
    <output aria-live="polite">{{ names() }}</output>
  `,
  styles: `
    :host {
      display: block;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    button,
    p,
    output {
      line-height: 20px;
    }
    button {
      font: inherit;
      padding: 8px 12px;
      border: 1px solid var(--app-border);
      border-radius: 8px;
      background: var(--app-surface);
      color: var(--app-text);
      cursor: pointer;
    }
    p {
      color: var(--app-text-muted);
    }
    .rows {
      border: 1px solid var(--app-border);
      border-radius: 12px;
      overflow: hidden;
    }
    output {
      display: block;
      margin-top: 12px;
    }
  `,
})
export class ThreadOrderSceneComponent {
  readonly items = signal(initial());
  names() {
    return this.items()
      .map((item) => item.profile?.name ?? item.account)
      .join(', ');
  }
  pinSam() {
    const sam = this.items().find((item) => item.threadId === 2);
    if (!sam) return;
    this.items.set(
      mergeThreadItems(this.items(), [
        { ...sam, pinned: true, pinnedAt: 1735728000000 },
      ]),
    );
  }
  activity() {
    const jordan = this.items().find((item) => item.threadId === 4);
    if (!jordan) return;
    this.items.set(
      mergeThreadItems(this.items(), [
        { ...jordan, threadFeedId: 50, threadOrderId: 50 },
      ]),
    );
  }
  reset() {
    this.items.set(initial());
  }
}

function initial(): ConversationItem[] {
  return [
    row(1, 'Alex', 40),
    row(2, 'Sam', 30),
    row(3, 'Robin', 20),
    row(4, 'Jordan', 10),
  ];
}
