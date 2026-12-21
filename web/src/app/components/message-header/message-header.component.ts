import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { TranslocoModule } from '@jsverse/transloco';
import { uuid } from '../../lib/uuid';
import { CallAdapterService } from '../../services/call-adapter.service';
import { CallEventService } from '../../services/call-event.service';
import { ConversationListService } from '../../services/conversation-list.service';
import { PopupType } from '../../services/dialog-contracts';
import { DialogService } from '../../services/dialog.service';
import { currentGroupAnnouncement } from '../../services/group-announcement';
import { hasUnreadGroupJoinRequests } from '../../services/group-join-request-state';
import { LayoutService } from '../../services/layout.service';
import { ConversationItem, displayUserName } from '../../services/model';
import { NavStateMachineService } from '../../services/nav-state.service';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import { PanelDialogController } from '../../services/panel-dialog.service';
import { SendingTaskPresentation } from '../../services/sending-task-presentation.service';
import { AppIconType, IconComponent } from '../icon/icon.component';
import { MessageSearchComponent } from '../message-search/message-search.component';
import { TextFaceComponent } from '../text-face/text-face.component';
import { OutboxIndicatorComponent } from './outbox-indicator.component';
import { TextFaceComponent } from '../text-face/text-face.component';

/**
 * Chat surface header: back (mobile), the centered thread title, and the top-right MORE button.
 * P2P and GROUP each open their own dedicated information panel from MORE.
 * System settings is NOT here — it lives in the global nav
 * (icon-rail / nav-drawer), not a per-thread context menu.
 *
 * Conversation and relationship actions are owned by those panels rather than a header dropdown.
 */
@Component({
  selector: 'app-message-header',
  imports: [
    IconComponent,
    TranslocoModule,
    MessageSearchComponent,
    OutboxIndicatorComponent,
    TextFaceComponent,
    TextFaceComponent,
  ],
  templateUrl: './message-header.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './message-header.component.scss',
})
export class MessageHeaderComponent {
  private readonly dialogOwner = inject(PanelDialogController);
  private readonly appBack = inject(AppBackDispatcherService);
  private readonly dialogs = inject(DialogService);

  readonly AppIconType = AppIconType;
  readonly userMsgTrd = input<ConversationItem>();
  /** Parent presentation policy; Header does not interpret scroll geometry. */
  readonly allowSendIndicator = input.required<boolean>();
  private readonly sendingTasks = inject(SendingTaskPresentation);
  readonly taskSummary = computed(() =>
    this.sendingTasks.forThread(this.threadId()),
  );

  // Header selects bio/send; TextFace owns only the transition. Thread preview
  // selects independently and has no Chatbox geometry or activation dependency.
  readonly showTasks = computed(() => {
    const tasks = this.taskSummary();
    return this.allowSendIndicator() &&
      (tasks.messageCount > 0 || tasks.uploadCount > 0 || tasks.failedCount > 0);
  });
  readonly subtitleEmpty = computed(() => !this.subtitle().trim() && !this.showTasks());

  readonly sendingTasksRequested = output<void>();
  openSendingTasks(): void {
    this.sendingTasksRequested.emit();
  }
  /** The current thread's id, fed to the embedded search field. Derived from userMsgTrd. */
  readonly threadId = computed(() => this.userMsgTrd()?.threadId ?? 0);

  /** Emits a message identity for the parent's shared scroll navigation. */
  readonly searchJump = output<number>();
  private readonly nav = inject(NavStateMachineService);
  private readonly layout = inject(LayoutService);
  private readonly convList = inject(ConversationListService);
  private readonly callAdapter = inject(CallAdapterService);
  private readonly callEvents = inject(CallEventService);
  readonly callActive = computed(
    () => this.callEvents.callState().phase !== 'idle',
  );
  private readonly route = inject(DialogService);
  readonly announcement = computed(() =>
    currentGroupAnnouncement(this.userMsgTrd()),
  );
  readonly announcementUnread = computed(() => {
    const announcement = this.announcement();
    return (
      announcement !== null &&
      BigInt(announcement.feedId) >
        BigInt(this.userMsgTrd()?.announcementReadFeedId ?? 0)
    );
  });
  openAnnouncement(): void {
    const announcement = this.announcement();
    const thread = this.userMsgTrd();
    if (thread?.type !== 'GROUP' || !announcement?.text) return;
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
  }

  /** Whether the call button shows: 1:1 calling is supported (Android native only — web/desktop calling is
   *  deferred) AND this is a P2P thread (groups can't be called 1:1). */
  readonly canCall = computed(() => {
    const trd = this.userMsgTrd();
    return (
      this.callAdapter.supported &&
      trd?.type === 'P2P' &&
      trd.conversationState === 'ACTIVE'
    );
  });

  readonly groupInactive = computed(() => {
    const trd = this.userMsgTrd();
    return trd?.type === 'GROUP' && trd.conversationState === 'READ_ONLY';
  });

  /** Place an outgoing audio-first call to the P2P peer. Video is enabled from the shared in-call UI instead
   *  of being a second chat-header entry point. Mints a client-side callSid (the call's idempotency
   *  key + signaling address — a UUIDv4, accepted by CALL_SID_RE) and hands it to the native call layer, which
   *  POSTs /calls/initiate + creates the offer. Android resolves the peer presentation directly from native
   * SQLite by account + namespace id; the renderer neither reads avatar bytes nor serializes them across the JS bridge. */
  placeCall(): void {
    if (this.callActive()) return;
    const thread = this.userMsgTrd();
    const peer = thread?.type === 'P2P' ? thread : undefined;
    if (!thread || !peer) return;
    this.callAdapter.initiate(
      thread.threadId,
      uuid(),
      'AUDIO',
      thread.account,
      thread.publisherNamespaceId,
    );
  }

  /** In-chat search visibility is a layer of the app's virtual nav stack (see NavStateMachineService):
   *  `back` peels it before the chat, so hardware-back exits search before leaving the thread — the same
   *  model as the aside panel. Session-state only; NOT mirrored to the browser URL. The header reads/writes
   *  it directly via `nav`. */
  protected readonly searchOpen = this.nav.searchOpen;
  /** Close the embedded search field — drops the search nav layer (search-component ✕ button). */
  protected closeSearch(): void {
    this.nav.closeSearch();
  }

  /** The back arrow exists only to leave the compact full-screen chat overlay. Medium and expanded both
   *  render the chat inline alongside the conversation list (chat-slot is `static`), so there is no
   *  overlay to leave. */
  protected readonly mode = this.layout.mode;

  readonly presentationIdentity = computed(() => {
    const thread = this.userMsgTrd();
    return thread
      ? JSON.stringify([
          thread.threadId,
          thread.type,
          thread.publisherNamespaceId,
          thread.account,
        ])
      : '';
  });
  // Retain only a local face while the exact selected revision is unresolved.
  // Never copy the previous snapshot back into the conversation domain model.
  private readonly presentedProfile = linkedSignal({
    source: () => ({
      identity: this.presentationIdentity(),
      thread: this.userMsgTrd(),
    }),
    computation: (source, previous): ConversationItem['profile'] | undefined =>
      source.thread?.profilePending &&
      previous?.source.identity === source.identity
        ? previous.value
        : source.thread?.profile,
  });

  readonly title = computed(() => {
    const trd = this.userMsgTrd();
    if (!trd) return '';
    // A per-user alias (remark) overrides the real name in the caller's header.
    if (trd.alias) return trd.alias;
    return displayUserName(this.presentedProfile() ?? {});
  });

  /** Group size shown as quiet context beside the title. P2P threads omit it. */
  readonly groupMemberCount = computed(() => {
    const trd = this.userMsgTrd();
    if (trd?.type !== 'GROUP') return undefined;
    return this.groupInactive() ? 1 : trd.meta.memberCount;
  });

  /** Optional subtitle line under the title: the peer's bio (P2P) or the group description (GROUP).
   *  Empty when neither is set, so the header collapses to a single centered line (template @if). */
  readonly subtitle = computed(() => {
    const trd = this.userMsgTrd();
    if (!trd) return '';
    return this.presentedProfile()?.bio ?? '';
  });

  readonly moreExpanded = computed(() => this.dialogOwner.dialogs().length > 0);
  readonly hasUnreadJoinRequests = computed(() => {
    const trd = this.userMsgTrd();
    return trd?.type === 'GROUP' && hasUnreadGroupJoinRequests(trd);
  });
  toggleMenu(): void {
    this.showThreadInfo();
  }

  /** Mobile back arrow: delegate to the nav stack's `back`, which peels layers in priority order
   *  (global dialogs → active panel dialogs → search → chat). This unifies the UI back arrow with the Android hardware-back path
   *  (which also calls `nav.back()` via the `__SOMS_BACK__` bridge), so search is always exited before leaving
   *  the thread. */
  goBack(): void {
    this.appBack.handleBack();
  }

  /** More belongs to this message panel, including all of its descendants. */
  showThreadInfo(): void {
    const thread = this.userMsgTrd();
    if (!thread) return;
    this.dialogs.popupLocalDlg(
      thread.type === 'GROUP' ? PopupType.GROUP_INFO : PopupType.PEER_PROFILE,
      { threadId: thread.threadId },
    );
  }
}
