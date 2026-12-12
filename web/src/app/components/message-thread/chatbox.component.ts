import { share } from 'rxjs';
import type { MessageTombs } from '../message-cards/message-entry.directive';
import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  createComponent,
  DestroyRef,
  effect,
  ElementRef,
  EnvironmentInjector,
  HostListener,
  inject,
  input,
  isDevMode,
  OnDestroy,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import {
  catchError,
  concatMap,
  defer,
  EMPTY,
  firstValueFrom,
  filter,
  fromEvent,
  takeUntil,
  map,
  of,
  switchMap,
  tap,
  type Observable,
} from 'rxjs';
import type { AccountComposerDraft } from '../../../../../shared/account-state';
import type { ThreadAuthor } from '../../../../../shared/thread-author';
import { KbdOffsetDirective } from '../../directives/kbd-offset.directive';
import {
  ChatBoxScroller,
  type CbScrollInfo,
  type CbWindowNavigation,
} from '../../lib/chat-box/chat-box-scroller';
import { ScrollerResource } from '../../lib/chat-box/scroller-resource';
import {
  ChatInputComponent,
  type ChatSendIntent,
  type ChatSendRequest,
} from '../../lib/chat-input/chat-input.component';
import { PastePanelComponent } from '../../lib/chat-input/paste-panel.component';
import { uuid } from '../../lib/uuid';
import { AttachmentUploadQueueService } from '../../services/attachment-upload-queue.service';
import {
  avatarProfileDemand,
  conversationAvatarProfile,
  groupMemberAvatarProfile,
  type AvatarProfileRef,
} from '../../services/avatar-profile-ref';
import { BrowserSendFiles } from '../../services/browser-send-files.service';
import { ChatAppearanceService } from '../../services/chat-appearance.service';
import { ComposerDraftService } from '../../services/composer-draft.service';
import { ConversationListService } from '../../services/conversation-list.service';
import { DebugToolsService } from '../../services/debug-tools.service';
import { LayoutService } from '../../services/layout.service';
import { LinkCardGenerationService } from '../../services/link-card-generation.service';
import { MediaTransferService } from '../../services/media-transfer.service';
import { WebdbService } from '../../services/webdb.service';
import {
  displayThreadName,
  displayUserAccount,
  type ConversationItem,
  type StandardResponse,
} from '../../services/model';
import {
  NativeComposerService,
  type NativeComposerEvent,
} from '../../services/native-composer.service';
import {
  NativeUploadService,
  type NativeUploadSelection,
} from '../../services/native-upload.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import { assetUrl, isAndroidNative } from '../../services/runtime';
import { SendingTaskPresentation } from '../../services/sending-task-presentation.service';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { SessionStateService } from '../../services/session-state.service';
import { ThreadSendOutbox } from '../../services/thread-send-outbox.service';
import { ToastService } from '../../services/toast.service';
import { UserService } from '../../services/user.service';
import { WebsocketService } from '../../services/websocket.service';
import { serializeNativeComposerText } from '../chat-editor/editor-message-serializer';
import { mentionSearchPlan } from '../chat-editor/mention-candidates';
import { GalleryViewerService } from '../gallery-viewer/gallery-viewer.service';
import { MessageHeaderComponent } from '../message-header/message-header.component';
import {
  conversationAvatarAccount,
  conversationAvatarNamespaceId,
  conversationAvatarType,
} from '../user-avatar/conversation-avatar.util';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import type { AvatarDomainSource } from '../user-avatar/model';
import { UserAvatarType } from '../user-avatar/model';
import {
  ChatSurfaceLifecycle,
  type ChatSurfaceBinding,
  type ChatSurfaceState,
} from './chat-surface-lifecycle';
import type { MessageWindowScenario } from './message-entry';
import { HttpItemSource } from './http-item-source';
import { MsgService } from '../../services/message.service';
import {
  TailActivityRowComponent,
  type TailOverlapPeerAvatar,
} from './tail-activity-row.component';
import { isTailCueVisible } from './tail-cue-visibility';

import { BusinessCode, translateBizResult } from '../../services/biz-code';
import { CallEventService } from '../../services/call-event.service';
import { CallPresentationService } from '../../services/call-presentation.service';
import { namespaceDisplayDomain } from '../../services/profile-namespace-domain';
import { ProfileNamespaceRepository } from '../../services/profile-namespace-store.service';
import {
  ProfileRepository,
  type ResolvedProfile,
} from '../../services/profile-store.service';
import { AppIconType } from '../icon/model';

import { ALL_MENTION_ID, selfMentionIdentity } from '../../lib/message-entity';
import { PopupType, type DlgRef } from '../../services/dialog-contracts';
import { DialogService } from '../../services/dialog.service';
import { currentGroupAnnouncement } from '../../services/group-announcement';
import type { HistoryAnchor } from '../../services/history-anchor';
import { MemberProfileRepository } from '../../services/member-profile-store.service';
import { PanelDialogController } from '../../services/panel-dialog.service';
import type { ChatMember } from '../chat-editor/chat-editor.component';
import { ChatboxPopupComponent } from '../chatbox-popup/chatbox-popup.component';
import { GroupAnnouncementComponent } from '../group-announcement/group-announcement.component';
import { jumpToMessage } from './message-jump';
import { MessageWindowStatusComponent } from './message-window-status.component';
import { NativeComposerDraftController } from './native-composer-draft.controller';
import { ThreadComposerController } from './thread-composer.controller';
import { ThreadMessageSendController } from './thread-message-send.controller';
import {
  ThreadPasteQueueController,
  type ThreadPasteItem,
} from './thread-paste-queue.controller';
import { isMessageViewportAtBottom } from './message-scroll-state';
import { ThreadSendRetryController } from './thread-send-retry.controller';


/**
 * Message thread container (shared by the desktop chat-pane inline view and the mobile root-popup dialog).
 *
 * Render core: virtual-scroll kernel B (ChatBoxScroller, manual compensation, array index) + HttpItemSource
 * (msgId cursor + HTTP pagination + SSE). Rendering + grouping logic is identical to the playground —
 * createItem calls createMsgCbElement (the real message-cards components); date separators are derived at the
 * render layer; album merging is the kernel's mergeItems hook.
 *
 * Optimistic send (ported from the playground, adapted to HTTP): the ChatInputComponent emits a structured
 * ChatSendIntent; this component builds an optimistic bubble (insertAfter, transient), registers it with the
 * source's pending area, and fires the HTTP send. The SSE echo updates the repository-backed source; its active newer
 * demand then delivers the confirmed real through the same range-loading path as history. On HTTP failure the
 * optimistic is morphed to a failed bubble (reconcilePending) with a retry affordance.
 *
 * zoneless: viewChild is initialized in an effect (ngAfterViewInit is unreliable zoneless — see the
 * zoneless-viewchild-init-effect memory). Switching conversations (same component, input change): tear down
 * the old scroller + source and rebuild.
 */
@Component({
  selector: 'app-chatbox',
  standalone: true,
  providers: [PanelDialogController, DialogService],
  imports: [
    MatButtonModule,
    MatIconModule,
    MessageHeaderComponent,
    MessageWindowStatusComponent,
    ChatInputComponent,
    PastePanelComponent,
    KbdOffsetDirective,
    ChatboxPopupComponent,
    DemandAvatarComponent,
    TranslocoModule,
  ],
  templateUrl: './chatbox.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './chatbox.component.scss',
})
export class ChatboxComponent implements OnDestroy {
  private readonly callPresentation = inject(CallPresentationService);
  private readonly callEvents = inject(CallEventService);
  readonly assetUrl = assetUrl;
  readonly UserAvatarType = UserAvatarType;
  readonly displayUserAccount = displayUserAccount;
  readonly threadId = input<number>();
  readonly userMsgTrd = input<ConversationItem>();
  readonly canAdministerGroup = computed(() => {
    const thread = this.userMsgTrd();
    return (
      thread?.type === 'GROUP' &&
      (thread.role === 'OWNER' || thread.role === 'ADMIN')
    );
  });
  /** The A/B host keeps two threads mounted; only the foreground layer may own the one native composer. */
  readonly nativeComposerActive = input(false);
  readonly workspaceActive = input.required<() => boolean>();
  /** The switch cube mounts the front composer and, while a flip is running, the outgoing one. */
  readonly composerMounted = input(true);
  readonly draftSource = input<'internal' | 'host'>('internal');
  readonly seedDraft = input<AccountComposerDraft | null>(null);
  readonly draftChange = output<AccountComposerDraft>();
  private readonly chatInput = viewChild(ChatInputComponent);

  /** Emits the threadId once messages or the retry surface can be presented after `init()` — the A/B buffer host
   *  awaits this before cross-fading a pane in, so the reveal never races a half-initialized kernel. Carries
   *  `threadId` (NOT `trd.id` — that's the AccountThreadState row id, a different value) so the host can
   *  discard stale emits from a superseded reset. Not emitted on teardown. */
  readonly ready = output<number>();

  private readonly viewportRef =
    viewChild<ElementRef<HTMLDivElement>>('viewport');
  private readonly containerRef =
    viewChild<ElementRef<HTMLDivElement>>('container');
  private readonly contentRef =
    viewChild<ElementRef<HTMLDivElement>>('content');
  private readonly envInjector = inject(EnvironmentInjector);
  private readonly userService = inject(UserService);
  private readonly sessionState = inject(SessionStateService);
  readonly selfUserId = computed(() => this.sessionState.account()?.userId);
  private readonly profileRepo = inject(ProfileRepository);
  private readonly namespaces = inject(ProfileNamespaceRepository);
  private readonly wsService = inject(WebsocketService);
  private readonly layout = inject(LayoutService);
  private readonly galleryViewer = inject(GalleryViewerService);
  private readonly nav = inject(NavStateMachineService);
  private readonly convList = inject(ConversationListService);
  private readonly transfers = inject(MediaTransferService);
  private readonly nativeUploads = inject(NativeUploadService);
  private readonly pasteQueue = new ThreadPasteQueueController((partId) =>
    this.nativeUploads.discard(partId),
  );
  readonly pasteItems = this.pasteQueue.items;
  readonly pasteOpen = this.pasteQueue.open;
  private readonly attachmentUploads = inject(AttachmentUploadQueueService);
  private readonly route = inject(DialogService);
  private readonly panelDialogs = inject(PanelDialogController);

  handleBack(): boolean {
    if (this.panelDialogs.handleBack()) return true;
    if (this.nav.searchOpen()) {
      this.nav.closeSearch();
      return true;
    }
    return false;
  }
  readonly chatboxDialogOpen = computed(
    () => this.panelDialogs.dialogs().length > 0,
  );
  /** Every routed dialog visually covers the composer. Keep the browser composer mounted and hide only
   *  its paint so the scroller's measured tail geometry cannot change while a global modal opens. */
  readonly dialogOpen = computed(() =>
    this.nav.paneStack().some((pane) => pane.kind === 'dialog'),
  );
  private readonly transloco = inject(TranslocoService);
  private readonly debugTools = inject(DebugToolsService);
  private readonly toast = inject(ToastService);
  private readonly sendOutbox = inject(ThreadSendOutbox);
  private readonly browserSendFiles = inject(BrowserSendFiles);
  private readonly sendRetry = new ThreadSendRetryController(this.sendOutbox, {
    message: (task) => this.messageSender.execute(task),
    webAttachment: (task) => this.transfers.executeWeb(task),
    nativeAttachment: (task) => this.transfers.executeNative(task),
  });
  private readonly messageSender = new ThreadMessageSendController(
    inject(MsgService),
    {
      threadId: () => this.lifecycle.binding?.threadId,
      // TODO: Composer owns reference intent and admission, not Chatbox interaction state.
      captureQuote: () => null,
      acknowledgeQuote: () => {
        // TODO: Acknowledge the composer-owned reference admission.
      },
      newClientMessageId: () => this.newClientMessageId(),
      surfaceFailure: (response) => this.surfaceSendFailure(response),
    },
    this.sendOutbox,
    inject(SessionLifecycleService),
  );
  private readonly composer = new ThreadComposerController({
    text: (intent) => this.messageSender.text(intent.text),
    image: (intent) =>
      this.sendChosenWebAttachments(
        Array.from(intent.files).filter((file) =>
          file.type.startsWith('image/'),
        ),
      ),
    file: (intent) => this.sendChosenWebAttachments(intent.files),
    nativeFiles: (intent) => this.sendChosenNativeAttachments(intent.files),
    link: (intent) => this.messageSender.link(intent.generationId),
    contact: (intent) => this.messageSender.contact(intent),
    paste: (intent) => this.appendWebPaste(intent.files, intent.text),
    audio: (intent) =>
      this.sendVoice(intent.blob, intent.duration, intent.mimeType),
  });
  private readonly memberProfiles = inject(MemberProfileRepository);
  private readonly profileSession = inject(SessionLifecycleService);
  private readonly destroyRef = inject(DestroyRef);
  readonly nativeComposer = inject(NativeComposerService);
  private readonly composerDrafts = inject(ComposerDraftService);
  private readonly linkGenerations = inject(LinkCardGenerationService);
  private readonly nativeDraft = new NativeComposerDraftController(
    this.composerDrafts,
    this.linkGenerations,
  );
  readonly searchMentionMembers = async (
    query: string,
  ): Promise<ChatMember[]> => {
    const binding = this.lifecycle.binding;
    const session = this.profileSession.capture();
    const threadId = binding?.threadId;
    const trd = this.userMsgTrd();
    if (threadId === undefined || trd?.type !== 'GROUP') return [];
    const allLabel = this.transloco.translate('chat.mentionAll');
    const { includeAll, memberLimit } = mentionSearchPlan(
      query,
      allLabel,
      this.canAdministerGroup(),
    );
    const eligible = await this.memberProfiles.queryPage(threadId, {
      take: memberLimit,
      search: query,
      exclude: selfMentionIdentity(trd, this.sessionState.account()?.account),
    });
    if (
      !binding ||
      binding.signal.aborted ||
      !this.profileSession.isCurrent(session)
    )
      return [];
    const members: ChatMember[] = eligible.map((member) => ({
      // Mention entity ids are serialized as v1 user entities:
      // somfp://user/<namespaceId>/<account>. The member's namespaceId is the
      // group origin's subject namespace (0 for a member hosted by the origin).
      id: `${member.namespaceId}/${member.account}`,
      label: member.name,
      profile: groupMemberAvatarProfile(trd, member),
    }));
    if (includeAll)
      members.unshift({
        id: ALL_MENTION_ID,
        label: allLabel,
      });
    return members;
  };
  private nativeComposerContextId: number | null = null;
  private nativeComposerThreadId: number | null = null;
  // TODO: Independent composer measures absolute positioning once on entry after
  // workspace stability. No bounds observers, RAF following or freeze/flush bridge.
  // Exit uses its captured position; native publication belongs to composer entry.

  // TODO: Move viewport/content, source/kernel ownership and render transactions
  // together into the conversation scene. The fixed-content outer host owns only
  // activation, binding cancellation and the mounted scene ref. Do not migrate
  // this host-wide resource container as a reusable kernel/source cache.
  private readonly scrollerResource = new ScrollerResource();
  readonly kernel = computed(() => {
    const resource = this.scrollerResource.context;
    return resource.phase === 'initialized' ? resource.kernel : null;
  });
  readonly lifecycle = new ChatSurfaceLifecycle();
  // TODO: Apply explicit query/conversation empty evidence in the scene transaction.
  // Missing initialization or a trimmed window is not an empty conversation.
  readonly confirmedEmpty = signal(false);
  private readonly presentation = signal<
    'unbound' | 'loading' | 'history' | 'blocked' | 'error'
  >('unbound');
  readonly interactionActive = computed(() => {
    const state = this.lifecycle.state();
    return (
      this.workspaceActive()() && state.phase === 'bound'
    );
  });
  readonly composerBinding = computed(() =>
    this.blockedPeer() ||
    this.friendshipEnded() ||
    this.readOnlyGroup() ||
    this.sendPaused()
      ? undefined
      : this.lifecycle.binding,
  );
  private get currentTrdId(): number | null {
    return this.lifecycle.binding?.threadId ?? null;
  }
  private get kernelReady(): boolean {
    return this.presentation() === 'history';
  }
  // TODO: Pin is active-only. Clear synchronously on deactivation; activation
  // measures current bottom geometry, never restores the prior binding's pin.
  // A pinned transform anchors to the last rendered element's position.
  private readonly pinnedToBottom = signal(false);
  // TODO: Conversation binding supplies the frozen unread boundary to transform.
  // No divider-ready flag or imperative divider application path.
  readonly atBottom = signal(true);
  /** Incoming message signals received while the user is reading history. Cleared only after the viewport
   *  reaches the visible newest zone, not merely the kernel's much wider newer-prefetch threshold. */
  /** The frozen unread boundary is above the visible viewport; shown as the upward counterpart to latest. */
  /** True while the kernel fetches the initial batch on a thread open (or re-init on switch). Used only to
   *  keep the empty-thread state hidden until init settles; ChatPane owns the switch-loading spinner. */
  readonly windowJumpState = signal<'idle' | 'loading' | 'missing' | 'failed'>(
    'idle',
  );
  private windowJumpOptions?: CbWindowNavigation;

  readonly initialLoading = signal(true);
  readonly initialLoadFailed = signal(false);
  readonly showWindowSkeleton = computed(
    () =>
      this.windowJumpState() === 'loading' ||
      (this.presentation() === 'loading' &&
        this.initialLoading() &&
        !this.initialLoadFailed()),
  );
  readonly selectionMode = signal(false);
  readonly selectedMessageIds = signal<ReadonlyMap<number, boolean>>(new Map());
  readonly selectedCount = computed(() => this.selectedMessageIds().size);

  toggleSelectedMessage(seq: number): void {
    this.selectionMode.set(true);
    this.selectedMessageIds.update((selected) => {
      const next = new Map(selected);
      if (next.has(seq)) next.delete(seq);
      else next.set(seq, true);
      return next;
    });
  }

  /** Conversation block state for both P2P and groups. */
  readonly blockedPeer = computed(() => !!this.userMsgTrd()?.blocked);
  readonly friendshipEnded = computed(
    () =>
      this.userMsgTrd()?.type === 'P2P' &&
      this.userMsgTrd()?.conversationState === 'READ_ONLY',
  );
  readonly readOnlyGroup = computed(
    () =>
      this.userMsgTrd()?.type === 'GROUP' &&
      this.userMsgTrd()?.conversationState === 'READ_ONLY',
  );
  /** Per-user quota breaker tripped for the local user → sending/uploading is paused server-side. Set when a
   *  send returns QUOTA_EXCEEDED; cleared on the next successful send (which implies the breaker was lifted,
   *  e.g. an admin added quota or UTC midnight reset it). */
  readonly sendPaused = signal(false);
  /** The media viewer must also suppress the native sibling composer, which otherwise sits outside the
   *  WebView DOM and can remain visible above a CDK overlay. The browser composer uses the same flag. */
  readonly mediaViewerOpen = computed(() =>
    this.nav.paneStack().some((pane) => pane.kind === 'gallery'),
  );
  /** Native composer is a sibling of the WebView, so CSS stacking cannot place a web overlay above it.
   *  Treat every chat aside/transient pane as a higher semantic layer and unmount the native surface
   *  while that layer is active. This covers peer profile/group info as well as dialogs and viewers.
   *  A FULLSCREEN call overlay (CallOverlayService, body-level) is likewise above the native surface —
   *  but it is not part of the chat pane stack, so it must be named here explicitly. A minimized call
   *  (banner) does NOT occlude: the composer stays usable mid-call. */
  readonly nativeComposerOccluded = computed(
    () =>
      (this.callEvents.callState().phase !== 'idle' &&
        !this.callPresentation.minimized()) ||
      this.nav
        .paneStack()
        .some(
          (pane) => pane.kind !== 'dialog' || pane.presentation !== 'chatbox',
        ) ||
      this.pasteOpen(),
  );
  /** A higher layer requires the composer to step aside. The browser composer stays mounted under every
   *  routed dialog; the native composer stays under non-chatbox dialogs via `nativeComposerOccluded`. */
  readonly composerAvoided = computed(() =>
    this.nativeComposer.supported
      ? this.chatboxDialogOpen() || this.nativeComposerOccluded()
      : this.dialogOpen() || this.nativeComposerOccluded(),
  );
  /** Hero-card content for the empty-thread placeholder. P2P shows the peer; GROUP shows the group. The name
   *  reuses displayThreadName (alias-aware) and the avatar reuses the same IDB-backed identity the conversation
   *  list uses, so an alias / cached avatar renders identically here and in the list. */
  readonly emptyTitle = computed(() => {
    const t = this.userMsgTrd();
    return t ? displayThreadName(t) : '';
  });
  readonly emptyIsGroup = computed(() => this.userMsgTrd()?.type === 'GROUP');
  readonly emptyAvatarType = computed<UserAvatarType>(() => {
    const t = this.userMsgTrd();
    return t ? conversationAvatarType(t) : UserAvatarType.OTHER;
  });
  readonly emptyAvatarAccount = computed<string | undefined>(() => {
    const t = this.userMsgTrd();
    return t ? conversationAvatarAccount(t) : undefined;
  });
  readonly emptyAvatarNamespaceId = computed(() => {
    const t = this.userMsgTrd();
    return t ? conversationAvatarNamespaceId(t) : 0;
  });
  readonly emptyAvatarProfile = computed(() => {
    const t = this.userMsgTrd();
    return t ? conversationAvatarProfile(t) : undefined;
  });
  /** Hint copy varies by state: a blocked peer can't be messaged until unblocked, so the "say hello" line is
   *  swapped for an unblock prompt; otherwise it is per thread type. Returns a transloco key. */
  readonly emptyHintKey = computed(() => {
    if (this.blockedPeer()) return 'chat.emptyBlockedHint';
    return this.emptyIsGroup() ? 'chat.emptyGroupHint' : 'chat.emptyP2PHint';
  });

  /** Non-audio attachments share one FIFO upload lane. All selected tasks are registered before the
   * first upload starts, so the aggregate send box is the only pending UI and keeps the full batch in
   * selection order. Voice notes deliberately bypass this lane. */

  private openedAnnouncementKey: string | null = null;

  constructor() {
    // TODO: Render Entries directly and synchronously acknowledge the host commit.
    // Angular owns child reuse/destruction; no row registry or album deletion callback.
    // TODO: Retain the actual outgoing Angular scene DOM at the host boundary.
    // Unbind producers without copying header/composer state; only explicit host
    // destruction or Angular scene replacement destroys that retained view.
    // TODO: Route unread display changes through requestChange({ kind: 'unread',
    // seq }). Retain only this display's position and derive the divider in transform.
    // Reconnect any conversation-list attention suppression from active/pinned
    // facts separately; it must not gate divider rendering or use page visibility.
    // TODO: Feed outbox-backed presentation into requestSendActivityChange.
    // Three-dot state is independent of Entries and the viewed history position;
    // do not restore tail caches or refresh the message presentation to update it.
    const appearance = inject(ChatAppearanceService);
    effect(() => {
      appearance.showSelfAvatar();
      untracked(() => this.scrollerResource.viewportChanged());
    });
    this.lifecycle.state$
      .pipe(takeUntilDestroyed())
      .subscribe((state) => untracked(() => this.applyLifecycle(state)));
    effect(() => {
      this.panelDialogs.threadId = this.threadId();
    });
    effect(() => this.synchronizeForeground());
    effect(() => {
      const thread = this.userMsgTrd();
      const active = this.nativeComposerActive();
      const dialogOpen = this.chatboxDialogOpen();
      if (!active || !thread || !this.workspaceActive()()) {
        this.openedAnnouncementKey = null;
        return;
      }
      if (thread.type !== 'GROUP') return;
      if (dialogOpen) {
        const displayed = this.panelDialogs
          .dialogs()
          .find(
            (dialog) =>
              dialog.scopeThreadId === thread.threadId &&
              dialog.component === GroupAnnouncementComponent,
          );
        const feedId = displayed?.inputs?.['feedId'];
        if (typeof feedId === 'string')
          this.openedAnnouncementKey = `${thread.threadId}:${feedId}`;
        return;
      }
      const announcement = currentGroupAnnouncement(thread);
      if (
        !announcement ||
        BigInt(announcement.feedId) <=
          BigInt(thread.announcementReadFeedId ?? 0)
      )
        return;
      const key = `${thread.threadId}:${announcement.feedId}`;
      if (this.openedAnnouncementKey === key) return;
      this.openedAnnouncementKey = key;
      this.route.popupDlg(
        PopupType.GROUP_ANNOUNCEMENT,
        {
          threadId: thread.threadId,
          feedId: announcement.feedId,
          text: announcement.text,
          createdAt: announcement.createdAt,
          originCreatedAt: announcement.originCreatedAt,
        },
        undefined,
        { scopeThreadId: thread.threadId },
      );
    });
    effect(() => {
      const request = this.transfers.latestRequest();
      if (!request || request.threadId !== this.threadId()) return;
      // Reading the nonce makes repeated clicks for the same thread distinct. The kernel may still be
      // initializing after navigation; init's normal bottom positioning handles that cold case.
      request.nonce;
      const resource = this.scrollerResource.context;
      if (resource.phase === 'initialized' && this.interactionActive()) void resource.kernel.goToLatest();
    });
    effect(() => this.synchronizeKernel());
    // TODO: On activation/render/scroll, measure visible seqs immediately and report
    // once through the conversation provider. No read timer or pending cursor cache.
    // TODO: Consume explicit workspace layout/stability events in the scene.
    // Composer stabilization is independent of Entry content geometry and must
    // not restore a global reflow-freeze/flush compensation chain.
    effect(() => {
      const event = this.nativeComposer.event();
      if (!event || event.contextId !== this.nativeComposerContextId) return;
      this.handleNativeComposerEvent(event);
    });
  }

  private handleNativeComposerEvent(event: NativeComposerEvent): void {
    // Saving a draft reads and writes signal-backed state. A native event effect
    // must not subscribe to those signals and replay the same event indefinitely.
    untracked(() => this.dispatchNativeComposerEvent(event));
  }

  private nativeDraftRevision = 0;
  private nativeAdmission?: {
    binding: ChatSurfaceBinding;
    contextId: number;
    actionId?: number;
    revision: number;
    text: string;
    savedDraft?: NonNullable<ReturnType<ComposerDraftService['get']>>;
  };

  private dispatchNativeComposerEvent(event: NativeComposerEvent): void {
    switch (event.kind) {
      case 'interaction':
        if (this.chatboxDialogOpen()) this.panelDialogs.handleBack();
        return;
      case 'sendText':
        void this.admitNativeText(event);
        return;
      case 'cancelQuote':
        // TODO: Route cancellation to composer-owned reference state.
        return;
      case 'pickAttachment':
        void this.pickNativeComposerAttachment(event);
        return;
      case 'pasteFiles':
        this.appendNativePaste(event.files);
        return;
      case 'draft':
        this.nativeDraftRevision++;
        this.nativeDraft.set(event.text);
        this.saveNativeComposerDraft();
        return;
      case 'openLinkCard':
        this.openComposerLinkWebDialog(event.url, event.text);
        return;
      case 'linkMarkers':
        if (this.nativeDraft.text() !== event.text) this.nativeDraftRevision++;
        this.nativeDraft.set(event.text);
        this.nativeDraft.selectLink(event.links[0]?.href ?? null);
        this.saveNativeComposerDraft();
        return;
      case 'destroy':
        this.nativeDraft.set(event.text);
        this.saveNativeComposerDraft();
        return;
      case 'geometry':
      case 'recording':
        return;
    }
  }

  // TODO: Replace native text/range adaptation with canonical content supplied by
  // the Rust composer boundary. Kotlin reports EditText facts only; Rust owns UTF-16
  // range validation, trim-offset handling, escaping and mention serialization.
  // Remove this conversion after migrating the native event producer and contract
  // together. Preserve context/action admission guards and draft acknowledgement;
  // canonical content must not be trimmed or serialized a second time in Chatbox.
  private async admitNativeText(
    event: Extract<NativeComposerEvent, { kind: 'sendText' }>,
  ): Promise<void> {
    const text = event.text.trim();
    if (!text) {
      this.nativeComposer.acknowledge(event.actionId, false);
      return;
    }
    const leadingTrim = event.text.length - event.text.trimStart().length;
    const mentions = (event.mentions ?? []).map((mention) => ({
      ...mention,
      start: mention.start - leadingTrim,
      end: mention.end - leadingTrim,
    }));
    await this.admitNativeDraft(
      { kind: 'text', text: serializeNativeComposerText(text, mentions) },
      event.contextId,
      event.actionId,
    );
  }

  private async admitNativeDraft(
    intent: Extract<ChatSendIntent, { kind: 'text' | 'link' }>,
    contextId: number,
    actionId?: number,
  ): Promise<void> {
    const binding = this.lifecycle.binding;
    if (
      !binding ||
      binding.signal.aborted ||
      contextId !== this.nativeComposerContextId
    )
      return;
    if (
      this.nativeAdmission?.binding === binding &&
      this.nativeAdmission.contextId === contextId
    ) {
      if (actionId !== undefined && actionId !== this.nativeAdmission.actionId)
        this.nativeComposer.acknowledge(actionId, false);
      return;
    }
    const revision = this.nativeDraftRevision;
    const text = this.nativeDraft.text();
    const pending: NonNullable<ChatboxComponent['nativeAdmission']> = {
      binding,
      contextId,
      actionId,
      revision,
      text,
    };
    this.nativeAdmission = pending;
    const savedDraft = this.composerDrafts.get(binding.threadId);
    if (savedDraft?.plainText === text) pending.savedDraft = savedDraft;
    const session = this.profileSession.capture();
    const current = () =>
      !binding.signal.aborted &&
      this.lifecycle.binding === binding &&
      this.nativeComposerContextId === contextId &&
      this.profileSession.isCurrent(session);
    try {
      await this.admitSendIntent(intent);
      if (this.profileSession.isCurrent(session) && pending.savedDraft)
        this.composerDrafts.clearIfCurrent(
          binding.threadId,
          pending.savedDraft,
        );
      if (!current()) return;
      const unchanged =
        revision === this.nativeDraftRevision &&
        this.nativeDraft.text() === text;
      // Android's acknowledgment clears its current EditText unconditionally.
      // Release the pending action without clearing if the user has edited meanwhile.
      if (actionId !== undefined)
        this.nativeComposer.acknowledge(actionId, unchanged);
      else if (unchanged)
        this.nativeComposer.update(contextId, { clearDraft: true });
      if (unchanged) {
        this.nativeDraft.set('');
        this.nativeDraft.clearLink();
        this.saveNativeComposerDraft();
      }
    } catch {
      if (!current()) return;
      if (actionId !== undefined)
        this.nativeComposer.acknowledge(actionId, false);
      this.toast.warn(this.transloco.translate('transfer.messageFailed'));
    } finally {
      if (this.nativeAdmission === pending) this.nativeAdmission = undefined;
    }
  }

  /** Existing Web dialog opened by the native composer's link action. */
  private composerLinkWebDialog?: DlgRef;

  private openComposerLinkWebDialog(url: string, text: string): void {
    const binding = this.lifecycle.binding;
    if (!binding || !url || this.composerLinkWebDialog) return;
    const contextId = this.nativeComposerContextId;
    const revision = this.nativeDraftRevision;
    this.nativeDraft.set(text);
    this.nativeDraft.consumeLink(
      url,
      text,
      (generationId) => {
        if (binding.signal.aborted || this.lifecycle.binding !== binding)
          return;
        this.saveNativeComposerDraft();
        const close = () => {
          const dialog = this.composerLinkWebDialog;
          this.composerLinkWebDialog = undefined;
          dialog?.close();
        };
        binding.signal.addEventListener('abort', close, { once: true });
        this.composerLinkWebDialog = this.route.popupDlg(
          PopupType.LINK_CARD_GENERATION,
          { generationId, originalText: text, mode: 'composer' },
          (result) => {
            binding.signal.removeEventListener('abort', close);
            this.composerLinkWebDialog = undefined;
            if (binding.signal.aborted || this.lifecycle.binding !== binding)
              return;
            if (result?.kind === 'retry') {
              this.nativeDraft.clearLink();
              this.openComposerLinkWebDialog(url, text);
            } else if (
              result?.kind === 'link' &&
              contextId !== null &&
              revision === this.nativeDraftRevision &&
              this.nativeDraft.text() === text
            ) {
              void this.admitNativeDraft(result, contextId);
            }
          },
          { scopeThreadId: binding.threadId },
        );
      },
      () => {
        if (!binding.signal.aborted)
          this.toast.warn(this.transloco.translate('linkCard.generateFailed'));
      },
    );
  }

  private async pickNativeComposerAttachment(
    event: Extract<NativeComposerEvent, { kind: 'pickAttachment' }>,
  ): Promise<void> {
    const binding = this.lifecycle.binding;
    if (!binding) return;
    try {
      const files = await this.nativeUploads.pick(
        event.source === 'gallery' ? 'image' : 'file',
      );
      if (binding.signal.aborted) return;
      if (files.length) this.onSendIntent({ kind: 'native-files', files });
      this.nativeComposer.acknowledge(event.actionId, true);
    } catch {
      if (binding.signal.aborted) return;
      this.nativeComposer.acknowledge(event.actionId, false);
      this.toast.warn(this.transloco.translate('transfer.pickFailed'));
    }
  }

  /** Synchronize input changes without reviving a resident explicitly idled by the host. */
  private synchronizeKernel(): void {
    if (this.lifecycle.state().phase === 'destroyed') return;
    const vp = this.viewportRef();
    const ct = this.contentRef();
    const trd = this.userMsgTrd();
    if (!vp || !ct) return;
    if (!this.scrollerResource.context.kernel)
      this.prepareScroller(vp.nativeElement, ct.nativeElement);
    const binding = this.lifecycle.binding;
    if (!binding || !trd || binding.threadId !== trd.threadId) return;
    // TODO: Handle blocked updates through the binding-owned conversation
    // subscription. Seed blocked from the initial snapshot and treat it as a
    // high-priority state; preserve the existing blocked presentation and disable
    // composer without suppressing context attachment or active ownership.
    // The same subscription delivers teardown facts and exact latest seq/author
    // pairs. Do not infer the latest author from an independent preview record.
    // TODO: Subscribe to conversation seq/author facts before source creation.
    // Submit each notification to scene requestChange and retain its sender;
    // do not bounce head notifications through source or collapse them to max(seq).
  }

  /** Foreground ownership belongs to the shell, not network history readiness. */
  private synchronizeForeground(): void {
    const binding = this.lifecycle.binding;
    const foreground = this.workspaceActive()();
    if (binding)
      untracked(() => {
        // TODO: On active-owner change, attach current context/draft to the
        // independent composer and capture synchronous initial height. No cube
        // flip; conversation permissions must not prevent context updates.
        // Workspace owns hiding; composer owns theme, draft restoration, native
        // context identity and geometry registration. Do not restore show/update here.
        // Background pool instances stay bound. Only the active one follows the live tail.
        const resource = this.scrollerResource.context;
    if (resource.phase !== 'initialized') return;
    const scroller = resource.kernel;
        scroller.setFollowBottom(foreground);
        scroller.activeChanged();
      });
  }

  /** Lifecycle notifications are synchronous; Angular effects only project metadata. */
  private applyLifecycle(state: ChatSurfaceState): void {
    if (state.phase === 'bound') {
      if (this.presentation() !== 'unbound') return;
      const thread = this.userMsgTrd();
      if (!thread || thread.threadId !== state.binding.threadId) return;
      this.presentation.set('loading');
      if (thread.blocked) this.presentBlockedThread(thread.threadId);
      else {
        this.initialLoading.set(true);
        this.initialLoadFailed.set(false);
        // The bound shell/composer is ready independently of history setup.
        // A host may synchronously revoke this binding while promoting it.
        this.ready.emit(thread.threadId);
        if (this.lifecycle.binding === state.binding) this.initScroller(thread);
      }
      return;
    }
    // TODO: Move this resource release to independent composer session disposal.
    // Until then, release unsent paste previews/native files on binding exit.
    this.pasteQueue.cancel();
  }

  private prepareScroller(
    _viewport: HTMLDivElement,
    _content: HTMLDivElement,
  ): void {
    // TODO: Create one kernel per binding and own the synchronous render commit.
    // Navigation/query work belongs to the host/source, not a kernel callback.
    // Preserve geometry notifications for sticky overlays and bottom presentation.
    // Report fully visible seqs through the conversation provider's read capability;
    // mention effects belong to mounted message components, not CbItem callbacks.
    // Reconnect composer geometry and follow-bottom behavior using the new contract.
    throw new Error('TODO: initialize binding-owned Entry kernel');
  }

  /** Binding-scoped input for message/gap/spinner components, never the kernel. */
  readonly messageTombs = signal<Observable<MessageTombs>>(EMPTY);

  private initScroller(trd: ConversationItem): void {
    const binding = this.lifecycle.binding;
    const kernel = this.scrollerResource.context.kernel;
    if (!binding || !kernel) return;
    const deletions = defer(() => binding.signal.aborted
      ? EMPTY
      : this.database.tombstoneCommitted$.pipe(
          filter((event) => event.threadId === binding.threadId),
          takeUntil(fromEvent(binding.signal, 'abort')),
        ));
    const tombs = deletions.pipe(
      map((event): MessageTombs => new Map(
        event.deletions.map(({ seq, type }) => [seq, type]),
      )),
      share(),
    );
    // Binding abort completes this stream; no parallel subscription lifetime.
    tombs.subscribe((batch) => {
      this.selectedMessageIds.update((selected) => {
        const next = new Map(selected);
        for (const seq of batch.keys()) next.delete(seq);
        return next;
      });
    });
    this.messageTombs.set(tombs);
    // TODO: Interaction surfaces consume tombs in their owning components; the
    // host only supplies binding-filtered facts and never centrally clears them.
    // TODO: Read the frozen entry boundary from the binding conversation provider.
    // Conversation owns unread state and read reporting; do not query it here.
    this.openMessageWindow(trd, { kind: 'openConversation' });
  }

  private openMessageWindow(
    _thread: ConversationItem,
    _scenario: MessageWindowScenario,
  ): void {
    // TODO: Immediately replace the binding-owned window. Obtain conversation
    // facts through its provider, query source if needed, and synchronously commit.
    // Actual I/O uses binding cancellation; no navigation-completion Promise or
    // initialization subscription. Measure/read once after render without caching.
    throw new Error('TODO: connect immediate binding window replacement');
  }

  private createBindingSource(
    _thread: ConversationItem,
    _binding: ChatSurfaceBinding,
  ): HttpItemSource {
    // TODO: Construct the one-shot source with message database capabilities,
    // outbox and binding signal. Entry-read facts come from conversation provider.
    // Live notifications update conversation/presentation, not kernel demand.
    throw new Error('TODO: create binding source without thread adapter');
  }

  private readonly database = inject(WebdbService);
  private readonly sendingPresentation = inject(SendingTaskPresentation);
  readonly tailCueVisible = signal(false);
  private readonly tailCues = new Map<
    HTMLElement,
    {
      sync: (enabled: boolean) => boolean;
      cue: HTMLElement;
      contains: (seq: number) => boolean;
    }
  >();


  private tailPeerAvatar(peer: ThreadAuthor): TailOverlapPeerAvatar {
    const trd = this.userMsgTrd();
    const domainSource: AvatarDomainSource =
      trd?.type === 'GROUP'
        ? {
            type: 'profile-namespace',
            publisherNamespaceId: trd.publisherNamespaceId,
            profileNamespaceId: peer.namespaceId,
          }
        : { type: 'namespace', namespaceId: peer.namespaceId };
    let profile: AvatarProfileRef | undefined;
    if (
      trd?.type === 'P2P' &&
      trd.account === peer.account &&
      trd.publisherNamespaceId === peer.namespaceId
    ) {
      profile = conversationAvatarProfile(trd);
    } else if (trd?.type === 'GROUP' && trd.publisherNamespaceId === 0) {
      const p2p = this.convList
        .items()
        .find(
          (item) =>
            item.type === 'P2P' &&
            item.account === peer.account &&
            item.publisherNamespaceId === peer.namespaceId,
        );
      if (p2p) profile = conversationAvatarProfile(p2p);
    }
    return {
      key: `${peer.namespaceId}\0${peer.account}`,
      account: peer.account,
      namespaceId: peer.namespaceId,
      domainSource,
      profile,
    };
  }

  private updateTailCueVisibility(): void {
    let visible = false;
    for (const { cue } of this.tailCues.values()) {
      if (!cue.offsetHeight) continue;
      const viewport = this.viewportRef()?.nativeElement;
      if (!viewport) continue;
      const bounds = viewport.getBoundingClientRect();
      const rect = cue.getBoundingClientRect();
      if (
        isTailCueVisible(
          rect.top,
          rect.bottom,
          bounds.top,
          bounds.bottom,
          this.tailCueVisible(),
        )
      )
        visible = true;
    }
    this.tailCueVisible.set(
      visible || Boolean(this.scrollerResource.context.kernel?.isPinnedToBottom()),
    );
  }

  // TODO: Message components own menu actions, placement and tomb cleanup.
  // Register menu activation with the global exclusive-menu service; root bubbling
  // clicks dismiss the active registration, while menu/opening clicks stop bubbling.
  async copySelectedMessages(): Promise<void> {
    // TODO: Query selected seqs through the source at action time and apply tombs.
    // Use selectedMessagesCopyText with raw messages and an explicit sender-name
    // resolver. The pure copy helper preserves text and transcript fallbacks;
    // do not rebuild display DTOs or derive clipboard text from mounted DOM.
    // Single-message copy eligibility belongs to each owning message menu (media
    // fallback labels alone must not enable its copy action). Report clipboard
    // failure and exit selection only after a successful write.
    throw new Error('TODO: copy selected messages by seq');
  }

  private async openSenderProfile(
    profileRef: AvatarProfileRef | undefined,
    _anchor: DOMRect,
  ): Promise<void> {
    const conversation = this.userMsgTrd();
    if (conversation?.type === 'P2P') {
      if (!profileRef || conversation.account !== profileRef.account) return;
      this.route.popupDlg(PopupType.PEER_PROFILE);
      return;
    }
    const session = this.profileSession.capture();
    const threadId = this.threadId();
    if (threadId === undefined || !profileRef) return;
    const demand = avatarProfileDemand(profileRef);
    if (!demand) return;
    let profile: ResolvedProfile | undefined;
    try {
      profile = await firstValueFrom(this.profileRepo.resolve(demand));
    } catch {
      return;
    }
    if (!profile) return;
    // Resolve the member's namespace in the group's publisher space.
    // A member namespace is never a receiver-local publisher ID.
    const memberHomeDomain = await firstValueFrom(
      this.namespaces
        .resolve({
          publisherNamespaceId: profileRef.publisherNamespaceId,
          profileNamespaceId: profileRef.profileNamespaceId,
        })
        .pipe(
          map(namespaceDisplayDomain),
          catchError(() => of(null)),
        ),
    );
    if (!this.profileSession.isCurrent(session) || this.threadId() !== threadId)
      return;
    const friendThreadId = this.convList
      .items()
      .find(
        (item) =>
          item.type === 'P2P' &&
          item.account === profile.account &&
          item.conversationState === 'ACTIVE',
      )?.threadId;
    this.route.popupDlg(
      PopupType.CONTACT_IDENTITY,
      {
        identity: {
          account: profile.account,
          name: profile.name,
          profile: profileRef,
          bio: profile.bio,
          domain: memberHomeDomain ?? '',
          namespaceId: profile.namespaceId,
          friendThreadId,
          relationship:
            profile.account === this.sessionState.account()?.account
              ? 'SELF'
              : friendThreadId === undefined
                ? 'NONE'
                : 'FRIEND',
        },
      },
      undefined,
      { scopeThreadId: threadId },
    );
  }

  exitSelectionMode(): void {
    this.selectionMode.set(false);
    this.selectedMessageIds.set(new Map());
  }

  // TODO: Owning message menus perform copy/reference/forward eligibility checks
  // and confirmed withdraw/report actions via MsgService. HTTP success must not
  // remove a row; committed tombs drive component deletion state.

  openSelectedForwardDialog(): void {
    // TODO: Resolve current selected seqs for forwarding; never retain render objects.
    throw new Error('TODO: forward selected messages by seq');
  }

  // TODO: Pass selection seqs as Angular inputs; never patch mounted row DOM.

  private onScroll(info: CbScrollInfo): void {
    this.updateTailCueVisibility();
    this.pinnedToBottom.set(
      Boolean(this.scrollerResource.context.kernel?.isPinnedToBottom()),
    );
    this.atBottom.set(isMessageViewportAtBottom(info));
    // TODO: Immediately measure/report read through the conversation provider.
    // TODO: Derive unread-jump visibility from the provider boundary and DOM geometry.
    // Position changes participate in the host render transaction, never a timer.
  }

  // TODO: Native Entry avatars use CSS sticky within their intended group extent.
  // Preserve self-avatar preference and group head/tail presentation without copied
  // overlay avatars, mounted-geometry scans or source-avatar hiding. Verify sticky
  // containing blocks and integer-pixel top reserve in the shared positioning div.

  scrollToLatest(): void {
    if (!this.lifecycle.binding) return;
    const resource = this.scrollerResource.context;
    if (resource.phase !== 'initialized') return;
    void resource.kernel.goToLatest();
  }

  scrollToUnread(): void {
    // TODO: Pass the conversation provider's entry target to the window-load path.
    throw new Error('TODO: connect conversation unread navigation');
  }

  openUploadDetails(): void {
    const binding = this.lifecycle.binding;
    if (!binding || binding.signal.aborted) return;
    const { threadId } = binding;
    this.route.popupDlg(
      PopupType.UPLOAD_DETAIL,
      {
        threadId,
        messageActions: {
          cancel: async (cid: string) => {
            if (!binding.signal.aborted) await this.cancelPending(cid);
          },
          retry: async (cid: string) => {
            if (!binding.signal.aborted) await this.retrySend(cid);
          },
        },
      },
      undefined,
      { scopeThreadId: threadId },
    );
  }

  // ---------- ChatInputComponent intent → durable outbox admission ----------

  /** Acknowledge text/link only when the outbox owns the send durably. */
  onSendIntent(request: ChatSendRequest): void {
    const admission = this.admitSendIntent(request);
    if (request.kind === 'text' || request.kind === 'link') {
      request.admit(admission);
    } else {
      void admission.catch(() =>
        this.toast.warn(this.transloco.translate('transfer.messageFailed')),
      );
    }
  }

  private async admitSendIntent(intent: ChatSendIntent): Promise<void> {
    if (!this.composerBinding() || !this.interactionActive())
      throw new Error('Composer is not bound and interactive');
    await this.composer.dispatch(intent);
  }

  private async chooseCombinedSend(count: number): Promise<boolean | null> {
    if (count < 2) return false;
    return new Promise((resolve) => {
      this.route.popupDlg(
        PopupType.CONFIRM,
        {
          icon: AppIconType.ATTACHMENTS,
          titleKey: 'chat.multiSend.title',
          messageKey: 'chat.multiSend.message',
          messageParams: { count },
          confirmKey: 'chat.multiSend.combined',
          cancelKey: 'chat.multiSend.separate',
        },
        (result) =>
          resolve(result === undefined ? null : result.action === 'confirm'),
      );
    });
  }

  private async sendChosenWebAttachments(
    files: readonly File[],
  ): Promise<void> {
    const binding = this.lifecycle.binding;
    if (!binding) return;
    const list = Array.from(files);
    if (list.length === 0) return;
    const combined = await this.chooseCombinedSend(list.length);
    if (combined === null || binding.signal.aborted) return;
    if (combined) await this.sendWebGallery(list);
    else await this.sendAttachments(list);
  }

  private async sendChosenNativeAttachments(
    files: readonly NativeUploadSelection[],
  ): Promise<void> {
    const binding = this.lifecycle.binding;
    if (!binding) return;
    const combined = await this.chooseCombinedSend(files.length);
    if (combined === null || binding.signal.aborted) return;
    // Native gallery upload uses the same atomic server barrier; its streaming implementation is
    // added alongside the batch retry resource. Until then, the secondary behavior remains exact.
    if (combined) await this.sendNativeGallery(files);
    else await this.sendNativeAttachments(files);
  }

  /** Register the complete selection synchronously, then probe media metadata in parallel. Decoding a
   * large image or locating video metadata can delay that file's upload, but never the pending UI. */
  private async sendAttachments(
    files: ArrayLike<File>,
    waitForUploads = false,
  ): Promise<void> {
    const threadId = this.threadId();
    if (!threadId) return;
    const uploads: Promise<void>[] = [];
    for (const file of Array.from(files)) {
      const descriptor = this.browserSendFiles.retain(file, uuid());
      const task = {
        clientMessageId: this.newClientMessageId(),
        threadId,
        item: { type: uploadIntentForMime(file.type), file: descriptor },
      };
      try {
        await this.sendOutbox.enqueue(task);
      } catch (error) {
        this.browserSendFiles.release(descriptor.path);
        throw error;
      }
      const upload = this.transfers.executeWeb(task);
      // Execution records the failed phase; awaiting callers additionally receive the error.
      if (!waitForUploads) void upload.catch(() => undefined);
      uploads.push(upload);
    }
    if (waitForUploads) await Promise.all(uploads);
  }

  private async sendWebGallery(files: readonly File[]): Promise<void> {
    const threadId = this.threadId();
    if (!threadId || files.length < 2) return;
    const cid = this.newClientMessageId();
    const descriptors = files.map((file) => ({
      ...this.browserSendFiles.retain(file, uuid()),
      intent: uploadIntentForMime(file.type),
    }));
    const task = {
      clientMessageId: cid,
      threadId,
      item: { type: 'GALLERY' as const, files: descriptors },
    };
    try {
      await this.sendOutbox.enqueue(task);
    } catch (error) {
      for (const file of descriptors) this.browserSendFiles.release(file.path);
      throw error;
    }
    await afterNextPaint();
    await this.transfers.executeWeb(task);
  }

  private async sendNativeGallery(
    files: readonly NativeUploadSelection[],
  ): Promise<void> {
    const threadId = this.threadId();
    if (!threadId || files.length < 2) return;
    const task = {
      clientMessageId: this.newClientMessageId(),
      threadId,
      item: {
        type: 'GALLERY' as const,
        files: files.map((file) => ({
          ...this.nativeFileReference(file),
          intent:
            file.kind === 'image'
              ? ('IMAGE' as const)
              : file.kind === 'video'
                ? ('VIDEO' as const)
                : ('FILE' as const),
        })),
      },
    };
    await this.sendOutbox.enqueue(task);
    await this.transfers.executeNative(task);
  }

  private nativeFileReference(file: NativeUploadSelection) {
    return {
      path: file.path,
      partId: file.partId,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
    };
  }

  private async sendNativeAttachments(
    files: readonly NativeUploadSelection[],
  ): Promise<void> {
    const threadId = this.threadId();
    if (!threadId) return;
    for (const file of files) {
      const task = {
        clientMessageId: this.newClientMessageId(),
        threadId,
        item: {
          type:
            file.kind === 'image'
              ? ('IMAGE' as const)
              : file.kind === 'video'
                ? ('VIDEO' as const)
                : ('FILE' as const),
          file: this.nativeFileReference(file),
        },
      };
      await this.sendOutbox.enqueue(task);
      void this.transfers.executeNative(task).catch(() => undefined);
    }
  }

  private appendWebPaste(files: readonly File[], text: string): void {
    this.appendComposerText(text);
    this.pasteQueue.appendWeb(files);
  }

  private appendNativePaste(files: readonly NativeUploadSelection[]): void {
    this.pasteQueue.appendNative(files);
  }

  appendPanelPaste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    if (!data) return;
    this.appendWebPaste(Array.from(data.files), data.getData('text/plain'));
  }

  removePasteItem(id: string): void {
    this.pasteQueue.remove(id);
  }

  cancelPaste(): void {
    this.pasteQueue.cancel();
  }

  async confirmPaste(): Promise<void> {
    const items = this.pasteItems();
    if (items.length === 0) return;
    const combined = await this.chooseCombinedSend(items.length);
    if (combined === null) return;
    this.pasteQueue.take();
    if (combined && items.every((item) => item.source === 'web')) {
      const files = items.map(
        (item) => (item as Extract<ThreadPasteItem, { source: 'web' }>).file,
      );
      for (const item of items) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      await this.sendWebGallery(files);
      return;
    }
    if (combined && items.every((item) => item.source === 'native')) {
      await this.sendNativeGallery(
        items.map(
          (item) =>
            (item as Extract<ThreadPasteItem, { source: 'native' }>).selection,
        ),
      );
      return;
    }
    for (const item of items) {
      if (item.source === 'web') {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        await this.sendAttachments([item.file], true);
      } else {
        await this.sendNativeAttachments([item.selection]);
      }
    }
  }

  private appendComposerText(text: string): void {
    if (!text) return;
    if (!this.nativeComposer.supported) {
      this.chatInput()?.appendText(text);
      return;
    }
    this.nativeDraft.append(text);
  }

  /** Recordings use the same durable attachment admission as selected browser files. */
  private sendVoice(blob: Blob, _duration: number, mimeType: string): void {
    const type = mimeType || 'audio/webm';
    const file = new File([blob], `voice.${mimeTypeToExt(type)}`, { type });
    void this.sendAttachments([file], true).catch((error) => {
      this.toast.warn(error instanceof Error ? error.message : String(error));
    });
  }

  /** Daily quota failures are business responses (HTTP 200), so the HTTP error interceptor never sees
   * them. Keep the failed bubble/retry affordance and also explain why retrying today cannot succeed. */
  private surfaceSendFailure(res: StandardResponse<unknown>): void {
    if (
      res.code === BusinessCode.FRIEND_NOT_FOUND ||
      res.code === BusinessCode.GROUP_DISSOLVED
    ) {
      // Business refusals only explain the failed send. Relationship state
      // continues to arrive through the normal server feed.
      this.toast.warn(translateBizResult(res, this.transloco));
      return;
    }
    if (res.code === BusinessCode.FEDERATION_NAMESPACE_INACTIVE) {
      this.toast.warn(translateBizResult(res, this.transloco));
      return;
    }
    if (
      res.code === BusinessCode.QUOTA_EXCEEDED ||
      res.code === BusinessCode.FEDERATION_QUOTA_EXCEEDED ||
      res.code === BusinessCode.FEDERATION_PAYLOAD_TOO_LARGE ||
      res.code === BusinessCode.FEDERATION_CAPABILITY_DISABLED
    ) {
      // A local-user quota trip means this user's send/upload is paused until reset/admin action — surface
      // the persistent composer banner so they aren't left guessing why retries keep failing today.
      if (res.code === BusinessCode.QUOTA_EXCEEDED) this.sendPaused.set(true);
      this.toast.warn(translateBizResult(res, this.transloco));
    }
  }

  private surfaceSendQuota(res: StandardResponse<unknown>): void {
    this.surfaceSendFailure(res);
  }

  /** Append one non-audio upload to the component-wide FIFO. The returned promise represents this
   * exact job (not the whole queue), which lets paste wait for its attachments before sending text. */
  private enqueueAttachmentUpload(
    clientMessageId: string,
    job: () => Promise<void>,
  ): Promise<void> {
    const threadId = this.threadId() ?? 0;
    return threadId
      ? this.attachmentUploads.enqueue(threadId, () =>
          this.transfers.isUploading(clientMessageId)
            ? job()
            : Promise.resolve(),
        )
      : Promise.resolve();
  }

  private async currentMaxFileBytes(): Promise<number | undefined> {
    try {
      const response = await firstValueFrom(this.userService.getMyQuota());
      return response.code === 0
        ? response.data?.breaker.maxFileBytes
        : undefined;
    } catch {
      // A failed preflight must not substitute a stale hard-coded policy; upload admission is authoritative.
      return undefined;
    }
  }

  /** Retry the durable intent without creating a history placeholder. */
  async retrySend(clientMessageId: string): Promise<void> {
    await this.sendRetry.retry(clientMessageId);
  }

  private async cancelPending(clientMessageId: string): Promise<void> {
    const row = this.sendOutbox.get(clientMessageId);
    if (!row) return;
    if (row.execution.kind === 'attachment') {
      await this.transfers.discard(clientMessageId);
    } else {
      await this.sendOutbox.remove(clientMessageId);
    }
  }

  private newClientMessageId(): string {
    return uuid();
  }

  /** Present the non-kernel blocked state and satisfy ChatPane's ready handshake.
   *  Keep the pane cold so unblocking the same thread starts a fresh message kernel. */
  private presentBlockedThread(threadId: number): void {
    const binding = this.lifecycle.binding;
    if (!binding || binding.threadId !== threadId) return;
    this.initialLoading.set(false);
    this.initialLoadFailed.set(false);
    this.presentation.set('blocked');
    this.ready.emit(threadId);
  }

  private replaceMessageWindow(options: CbWindowNavigation): void {
    const thread = this.userMsgTrd();
    if (!thread || !this.lifecycle.binding) return;
    this.windowJumpOptions = options;
    if (options.kind === 'message') {
      this.openMessageWindow(thread, {
        kind: 'jumpToMessage', messageSeq: options.messageId,
        anchor: options.anchor, highlight: options.highlight,
      });
    } else {
      this.openMessageWindow(thread, { kind: 'goToLatest' });
    }
  }

  retryWindowJump(): void {
    if (this.windowJumpOptions)
      void this.replaceMessageWindow(this.windowJumpOptions);
  }

  returnToLatest(): void {
    void this.replaceMessageWindow({ kind: 'latest' });
  }

  /** End binding-owned work. Workspace owns exit animation and composer hiding. */
  unbind(): void {
    this.lifecycle.unbind();
  }

  /** Persist while the native context still owns the text. hide() clears its EditText after releasing
   *  the Web context, so neither its final TextWatcher event nor Activity destruction can save it. */
  private saveNativeComposerDraft(): void {
    const threadId = this.nativeComposerThreadId;
    if (!threadId) return;
    this.nativeDraft.save(threadId, escapeComposerText);
    const pending = this.nativeAdmission;
    if (
      pending?.binding.threadId === threadId &&
      pending.contextId === this.nativeComposerContextId &&
      pending.revision === this.nativeDraftRevision &&
      pending.text === this.nativeDraft.text()
    )
      pending.savedDraft = this.composerDrafts.get(threadId);
  }

  /** Only the host may create a binding; input updates never do so. */
  bind(): void {
    if (this.lifecycle.state().phase === 'destroyed') return;
    const vp = this.viewportRef()?.nativeElement;
    const ct = this.contentRef()?.nativeElement;
    const trd = this.userMsgTrd();
    if (!vp || !ct || !trd) return;
    const existing = this.lifecycle.binding;
    if (existing?.threadId === trd.threadId) {
      this.ready.emit(existing.threadId);
      return;
    }
    this.unbind();
    if (!this.scrollerResource.context.kernel) this.prepareScroller(vp, ct);
    this.lifecycle.bind(trd.threadId);
  }

  retryInitialLoad(): void {
    const thread = this.userMsgTrd();
    if (
      !this.initialLoadFailed() ||
      !thread ||
      this.lifecycle.binding?.threadId !== thread.threadId
    )
      return;
    // Retry the query within this binding; do not discard its one-shot source.
    // Composer ownership and binding lifetime are unchanged.
    this.initialLoadFailed.set(false);
    this.initialLoading.set(true);
    this.presentation.set('loading');
    this.openMessageWindow(thread, { kind: 'openConversation' });
  }

  /** Whether this pane has a reusable loading, message, retry, or blocked shell for the bound thread. The A/B
   *  host's fg-resident branch reads this so it only re-inits a genuinely COLD pane (re-open after a close)
   *  and skips a spurious reset on an already-warm one — which matters because every `promote()` flips
   *  `fgSlot` and re-triggers the coordinator, so without this guard a warm pane would be reset on every
   *  switch. A plain method (not a signal): a synchronous snapshot read, intentionally untracked. */
  isWarm(): boolean {
    return (
      this.presentation() !== 'unbound' &&
      this.lifecycle.binding?.threadId === this.userMsgTrd()?.threadId
    );
  }

  // ---------- chat header MORE-menu integration ----------

  /** Window navigation owns loading/missing/error presentation. A false result
   * can also mean superseded navigation; never turn it into a second toast. */
  async onSearchJump(id: number): Promise<void> {
    await this.jumpToMessage(id);
  }

  /** Host-level navigation controls. These preserve the chatbox abstraction without exposing its scroller. */
  scrollToTop(): void {
    if (!this.lifecycle.binding) return;
    const resource = this.scrollerResource.context;
    if (resource.phase !== 'initialized') return;
    resource.kernel.scrollToTop();
  }

  /** Search, composer and workspace geometry share the kernel viewport path. */
  viewportChanged(): void {
    this.scrollerResource.viewportChanged();
  }

  scrollInfo(): CbScrollInfo | undefined {
    return this.scrollerResource.context.kernel?.getInfo();
  }

  async jumpToMessage(id: number): Promise<boolean> {
    return this.jumpToHistoryAnchor({ kind: 'local', seq: id });
  }

  // TODO: Make this the scene's shared navigation path. Explicit thread-list reopen
  // first submits its display read-position change; ordinary local jumps do not.
  // Check mounted seq against the applied Entry list: admit/render pending changes
  // before scrolling. Otherwise reloadWindow via the existing source/kernel and
  // validate binding + navigation generation before applying the result. Do not use
  // unbind/bind as window navigation or create a separate reopen scheduler.
  // The legacy local smooth-scroll branch below does not yet implement that flow.
  jumpToHistoryAnchor(anchor: HistoryAnchor): Promise<boolean> {
    const binding = this.lifecycle.binding;
    const scroller = this.scrollerResource.context.kernel;
    if (!binding || binding.signal.aborted || !scroller) return Promise.resolve(false);
    if (anchor.kind === 'local')
      return jumpToMessage(scroller, anchor.seq).then((found) => found !== false);
    // TODO: Pass the origin target directly to source.loadWindow and use the same
    // synchronous build/rendered transaction. Never resolve existence/seq first.
    throw new Error('TODO: wire direct origin-target window loading');
  }

  private async jumpToQuoteAnchor(anchor: HistoryAnchor): Promise<void> {
    await this.jumpToHistoryAnchor(anchor);
  }

  ngOnDestroy(): void {
    this.lifecycle.destroy();
  }
}

function escapeComposerText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('\n', '<br>');
}

/** Let Angular commit and the browser paint pending transfer state before any media decoder sees the file. */
function afterNextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}

/** Read a file as a data URL (the optimistic image bubble's src until the server-URL real mounts on confirm). */
function readFileAsDataURL(f: File): Promise<string> {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === 'string' ? r.result : '');
    r.onerror = () => resolve('');
    r.readAsDataURL(f);
  });
}

/** Probe a video's real dimensions + duration via <video> loadedmetadata (for the optimistic cell +
 *  the VIDEO message content). The server does NOT probe — these are client-measured, server-untrusted.
 *  0 fallbacks on failure (layoutAlbum's ratio() tolerates 0 with a 4:3 fallback). */
function readVideoMeta(
  f: File,
): Promise<{ w: number; h: number; duration: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(f);
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => {
      const w = v.videoWidth || 0;
      const h = v.videoHeight || 0;
      const duration = Number.isFinite(v.duration) ? v.duration : 0;
      URL.revokeObjectURL(url);
      resolve({ w, h, duration });
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ w: 0, h: 0, duration: 0 });
    };
    v.src = url;
  });
}

/** Map a MediaRecorder audio MIME to a display extension for the synthesized voice File name. Cosmetic only —
 *  the backend re-derives the on-disk extension from the real bytes (magic-byte-trusted), so this never
 *  affects storage or serving; it just gives the clip a sensible filename. */
function mimeTypeToExt(mime: string): string {
  const m = (mime || '').toLowerCase();
  if (m.includes('mp4') || m.includes('m4a')) return 'mp4';
  if (m.includes('ogg')) return 'ogg';
  return 'webm'; // default: the Chrome/Android/Tauri MediaRecorder output
}

function uploadIntentForMime(
  mime: string,
): 'IMAGE' | 'VIDEO' | 'AUDIO' | 'FILE' {
  if (mime.startsWith('image/')) return 'IMAGE';
  if (mime.startsWith('video/')) return 'VIDEO';
  if (mime.startsWith('audio/')) return 'AUDIO';
  return 'FILE';
}
