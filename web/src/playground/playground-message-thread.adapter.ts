import { inject, Injectable, signal } from '@angular/core';
import { MessageRepository } from '../app/services/message-repository.service';
import { from, of, Subject, type Observable } from 'rxjs';
import type {
  MessagePublicationReceipt,
  SendMessageResponse,
  StageMediaResponse,
  SendCompletedResponse,
} from '../../../shared/message-publication';
import type { MessageDeletionFact } from '../app/components/message-thread/mounted-message-deletion';
import type {
  CbConfig,
  CbItem,
  ScrollerApi,
} from '../app/lib/chat-box/chat-box-scroller';
import type {
  ChatItemData,
  ChatMsgData,
  AuthoredMessageContent,
  AlbumMedia,
  FileInfo,
} from '../app/components/message-cards/chat-item';
import {
  createP2PConversation,
  messageCreatorKey,
  type ConversationItem,
  type StandardResponse,
} from '../app/services/model';
import {
  MessageThreadAdapter,
  type MessageThreadSource,
  type MessageThreadLiveCallbacks,
  type ForwardMessagesRequest,
  type SearchMessagesRequest,
  type StageMediaRequest,
} from '../app/components/message-thread/message-thread-adapter';
import type {
  UploadPartIdentity,
  UploadPartResult,
  UploadProgressHandler,
} from '../app/services/upload-transport';
import {
  MockItemSource,
  MockUserService,
  mockSender,
} from '../app/pages/chatbox-playground/http-item-source.mock';
import {
  PlaygroundLiveMessage,
  PlaygroundSocialState,
  sameIdentity,
} from './playground-social-state';
import {
  toDisplayText,
  toRenderMessageEntities,
} from '../app/lib/message-entity';
import {
  parseTextMessageContent,
  stringifyTextMessageContent,
} from '../../../shared/text-message-content';

@Injectable({ providedIn: 'root' })
export class PlaygroundMessageThreadAdapter extends MessageThreadAdapter {
  readonly itemCount = signal(100);
  readonly sourceLatency = signal(200);
  readonly confirmDelay = signal(800);
  readonly replyDelay = signal(800);
  readonly opponentPushCount = signal(1);
  readonly groupPushCount = signal(2);
  readonly groupSenderCount = signal(3);
  readonly sendError = signal(false);
  readonly pushSignalDelay = signal(0);
  readonly opponentInterleave = signal(false);
  readonly closeCheckpoint = signal(false);
  readonly config = signal<Required<CbConfig>>({
    edge: 1000,
    mountItem: 50,
    thresholdFloor: 6000,
    vhExtra: 2000,
    initBatch: 100,
    followBottom: true,
  });

  private readonly deletions = new Map<
    number,
    Map<number, MessageDeletionFact>
  >();
  private readonly deletionEvents = new Subject<{
    threadId: number;
    deletions: MessageDeletionFact[];
  }>();
  readonly deletedLive$ = this.deletionEvents.asObservable();

  override async getMessageDeletions(threadId: number, seqs: number[]) {
    const facts = this.deletions.get(threadId);
    return [...new Set(seqs)].flatMap((seq) => {
      const fact = facts?.get(seq);
      return fact ? [{ ...fact }] : [];
    });
  }

  private readonly sources = new Map<number, MockItemSource>();
  private readonly publications = new Map<string, MessagePublicationReceipt>();
  private readonly mediaBatches = new Map<
    string,
    {
      request: StageMediaRequest;
      parts: Map<
        string,
        FileInfo & { intent: UploadPartIdentity['intent']; position: number }
      >;
    }
  >();
  private readonly groupSources = new WeakSet<MessageThreadSource>();
  private readonly state = inject(PlaygroundSocialState);
  private readonly messageRepo = inject(MessageRepository);

  constructor() {
    super();
    // Live ticker messages reach an open thread through the source; the
    // conversation-list commit already happened in the shared state.
    this.state.groupLive$.subscribe((event) =>
      this.deliverLiveGroupMessage(event),
    );
  }

  override createSource(
    conversation: ConversationItem,
    entryReadSeq: number,
    callbacks?: MessageThreadLiveCallbacks,
  ): MessageThreadSource {
    const isGroupConversation = conversation.type === 'GROUP';
    const source = new MockItemSource(
      this.itemCount(),
      entryReadSeq,
      this.sourceLatency(),
      new MockUserService(),
      1,
      isGroupConversation,
      this.groupSenderCount(),
      {
        onHistoryIntervalStarted: () => {
          const committed = callbacks?.onHistoryIntervalStarted?.();
          return (left, right) => {
            if (this.sources.get(conversation.threadId) === source)
              committed?.(left, right);
          };
        },
        onHead: (seq, author) => {
          if (this.sources.get(conversation.threadId) !== source) return;
          this.messageRepo.applyThreadContentHead(
            conversation.threadId,
            seq,
            false,
            author,
          );
        },
      },
    );
    if (isGroupConversation) this.groupSources.add(source);
    for (const seq of this.deletions.get(conversation.threadId)?.keys() ?? []) {
      source.withdraw(seq);
    }
    this.sources.set(conversation.threadId, source);
    this.state.registerMessageAllocator(conversation.threadId, () =>
      source.allocateMsgId(),
    );
    return source;
  }

  override async sendIntent(request: {
    clientMessageId: string;
    threadId: number;
    item: import('../app/services/send-outbox-storage').StoredNonMediaSendContent;
  }): Promise<StandardResponse<SendMessageResponse>> {
    await wait(this.confirmDelay());
    const published = this.publications.get(request.clientMessageId);
    if (published)
      return { code: 0, message: 'ok', data: { message: published } };
    if (this.sendError()) return { code: -1, message: 'Mock send failed' };

    const intent = request.item;
    const content =
      intent.type === 'PURE_TEXT'
        ? intent.content
        : intent.type === 'LINK'
          ? JSON.stringify({ generationId: intent.generationId })
          : intent.type === 'CONTACT_CARD'
            ? JSON.stringify(intent.target)
            : JSON.stringify({
                sourceMessages: intent.sourceMessages,
                mode: intent.mode,
              });
    return {
      code: 0,
      message: 'ok',
      data: {
        message: this.publish(
          request.threadId,
          request.clientMessageId,
          content,
          { contentType: intent.type, images: null, file: null },
        ),
      },
    };
  }

  private publish(
    threadId: number,
    clientMessageId: string,
    content: string,
    presentation: AuthoredMessageContent,
  ): MessagePublicationReceipt {
    const existing = this.publications.get(clientMessageId);
    if (existing) return existing;
    const source = this.sources.get(threadId);
    const isGroupConversation = source ? this.groupSources.has(source) : false;
    const contentType = presentation.contentType;
    const body =
      contentType === 'PURE_TEXT'
        ? (parseTextMessageContent(content)?.text ?? '')
        : content;
    const now = new Date();
    const sentId = this.allocateSeq(threadId);
    const message = { threadId, seq: sentId, clientMessageId };
    this.publications.set(clientMessageId, message);
    for (const media of presentation.images ?? []) media.msgId = sentId;
    const sent: CbItem<ChatItemData> = {
      id: sentId,
      clientMessageId,
      data: {
        type: 'msg',
        msgId: sentId,
        creator: messageCreatorKey(this.state.self),
        name: this.state.self.name,
        sender: mockSender(this.state.self, this.state.self.name),
        text: body,
        time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
        ...presentation,
        createdAtMs: now.getTime(),
        isSelf: true,
        isGroupConversation,
      },
    };
    const replies = isGroupConversation
      ? this.groupPushCount()
      : this.opponentPushCount();
    const incoming = source
      ? this.makeReplies(source, replies, isGroupConversation)
      : [];
    this.state.commitMessage(threadId, {
      seq: sentId,
      senderAccount: this.state.self.account,
      senderNamespaceId: 0,
      contentType,
      content,
      createdAtMs: now.getTime(),
      isSelf: true,
    });
    if (source) void this.deliverEcho(threadId, source, sent, incoming);
    return message;
  }

  private allocateSeq(threadId: number): number {
    return this.state.allocateMessageSeq(threadId);
  }

  override searchMessages(request: SearchMessagesRequest) {
    const data =
      this.sources
        .get(request.threadId)
        ?.search(request.keyword, request.take) ?? [];
    return of({ code: 0, message: 'ok', data, hasMore: false });
  }

  override reportMessage(_request: { threadId: number; seq: number }) {
    return of(this.mockResponse());
  }

  override withdrawMessage(request: { threadId: number; seq: number }) {
    this.sources.get(request.threadId)?.withdraw(request.seq);
    let facts = this.deletions.get(request.threadId);
    if (!facts) {
      facts = new Map();
      this.deletions.set(request.threadId, facts);
    }
    if (!facts.has(request.seq)) {
      const fact: MessageDeletionFact = {
        seq: request.seq,
        type: 'USER_RETRACTION',
      };
      facts.set(request.seq, fact);
      this.deletionEvents.next({
        threadId: request.threadId,
        deletions: [{ ...fact }],
      });
    }
    return of({ code: 0, message: 'ok' });
  }

  override sendForward(request: ForwardMessagesRequest) {
    return from(
      this.sendIntent({
        threadId: request.threadId,
        clientMessageId: request.clientMessageId,
        item: {
          type: 'FORWARD',
          sourceMessages: [...request.sourceMessages],
          mode: request.mode,
        },
      }),
    );
  }

  override setMuted(_request: { threadId: number; muted: boolean }) {
    return of(this.mockResponse());
  }

  override setBlocked(_request: { threadId: number; blocked: boolean }) {
    return of(this.mockResponse());
  }

  override setPinned(_request: { threadId: number; pinned: boolean }) {
    return of(this.mockResponse());
  }

  override stageMedia(
    request: StageMediaRequest,
  ): Observable<StandardResponse<StageMediaResponse>> {
    const message = this.publications.get(request.clientMessageId);
    if (message)
      return of({
        code: 0,
        message: 'ok',
        data: {
          status: 'PUBLISHED',
          clientMessageId: request.clientMessageId,
          message,
        },
      });
    if (this.sendError()) return of({ code: -1, message: 'Mock stage failed' });
    if (!this.mediaBatches.has(request.clientMessageId))
      this.mediaBatches.set(request.clientMessageId, {
        request,
        parts: new Map(),
      });
    return of({
      code: 0,
      message: 'ok',
      data: { status: 'STAGED', clientMessageId: request.clientMessageId },
    });
  }

  override cancelUploadBatch(clientMessageId: string) {
    const cancelled =
      !this.publications.has(clientMessageId) &&
      this.mediaBatches.delete(clientMessageId);
    return of({
      code: 0,
      message: 'ok',
      data: { clientMessageId, cancelled: cancelled ? 1 : 0 },
    });
  }

  override sendCompletedUploadBatch(
    clientMessageId: string,
  ): Observable<StandardResponse<SendCompletedResponse>> {
    const batch = this.mediaBatches.get(clientMessageId);
    const existing = this.publications.get(clientMessageId);
    if (!existing && !batch?.parts.size)
      return of({
        code: 0,
        message: 'ok',
        data: { clientMessageId, sent: false, completed: 0 },
      });
    if (this.sendError() && !existing)
      return of({ code: -1, message: 'Mock send failed' });
    const message = existing ?? this.publishMedia(clientMessageId);
    return of({
      code: 0,
      message: 'ok',
      data: {
        clientMessageId,
        sent: true,
        completed: batch?.parts.size ?? 0,
        message,
      },
    });
  }

  override uploadPart<T>(
    file: File,
    identity: UploadPartIdentity,
    onProgress?: UploadProgressHandler,
  ): Observable<StandardResponse<UploadPartResult<T>>> {
    const batch = this.mediaBatches.get(identity.clientMessageId);
    if (!batch)
      return of({ code: -1, message: 'Mock media batch is not staged' });
    const existing = this.publications.get(identity.clientMessageId);
    if (this.sendError() && !existing)
      return of({ code: -1, message: 'Mock upload failed' });
    let result = batch.parts.get(identity.partId);
    if (!result) {
      if (existing)
        return of({ code: -1, message: 'Mock media batch already published' });
      result = {
        url: URL.createObjectURL(file),
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        intent: identity.intent,
        position: identity.position,
      };
      batch.parts.set(identity.partId, result);
    }
    onProgress?.(file.size, file.size);
    const message =
      existing ??
      (batch.parts.size >= (batch.request.fileCnt ?? 1)
        ? this.publishMedia(identity.clientMessageId)
        : undefined);
    return of({
      code: 0,
      message: 'ok',
      data: message
        ? { status: 'PUBLISHED', result: result as T, message }
        : { status: 'PREPARED', result: result as T },
    });
  }

  private publishMedia(clientMessageId: string): MessagePublicationReceipt {
    const batch = this.mediaBatches.get(clientMessageId)!;
    const parts = [...batch.parts.values()].sort(
      (a, b) => a.position - b.position,
    );
    const images: AlbumMedia[] = parts.map((part) => {
      const base = {
        src: part.url,
        name: part.name,
        size: part.size,
        mimeType: part.mimeType,
        senderName: this.state.self.name,
        sentAt: Date.now(),
        msgId: 0,
      };
      switch (part.intent) {
        case 'IMAGE':
          return { ...base, kind: 'image', w: 320, h: 240 };
        case 'VIDEO':
          return { ...base, kind: 'video', w: 320, h: 240, duration: 0 };
        case 'AUDIO':
          return { ...base, kind: 'audio', duration: 0 };
        case 'FILE':
          return { ...base, kind: 'file' };
      }
    });
    const contentType = batch.request.contentType;
    const presentation: AuthoredMessageContent =
      contentType === 'FILE'
        ? { contentType, images: null, file: parts[0] }
        : { contentType, images, file: null };
    const message = this.publish(
      batch.request.threadId,
      clientMessageId,
      JSON.stringify(contentType === 'FILE' ? parts[0] : parts),
      presentation,
    );
    return message;
  }

  override forwardTargets(): readonly ConversationItem[] {
    return [
      mockConversation(2, 'Design review', 'Maya'),
      mockConversation(3, 'Customer success', 'Noah'),
      mockConversation(4, 'Release planning', 'Olivia'),
    ];
  }

  override syncWithdrawalsAfterMutation(): boolean {
    return false;
  }

  override scrollerConfig(): Partial<CbConfig> {
    return this.config();
  }

  override configureScroller(scroller: ScrollerApi<ChatItemData>): void {
    (
      scroller as ScrollerApi<ChatItemData> & { closeCheckpoint?: boolean }
    ).closeCheckpoint = this.closeCheckpoint();
  }

  private makeReplies(
    source: MockItemSource,
    count: number,
    isGroupConversation: boolean,
  ): CbItem<ChatItemData>[] {
    const now = new Date();
    return Array.from({ length: count }, (_, index) => {
      const id = source.allocateMsgId();
      const senderOffset = isGroupConversation
        ? index % this.groupSenderCount()
        : 0;
      const data: ChatMsgData = {
        type: 'msg',
        msgId: id,
        creator: JSON.stringify([0, `user-${2 + senderOffset}`]),
        isSelf: false,
        isGroupConversation,
        name: ['Alice', 'Maya', 'Noah', 'Olivia'][senderOffset],
        text:
          index === 0
            ? 'Thanks — this reply is generated by the playground mock.'
            : `Follow-up reply ${index + 1}`,
        time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
        contentType: 'PURE_TEXT',
        images: null,
        file: null,
        createdAtMs: now.getTime() + index,
      };
      return { id, data };
    });
  }

  private async deliverEcho(
    threadId: number,
    source: MockItemSource,
    sent: CbItem<ChatItemData>,
    incoming: CbItem<ChatItemData>[],
  ): Promise<void> {
    await wait(this.pushSignalDelay());
    const interleaved =
      this.opponentInterleave() && incoming.length > 0
        ? incoming.shift()!
        : null;
    source.pushLive(interleaved ? [interleaved, sent] : [sent]);
    if (interleaved) this.commitIncoming(threadId, interleaved.data);
    if (incoming.length === 0) return;
    await wait(this.replyDelay());
    source.pushLive(incoming);
    for (const item of incoming) this.commitIncoming(threadId, item.data);
  }

  /** Replies update the thread list like committed feed rows: preview, unread,
   *  and feed order advance together. Display text is wrapped back into the
   *  persisted PURE_TEXT envelope so previews use the production shape. */
  private commitIncoming(threadId: number, data: ChatItemData): void {
    if (data.type !== 'msg') return;
    const thread = this.state.conversations
      .items()
      .find((item) => item.threadId === threadId);
    if (!thread) return;
    const senderAccount =
      thread.type === 'P2P'
        ? thread.account
        : (data.name?.toLowerCase() ?? thread.account);
    this.state.commitMessage(threadId, {
      seq: data.msgId,
      senderAccount,
      senderNamespaceId: thread.publisherNamespaceId,
      contentType: data.contentType ?? 'PURE_TEXT',
      content: stringifyTextMessageContent({ text: data.text }),
      createdAtMs: data.createdAtMs,
      isSelf: false,
    });
  }

  /** Render one live ticker message into the open group thread, reusing the
   *  production mention parser for segments and viewer-relative state. */
  private deliverLiveGroupMessage(event: PlaygroundLiveMessage): void {
    const source = this.sources.get(event.threadId);
    if (!source) return;
    const id = event.seq;
    const body =
      event.contentType === 'PURE_TEXT'
        ? (parseTextMessageContent(event.content)?.text ?? '')
        : event.content;
    const rendered = toRenderMessageEntities(body, {
      account: this.state.self.account,
      namespaceId: 0,
    });
    const at = new Date(event.createdAtMs);
    source.pushLive([
      {
        id,
        data: {
          type: 'msg',
          msgId: id,
          creator: event.sender.identityKey,
          isSelf: sameIdentity(event.sender, this.state.self),
          isGroupConversation: true,
          name: event.sender.name,
          // Live pushes are authored under real playground accounts, which the
          // source's synthetic `user-N` profile table cannot resolve; without a
          // sender the shaping fallback would render "Unknown". Mirror
          // production toMsgData: attach the roster member's revision-backed
          // sender so the shared pipeline resolves name and avatar.
          sender: mockSender(event.sender, event.sender.name),
          text: toDisplayText(body),
          textSegments: rendered.segments,
          mentionState: rendered.mentionState,
          time: `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`,
          contentType: 'PURE_TEXT',
          images: null,
          file: null,
          createdAtMs: event.createdAtMs,
        },
      },
    ]);
  }

  private mockResponse(): StandardResponse<unknown> {
    return this.sendError()
      ? { code: -1, message: 'Mock action failed' }
      : { code: 0, message: 'ok' };
  }
}

function wait(ms: number): Promise<void> {
  return ms > 0
    ? new Promise((resolve) => setTimeout(resolve, ms))
    : Promise.resolve();
}

function mockConversation(
  threadId: number,
  alias: string,
  peerName: string,
): ConversationItem {
  return createP2PConversation({
    threadId,
    account: peerName.toLocaleLowerCase(),
    publisherNamespaceId: 0,
    profileRev: 1,
    profile: { name: peerName, bio: '', avatarDigest: null },
    alias,
  });
}
