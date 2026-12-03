import {
  ChangeDetectionStrategy,
  Component,
  Injectable,
  OnDestroy,
  inject,
  signal,
} from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { UploadDetailDialogComponent } from '../app/components/upload-detail-dialog/upload-detail-dialog.component';
import {
  BrowserSendFiles,
  SendAttachmentUnavailableError,
} from '../app/services/browser-send-files.service';
import {
  MediaTransferService,
  type UploadTaskEvent,
} from '../app/services/media-transfer.service';
import { RouteService } from '../app/services/route.service';
import { SendingTaskPresentation } from '../app/services/sending-task-presentation.service';
import type { SendingTask } from '../app/services/thread-send-outbox.service';
import type { StoredSendFile } from '../app/services/send-outbox-storage';

const previewImage = new File(
  [
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="#245c78"/><circle cx="115" cy="32" r="16" fill="#ffd980"/><path d="M0 120 55 38 110 120Z" fill="#80c7ac"/></svg>',
  ],
  'Landscape.svg',
  { type: 'image/svg+xml' },
);
const previewImagePath = 'showcase-landscape';

@Injectable()
class TransferPreviewInputs implements OnDestroy {
  readonly tasks = signal<SendingTask[]>([upload('sending', 262144)]);
  readonly events = new BehaviorSubject<UploadTaskEvent>({
    type: 'snapshot',
    tasks: this.tasks(),
  });
  readonly action = signal('none');
  readonly hold = signal(false);
  readonly pending = signal(false);
  private settle?: (failed: boolean) => void;

  request(operation: string, id: string): Promise<void> {
    this.action.set(`${operation} ${id}`);
    if (!this.hold()) return Promise.resolve();
    this.finish(false);
    this.pending.set(true);
    return new Promise<void>((resolve, reject) => {
      this.settle = (failed) =>
        failed ? reject(new Error('Preview action rejected')) : resolve();
    });
  }

  finish(failed: boolean) {
    this.settle?.(failed);
    this.settle = undefined;
    this.pending.set(false);
  }

  show(next: SendingTask[]) {
    this.finish(false);
    this.tasks.set(next);
    this.events.next({ type: 'snapshot', tasks: next });
  }

  ngOnDestroy() {
    this.finish(false);
    this.events.complete();
  }
}

function upload(phase: 'sending' | 'failed', loaded: number): SendingTask {
  return {
    task: {
      clientMessageId: 'upload-1',
      threadId: 1,
      item: {
        type: 'FILE',
        file: {
          partId: 'part-1',
          name: 'Notes.pdf',
          mimeType: 'application/pdf',
          path: 'local-preview',
          size: 1048576,
        },
      },
    },
    execution: {
      kind: 'attachment',
      phase,
      loaded,
      total: 1048576,
      startedAt: 1,
      failure: phase === 'failed' ? { kind: 'interrupted' } : null,
    },
  };
}

const textTask: SendingTask = {
  task: {
    clientMessageId: 'message-1',
    threadId: 1,
    item: { type: 'PURE_TEXT', content: 'A message still being sent.' },
  },
  execution: { kind: 'message', phase: 'sending' },
};

@Component({
  selector: 'app-transfer-scene',
  imports: [UploadDetailDialogComponent],
  providers: [
    TransferPreviewInputs,
    {
      provide: MediaTransferService,
      useFactory: () => {
        const preview = inject(TransferPreviewInputs);
        return {
          watchThread: () => preview.events.asObservable(),
          canSendCompleted: () => false,
          discard: (id: string) => preview.request('cancel', id),
          sendCompleted: (id: string) => preview.request('send', id),
        };
      },
    },
    {
      provide: BrowserSendFiles,
      useValue: {
        resolve: (file: StoredSendFile) => {
          if (file.path === previewImagePath) return previewImage;
          throw new SendAttachmentUnavailableError();
        },
      },
    },
    {
      provide: SendingTaskPresentation,
      useFactory: () => {
        const preview = inject(TransferPreviewInputs);
        return {
          snapshot: () => ({
            messages: preview
              .tasks()
              .filter((task) => task.execution.kind === 'message'),
          }),
        };
      },
    },
    {
      provide: RouteService,
      useFactory: () => {
        const preview = inject(TransferPreviewInputs);
        return { closeDlg: () => preview.action.set('close') };
      },
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button type="button" (click)="show([uploadTask])">Uploading file</button>
      <button type="button" (click)="show([failedTask])">Failed upload</button>
      <button type="button" (click)="show([imageTask])">
        Local image preview
      </button>
      <button type="button" (click)="show([textTask])">Sending message</button>
      <button type="button" (click)="show([])">No active transfers</button>
      <button
        type="button"
        [attr.aria-pressed]="preview.hold()"
        (click)="preview.hold.set(!preview.hold())"
      >
        Hold transfer actions
      </button>
      <button
        type="button"
        [disabled]="!preview.pending()"
        (click)="preview.finish(false)"
      >
        Resolve held action
      </button>
      <button
        type="button"
        [disabled]="!preview.pending()"
        (click)="preview.finish(true)"
      >
        Reject held action
      </button>
    </div>
    <p>
      Real transfer dialog over a fixed snapshot and a bundled image fixture. No
      upload, socket, or user file access is started. Actions are recorded
      instead of executed.
    </p>
    <div class="panel">
      <app-upload-detail-dialog
        [threadId]="1"
        [messageActions]="messageActions"
      />
    </div>
    <output aria-live="polite">Transfer action: {{ action() }}</output>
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
    .panel {
      max-width: 420px;
      height: 520px;
      overflow: auto;
      border: 1px solid var(--app-border);
      border-radius: 12px;
    }
    output {
      display: block;
      margin-top: 12px;
    }
  `,
})
export class TransferSceneComponent {
  readonly preview = inject(TransferPreviewInputs);
  readonly action = this.preview.action;
  readonly uploadTask = upload('sending', 262144);
  readonly failedTask = upload('failed', 131072);
  readonly imageTask: SendingTask = {
    ...upload('sending', 0),
    task: {
      clientMessageId: 'upload-1',
      threadId: 1,
      item: {
        type: 'IMAGE',
        file: {
          partId: 'image-1',
          name: previewImage.name,
          mimeType: previewImage.type,
          path: previewImagePath,
          size: previewImage.size,
        },
      },
    },
    execution: {
      kind: 'attachment',
      phase: 'sending',
      loaded: 0,
      total: previewImage.size,
      startedAt: 1,
      failure: null,
    },
  };
  readonly textTask = textTask;
  readonly messageActions = {
    cancel: (id: string) => this.preview.request('cancel', id),
    retry: (id: string) => this.preview.request('retry', id),
  };
  show(next: SendingTask[]) {
    this.preview.show(next);
  }
}
