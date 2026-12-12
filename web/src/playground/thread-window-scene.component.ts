import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injectable,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { EMPTY, of } from 'rxjs';
import { ThreadListComponent } from '../app/components/thread-list/thread-list.component';
import { ComposerDraftService } from '../app/services/composer-draft.service';
import { ConversationListService } from '../app/services/conversation-list.service';
import { ConversationLoadStatus } from '../app/services/conversation-load-status';
import { DialogService } from '../app/services/dialog.service';
import type { ConversationItem } from '../app/services/model';
import { ProfileNamespaceRepository } from '../app/services/profile-namespace-store.service';

import { SendingTaskPresentation } from '../app/services/sending-task-presentation.service';
import { UnreadPresentation } from '../app/services/unread-presentation.service';
import { thread } from './fixtures';

const items = Array.from(
  { length: 40 },
  (_, index): ConversationItem => ({
    ...thread,
    threadId: index + 1,
    account: `peer-${index + 1}`,
    profile: { name: `Peer ${index + 1}`, bio: '', avatarDigest: null },
    threadFeedId: 40 - index,
    visible: true,
  }),
);

@Injectable()
class ThreadWindowInputs {
  readonly items = signal(items);
  readonly status = signal<ConversationLoadStatus>(
    ConversationLoadStatus.READY,
  );
  readonly error = signal('Preview: conversation list unavailable');
  readonly activeThreadId = signal<number | null>(null);
  readonly retries = signal(0);
  load() {
    // Record the presentation request without loading a repository.
    this.retries.update((value) => value + 1);
  }
}

@Component({
  selector: 'app-thread-window-scene',
  imports: [ThreadListComponent],
  providers: [
    ThreadWindowInputs,
    { provide: ConversationListService, useExisting: ThreadWindowInputs },
    {
      provide: SendingTaskPresentation,
      useValue: {
        forThread: () => ({
          messageCount: 0,
          uploadCount: 0,
          failedCount: 0,
          publishedSeq: 0,
          previewSeq: 0,
          unavailable: false,
        }),
      },
    },
    { provide: ComposerDraftService, useValue: { get: () => undefined } },
    {
      provide: UnreadPresentation,
      useValue: { suppresses: () => false, report: () => {}, clear: () => {} },
    },
    { provide: DialogService, useValue: { popupDlg: () => {} } },
    {
      provide: ProfileNamespaceRepository,
      useValue: { resolve: () => EMPTY, watch: () => of(null) },
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button type="button" (click)="scroll()">Scroll virtual window</button>
      <button type="button" (click)="pinSnapshot(true)">
        Show pinned last peer
      </button>
      <button type="button" (click)="pinSnapshot(false)">
        Unpin last peer
      </button>
      <button type="button" (click)="inputs.status.set('READY')">
        Ready list
      </button>
      <button type="button" (click)="inputs.status.set('LOADING')">
        Loading list
      </button>
      <button type="button" (click)="inputs.status.set('ERROR')">
        Failed list
      </button>
      <label
        >Search conversations
        <input
          #search
          type="search"
          [value]="query()"
          (input)="query.set(search.value)"
        />
      </label>
    </div>
    <p>
      Real ThreadListComponent and CDK viewport. The conversation source is a
      fixed list with manually selected loading states. Retry only records the
      request; it does not load or sync conversation state.
    </p>
    <div #frame class="frame"><app-thread-list [searchText]="query()" /></div>
    <output aria-live="polite">Retry requests: {{ inputs.retries() }}</output>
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
    input,
    label,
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
    .frame {
      height: 288px;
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
export class ThreadWindowSceneComponent {
  readonly inputs = inject(ThreadWindowInputs);
  readonly query = signal('');
  private readonly frame = viewChild.required<ElementRef<HTMLElement>>('frame');
  pinSnapshot(pinned: boolean) {
    this.query.set('');
    this.inputs.status.set('READY');
    const last = { ...items[items.length - 1], pinned };
    this.inputs.items.set(
      pinned ? [last, ...items.slice(0, -1)] : [...items.slice(0, -1), last],
    );
    const viewport = this.frame().nativeElement.querySelector<HTMLElement>(
      '.thread-list-viewport',
    );
    if (pinned && viewport) {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event('scroll'));
    }
  }

  scroll() {
    const viewport = this.frame().nativeElement.querySelector<HTMLElement>(
      '.thread-list-viewport',
    );
    if (!viewport) return;
    viewport.scrollTop = 1800;
    viewport.dispatchEvent(new Event('scroll'));
  }
}
