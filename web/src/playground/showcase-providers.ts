import { signal } from '@angular/core';
import { EMPTY, filter, fromEvent, takeUntil } from 'rxjs';
import { ChatboxActivationService } from '../app/services/chatbox-activation.service';
import { ShowcaseRuntime } from './showcase-runtime';
import { MessageRepository } from '../app/services/message-repository.service';
import { MsgService } from '../app/services/message.service';
import { showcasePeers } from './showcase-fixtures';
import { ConversationService } from '../app/services/conversation.service';
import { SessionStateService } from '../app/services/session-state.service';
import { WebsocketService } from '../app/services/websocket.service';
import { MediaTransferService } from '../app/services/media-transfer.service';
import { ThreadSendOutbox } from '../app/services/thread-send-outbox.service';
import { SendingTaskPresentation } from '../app/services/sending-task-presentation.service';
import { LayoutService } from '../app/services/layout.service';
import { CallEventService } from '../app/services/call-event.service';
import { CallAdapterService } from '../app/services/call-adapter.service';
import { LinkCardGenerationService } from '../app/services/link-card-generation.service';
import { playgroundSceneProviders } from './playground-host';

/** No backend, database or native work is started by a presentation host. */
export const showcaseProviders = [
  ...playgroundSceneProviders,
  ShowcaseRuntime,
  ChatboxActivationService,
  { provide: MessageRepository, useExisting: ShowcaseRuntime },
  { provide: MsgService, useExisting: ShowcaseRuntime },
  {
    provide: LayoutService,
    useValue: { mode: () => 'compact', reflowFrozen: () => false },
  },
  {
    provide: SessionStateService,
    useValue: {
      account: () => ({ account: 'Alice', namespaceId: 0, userId: 1 }),
    },
  },
  { provide: WebsocketService, useValue: {} },
  {
    provide: CallAdapterService,
    useValue: { supported: false, videoSupported: false },
  },
  {
    provide: CallEventService,
    useValue: { callState: () => ({ phase: 'idle' }) },
  },
  {
    provide: LinkCardGenerationService,
    useValue: {
      get: () => undefined,
      release: () => {},
      begin$: () => EMPTY,
      resume: () => {},
      forget: () => {},
      pause: () => {},
      snapshot: () => undefined,
      state: () => signal(undefined),
    },
  },
  {
    provide: MediaTransferService,
    useValue: { latestRequest: () => undefined },
  },
  {
    provide: ConversationService,
    useFactory: (runtime: ShowcaseRuntime) => ({
      reportVisibleRead: () => {},
      observeLatest: (threadId: number, signal: AbortSignal) => runtime.historyHead$.pipe(
        filter(head => head.threadId === threadId), takeUntil(fromEvent(signal, 'abort')),
      ),
      items: () => [
        ...(runtime.conversation() ? [runtime.conversation()!] : []),
        ...showcasePeers,
      ],
    }),
    deps: [ShowcaseRuntime],
  },
  {
    provide: ThreadSendOutbox,
    useValue: {
      rows: signal([]),
      enqueue: async () => {},
      setPhase: () => {},
      forThread: () => [],
      confirm: async () => {},
      get: () => undefined,
    },
  },
  {
    provide: SendingTaskPresentation,
    useValue: {
      forThread: () => ({
        messages: [],
        uploads: [],
        publishedSeq: 0,
        previewSeq: 0,
        unavailable: false,
        failedCount: 0,
        messageCount: 0,
        uploadCount: 0,
      }),
    },
  },
];
