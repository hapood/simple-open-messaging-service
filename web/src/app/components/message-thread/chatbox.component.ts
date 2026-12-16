import type { DialogRef } from '../../services/dialog-lifecycle';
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
  HostListener,
  inject,
  input,
  isDevMode,
  OnDestroy,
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
import { KbdOffsetDirective } from '../../directives/kbd-offset.directive';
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
import { ComposerDraftService } from '../../services/composer-draft.service';
import { ConversationListService } from '../../services/conversation-list.service';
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
import { UserAvatarType } from '../user-avatar/model';
import {
  ChatSurfaceLifecycle,
  type ChatSurfaceBinding,
  type ConversationBindingInput,
} from './chat-surface-lifecycle';
import { MsgService } from '../../services/message.service';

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
import { PopupType } from '../../services/dialog-contracts';
import { DialogService } from '../../services/dialog.service';
import { currentGroupAnnouncement } from '../../services/group-announcement';
import type { HistoryAnchor } from '../../services/history-anchor';
import type { ChatboxWindowTarget } from './chatbox-window-target';
import type { WindowCompletionCallback } from '../../lib/chat-box/operation-completion';
import { MemberProfileRepository } from '../../services/member-profile-store.service';
import { PanelDialogController } from '../../services/panel-dialog.service';
import type { ChatMember } from '../chat-editor/chat-editor.component';
import { ChatboxPopupComponent } from '../chatbox-popup/chatbox-popup.component';
import { GroupAnnouncementComponent } from '../group-announcement/group-announcement.component';
import { MessageWindowStatusComponent } from './message-window-status.component';
import { NativeComposerDraftController } from './native-composer-draft.controller';
import { ThreadComposerController } from './thread-composer.controller';
import { ThreadMessageSendController } from './thread-message-send.controller';
import {
  ThreadPasteQueueController,
  type ThreadPasteItem,
} from './thread-paste-queue.controller';
import { ThreadSendRetryController } from './thread-send-retry.controller';


/** Conversation Chatbox owned by Workspace.
 * TODO: Complete direct ownership of the Entry list, registered changes, independent
 * checks, three-node traversal and one render/position transaction. History source
 * and relative scroll player are focused capabilities, not a second layout owner.
 * Durable send execution is independent of this binding; no optimistic message
 * insertion or source pending area. Abort binding-owned work before chat rebind.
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
  readonly workspaceActive = input.required<() => boolean>();
  // TODO: Move embedded composer ownership to workspace without changing existing
  // platform behavior contracts; no outgoing/incoming cube-face mounting switch.
  // Composer retains its internal durable draft path until independent session
  // ownership is wired. No host seed/copy/forwarding protocol remains here.
  private readonly chatInput = viewChild(ChatInputComponent);

  private readonly viewportRef =
    viewChild<ElementRef<HTMLDivElement>>('viewport');
  private readonly containerRef =
    viewChild<ElementRef<HTMLDivElement>>('container');
  private readonly contentRef =
    viewChild<ElementRef<HTMLDivElement>>('content');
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
    if (this.selectionMode()) {
      this.exitSelectionMode();
      return true;
    }
    if (this.nav.searchOpen()) {
      this.nav.closeSearch();
      return true;
    }
    return false;
  }
  readonly chatboxDialogOpen = computed(
    () => this.panelDialogs.dialogs().length > 0,
  );
  /** Global dialogs request avoidance regardless of their content or presentation. */
  readonly dialogOpen = computed(() => this.nav.paneStack().length > 0);
  private readonly transloco = inject(TranslocoService);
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
  // Follow-bottom policy belongs to the scroller, not a copied Chatbox signal.
  // Clear it on focus loss; focus gain evaluates geometry instead of restoring pin.
  // TODO: Conversation binding supplies the frozen unread boundary to transform.
  // No divider-ready flag or imperative divider application path.
  readonly atBottom = signal(true);
  /** Initial window operation state, independent of workspace activation/motion.
   * Chatbox owns loading presentation; the kernel never fetches history. */
  readonly windowJumpState = signal<'idle' | 'loading' | 'missing' | 'failed'>(
    'idle',
  );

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
  /** Fullscreen calls and the embedded paste surface also request composer avoidance.
   * A minimized call does not occlude. Avoidance must not unmount or reset the composer.
   * TODO: Remove the paste flag when file confirmation moves into the internal dialog stack. */
  readonly nativeComposerOccluded = computed(
    () =>
      (this.callEvents.callState().phase !== 'idle' &&
        !this.callPresentation.minimized()) ||
      this.pasteOpen(),
  );
  /** Transitional aggregate; migrate internal dialogs to Chatbox-owned avoidance.
   * Chatbox observes its nonempty dialog stack and notifies composer; closing one
   * of several dialogs does not release avoidance. Release only this owner's request,
   * never resize/global requests. Avoidance does not dismiss or clear the session.
   * Workspace target visibility remains independent. Preserve external event hookups. */
  readonly composerAvoided = computed(
    () =>
      this.chatboxDialogOpen() ||
      this.dialogOpen() ||
      this.nativeComposerOccluded(),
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
    // TODO: Retain actual Chatbox DOM when unbound without copying display state.
    // Explicit destruction or same-type content replacement releases the old view.
    // TODO: Route unread display changes through enqueueChange({ kind: 'unread',
    // seq }). Retain only this display's position and derive the divider in transform.
    // Notification suppression consumes unified focusedThread, not active/pinned
    // mirrors; it neither controls divider rendering nor acknowledges server reads.
    // TODO: Feed outbox facts through admitted change keys into the all-Entry
    // transform. ActivityEntry seq/author/avatar decisions belong in that traversal;
    // no independent tail cache, auxiliary renderer or requestSendActivityChange API.
    // TODO: Observe showSelfAvatar in the binding and enqueue avatar-preference.
    // Store the latest pending value and consume it with other non-loader changes
    // through the change-owned 100ms check. Transform owns the resulting avatar
    // presentation; components do not independently subscribe to the preference.
    // Seed initial presentation without closing/rebinding the workspace.
    effect(() => {
      const thread = this.userMsgTrd();
      const active = this.workspaceActive()();
      const dialogOpen = this.chatboxDialogOpen();
      if (!active || !thread) {
        this.openedAnnouncementKey = null;
        return;
      }
      if (thread.type !== 'GROUP') return;
      if (dialogOpen) {
        const displayed = this.panelDialogs
          .dialogs()
          .find(
            (dialog) =>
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
      );
    });
    effect(() => {
      const request = this.transfers.latestRequest();
      if (!request || request.threadId !== this.threadId()) return;
      // Repeated clicks are distinct. Wait for Chatbox's applied history state,
      // not installation of a separate layout owner.
      request.nonce;
      if (this.presentation() === 'history' && this.interactionActive())
        this.returnToLatest();
    });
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
  private composerLinkWebDialog?: DialogRef;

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

  // TODO: Wire binding-owned conversation subscriptions before source creation.
  // Seed blocked state; updates disable composer without suppressing context or
  // activation. Preserve teardown facts and exact seq/author associations; enqueue
  // notifications without routing them through source or collapsing to max(seq).
  // TODO: On active-owner changes attach composer context/draft without restoring
  // over edits. Workspace owns hiding; preserve native context identity and geometry
  // registration. Background pool instances remain bound; no cube transition.
  // TODO: Stop follow on deactivation or unified focusedThread loss. Focus gain
  // evaluates applied bottom geometry and policy, never forces a jump. No player/
  // follow implementation is connected yet; do not add another active-state mirror.
  // Activation retries eligible work through independent change/padding/trim checks,
  // preserving their scheduling and admission rules.

  // TODO: Initialize binding-owned Entries, registered change dicts and independent
  // check schedules directly in Chatbox, not through kernel installation. Chatbox
  // performs traversal, render acknowledgement and positioning; source and relative
  // player remain focused capabilities. Binding abort cancels schedules/operations.
  // Report visible seqs through the conversation provider and publish applied bottom
  // geometry; sticky content uses CSS. Reconnect padding and follow policy here.

  /** Binding-scoped input for message/gap/spinner components, never the kernel. */
  readonly messageTombs = signal<Observable<MessageTombs>>(EMPTY);

  private initializeBinding(): void {
    const binding = this.lifecycle.binding;
    if (!binding || binding.signal.aborted) return;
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
    // TODO: Convert binding.initialReadSeq, captured from tab open/restore input,
    // to an explicit window target and invoke loadWindow(target, onComplete).
    // Do not substitute current live read progress.
    // The callback updates initial loading/failure state only for this binding.
    throw new Error('TODO: connect explicit initial window target');
  }

  private loadWindow(
    target: ChatboxWindowTarget,
    onComplete: WindowCompletionCallback,
  ): void {
    // TODO: Implement this operation with explicit target and required callback.
    // Binding initialization and unmounted jumps share this operation
    // on the existing source. Source returns data; Chatbox applies the window,
    // renders and positions it before settling the required callback exactly once.
    // Binding abort or supersession cancels; query/application errors report failure.
    // Validate binding/navigation ownership before publication. Detach operation
    // ownership before callbacks so reentrant navigation cannot be overwritten.
    // Measure/report read after render; display-boundary changes are not read acks.
    throw new Error('TODO: implement Chatbox window loading operation');
  }

  private readonly database = inject(WebdbService);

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
      this.route.popupLocalDlg(PopupType.PEER_PROFILE, {
        threadId: conversation.threadId,
      });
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

  // TODO: Publish atBottom directly after scroll, render positioning and padding
  // application: actual bottom geometry AND applied noNewer. Queued notifications
  // do not participate. Do not restore a kernel scroll-info callback/snapshot.
  // Measure/report visible seqs immediately through the conversation provider and
  // derive unread-jump visibility from its boundary and current DOM geometry.
  // Account for overscroll and tolerate only numeric rounding, not a proximity zone.

  // TODO: Native Entry avatars use CSS sticky within their intended group extent.
  // Preserve self-avatar preference and group head/tail presentation without copied
  // overlay avatars, mounted-geometry scans or source-avatar hiding. Verify sticky
  // containing blocks and integer-pixel top reserve in the shared positioning div.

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

  /** Present blocked content independently of workspace activation. */
  private presentBlockedThread(threadId: number): void {
    const binding = this.lifecycle.binding;
    if (!binding || binding.threadId !== threadId) return;
    this.initialLoading.set(false);
    this.initialLoadFailed.set(false);
    this.presentation.set('blocked');
  }

  retryWindowJump(): void {
    // TODO: Retry only the failed target belonging to the current binding/navigation.
    // Reuse jumpTo with a new operation, not a cached scroller options object or
    // the failed operation's callback. Supersession/unbind clears retry ownership.
    throw new Error('TODO: connect binding-owned navigation retry');
  }

  returnToLatest(): void {
    // TODO: First inspect pending unconsumed seq facts. If any exist, reload the
    // latest window directly. Only with no pending seqs inspect applied latest-end
    // coverage: mounted means scroll via the single player, otherwise reload.
    // Reuse the existing source/player; latest is an explicit target, not a fake seq.
    // Unlike this navigation decision, UI atBottom excludes pending seq facts.
    // A reload may consume only facts covered by its request/result; retain newer
    // arrivals and validate binding/navigation identity before applying the window.
    throw new Error('TODO: connect latest-window navigation');
  }

  /** End binding-owned work. Workspace owns exit animation and composer hiding. */
  unbind(): void {
    // TODO: Freeze outgoing composer presentation without clearing its text.
    // File-paste resources belong to the internal dialog, not the composer;
    // rebind/destruction cleans that dialog. Reject late writes by binding identity.
    // Keep the dialog stack and its presentation. Dialogs use their captured
    // binding lifetime to stop asynchronous work; unbind does not close windows.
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

  /** Workspace supplies the assigned tab input after the Angular view is mounted.
   * Reopening bound content navigates separately; it does not reset the binding. */
  bind(input: ConversationBindingInput): void {
    if (this.lifecycle.state().phase === 'destroyed')
      throw new Error('Cannot bind a destroyed Chatbox');
    const vp = this.viewportRef()?.nativeElement;
    const ct = this.contentRef()?.nativeElement;
    const trd = this.userMsgTrd();
    if (!vp || !ct || !trd)
      throw new Error('Chatbox binding requires mounted content and conversation data');
    if (trd.threadId !== input.threadId)
      throw new Error('Chatbox content does not match binding input');
    const existing = this.lifecycle.binding;
    if (existing?.threadId === trd.threadId) return;
    this.unbind();
    // Rebinding replaces the content owner, unlike unbind alone. Close old windows
    // without business results before admitting the new binding.
    this.panelDialogs.closeAllDialogs();
    // Transitional embedded paste ownership; move this release into PasteDlg.
    this.pasteQueue.cancel();
    const binding = this.lifecycle.bind(input);
    if (binding.signal.aborted || this.lifecycle.binding !== binding) return;
    this.panelDialogs.bind(binding.signal);
    this.presentation.set('loading');
    this.initialLoadFailed.set(false);
    if (trd.blocked) {
      this.initialLoading.set(false);
      this.presentBlockedThread(trd.threadId);
    } else {
      this.initialLoading.set(true);
      this.initializeBinding();
    }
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
    // TODO: Retry the captured initial target through loadWindow(target, onComplete).
    // Do not recompute it from live read progress or reuse a settled callback.
    throw new Error('TODO: connect explicit initial-window retry target');
  }

  // ---------- chat header MORE-menu integration ----------

  /** Chatbox navigation owns loading/missing/error presentation. */
  onSearchJump(id: number): void {
    this.jumpTo({ kind: 'local', seq: id });
  }

  // TODO: Make this Chatbox's shared navigation path. Explicit thread-list reopen
  // first submits its display read-position change; ordinary local jumps do not.
  // Check mounted seq against the applied Entry list: admit/render pending changes
  // before scrolling. Otherwise reloadWindow via the existing source/kernel and
  // validate binding + navigation generation before applying the result. Do not use
  // unbind/bind as window navigation or create a separate reopen scheduler.
  // Submit highlighting separately after successful load/scroll completion.
  // Navigation is not implemented; do not restore the removed smooth-scroll facade.
  jumpTo(target: HistoryAnchor): void {
    // TODO: Resolve mounted targets from applied Entries, then scrollToMessage with
    // a required completion callback. Otherwise call Chatbox loadWindow(target,
    // onComplete), which owns query/application/render/positioning. Pass origin
    // targets directly to the source; never query existence/seq as a preflight.
    throw new Error('TODO: implement Chatbox jumpTo');
  }

  private jumpToQuoteAnchor(anchor: HistoryAnchor): void {
    this.jumpTo(anchor);
  }

  ngOnDestroy(): void {
    try {
      this.lifecycle.destroy();
    } finally {
      this.panelDialogs.closeAllDialogs();
      // Until the file-paste panel is dialog-owned, release its unsubmitted media.
      this.pasteQueue.cancel();
    }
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
