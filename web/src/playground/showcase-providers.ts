import { signal } from '@angular/core';
import { NEVER, of } from 'rxjs';
import { ShowcaseRuntime } from './showcase-runtime';
import { showcasePeers } from './showcase-fixtures';
import { MESSAGE_THREAD_ADAPTER } from '../app/components/message-thread/message-thread-adapter';
import { MessageRepository } from '../app/services/message-repository.service';
import { ConversationListService } from '../app/services/conversation-list.service';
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
    useValue: { get: () => undefined, release: () => {} },
  },
  {
    provide: MediaTransferService,
    useValue: { latestRequest: () => undefined },
  },
  {
    provide: MessageRepository,
    useFactory: (runtime: ShowcaseRuntime) => ({
      historyHead$: runtime.historyHead$,
    }),
    deps: [ShowcaseRuntime],
  },
  {
    provide: ConversationListService,
    useFactory: (runtime: ShowcaseRuntime) => ({
      items: () => [
        ...(runtime.conversation() ? [runtime.conversation()!] : []),
        ...showcasePeers,
      ],
      activeThreadId: () => runtime.conversation()?.threadId,
      latestSeq: () => runtime.conversation()?.messageEndSeq,
      entryReadSeq: () => runtime.conversation()?.messageEndSeq ?? 0,
      captureUnreadEntryBoundary: () => null,
      resetUnreadEntryBoundary: () => {},
      markReadStable: () => {},
      markAnnouncementRead: () => {},
    }),
    deps: [ShowcaseRuntime],
  },
  {
    provide: ThreadSendOutbox,
    useValue: {
      rows: signal([]),
      enqueue: async () => {},
      setPhase: () => {},
      confirmPublished: async () => {},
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
  {
    provide: MESSAGE_THREAD_ADAPTER,
    useFactory: (runtime: ShowcaseRuntime) => ({
      createSource: runtime.createSource,
      sendIntent: runtime.sendIntent.bind(runtime),
      deletedLive$: NEVER,
      getMessageDeletions: async () => [],
      scrollerConfig: () => undefined,
      configureScroller: () => {},
      searchMessages: () => of({ code: 0, data: [] }),
      forwardTargets: () => [],
      syncWithdrawalsAfterMutation: () => false,
    }),
    deps: [ShowcaseRuntime],
  },
];
