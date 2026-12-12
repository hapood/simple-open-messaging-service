import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injectable,
  OnDestroy,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { DIALOG_REF } from '../../app/services/dialog-lifecycle';
import { UploadFixtureTickets } from '../upload-task-fixture';

import type {
  ContactCardMessageItem,
  FileMessageItem,
  MediaMessageItem,
  TextMessageItem,
} from '../../app/components/message-cards/chat-item';

import { ContactPickerDialogComponent } from '../../app/components/contact-picker-dialog/contact-picker-dialog.component';

import { HomeHeaderComponent } from '../../app/components/home-header/home-header.component';
import { ThreadListItemComponent } from '../../app/components/thread-list/thread-list-item.component';

import { ConfirmDialogComponent } from '../../app/components/confirm-dialog/confirm-dialog.component';
import { AppIconType } from '../../app/components/icon/model';
import { MessageThreadComponent } from '../../app/components/message-thread/friend-message.component';
import { UploadDetailDialogComponent } from '../../app/components/upload-detail-dialog/upload-detail-dialog.component';
import { BrowserSendFiles } from '../../app/services/browser-send-files.service';
import {
  PopupType,
  type ConfirmDialogResult,
} from '../../app/services/dialog-contracts';
import { DialogService } from '../../app/services/dialog.service';
import {
  MediaTransferService,
  type UploadTaskEvent,
} from '../../app/services/media-transfer.service';
import type { ConversationItem } from '../../app/services/model';
import { ProfileRepository } from '../../app/services/profile-store.service';
import { SendingTaskPresentation } from '../../app/services/sending-task-presentation.service';
import {
  ThreadSendOutbox,
  type SendingTask,
} from '../../app/services/thread-send-outbox.service';
import { thread as baseThread } from '../fixtures';
import {
  playgroundAvatars,
  playgroundProfileRepository,
} from '../playground-avatars';
import { showcaseProviders } from '../showcase-providers';
import { ShowcaseRuntime } from '../showcase-runtime';

export type UploadDemoMode = 'merged' | 'background' | 'manage' | 'separate';

interface ThreadRowFixture {
  readonly item: ConversationItem;
  readonly name: string;
  readonly preview: string;
  readonly time: string;
  readonly unreadCount: number;
}

function makeThread(
  id: number,
  name: string,
  bio: string,
  preview: string,
  time: string,
  unreadCount = 0,
  lastMessageSeq = 10,
): ThreadRowFixture {
  const hasAvatar = Boolean(playgroundAvatars[name.toLowerCase()]);
  const item: ConversationItem = {
    ...baseThread,
    type: 'P2P',
    threadId: id,
    account: name,
    profileRev: hasAvatar ? 1 : 0,
    profile: { name, bio, avatarDigest: null },
    unreadCount,
    lastMessageSeq,
    visible: true,
  };
  return { item, name, preview, time, unreadCount };
}

const BASE_THREAD_ROWS: readonly ThreadRowFixture[] = [
  makeThread(
    1,
    'Maya',
    'Product & scroll kernel',
    'Can you send over the latest release notes?',
    '10:22',
    0,
    10,
  ),
  makeThread(
    2,
    'Design & Core',
    '',
    'Liam: Just pushed the latest build to staging.',
    '10:18',
    2,
    5,
  ),
  makeThread(
    3,
    'Noah',
    '',
    'Federation sync recovered cleanly after reboot.',
    '09:45',
    0,
    3,
  ),
  makeThread(
    4,
    'Robin',
    '',
    'Let us review the Android wake-up logs tomorrow.',
    'Yesterday',
    0,
    2,
  ),
];

function demoScene(seed: number): string {
  const skies = [
    '#7eb6d9',
    '#f2c14e',
    '#d9785a',
    '#8fb996',
    '#6d7eb8',
    '#e7a3b8',
    '#5f8f8a',
    '#c4b18a',
  ];
  const hills = [
    '#2f6f4e',
    '#8a5a2b',
    '#3d4c7a',
    '#b85c38',
    '#245c4a',
    '#6b4c7a',
    '#1f4e5f',
    '#7a6240',
  ];
  const sky = skies[seed % skies.length];
  const hill = hills[seed % hills.length];
  const sun = seed % 2 === 0 ? '#fff4c2' : '#ffe08a';
  return (
    'data:image/svg+xml,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420"><rect width="640" height="420" fill="${sky}"/><circle cx="${80 + seed * 60}" cy="70" r="28" fill="${sun}"/><path d="M0 420 L${120 + seed * 20} 210 L320 420 Z" fill="${hill}"/><path d="M180 420 L420 180 L640 420 Z" fill="${hill}" opacity="0.8"/></svg>`,
    )
  );
}

const DEMO_SCENES = [0, 1, 2, 3, 4, 5, 6, 7].map(demoScene);

function makeTextMsg(
  id: number,
  sender: string,
  text: string,
  time: string,
  isSelf = false,
): TextMessageItem {
  const key = isSelf ? 'alice' : sender.toLowerCase();
  return {
    type: 'msg',
    contentType: 'PURE_TEXT',
    msgId: id,
    creator: key,
    isSelf,
    name: isSelf ? 'Alice' : sender,
    sender: {
      kind: 'snapshot',
      name: isSelf ? 'Alice' : sender,
      imageUrl: playgroundAvatars[key] ?? null,
      account: isSelf ? 'Alice' : sender,
      domainSource: { type: 'namespace', namespaceId: 0 },
    },
    senderDisplayContext: 'direct',
    text,
    time,
    createdAtMs: 1735727040000 + id * 1000,
    images: null,
    file: null,
  };
}

const HISTORY_MESSAGES: readonly TextMessageItem[] = [
  makeTextMsg(
    101,
    'Maya',
    'The staging notes from last night are in the shared folder.',
    '09:40',
  ),
  makeTextMsg(
    102,
    'Alice',
    'I saw them. The migration section still needs the rollback steps.',
    '09:42',
    true,
  ),
  makeTextMsg(
    103,
    'Maya',
    'Can you add those before we tag the release?',
    '09:44',
  ),
  makeTextMsg(
    104,
    'Alice',
    'Already drafting them. I will send the PDF once it is clean.',
    '09:46',
    true,
  ),
  makeTextMsg(
    105,
    'Maya',
    'Perfect. Screenshots of the new header would help too.',
    '09:48',
  ),
  makeTextMsg(
    106,
    'Alice',
    'I will grab those after the scroll check.',
    '09:50',
    true,
  ),
  makeTextMsg(
    107,
    'Maya',
    'No rush on the screenshots if the notes are ready first.',
    '09:52',
  ),
  makeTextMsg(108, 'Alice', 'Notes first, then the album.', '09:54', true),
  makeTextMsg(
    1,
    'Maya',
    'Morning! Did the build finish on the staging runner?',
    '10:12',
    false,
  ),
  makeTextMsg(
    2,
    'Alice',
    'Yep, all checks passed about ten minutes ago.',
    '10:13',
    true,
  ),
  makeTextMsg(
    3,
    'Maya',
    'Nice. We should double-check the migration notes before tagging.',
    '10:15',
    false,
  ),
  makeTextMsg(
    4,
    'Alice',
    'I cleaned up the changelog and added the upgrade steps.',
    '10:17',
    true,
  ),
  makeTextMsg(
    5,
    'Maya',
    'Awesome, that will save everyone a lot of guesswork.',
    '10:19',
    false,
  ),
  makeTextMsg(
    6,
    'Maya',
    'Can you send over the latest release notes and screenshots?',
    '10:22',
    false,
  ),
];

// Fixture sequences follow chronological order, like persisted production history.
const ORDERED_HISTORY_MESSAGES = HISTORY_MESSAGES.map((message, index) => ({
  ...message,
  msgId: index + 1,
}));

const SEPARATE_PHOTO_COUNT = 6;

function albumImage(index: number) {
  return {
    kind: 'image' as const,
    src: DEMO_SCENES[index],
    w: index % 3 === 0 ? 480 : 640,
    h: index % 3 === 0 ? 640 : 420,
    name: `release-preview-${index + 1}.png`,
    size: 900_000 + index * 80_000,
    mimeType: 'image/png',
    msgId: 901 + index,
    senderName: 'Alice',
    sentAt: 1735727040000,
  };
}

function makeSingleImageMsg(index: number): MediaMessageItem {
  const image = albumImage(index);
  return {
    type: 'msg',
    contentType: 'IMAGE',
    msgId: image.msgId,
    creator: 'alice',
    isSelf: true,
    name: 'Alice',
    sender: {
      kind: 'snapshot',
      name: 'Alice',
      imageUrl: playgroundAvatars['alice'] ?? null,
      account: 'Alice',
      domainSource: { type: 'namespace', namespaceId: 0 },
    },
    senderDisplayContext: 'direct',
    text: '',
    time: '10:24',
    createdAtMs: 1735727040000 + image.msgId * 1000,
    file: null,
    images: [image],
  };
}

function makeAlbumMsg(
  id: number,
  count = DEMO_SCENES.length,
): MediaMessageItem {
  const images = Array.from({ length: count }, (_, index) => albumImage(index));
  return {
    type: 'msg',
    contentType: images.length > 1 ? 'GALLERY' : 'IMAGE',
    msgId: id,
    creator: 'alice',
    isSelf: true,
    name: 'Alice',
    sender: {
      kind: 'snapshot',
      name: 'Alice',
      imageUrl: playgroundAvatars['alice'] ?? null,
      account: 'Alice',
      domainSource: { type: 'namespace', namespaceId: 0 },
    },
    senderDisplayContext: 'direct',
    text: '',
    time: '10:24',
    createdAtMs: 1735727040000 + id * 1000,
    file: null,
    images,
  };
}

function makeContactCard(id: number): ContactCardMessageItem {
  return {
    type: 'msg',
    contentType: 'CONTACT_CARD',
    msgId: id,
    creator: 'alice',
    isSelf: true,
    name: 'Alice',
    sender: {
      kind: 'snapshot',
      name: 'Alice',
      imageUrl: playgroundAvatars['alice'] ?? null,
      account: 'Alice',
      domainSource: { type: 'namespace', namespaceId: 0 },
    },
    senderDisplayContext: 'direct',
    text: JSON.stringify({
      account: 'Noah',
      domain: 'soms.example',
      publicKey: 'demo-noah-public-key',
      displayName: 'Noah',
      bio: 'Federation sync',
      avatar: playgroundAvatars['noah'],
    }),
    time: '10:25',
    createdAtMs: 1735727040000 + id * 1000,
    images: null,
    file: null,
  };
}

function makeFileMsg(
  id: number,
  name: string,
  size: number,
  mimeType = 'application/pdf',
): FileMessageItem {
  return {
    type: 'msg',
    contentType: 'FILE',
    msgId: id,
    creator: 'alice',
    isSelf: true,
    name: 'Alice',
    sender: {
      kind: 'snapshot',
      name: 'Alice',
      imageUrl: playgroundAvatars['alice'] ?? null,
      account: 'Alice',
      domainSource: { type: 'namespace', namespaceId: 0 },
    },
    senderDisplayContext: 'direct',
    text: '',
    time: '10:24',
    createdAtMs: 1735727040000 + id * 1000,
    images: null,
    file: {
      name,
      size,
      url: '',
      mimeType,
    },
  };
}

@Injectable()
class DemoConfirmBridge {
  readonly selectedContact = signal<
    import('../../app/services/model').ContactCardPreview | null
  >(null);
  readonly uploadDetails = signal<{
    threadId: number;
    messageActions: {
      cancel(cid: string): Promise<void>;
      retry(cid: string): Promise<void>;
    };
  } | null>(null);
  readonly confirmation = signal<Record<string, unknown> | null>(null);
  private confirmationResult?: (
    result: ConfirmDialogResult | undefined,
  ) => void;
  openConfirmation(
    inputs: Record<string, unknown>,
    result?: (value: ConfirmDialogResult | undefined) => void,
  ): void {
    this.confirmationResult?.(undefined);
    this.confirmation.set(inputs);
    this.confirmationResult = result;
  }
  closeConfirmation(result: ConfirmDialogResult | undefined): void {
    const callback = this.confirmationResult;
    this.confirmationResult = undefined;
    this.confirmation.set(null);
    callback?.(result);
  }
  reset(): void {
    this.selectedContact.set(null);
    this.closeConfirmation(undefined);
    this.uploadDetails.set(null);
  }
}

@Injectable()
class DemoUploadTransferState {
  readonly tickets = new UploadFixtureTickets();
  readonly uploadCount = signal(0);
  readonly publishedSeq = signal(10);
  readonly previewSeq = signal(10);
  readonly tasks = signal<SendingTask[]>([]);
  readonly events = new BehaviorSubject<UploadTaskEvent>({
    type: 'snapshot',
    tasks: [],
  });

  setTasks(next: SendingTask[]): void {
    this.tasks.set(next);
    this.uploadCount.set(
      next.filter((row) => row.execution.phase === 'sending').length,
    );
    this.events.next({ type: 'snapshot', tasks: next });
  }

  private matchesFile(row: SendingTask, filename: string): boolean {
    const item = row.task.item;
    if (item.type === 'GALLERY')
      return item.files.some((file) => file.name === filename);
    return 'file' in item && item.file.name === filename;
  }

  execute(cid: string): void {
    const row = this.tasks().find((row) => row.task.clientMessageId === cid);
    if (!row || row.execution.kind !== 'attachment')
      throw new Error('No admitted attachment task');
    const item = row.task.item;
    const size =
      row.execution.total > 0
        ? row.execution.total
        : item.type === 'GALLERY'
          ? item.files.reduce((sum, file) => sum + file.size, 0)
          : 'file' in item
            ? item.file.size
            : 0;
    this.setTasks(
      this.tasks().map((current) =>
        current.task.clientMessageId === cid &&
        current.execution.kind === 'attachment'
          ? {
              ...current,
              execution: {
                ...current.execution,
                phase: 'sending',
                total: size,
                failure: null,
                startedAt: current.execution.startedAt || Date.now(),
              },
            }
          : current,
      ),
    );
  }

  updateProgress(loaded: number, total: number): void {
    this.setTasks(
      this.tasks().map((row) =>
        row.execution.kind === 'attachment'
          ? {
              ...row,
              execution: { ...row.execution, loaded, total },
            }
          : row,
      ),
    );
  }

  updateFileProgress(filename: string, loaded: number, total: number): void {
    this.setTasks(
      this.tasks().map((row) =>
        row.execution.kind === 'attachment' && this.matchesFile(row, filename)
          ? {
              ...row,
              execution: { ...row.execution, loaded, total },
            }
          : row,
      ),
    );
  }

  failFile(filename: string, loaded?: number): void {
    this.setTasks(
      this.tasks().map((row) =>
        row.execution.kind === 'attachment' && this.matchesFile(row, filename)
          ? {
              ...row,
              execution: {
                ...row.execution,
                phase: 'failed',
                loaded: loaded ?? row.execution.loaded,
                failure: { kind: 'interrupted' },
              },
            }
          : row,
      ),
    );
  }

  complete(filename: string, seq: number): boolean {
    const cid = this.tickets.take(filename);
    const row = this.tasks().find((task) => task.task.clientMessageId === cid);
    if (!row) return false;
    this.setTasks(
      this.tasks().filter(
        (task) => task.task.clientMessageId !== row.task.clientMessageId,
      ),
    );
    this.publishedSeq.set(seq);
    this.previewSeq.set(seq);
    return true;
  }

  reset(): void {
    this.tickets.clear();
    this.publishedSeq.set(10);
    this.previewSeq.set(10);
    this.setTasks([]);
  }
}

@Component({
  selector: 'app-upload-showcase',
  imports: [
    MessageThreadComponent,
    ContactPickerDialogComponent,

    ThreadListItemComponent,
    HomeHeaderComponent,
    UploadDetailDialogComponent,
    ConfirmDialogComponent,
  ],
  providers: [
    ...showcaseProviders,
    DemoUploadTransferState,
    DemoConfirmBridge,
    {
      provide: SendingTaskPresentation,
      useFactory: (state: DemoUploadTransferState) => ({
        snapshot: () => ({
          messages: [],
          uploads: state.tasks(),
          failures: [],
        }),
        forThread: (threadId: number) => {
          const uploads = threadId === 1 ? state.tasks() : [];
          const failedCount = uploads.filter(
            (row) => row.execution.phase === 'failed',
          ).length;
          return {
            messages: [],
            uploads,
            publishedSeq: threadId === 1 ? state.publishedSeq() : 0,
            previewSeq: threadId === 1 ? state.previewSeq() : 0,
            unavailable: false,
            failedCount,
            messageCount: 0,
            uploadCount: threadId === 1 ? state.uploadCount() : 0,
          };
        },
      }),
      deps: [DemoUploadTransferState],
    },
    {
      provide: MediaTransferService,
      useFactory: (state: DemoUploadTransferState) => ({
        discard: async (clientMessageId: string) => {
          state.setTasks(
            state
              .tasks()
              .filter((row) => row.task.clientMessageId !== clientMessageId),
          );
        },
        executeWeb: async (task: SendingTask['task']) =>
          state.execute(task.clientMessageId),
        latestRequest: () => undefined,
        uploadTaskEvents: () => state.events.asObservable(),
        watchThread: () => state.events.asObservable(),
        cancelUpload: async (clientMessageId: string) => {
          state.setTasks(
            state
              .tasks()
              .filter((t) => t.task.clientMessageId !== clientMessageId),
          );
        },
        retryUpload: async (cid: string) => state.execute(cid),
        canSendCompleted: (cid: string) =>
          state.tasks().find((t) => t.task.clientMessageId === cid)?.task.item
            .type === 'GALLERY',
      }),
      deps: [DemoUploadTransferState],
    },
    {
      provide: ThreadSendOutbox,
      useFactory: (state: DemoUploadTransferState) => ({
        enqueue: async (task: SendingTask['task']) => {
          state.tickets.admit(task);
          state.setTasks([
            ...state.tasks(),
            {
              task,
              execution: {
                kind: 'attachment',
                phase: 'sending',
                loaded: 0,
                total: 0,
                startedAt: Date.now(),
                failure: null,
              },
            },
          ]);
        },
        confirmPublished: async (receipt: { clientMessageId: string }) => {
          state.setTasks(
            state
              .tasks()
              .filter(
                (row) => row.task.clientMessageId !== receipt.clientMessageId,
              ),
          );
        },
        setPhase: (cid: string, phase: SendingTask['execution']['phase']) => {
          state.setTasks(
            state
              .tasks()
              .map((row) =>
                row.task.clientMessageId === cid
                  ? { ...row, execution: { ...row.execution, phase } }
                  : row,
              ),
          );
        },
        retry: async (cid: string) => {
          const row = state
            .tasks()
            .find((item) => item.task.clientMessageId === cid);
          if (!row || row.execution.phase !== 'failed') return null;
          state.setTasks(
            state.tasks().map((item) =>
              item.task.clientMessageId === cid &&
              item.execution.kind === 'attachment'
                ? {
                    ...item,
                    execution: {
                      ...item.execution,
                      phase: 'sending',
                      failure: null,
                    },
                  }
                : item,
            ),
          );
          return row.task;
        },
        remove: async (cid: string) => {
          state.setTasks(
            state.tasks().filter((row) => row.task.clientMessageId !== cid),
          );
        },
        get: (cid: string) =>
          state.tasks().find((row) => row.task.clientMessageId === cid),
      }),
      deps: [DemoUploadTransferState],
    },
    BrowserSendFiles,
    {
      provide: DialogService,
      useFactory: (bridge: DemoConfirmBridge) => ({
        dlgList: () => [],
        back: () => {},
        popupDlg: (
          type: unknown,
          inputs: {
            threadId: number;
            messageActions: {
              cancel(cid: string): Promise<void>;
              retry(cid: string): Promise<void>;
            };
          },
          result?: (value: ConfirmDialogResult | undefined) => void,
        ) => {
          if (type === PopupType.CONFIRM)
            bridge.openConfirmation(inputs, result);
          else if (type === PopupType.UPLOAD_DETAIL)
            bridge.uploadDetails.set(inputs);
        },
      }),
      deps: [DemoConfirmBridge],
    },
    {
      provide: DIALOG_REF,
      useFactory: (bridge: DemoConfirmBridge) => ({
        close: (
          result?:
            | ConfirmDialogResult
            | import('../../app/services/model').ContactCardPreview,
        ) => {
          if (result && !('action' in result)) {
            bridge.selectedContact.set(result);
          } else if (bridge.confirmation()) {
            bridge.closeConfirmation(result);
          } else {
            bridge.uploadDetails.set(null);
          }
        },
      }),
      deps: [DemoConfirmBridge],
    },
    {
      provide: ProfileRepository,
      useValue: playgroundProfileRepository,
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './upload-showcase.component.scss',
  template: `
    <div
      class="phone-frame"
      data-show-self-avatar="true"
      aria-label="Interactive file upload preview"
    >
      <div class="status-bar" aria-hidden="true">
        <span class="status-bar__time">10:24</span>
        <span class="status-bar__signals">5G · 100%</span>
      </div>

      <div #screenEl class="screen">
        <!-- Thread List View -->
        <div
          class="view view--list"
          [class.view--hidden]="view() !== 'list'"
          [attr.aria-hidden]="view() !== 'list'"
        >
          <div class="header-slot" inert>
            <app-home-header />
          </div>
          <div class="thread-list" inert>
            @for (row of threadRows(); track row.item.threadId) {
              <app-thread-list-item
                [thread]="row.item"
                [name]="row.name"
                [preview]="row.preview"
                [time]="row.time"
                [unreadCount]="row.unreadCount"
                [active]="false"
                [uploadCount]="row.item.threadId === 1 ? listUploadCount() : 0"
                [publishedSeq]="
                  row.item.threadId === 1 ? listPublishedSeq() : 0
                "
                [failedCount]="0"
              />
            }
          </div>
        </div>

        <!-- Chat View -->
        <div
          class="view view--chat"
          [class.view--active]="view() === 'chat'"
          [attr.aria-hidden]="view() !== 'chat'"
        >
          <app-message-thread [workspaceActive]="isActive"
            [threadId]="1"
            [userMsgTrd]="threadRows()[0].item"
            [nativeComposerActive]="view() === 'chat'"
          />
        </div>

        <!-- Production Upload Detail Dialog -->
        <div
          class="view view--detail"
          [class.view--active]="detailOpen() && !!confirmBridge.uploadDetails()"
          [attr.aria-hidden]="
            !(detailOpen() && !!confirmBridge.uploadDetails())
          "
        >
          @if (detailOpen() && confirmBridge.uploadDetails(); as details) {
            <app-upload-detail-dialog
              [threadId]="details.threadId"
              [messageActions]="details.messageActions"
            />
          }
        </div>

        <!-- Tap Indicator -->
        @if (tapPos(); as pos) {
          <span
            class="tap-dot"
            [style.left.px]="pos.x"
            [style.top.px]="pos.y"
            aria-hidden="true"
          ></span>
        }
      </div>

      @if (contactPickerOpen()) {
        <div class="confirm-layer">
          <app-contact-picker-dialog />
        </div>
      }

      @if (confirmBridge.confirmation()) {
        <div class="confirm-layer">
          <app-confirm-dialog
            [icon]="AppIconType.ATTACHMENTS"
            titleKey="chat.multiSend.title"
            messageKey="chat.multiSend.message"
            confirmKey="chat.multiSend.combined"
            cancelKey="chat.multiSend.separate"
            [messageParams]="{ count: combineCount() }"
          />
        </div>
      }

      <!-- Whole-device frosted veil for OS file picker step -->
      @if (pickerCaption(); as caption) {
        <div class="device-blur-veil" role="status" aria-live="polite">
          <p class="device-blur-veil__text">{{ caption }}</p>
        </div>
      }
    </div>
  `,
})
export class UploadShowcaseComponent implements AfterViewInit, OnDestroy {
  readonly isActive = () => true;
  readonly AppIconType = AppIconType;
  readonly mode = input<UploadDemoMode>('merged');
  /** Interactions page replays itself. Home advances to the next demo instead. */
  readonly loop = input(true);
  readonly finished = output<void>();

  private readonly state = inject(DemoUploadTransferState);
  readonly listUploadCount = computed(() => this.state.uploadCount());
  readonly listPublishedSeq = computed(() => this.state.publishedSeq());
  readonly confirmBridge = inject(DemoConfirmBridge);
  private readonly productionThread = viewChild(MessageThreadComponent);
  private readonly runtime = inject(ShowcaseRuntime);
  private previousRows: readonly import('../../app/components/message-cards/chat-item').ChatItemData[] =
    [];
  private initialized = false;
  private readonly replayRevision = signal(0);
  private appliedReplayRevision = -1;
  // Scripted clicks target the real composer; the host does not own editor state.
  private chatInput() {
    return {
      attachOpen: {
        set: (open: boolean) => {
          const button =
            this.screenEl()?.nativeElement.querySelector<HTMLElement>(
              '.ci-attach',
            );
          if (button && button.getAttribute('aria-expanded') !== String(open))
            button.click();
        },
      },
      toggleAttach: () =>
        this.screenEl()
          ?.nativeElement.querySelector<HTMLElement>('.ci-attach')
          ?.click(),
    };
  }

  constructor() {
    effect(() => {
      const contact = this.confirmBridge.selectedContact();
      if (!contact) return;
      untracked(() => {
        this.confirmBridge.selectedContact.set(null);
        if (!this.contactPickerOpen()) return;
        this.contactPickerOpen.set(false);
        this.productionThread()?.onSendIntent({ kind: 'contact', ...contact });
      });
    });
    afterRenderEffect(() => {
      const revision = this.replayRevision();
      const thread = this.productionThread();
      const album = this.albumMsg();
      const contact = this.contactMsg();
      const rows = [
        ...ORDERED_HISTORY_MESSAGES,
        ...this.looseImages(),
        ...(album ? [album] : []),
        ...this.fileMsgs(),
        ...(contact ? [contact] : []),
      ];
      if (!thread) return;
      const reset =
        !this.initialized ||
        revision !== this.appliedReplayRevision ||
        this.previousRows.some((row, index) => row !== rows[index]);
      if (reset) {
        this.runtime.reset(this.threadRows()[0].item, rows);
        if (this.initialized) thread.reload();
        else thread.bind();
        this.initialized = true;
      } else {
        this.runtime.append(rows.slice(this.previousRows.length));
      }
      this.appliedReplayRevision = revision;
      this.previousRows = rows;
    });
  }
  private readonly screenEl = viewChild<ElementRef<HTMLElement>>('screenEl');

  readonly threadRows = signal<readonly ThreadRowFixture[]>(BASE_THREAD_ROWS);
  readonly view = signal<'chat' | 'list'>('chat');
  readonly detailOpen = signal(false);
  readonly pickerCaption = signal<string | null>(null);
  readonly combineCount = signal(8);
  readonly looseImages = signal<readonly MediaMessageItem[]>([]);
  readonly albumMsg = signal<MediaMessageItem | null>(null);
  readonly fileMsgs = signal<readonly FileMessageItem[]>([]);
  readonly contactMsg = signal<ContactCardMessageItem | null>(null);
  readonly contactPickerOpen = signal(false);
  readonly tapPos = signal<{ x: number; y: number } | null>(null);

  private runId = 0;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  ngAfterViewInit(): void {
    this.play(this.mode());
  }

  ngOnDestroy(): void {
    this.clearTimers();
    this.state.reset();
  }

  play(targetMode?: UploadDemoMode): void {
    const activeMode = targetMode ?? this.mode();
    this.runId += 1;
    const currentRun = this.runId;
    this.clearTimers();
    this.resetAll();

    if (activeMode === 'merged') {
      this.runMergedDemo(currentRun);
    } else if (activeMode === 'background') {
      this.runBackgroundDemo(currentRun);
    } else if (activeMode === 'separate') {
      this.runSeparateDemo(currentRun);
    } else {
      this.runManageDemo(currentRun);
    }
  }

  private resetAll(): void {
    this.replayRevision.update((revision) => revision + 1);
    this.view.set('chat');
    this.detailOpen.set(false);
    this.pickerCaption.set(null);
    this.combineCount.set(8);
    this.confirmBridge.reset();
    this.looseImages.set([]);
    this.albumMsg.set(null);
    this.fileMsgs.set([]);
    this.contactMsg.set(null);
    this.contactPickerOpen.set(false);
    this.tapPos.set(null);
    this.threadRows.set(BASE_THREAD_ROWS);
    this.chatInput()?.attachOpen.set(false);
    this.state.reset();
  }

  private runMergedDemo(run: number): void {
    // Operation 1: photos. Drawer -> Photo -> OS picker -> real combine/separate dialog.
    this.schedule(run, 650, () => this.tapPos.set({ x: 26, y: 640 }));
    this.schedule(run, 950, () => {
      this.tapPos.set(null);
      this.chatInput()?.toggleAttach();
    });
    this.schedule(run, 1750, () => this.tapPos.set({ x: 72, y: 520 }));
    this.schedule(run, 2050, () => {
      this.tapPos.set(null);
      this.chatInput()?.attachOpen.set(false);
      this.pickerCaption.set('You picked 8 photos from your device.');
    });
    this.schedule(run, 3400, () => {
      this.pickerCaption.set(null);
      this.choosePhotos(8);
    });
    this.schedule(run, 4600, () => this.tapConfirmAction('combined'));
    this.schedule(run, 4900, () => {
      this.tapPos.set(null);
      this.state.updateProgress(530_000, 2_220_000);
    });
    this.schedule(run, 6800, () => {
      if (this.state.complete('release-preview-1.png', 90))
        this.albumMsg.set(makeAlbumMsg(90));
    });

    // Operation 2: a document is a separate attach action, not part of the photo set.
    this.schedule(run, 8200, () => this.tapPos.set({ x: 26, y: 640 }));
    this.schedule(run, 8500, () => {
      this.tapPos.set(null);
      this.chatInput()?.toggleAttach();
    });
    this.schedule(run, 9300, () => this.tapPos.set({ x: 72, y: 560 }));
    this.schedule(run, 9600, () => {
      this.tapPos.set(null);
      this.chatInput()?.attachOpen.set(false);
      this.pickerCaption.set(
        'You picked release-notes-v2.pdf (18.4 MB) from your device.',
      );
    });
    this.schedule(run, 11000, () => {
      this.pickerCaption.set(null);
      this.productionThread()?.onSendIntent({
        kind: 'file',
        files: [
          new File(['Demo release notes'], 'release-notes-v2.pdf', {
            type: 'application/pdf',
          }),
        ],
      });
    });
    this.schedule(run, 12800, () => {
      if (this.state.complete('release-notes-v2.pdf', 91))
        this.fileMsgs.set([
          makeFileMsg(91, 'release-notes-v2.pdf', 19_293_798),
        ]);
    });

    // Operation 3: contact card uses the real picker, then mounts a card row.
    this.schedule(run, 14200, () => this.tapPos.set({ x: 26, y: 640 }));
    this.schedule(run, 14500, () => {
      this.tapPos.set(null);
      this.chatInput()?.toggleAttach();
    });
    this.schedule(run, 15300, () => this.tapPos.set({ x: 72, y: 600 }));
    this.schedule(run, 15600, () => {
      this.tapPos.set(null);
      this.chatInput()?.attachOpen.set(false);
      this.contactPickerOpen.set(true);
    });
    this.schedule(run, 17200, () => {
      const buttons =
        this.screenEl()?.nativeElement.parentElement?.querySelectorAll<HTMLButtonElement>(
          'app-contact-picker-dialog button',
        );
      Array.from(buttons ?? [])
        .find((button) => button.textContent?.trim() === 'Noah')
        ?.click();
    });

    this.schedule(run, 19600, () => this.complete('merged'));
  }

  private runSeparateDemo(run: number): void {
    this.combineCount.set(SEPARATE_PHOTO_COUNT);
    this.schedule(run, 650, () => this.tapPos.set({ x: 26, y: 640 }));
    this.schedule(run, 950, () => {
      this.tapPos.set(null);
      this.chatInput()?.toggleAttach();
    });
    this.schedule(run, 1750, () => this.tapPos.set({ x: 72, y: 520 }));
    this.schedule(run, 2050, () => {
      this.tapPos.set(null);
      this.chatInput()?.attachOpen.set(false);
      this.pickerCaption.set(
        `You picked ${SEPARATE_PHOTO_COUNT} photos from your device.`,
      );
    });
    this.schedule(run, 3400, () => {
      this.pickerCaption.set(null);
      this.choosePhotos(SEPARATE_PHOTO_COUNT);
    });
    // Left action is separate send, not the combined album.
    this.schedule(run, 4600, () => this.tapConfirmAction('separate'));
    this.schedule(run, 4900, () => {
      this.tapPos.set(null);
    });
    for (let index = 0; index < SEPARATE_PHOTO_COUNT; index += 1) {
      this.schedule(run, 5600 + index * 700, () => {
        const incoming = makeSingleImageMsg(index);
        if (
          this.state.complete(
            `release-preview-${index + 1}.png`,
            incoming.msgId,
          )
        )
          this.looseImages.update((images) => [...images, incoming]);
      });
    }

    this.schedule(run, 5600 + SEPARATE_PHOTO_COUNT * 700 + 2800, () => {
      this.complete('separate');
    });
  }

  private runBackgroundDemo(run: number): void {
    // 1. Open attachment drawer -> pick file
    this.schedule(run, 600, () => {
      this.tapPos.set({ x: 26, y: 662 });
    });
    this.schedule(run, 900, () => {
      this.tapPos.set(null);
      this.chatInput()?.toggleAttach();
    });
    this.schedule(run, 1750, () => {
      this.tapPos.set({ x: 164, y: 616 });
    });
    this.schedule(run, 2050, () => {
      this.tapPos.set(null);
      this.chatInput()?.attachOpen.set(false);
      this.pickerCaption.set(
        'You picked release-notes-v2.pdf (18.4 MB) from your device.',
      );
    });

    // 2. Return to chat -> self 3-dot uploading
    this.schedule(run, 3400, () => {
      this.pickerCaption.set(null);
      this.chooseFiles(['release-notes-v2.pdf']);
    });

    // 3. Scroll the 3-dot out first. Header only takes over once it is gone.
    this.schedule(run, 4600, () => {
      this.scrollMessagesToTop();
    });

    // 4. First upload completes while scrolled up -> header flips back to bio with success animation
    this.schedule(run, 6600, () => {
      if (this.state.complete('release-notes-v2.pdf', 91))
        this.fileMsgs.set([
          makeFileMsg(91, 'release-notes-v2.pdf', 19_293_798),
        ]);
    });

    // 5. Leave chat first, with the old preview still showing.
    this.schedule(run, 8000, () => {
      this.tapPos.set({ x: 26, y: 28 });
    });
    this.schedule(run, 8350, () => {
      this.tapPos.set(null);
      this.view.set('list');
    });

    // Admit while the composer is active; execution continues after returning to the list.
    this.schedule(run, 8100, () => {
      this.chooseFiles(['design-specs.zip']);
    });

    // 7. Completion changes the preview, so the row reverse-flips to the file line.
    this.schedule(run, 11800, () => {
      if (!this.state.complete('design-specs.zip', 92)) return;
      this.threadRows.update((rows) =>
        rows.map((r) =>
          r.item.threadId === 1
            ? {
                ...r,
                item: { ...r.item, lastMessageSeq: 12 },
                preview: '[File] design-specs.zip',
                time: '10:24',
              }
            : r,
        ),
      );
    });

    // Loop
    this.schedule(run, 13400, () => this.complete('background'));
  }

  private runManageDemo(run: number): void {
    // 1. Open attachment drawer -> pick the File option
    this.schedule(run, 600, () => {
      this.tapSelector('.ci-attach');
    });
    this.schedule(run, 900, () => {
      this.tapPos.set(null);
      this.chatInput()?.toggleAttach();
    });
    this.schedule(run, 1700, () => {
      this.tapSelector('.ci-attach-option:nth-of-type(2)');
    });
    this.schedule(run, 2000, () => {
      this.tapPos.set(null);
      this.chatInput()?.attachOpen.set(false);
      this.pickerCaption.set(
        'You picked 4 files from your device to send to Maya.',
      );
    });

    // 2. Return to chat -> self 3-dot appears for 4 active uploads
    this.schedule(run, 3200, () => {
      this.pickerCaption.set(null);
      this.combineCount.set(4);
      this.chooseFiles([
        'release-notes-v2.pdf',
        'raw-footage.mov',
        'design-system.zip',
        'architecture.svg',
      ]);
    });

    this.schedule(run, 3800, () => this.tapConfirmAction('separate'));
    this.schedule(run, 4100, () => {
      this.tapPos.set(null);
      // Seed realistic byte sizes & initial progress; design-system.zip hits a transient network drop.
      this.state.updateFileProgress(
        'release-notes-v2.pdf',
        4_200_000,
        19_293_798,
      );
      this.state.updateFileProgress('raw-footage.mov', 0, 84_500_000);
      this.state.updateFileProgress('design-system.zip', 6_400_000, 14_800_000);
      this.state.updateFileProgress('architecture.svg', 0, 840_000);
      this.state.failFile('design-system.zip', 6_400_000);
    });

    // Kick initial progress delta before opening so live upload speed is already visible on mount.
    this.schedule(run, 4550, () => {
      this.state.updateFileProgress(
        'release-notes-v2.pdf',
        6_900_000,
        19_293_798,
      );
    });

    // 3. Tap self 3-dot -> open production UploadDetailDialogComponent
    // Failed item (design-system.zip) sits pinned at row 1; summary bar shows 1 failed · 3 remaining.
    this.schedule(run, 4650, () => {
      this.tapSelector('.tail-self .dots');
    });
    this.schedule(run, 5000, () => {
      this.tapPos.set(null);
      this.productionThread()?.openUploadDetails();
      this.detailOpen.set(this.confirmBridge.uploadDetails() !== null);
    });

    // Advance live progress & speed on release-notes-v2.pdf as soon as the panel mounts.
    this.schedule(run, 5200, () => {
      this.state.updateFileProgress(
        'release-notes-v2.pdf',
        10_800_000,
        19_293_798,
      );
    });
    this.schedule(run, 6300, () => {
      this.state.updateFileProgress(
        'release-notes-v2.pdf',
        16_400_000,
        19_293_798,
      );
    });

    // 4. First upload (release-notes-v2.pdf) finishes -> 100% exit + below items slide up (FLIP)!
    this.schedule(run, 6950, () => {
      if (this.state.complete('release-notes-v2.pdf', 92)) {
        this.fileMsgs.update((list) => [
          ...list,
          makeFileMsg(92, 'release-notes-v2.pdf', 19_293_798),
        ]);
      }
      this.state.updateFileProgress('raw-footage.mov', 12_600_000, 84_500_000);
    });

    // 5. Cancel the large video (raw-footage.mov, now row 2) -> dismiss exit + architecture.svg moves up!
    this.schedule(run, 8100, () => {
      this.tapSelector('.tp-slot:nth-of-type(2) .tp-icon-btn--danger');
    });
    this.schedule(run, 8450, () => {
      this.tapPos.set(null);
      this.screenEl()
        ?.nativeElement.querySelector<HTMLElement>(
          '.tp-slot:nth-of-type(2) .tp-icon-btn--danger',
        )
        ?.click();
    });

    // 6. Retry the top failed file (design-system.zip, row 1) -> re-enters active queue & progresses!
    this.schedule(run, 9600, () => {
      this.tapSelector('.tp-slot:nth-of-type(1) .tp-icon-btn--retry');
    });
    this.schedule(run, 9950, () => {
      this.tapPos.set(null);
      this.screenEl()
        ?.nativeElement.querySelector<HTMLElement>(
          '.tp-slot:nth-of-type(1) .tp-icon-btn--retry',
        )
        ?.click();
    });
    this.schedule(run, 10500, () => {
      this.state.updateFileProgress(
        'design-system.zip',
        11_900_000,
        14_800_000,
      );
      this.state.updateFileProgress('architecture.svg', 520_000, 840_000);
    });

    // 7. Close detail dialog -> remaining 2 files finish in chat
    this.schedule(run, 11500, () => {
      this.detailOpen.set(false);
      this.confirmBridge.uploadDetails.set(null);
    });
    this.schedule(run, 12300, () => {
      const rest = [
        makeFileMsg(93, 'design-system.zip', 14_800_000, 'application/zip'),
        makeFileMsg(94, 'architecture.svg', 840_000, 'image/svg+xml'),
      ].filter((message) =>
        this.state.complete(message.file!.name, message.msgId),
      );
      this.fileMsgs.update((list) => [...list, ...rest]);
    });

    // Loop
    this.schedule(run, 14600, () => this.complete('manage'));
  }

  private chooseFiles(names: readonly string[]): void {
    const files = names.map(
      (name) =>
        new File(['Playground attachment fixture'], name, {
          type: 'application/octet-stream',
        }),
    );
    this.productionThread()?.onSendIntent({ kind: 'file', files });
  }

  private choosePhotos(count: number): void {
    // A valid tiny image stands in for the OS selection; displayed results use the original fixtures.
    const bytes = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO7sAAAAASUVORK5CYII=',
      ),
      (char) => char.charCodeAt(0),
    );
    const files = Array.from(
      { length: count },
      (_, index) =>
        new File([bytes], `release-preview-${index + 1}.png`, {
          type: 'image/png',
        }),
    );
    this.productionThread()?.onSendIntent({ kind: 'file', files });
  }

  private tapConfirmAction(which: 'combined' | 'separate'): void {
    const screen = this.screenEl()?.nativeElement;
    const buttons = screen?.parentElement?.querySelectorAll(
      'app-confirm-dialog button',
    );
    const el = which === 'separate' ? buttons?.[0] : buttons?.[1];
    (el as HTMLElement | undefined)?.click();
    if (!screen || !el) return;
    const screenRect = screen.getBoundingClientRect();
    const buttonRect = el.getBoundingClientRect();
    this.tapPos.set({
      x: Math.round(buttonRect.left - screenRect.left + buttonRect.width / 2),
      y: Math.round(buttonRect.top - screenRect.top + buttonRect.height / 2),
    });
  }

  private tapSelector(selector: string): void {
    const screen = this.screenEl()?.nativeElement;
    const el = screen?.querySelector(selector);
    if (!screen || !el) return;
    const sRect = screen.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    if (eRect.width === 0 && eRect.height === 0) return;
    this.tapPos.set({
      x: Math.round(eRect.left - sRect.left + eRect.width / 2),
      y: Math.round(eRect.top - sRect.top + eRect.height / 2),
    });
  }

  private complete(mode: UploadDemoMode): void {
    if (this.loop()) this.play(mode);
    else this.finished.emit();
  }

  private scrollMessagesToTop(): void {
    this.productionThread()?.scrollToTop();
  }

  private schedule(runId: number, delayMs: number, fn: () => void): void {
    const id = setTimeout(() => {
      this.timers.delete(id);
      if (this.runId !== runId) return;
      fn();
    }, delayMs);
    this.timers.add(id);
  }

  private clearTimers(): void {
    for (const id of this.timers) {
      clearTimeout(id);
    }
    this.timers.clear();
  }
}
