import { injectPlatform } from '../../services/platform-bridge';
import type { ActivityEntry, ActivityState, ActivityPeer } from './activity-entry';
import { SpinnerEntryComponent } from '../message-cards/spinner-entry.component';
import { ActivityEntryComponent } from './activity-entry.component';
import { ChatboxHighlightMotion } from './chatbox-highlight-motion';
import {
  ChatboxRelativePlayer,
  type ScrollCompletion,
} from './chatbox-relative-player';
import { ChatboxCheckSchedule } from './chatbox-check-schedule';
import {
  ALBUM_MAX,
  albumNeighbours,
  compactNeighbours,
  entryBoundary,
  firstMessage,
  lastMessage,
} from '../message-cards/transform-chat-entries';
import { sameDay } from '../message-cards/date-format';
import { ChatAppearanceService } from '../../services/chat-appearance.service';
import { DateRowComponent } from '../message-cards/date-row/date-row.component';
import { GapRowComponent } from '../message-cards/gap-row.component';
import { QuotePreviewComponent } from '../message-cards/quote-preview.component';
import { MessageRowComponent } from '../message-cards/message-row.component';
import { MessageMenuDirective } from '../message-cards/message-menu.directive';
import { MediaRowComponent } from '../message-cards/media-row/media-row.component';
import { excludeTombs, toggleSelectedSeqs } from '../../lib/chat-box/message-selection';
import type { ForwardMode } from '../forward-dialog/forward-dialog.component';
import { MessageForwardController } from './message-forward.controller';
import { MessageClipboard } from './message-clipboard.service';
import { HttpItemSource } from './http-item-source';
import { MessageRepository } from '../../services/message-repository.service';
import type { SourceWindowResult } from '../../lib/chat-box/cb-source';
import { ChatboxPendingChanges } from './chatbox-pending-changes';
import * as chatGeometry from './chatbox-geometry';
import { ChatboxPadding, type ChatboxPaddingHeights } from './chatbox-padding';
import { ChatboxKeyboardPadding } from './chatbox-keyboard-padding';
import { ChatboxComposerPadding } from './chatbox-composer-padding';
import { KeyboardInsetService } from '../../services/keyboard-inset.service';
import type { ChatboxChange } from './chatbox-change.contract';
import type { PaddingChange } from './chatbox-padding.contract';
import type { ListEntry } from '../../lib/chat-box/chatbox-entry.contract';
import type { SpinnerSlot } from './chatbox-auxiliary.contract';
import type { SourceMessage } from './source-message';
import type { MessageInput } from '../message-cards/message-input';
import {
  normalizeNativeComposerInput,
  type ComposerInputEvent,
} from '../../services/composer-input.contract';
import type { DialogRef } from '../../services/dialog-lifecycle';
import type { MessageTombs } from '../message-cards/message-entry.directive';
import {
  ApplicationRef,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  createComponent,
  DestroyRef,
  effect,
  ElementRef,
  HostListener,
  inject,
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
import { GlobalDialogController } from '../../services/dialog-controller';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';
import type { ChatboxHostRef } from './chatbox-host.contract';
import { ConversationService } from '../../services/conversation.service';
import { LayoutService } from '../../services/layout.service';
import { LinkCardGenerationService } from '../../services/link-card-generation.service';
import { MediaTransferService } from '../../services/media-transfer.service';
import { ClientStorage } from '../../services/client-storage';
import {
  displayThreadName,
  displayUserAccount,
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
import type { HistoryAnchor } from '../../../../../shared/quote-chain';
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
 * Owns Entry traversal and one render/position transaction with a fixed top-edge
 * baseline. Registered producer coverage and the relative animation player remain
 * incomplete. History source and motion are not a second layout owner.
 * Durable send execution is independent of this binding; no optimistic message
 * insertion or source pending area. Abort binding-owned work before chat rebind.
 */
@Component({
  selector: 'app-chatbox',
  host: {
    '[style.visibility]': "active() ? 'visible' : 'hidden'",
    '[inert]': '!active()',
    'style': 'position:absolute;inset:0',
  },
  standalone: true,
  providers: [PanelDialogController, DialogService],
  imports: [
    MatButtonModule,
    ActivityEntryComponent,
    SpinnerEntryComponent,
    MessageRowComponent,
    QuotePreviewComponent,
    MediaRowComponent,
    MessageMenuDirective,
    DateRowComponent,
    GapRowComponent,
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
export class ChatboxComponent implements ChatboxHostRef, OnDestroy {
  private readonly platform = injectPlatform();
  private readonly messageRepository = inject(MessageRepository);
  protected source?: HttpItemSource;
  private windowOperation?: {
    binding: ChatSurfaceBinding;
    target: ChatboxWindowTarget;
    complete: WindowCompletionCallback;
    result?: SourceWindowResult;
  };
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly keyboard = inject(KeyboardInsetService);
  readonly entries = signal<readonly ListEntry[]>([]);
  readonly renderBindingSignal = signal(new AbortController().signal);
  private pending = new ChatboxPendingChanges();
  private padding = new ChatboxPadding();
  private changeSchedule?: ChatboxCheckSchedule;
  private paddingSchedule?: ChatboxCheckSchedule;
  private trimSchedule?: ChatboxCheckSchedule;
  private trimRevision = 0;
  private trimmedRevision = 0;
  private rendering = false;
  private scrolling = false;
  private finishingMotion = false;
  private initializedWindow = false;
  private readonly highlights = new ChatboxHighlightMotion(() =>
    this.retryChecks(),
  );
  get highlightAnimating(): boolean {
    return this.highlights.running;
  }
  private readonly player = new ChatboxRelativePlayer({
    read: () => this.motionGeometry(),
    write: (position) => this.positionGeometry(position),
    reducedMotion: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
    settled: () => {
      this.scrolling = false;
      if (!this.finishingMotion && this.interactionActive()) this.retryChecks();
    },
  });

  private motionGeometry() {
    const viewport = this.viewportRef()!.nativeElement;
    const content = this.contentRef()!.nativeElement;
    return chatGeometry.motionGeometry(viewport, content, this.overscroll);
  }

  finishAnimation(): void {
    this.finishingMotion = true;
    try {
      this.player.finishAnimation();
      if (this.viewportRef() && this.contentRef()) {
        const geometry = this.motionGeometry();
        this.positionGeometry(
          Math.max(0, Math.min(geometry.maximum, geometry.position)),
        );
      }
      this.scrolling = this.player.running;
    } finally {
      this.finishingMotion = false;
    }
  }

  scrollToMessage(
    seq: number,
    complete: (result: ScrollCompletion) => void,
  ): void {
    const binding = this.lifecycle.binding;
    if (!binding || binding.signal.aborted || !this.canRender()) {
      complete({ status: 'cancelled' });
      return;
    }
    const pendingWindow = this.windowOperation;
    this.windowOperation = undefined;
    pendingWindow?.complete({ status: 'cancelled' });
    if (
      this.windowOperation ||
      this.lifecycle.binding !== binding ||
      binding.signal.aborted
    ) {
      complete({ status: 'cancelled' });
      return;
    }
    const index = this.entries().findIndex((entry) =>
      entry.kind === 'message'
        ? entry.message.seq === seq
        : entry.kind === 'album' &&
          entry.messages.some((message) => message.seq === seq),
    );
    const element = this.entriesRef()!.nativeElement.children[index] as
      | HTMLElement
      | undefined;
    if (!element) {
      complete({ status: 'cancelled' });
      return;
    }
    const geometry = this.motionGeometry();
    const target = Math.max(
      0,
      Math.min(
        geometry.maximum,
        element.offsetTop - this.viewportRef()!.nativeElement.clientHeight / 2,
      ),
    );
    this.scrolling = true;
    this.player.travel(target - geometry.position, complete);
    this.scrolling = this.player.running;
  }

  onMotionInterrupt(): void {
    this.player.cancel();
    const operation = this.windowOperation;
    this.windowOperation = undefined;
    operation?.complete({ status: 'cancelled' });
  }
  // Residual visual displacement when the desired coordinate is outside scroll range.
  private overscroll = 0;
  private readonly topPaddingRef =
    viewChild<ElementRef<HTMLDivElement>>('topPadding');
  private readonly bottomPaddingRef =
    viewChild<ElementRef<HTMLDivElement>>('bottomPadding');
  private readonly entriesRef =
    viewChild<ElementRef<HTMLDivElement>>('entriesContainer');

  enqueueChange(change: ChatboxChange): void {
    if (!this.lifecycle.binding || this.lifecycle.binding.signal.aborted)
      return;
    this.pending.enqueue(change);
    if (change.kind === 'highlight') this.checkChanges('highlight');
    else if (change.kind === 'spinner') this.onViewportScroll(change.change.request.slot);
    else this.changeSchedule?.request();
  }

  requestPadding(change: PaddingChange): void {
    if (!this.lifecycle.binding || this.lifecycle.binding.signal.aborted)
      return;
    this.padding.request(change);
    this.paddingSchedule?.request();
  }

  markTrimNeeded(): void {
    if (!this.lifecycle.binding || this.lifecycle.binding.signal.aborted)
      return;
    this.trimRevision++;
    this.trimSchedule?.request();
  }

  private retryChecks(): void {
    if (this.pending.highlights.length) this.checkChanges('highlight');
    if (this.pending.auxiliary.has('top-spinner')) this.onViewportScroll('top-spinner');
    if (this.pending.auxiliary.has('bottom-spinner')) this.onViewportScroll('bottom-spinner');
    if (this.pending.ordinaryPending) this.changeSchedule?.request();
    if (this.padding.hasPending) this.paddingSchedule?.request();
    if (this.trimRevision !== this.trimmedRevision)
      this.trimSchedule?.request();
  }

  private canRender(): boolean {
    return (
      !!this.lifecycle.binding &&
      !this.lifecycle.binding.signal.aborted &&
      this.interactionActive() &&
      !this.rendering &&
      !this.initialLoading() &&
      !!this.entriesRef() &&
      !!this.viewportRef()
    );
  }

  private checkPadding(): void {
    this.checkChanges();
  }

  /** Checks own common admission only; selection belongs to the single transform. */
  private checkChanges(trigger?: SpinnerSlot | 'trim' | 'highlight'): void {
    if (!this.canRender()) return;
    this.transform(trigger);
    if (trigger !== 'highlight' && !this.scrolling && this.overscroll !== 0) {
      this.player.recover();
      this.scrolling = this.player.running;
    }
  }

  private transform(trigger?: SpinnerSlot | 'trim' | 'highlight'): void {
    const slot =
      trigger === 'trim' || trigger === 'highlight' ? undefined : trigger;
    const store = this.pending;
    const highlights = store.highlights.slice();
    const paintHighlights = () => {
      this.rendering = true;
      try {
        this.paintHighlights(highlights);
        store.highlights.splice(0, highlights.length);
      } finally {
        this.rendering = false;
      }
    };
    if (trigger === 'highlight') {
      paintHighlights();
      return;
    }
    const viewport = this.viewportRef()!.nativeElement;
    const directional =
      slot === 'top-spinner'
        ? viewport.scrollTop <= viewport.clientHeight
        : slot === 'bottom-spinner' &&
          viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <=
            viewport.clientHeight;
    // Boundary transforms are special: select one direction and truncate the
    // opposite edge. They do not bypass motion admission for ordinary records.
    const batch = store.captureStructural(
      !slot && !this.scrolling && !this.highlightAnimating,
      directional && !this.highlightAnimating ? slot : undefined,
      !slot,
    );
    const records = batch.entries;
    const spinner = slot ? batch.auxiliary.get(slot) : undefined;
    const activity = batch.auxiliary.get('activity');
    const trim =
      trigger === 'trim' &&
      !this.highlightAnimating &&
      !this.scrolling &&
      this.trimRevision !== this.trimmedRevision;
    const revision = this.trimRevision;
    const padding = this.padding;
    const apply = (next?: readonly ListEntry[]) => {
      if (
        !padding.check(true, (heights, previous) =>
          this.commitEntries(
            next,
            heights,
            previous,
            next ? anchor : undefined,
            geometry.split,
          ),
        ) &&
        next
      )
        this.commitEntries(next, undefined, undefined, anchor, geometry.split);
    };
    const unread =
      !slot && !this.scrolling && !this.highlightAnimating
        ? store.unread
        : undefined;
    const avatar =
      !slot && !this.scrolling && !this.highlightAnimating
        ? store.avatar
        : undefined;
    const unreadSeq = unread ? unread.seq : this.unreadSeq;
    const showSelfAvatar = avatar ? avatar.showSelfAvatar : this.showSelfAvatar;
    let anchor: ReturnType<ChatboxComponent['captureAnchor']>;
    const left = new WeakSet<ListEntry>();
    const geometry = { left, split: 0 };
    if (!records.size && !batch.quotePreviews.size && !spinner && !trim && !unread && !avatar && !activity && !batch.latest.length) {
      if (padding.hasPending) apply();
      paintHighlights();
      return;
    }
    anchor = this.captureAnchor();
    const range =
      spinner && slot
        ? this.trimRange(slot === 'top-spinner' ? 'bottom' : 'top')
        : trim
          ? this.trimRange()
          : [0, this.entries().length];
    const current = this.entries();
    // A pending tail owns lossless facts. Do not discard it through geometric
    // truncation; directional paging can replace it only with explicit evidence.
    const appliedTail = current.at(-1);
    if (appliedTail?.kind === 'activity' || (appliedTail?.kind === 'spinner' && appliedTail.activity)) range[1] = current.length;
    const owner = this;
    let noNewer = this.noNewer;
    let tailSeen = false;
    let boundary = 0;
    const activityFacts = activity?.kind === 'activity-facts' ? activity : undefined;
    function tail(entry?: ActivityEntry | Extract<ListEntry, { kind: 'spinner' }>, completedSpinner?: ActivityState): ListEntry[] {
      const output: ListEntry[] = [];
      tailSeen = true;
      const prior = completedSpinner ?? (entry?.kind === 'activity' ? entry : entry?.activity);
      const state: ActivityState = {
        pending: [...(prior?.pending ?? []), ...batch.latest],
        sending: new Map(prior?.sending),
        self: prior?.self ?? { visible: false, status: 'normal' },
      };
      const sending = new Map(state.sending);
      let self = state.self;
      for (const fact of activityFacts?.facts ?? []) {
        if (fact.kind === 'self-presentation') self = fact.presentation;
        else if (fact.kind === 'settled') sending.delete(fact.clientMessageId);
        else sending.set(fact.clientMessageId, fact);
      }
      let pending = state.pending;
      let result = entry?.kind === 'activity' ? activityFacts?.results.at(-1) : undefined;
      if (result && (entry?.kind !== 'activity' ||
        result.request.renderId !== entry.renderId || result.request.start !== entry.start ||
        result.request.end !== entry.end || result.request.facts !== entry.facts)) result = undefined;
      if (result && (result.coveredAfter < result.request.end || result.coveredAfter > result.request.start)) result = undefined;
      if (result) {
        // Only request-captured objects are covered. Equal/reentrant pairs received
        // after capture remain independent facts, even at an already loaded seq.
        const covered = new Set(result.request.facts.filter((fact) =>
          fact.seq > result.coveredAfter && fact.seq <= result.request.start,
        ));
        noNewer = !result.hasMore;
        if (result.hasMore) {
          output.push({
            kind: 'spinner', renderId: uuid(), requestId: uuid(),
            slot: 'bottom-spinner', direction: 'newer', cursor: result.request.end,
            activity: { pending, sending, self },
          });
          return output;
        }
        pending = pending.filter((fact) => !covered.has(fact));
        output.push(...owner.buildEntries(result.items));
        boundary = result.request.start;
      }
      if (entry?.kind === 'spinner') {
        output.push({ ...entry, activity: { pending, sending, self } });
        return output;
      }
      if (!pending.length && !sending.size && !self.visible) return output;
      const captureInput = () => ({
        start: pending.reduce((value, fact) => Math.max(value, fact.seq), boundary),
        end: boundary,
        facts: pending.slice(),
      });
      if (entry?.kind === 'activity' && !result) {
        if (!entry.facts.length && pending.length) {
          // First loadable facts reuse the display and capture one complete request.
          output.push({ ...entry, ...captureInput(), pending, sending, self });
        } else {
          // Reuse the mounted component input, including self-only empty facts.
          // Live arrivals cannot extend a request which is already captured.
          output.push({ ...entry, pending, sending, self });
        }
        return output;
      }
      // New-entry transitions: initial Activity, completed Activity's next round,
      // or completed spinner conversion. No predecessor identity is copied here.
      const renderId = uuid();
      output.push({
        kind: 'activity', renderId,
        ...captureInput(),
        pending, sending, self,
        view: { mode: 'direct', primary: undefined, trailing: [], overflow: false,
          peerVisible: false, selfVisible: false, selfContinuation: false,
          peerContinuation: false, hasPrevious: false, showSelfAvatar },
      });
      return output;
    }
    const admit = (entry: ListEntry, index: number): readonly ListEntry[] => {
        const output: ListEntry[] = [];
        const change = records.get(entry.renderId);
        const emit = (values: readonly ListEntry[]) => {
          for (let value of values) {
            const preview = batch.quotePreviews.get(value.renderId);
            if (preview && value.kind === 'message') {
              const target = value.message.quoteTarget;
              const matches = target?.kind === 'local'
                ? preview.target.kind === 'local' && target.seq === preview.target.seq
                : target && preview.target.kind === 'origin' && target.namespaceId === preview.target.namespaceId && target.originSeq === preview.target.originSeq;
              if (matches) value = { ...value, previewData: preview.previewData };
            }
            if (anchor && index < anchor.index) left.add(value);
            output.push(value);
          }
        };
        const edge = entryBoundary(entry, false);
        if (edge !== undefined) boundary = edge;
        if (entry.kind === 'activity') {
          emit(tail(entry));
          return output;
        }
        if (change?.kind === 'remove') return output;
        if (change?.kind === 'replace') {
          if (change.boundary === 'newest' || change.boundary === 'both')
            noNewer = true;
          const replacements = owner.buildEntries(change.items);
          emit(replacements);
        } else if (
          entry.kind === 'spinner' &&
          spinner?.kind === 'spinner-result' &&
          spinner.request.renderId === entry.renderId &&
          spinner.request.requestId === entry.requestId &&
          spinner.request.cursor === entry.cursor &&
          owner.spinnerNeighbourMatches(
            current,
            index,
            entry.cursor,
            entry.direction,
          )
        ) {
          // Continuation uses the last returned boundary, not the old request cursor.
          const replacements = owner.buildEntries(spinner.items);
          if (entry.direction === 'newer') noNewer = !spinner.hasMore;
          const edge =
            spinner.items[
              entry.direction === 'older' ? 0 : spinner.items.length - 1
            ];
          const cursor = edge
            ? 'seq' in edge
              ? edge.seq
              : entry.direction === 'older'
                ? edge.left
                : edge.right
            : entry.cursor;
          const continuation: ListEntry | undefined = spinner.hasMore
            ? { ...entry, renderId: uuid(), requestId: uuid(), cursor }
            : undefined;
          if (continuation && entry.direction === 'older')
            emit([continuation]);
          emit(replacements);
          if (entry.direction === 'newer') {
            if (continuation?.kind === 'spinner') emit(tail(continuation));
            else {
              boundary = cursor;
              // Convert state directly, without constructing a fake Activity
              // predecessor whose identities would immediately be discarded.
              emit(tail(undefined, entry.activity));
            }
          }
        } else if (entry.kind === 'spinner' && entry.direction === 'newer') {
          emit(tail(entry));
        } else emit([entry]);
        return output;
    };
    const next = this.traverseEntries(
      current,
      unreadSeq,
      showSelfAvatar,
      geometry,
      range[0] > 0,
      range[1] < current.length,
      { start: range[0], end: range[1], admit,
        finish: () => !tailSeen && range[1] === current.length && (activityFacts || batch.latest.length) ? tail() : [],
      },
    );
    if (range[1] < current.length) noNewer = false;
    apply(next);
    this.unreadSeq = unreadSeq;
    this.showSelfAvatar = showSelfAvatar;
    this.noNewer = noNewer;
    if (store.unread === unread) store.unread = undefined;
    if (store.avatar === avatar) store.avatar = undefined;
    if (trim) this.trimmedRevision = revision;
    batch.consume();
    paintHighlights();
    if (records.size || batch.quotePreviews.size || spinner) this.markTrimNeeded();
  }

  private paintHighlights(
    requests: readonly Extract<ChatboxChange, { kind: 'highlight' }>[],
  ): void {
    for (const request of requests) {
      const index = this.entries().findIndex((entry) =>
        entry.kind === 'message'
          ? entry.message.seq === request.change.seq
          : entry.kind === 'album' &&
            entry.messages.some((message) => message.seq === request.change.seq),
      );
      const element = this.entriesRef()!.nativeElement.children[index] as
        | HTMLElement
        | undefined;
      if (!element) continue;
      for (const animation of element.getAnimations()) animation.cancel();
      this.highlights.track(
        element.animate(
          [
            { backgroundColor: 'rgba(128, 128, 128, 0.28)' },
            { backgroundColor: 'transparent' },
          ],
          { duration: 900, easing: 'ease-out' },
        ),
      );
    }
  }

  private readonly appearance = inject(ChatAppearanceService);
  private unreadSeq: number | null = null;
  private showSelfAvatar = this.appearance.showSelfAvatar();
  private noNewer = false;

  /** One synchronous forward cursor; split only affected album remainders. */
  private traverseEntries(
    input: readonly ListEntry[],
    unread: number | null,
    showSelf: boolean,
    geometry: { left: WeakSet<ListEntry>; split: number } = {
      left: new WeakSet(),
      split: 0,
    },
    trimTop = false,
    trimBottom = false,
    changes?: {
      start: number;
      end: number;
      admit: (entry: ListEntry, index: number) => readonly ListEntry[];
      finish: () => readonly ListEntry[];
    },
  ): ListEntry[] {
    const output: ListEntry[] = [];
    const dates = new Map<number, ListEntry>();
    let oldUnread: ListEntry | undefined;
    type MediaEntry = Extract<ListEntry, { kind: 'message' | 'album' }>;
    const piece = (
      entry: Extract<ListEntry, { kind: 'album' }>,
      start: number,
      end: number,
    ): MediaEntry => {
      const [first, ...rest] = entry.messages.slice(start, end);
      if (!first) throw new Error('Cannot split an empty album segment');
      const common = {
        renderId: start === 0 ? entry.renderId : uuid(),
        selections: entry.selections,
        view: entry.view,
      };
      const result: MediaEntry = rest.length
        ? { ...common, kind: 'album', messages: [first, ...rest] }
        : { ...common, kind: 'message', message: first };
      if (geometry.left.has(entry)) geometry.left.add(result);
      return result;
    };
    // Consume one source Entry at a time. Only that Entry's replacements and
    // affected album pieces are buffered; no window-wide flatten/preprocessing.
    let sourceIndex = changes?.start ?? 0;
    const sourceEnd = changes?.end ?? input.length;
    let replacements: readonly ListEntry[] = [];
    let replacementIndex = 0;
    let finished = false;
    let remainder: ListEntry | undefined;
    const read = (): ListEntry | undefined => {
      while (true) {
        let entry = remainder;
        remainder = undefined;
        if (!entry) {
          if (replacementIndex >= replacements.length) {
            if (sourceIndex < sourceEnd) {
              const index = sourceIndex++;
              replacements = changes ? changes.admit(input[index], index) : [input[index]];
            } else if (!finished) {
              finished = true;
              replacements = changes ? changes.finish() : [];
            } else return undefined;
            replacementIndex = 0;
            continue;
          }
          entry = replacements[replacementIndex++];
        }
        if (entry.kind === 'date') {
          dates.set(new Date(entry.timestamp).setHours(0, 0, 0, 0), entry);
          continue;
        }
        if (entry.kind === 'unread') {
          oldUnread = entry;
          continue;
        }
        if (entry.kind === 'album') {
          for (let i = 1; i < entry.messages.length; i++) {
            if (i === ALBUM_MAX || !albumNeighbours(entry.messages[i - 1], entry.messages[i], unread)) {
              remainder = piece(entry, i, entry.messages.length);
              return piece(entry, 0, i);
            }
          }
        }
        return entry;
      }
    };
    let current = read();
    let lookahead = read();
    let previous: ListEntry | undefined;
    let previousMessage: ReturnType<typeof firstMessage>;
    let unreadPlaced = false;
    const advance = () => {
      lookahead = read();
    };
    let reachedBaseline = false;
    while (current) {
      let beforeBaseline = geometry.left.has(current);
      // Merge only adjacent compatible rows. Capacity and unread boundaries stop
      // merging immediately; an unmerged suffix remains our one lookahead.
      while (lookahead) {
        if (
          current.kind === 'gap' &&
          lookahead.kind === 'gap' &&
          current.data.right === lookahead.data.left &&
          current.data.state === lookahead.data.state
        ) {
          beforeBaseline &&= geometry.left.has(lookahead);
          current = {
            ...current,
            data: { ...current.data, right: lookahead.data.right },
          };
          advance();
          continue;
        }
        const last = lastMessage(current);
        const first = firstMessage(lookahead);
        const members: readonly SourceMessage[] =
          current.kind === 'album'
            ? current.messages
            : current.kind === 'message'
              ? [current.message]
              : [];
        if (
          !last ||
          !first ||
          members.length >= ALBUM_MAX ||
          !albumNeighbours(last, first, unread)
        )
          break;
        const head = members[0];
        if (!head) break;
        const incoming =
          lookahead.kind === 'album' ? lookahead.messages : [first];
        const take = Math.min(ALBUM_MAX - members.length, incoming.length);
        beforeBaseline &&= geometry.left.has(lookahead);
        current = {
          kind: 'album',
          renderId: current.renderId,
          messages: [head, ...members.slice(1), ...incoming.slice(0, take)],
          selections: this.selectedMessageIds,
          view: {
            isShowHead: true,
            isGroupStart: true,
            groupPosition: 'single',
          },
        };
        // Keep only the unmerged suffix as lookahead. It retains its source side,
        // independently of the merged row which may now span the fixed split.
        if (lookahead.kind === 'album' && take < incoming.length)
          lookahead = piece(lookahead, take, incoming.length);
        else advance();
      }
      // A merged row spanning the split starts at the baseline; no identity is
      // promoted to an anchor. Entirely-left output stacks before that baseline.
      const first = firstMessage(current);
      if (!previous && trimTop) {
        const boundary = entryBoundary(current, true);
        if (boundary !== undefined)
          output.push({
            kind: 'spinner',
            renderId: uuid(),
            requestId: uuid(),
            slot: 'top-spinner',
            direction: 'older',
            cursor: boundary,
          });
      }
      if (first) {
        if (
          !previousMessage ||
          !sameDay(previousMessage.createdAt, first.createdAt)
        ) {
          const day = new Date(first.createdAt).setHours(0, 0, 0, 0);
          output.push(
            dates.get(day) ?? {
              kind: 'date',
              renderId: uuid(),
              timestamp: first.createdAt,
            },
          );
        }
        const divider =
          !unreadPlaced &&
          unread !== null &&
          first.seq >= unread &&
          (!previousMessage || previousMessage.seq < unread);
        if (divider) {
          output.push(oldUnread ?? { kind: 'unread', renderId: uuid() });
          unreadPlaced = true;
        }
        const head =
          divider || !compactNeighbours(lastMessage(previous), first, unread);
        const activityContinuation = lookahead?.kind === 'activity' && (
          lookahead.pending.some((fact) => fact.author.account === first.creator.account && fact.author.namespaceId === first.creator.namespaceId) ||
          (lookahead.self.visible && first.creator.namespaceId === 0 && first.creator.account === this.sessionState.account()?.account)
        );
        const tail = !activityContinuation && !compactNeighbours(
          lastMessage(current),
          firstMessage(lookahead),
          unread,
        );
        const self =
          first.creator.namespaceId === 0 &&
          first.creator.account === this.sessionState.account()?.account;
        if (current.kind === 'message' || current.kind === 'album') {
          const view: MediaEntry['view'] = {
            isSelf: self,
            isShowHead: (this.userMsgTrd()?.type === 'GROUP' ? tail : head) && (!self || showSelf),
            hasAvatarColumn: !self || showSelf,
            isGroupStart: head,
            groupPosition: head
              ? tail
                ? 'single'
                : 'head'
              : tail
                ? 'tail'
                : 'body',
          };
          const selections = this.selectedMessageIds;
          if (
            current.selections !== selections ||
            current.view.isSelf !== view.isSelf ||
            current.view.isShowHead !== view.isShowHead ||
            current.view.hasAvatarColumn !== view.hasAvatarColumn ||
            current.view.isGroupStart !== view.isGroupStart ||
            current.view.groupPosition !== view.groupPosition
          )
            current = { ...current, selections, view };
        }
        previousMessage = lastMessage(current);
      }
      if (current.kind === 'activity') {
        const account = this.sessionState.account()?.account;
        const thread = this.userMsgTrd();
        const peers = new Map<string, ActivityPeer>();
        let own = current.self.visible || current.sending.size > 0;
        for (const fact of current.pending) {
          const author = fact.author;
          if (author.namespaceId === 0 && author.account === account) { own = true; continue; }
          const key = JSON.stringify([author.namespaceId, author.account]);
          peers.set(key, { key, author,
            profile: thread?.type === 'P2P' ? conversationAvatarProfile(thread) : undefined,
            domainSource: { type: 'namespace', namespaceId: author.namespaceId },
          });
        }
        const values = [...peers.values()];
        const previousAuthor = lastMessage(previous)?.creator;
        const primary = values[0];
        current = { ...current, view: {
          mode: thread?.type === 'GROUP' ? 'group' : 'direct',
          primary, trailing: values.slice(1, 3), overflow: values.length > 3,
          peerVisible: values.length > 0, selfVisible: own,
          selfContinuation: previousAuthor?.namespaceId === 0 && previousAuthor.account === account,
          peerContinuation: !!previousAuthor && !!primary && previousAuthor.namespaceId === primary.author.namespaceId && previousAuthor.account === primary.author.account,
          hasPrevious: !!previous, showSelfAvatar: showSelf,
        } };
      }
      if (!beforeBaseline && !reachedBaseline) {
        geometry.split = output.length;
        reachedBaseline = true;
      }
      output.push(current);
      previous = current;
      current = lookahead;
      advance();
    }
    if (!reachedBaseline) geometry.split = output.length;
    if (trimBottom) {
      const boundary = entryBoundary(previous, false);
      if (boundary !== undefined)
        output.push({
          kind: 'spinner',
          renderId: uuid(),
          requestId: uuid(),
          slot: 'bottom-spinner',
          direction: 'newer',
          cursor: boundary,
        });
    }
    return output;
  }

  private captureAnchor():
    | Readonly<{ index: number; top: number }>
    | undefined {
    const viewport = this.viewportRef()!.nativeElement;
    return chatGeometry.captureAnchor(
      this.entriesRef()!.nativeElement, viewport.scrollTop + this.overscroll,
    );
  }

  private positionGeometry(position: number): void {
    const viewport = this.viewportRef()!.nativeElement;
    const content = this.contentRef()!.nativeElement;
    this.overscroll = chatGeometry.positionGeometry(viewport, content, position);
  }

  private spinnerNeighbourMatches(
    entries: readonly ListEntry[],
    index: number,
    cursor: number,
    direction: 'older' | 'newer',
  ): boolean {
    const step = direction === 'older' ? 1 : -1;
    let adjacent = index + step;
    while (
      entries[adjacent]?.kind === 'date' ||
      entries[adjacent]?.kind === 'unread'
    )
      adjacent += step;
    const neighbour = entries[adjacent];
    if (!neighbour) return true;
    if (neighbour.kind === 'message') return neighbour.message.seq === cursor;
    if (neighbour.kind === 'album')
      return (
        neighbour.messages[
          direction === 'older' ? 0 : neighbour.messages.length - 1
        ].seq === cursor
      );
    if (neighbour.kind === 'gap')
      return (
        (direction === 'older' ? neighbour.data.left : neighbour.data.right) ===
        cursor
      );
    return false;
  }

  openQuoteChain(seq: number): void {
    const binding = this.lifecycle.binding;
    const thread = this.userMsgTrd();
    if (!binding || binding.signal.aborted || !this.interactionActive() || thread?.threadId !== binding.threadId) return;
    this.nav.openDetail({kind:'quote-chain', threadId:binding.threadId, seq, recordKind:thread.type === 'GROUP' ? 'group' : 'chat'});
  }

  /** Minimal raw Entry construction; rich media/group presentation remains separate. */
  private buildEntries(items: readonly MessageInput[]): ListEntry[] {
    return items.map((item): ListEntry => {
      if (!('seq' in item)) return { kind: 'gap', renderId: uuid(), data: item };
      const { previewData, ...message } = item;
      return {
        kind: 'message',
        renderId: uuid(),
        message,
        previewData,
        selections: this.selectedMessageIds,
        view: { isShowHead: true, isGroupStart: true, groupPosition: 'single' },
      };
    });
  }

  private commitEntries(
    next?: readonly ListEntry[],
    heights?: ChatboxPaddingHeights,
    previousHeights?: ChatboxPaddingHeights,
    capturedAnchor?: Readonly<{ index: number; top: number }>,
    split = 0,
    callerPositions = false,
  ): void {
    const binding = this.lifecycle.binding!;
    const viewport = this.viewportRef()!.nativeElement;
    const position = viewport.scrollTop + this.overscroll;
    const previous = next ? this.entries() : undefined;
    const setPadding = (value: ChatboxPaddingHeights) => {
      this.topPaddingRef()!.nativeElement.style.height = `${value.top}px`;
      this.bottomPaddingRef()!.nativeElement.style.height = `${value.bottom}px`;
    };
    this.rendering = true;
    try {
      if (heights) setPadding(heights);
      if (next) {
        this.entries.set(next);
        this.changeDetector.detectChanges();
      }
      binding.signal.throwIfAborted();
      if (this.lifecycle.binding !== binding)
        throw new Error('Binding replaced during rendering');
      if (next && capturedAnchor) {
        const container = this.entriesRef()!.nativeElement;
        this.positionGeometry(chatGeometry.baselinePosition(container, split, capturedAnchor.top));
      } else if (next && !callerPositions && next.length) {
        const first = this.entriesRef()!.nativeElement
          .children[0] as HTMLElement;
        this.positionGeometry(first.offsetTop - viewport.clientHeight);
      } else if (!callerPositions) {
        // Padding-only work never reads item geometry.
        this.positionGeometry(
          position +
            (heights && previousHeights
              ? heights.top - previousHeights.top
              : 0),
        );
      }
    } catch (error) {
      if (this.lifecycle.binding === binding && !binding.signal.aborted) {
        if (previousHeights) setPadding(previousHeights);
        if (previous) {
          this.entries.set(previous);
          this.changeDetector.detectChanges();
        }
        this.positionGeometry(position);
      }
      throw error;
    } finally {
      this.rendering = false;
    }
  }

  private trimRange(side?: 'top' | 'bottom'): [number, number] {
    const viewport = this.viewportRef()!.nativeElement;
    const children = Array.from(
      this.entriesRef()!.nativeElement.children,
    ) as HTMLElement[];
    const height = viewport.clientHeight;
    if (height <= 0 || !children.length) return [0, children.length];
    let start = 0;
    let end = children.length;
    const first = children[0].offsetTop;
    const last = children[children.length - 1];
    if (side !== 'bottom' && viewport.scrollTop - first > 3 * height) {
      while (
        start + 1 < end &&
        children[start].offsetTop + children[start].offsetHeight <
          viewport.scrollTop - 2 * height
      )
        start++;
    }
    if (
      side !== 'top' &&
      last.offsetTop + last.offsetHeight - viewport.scrollTop - height >
        3 * height
    ) {
      while (
        end - 1 > start &&
        children[end - 1].offsetTop > viewport.scrollTop + 3 * height
      )
        end--;
    }
    return [start, end];
  }

  private checkTrim(): void {
    this.checkChanges('trim');
  }

  onViewportScroll(arrival?: SpinnerSlot): void {
    if (!this.interactionActive()) return;
    // A result rechecks its own edge without starting a scroll or admitting ordinary work.
    if (!arrival) this.scrolling = true;
    const viewport = this.viewportRef()?.nativeElement;
    if (!viewport || viewport.clientHeight <= 0) return;
    if (arrival !== 'bottom-spinner' && viewport.scrollTop <= viewport.clientHeight)
      this.checkChanges('top-spinner');
    if (
      arrival !== 'top-spinner' &&
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <=
      viewport.clientHeight
    )
      this.checkChanges('bottom-spinner');
    if (!arrival) this.checkPadding();
  }

  onViewportScrollEnd(): void {
    if (this.player.running) return;
    this.scrolling = false;
    if (this.interactionActive()) this.player.recover();
    this.scrolling = this.player.running;
    this.retryChecks();
  }

  private initializeChecks(binding: ChatSurfaceBinding): void {
    this.player.cancel();
    this.highlights.cancel();
    this.initializedWindow = false;
    binding.signal.addEventListener('abort', () => this.highlights.cancel(), {
      once: true,
    });
    binding.signal.addEventListener('abort', () => this.player.cancel(), {
      once: true,
    });
    this.pending = new ChatboxPendingChanges();
    this.renderBindingSignal.set(binding.signal);
    this.unreadSeq = binding.initialReadSeq;
    this.noNewer = false;
    this.showSelfAvatar = this.appearance.showSelfAvatar();
    this.padding = new ChatboxPadding();
    this.overscroll = 0;
    if (this.contentRef())
      this.contentRef()!.nativeElement.style.transform = '';
    if (this.topPaddingRef())
      this.topPaddingRef()!.nativeElement.style.height = '0px';
    if (this.bottomPaddingRef())
      this.bottomPaddingRef()!.nativeElement.style.height = '0px';
    this.scrolling = false;
    this.trimRevision = this.trimmedRevision = 0;
    this.changeSchedule = new ChatboxCheckSchedule(binding.signal, () =>
      this.checkChanges(),
    );
    this.paddingSchedule = new ChatboxCheckSchedule(binding.signal, () =>
      this.checkPadding(),
    );
    this.trimSchedule = new ChatboxCheckSchedule(binding.signal, () =>
      this.checkTrim(),
    );
    const keyboard = new ChatboxKeyboardPadding((change) => {
      if (this.lifecycle.binding === binding && !binding.signal.aborted)
        this.requestPadding(change);
    });
    this.keyboard.observations
      .pipe(takeUntil(fromEvent(binding.signal, 'abort')))
      .subscribe((observation) => keyboard.observe(observation));
  }

  private readonly callPresentation = inject(CallPresentationService);
  private readonly callEvents = inject(CallEventService);
  readonly assetUrl = (path: string | null | undefined) => this.platform.mediaUrl.assetUrl(path);
  readonly UserAvatarType = UserAvatarType;
  readonly displayUserAccount = displayUserAccount;
  readonly threadId = computed(() => this.lifecycle.binding?.threadId);
  readonly userMsgTrd = computed(() => {
    const id = this.threadId();
    if (id === undefined) return undefined;
    return this.convList.items().find(item => item.threadId === id);
  });
  readonly canAdministerGroup = computed(() => {
    const thread = this.userMsgTrd();
    return (
      thread?.type === 'GROUP' &&
      (thread.role === 'OWNER' || thread.role === 'ADMIN')
    );
  });
  // TODO: Move embedded composer ownership to workspace without changing existing
  // platform behavior contracts; no outgoing/incoming cube-face mounting switch.
  // Composer retains its internal durable draft path until independent session
  // ownership is wired. No host seed/copy/forwarding protocol remains here.
  private readonly chatInput = viewChild(ChatInputComponent);
  private readonly composerElement = viewChild(ChatInputComponent, {
    read: ElementRef<HTMLElement>,
  });
  private readonly safeAreaRef =
    viewChild<ElementRef<HTMLDivElement>>('safeArea');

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
  private readonly convList = inject(ConversationService);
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
  private readonly globalDialogs = inject(GlobalDialogController);
  readonly dialogOpen = computed(() => this.globalDialogs.entries().length > 0);
  // Dialog avoidance is not render admission. Keyboard observations are captured by
  // the binding even while inactive; each independent check gates consumption.
  private readonly transloco = inject(TranslocoService);
  private readonly toast = inject(ToastService);
  private readonly sendOutbox = inject(ThreadSendOutbox);
  private readonly browserSendFiles = inject(BrowserSendFiles);
  private readonly sendRetry = new ThreadSendRetryController(this.sendOutbox, {
    message: (task) => this.messageSender.execute(task),
    attachment: (task) => this.transfers.execute(task),
  });
  private readonly messages = inject(MsgService);
  private readonly forwarding = new MessageForwardController(this.messages, this.route, this.toast, this.transloco, uuid);
  private readonly messageSender = new ThreadMessageSendController(
    this.messages,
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
  readonly kind = 'chat';
  readonly info = computed(() => {
    const binding = this.lifecycle.binding;
    return binding ? { kind: this.kind, threadId: binding.threadId } as const : null;
  });
  private readonly registration = inject(ChatboxActivationService).register(this.info);
  readonly active = this.registration.active;
  private readonly owner = new AbortController();
  readonly lifetime = AbortSignal.any([this.owner.signal, this.profileSession.capture().signal]);

  activate(): void {
    if (!this.lifecycle.binding || this.lifetime.aborted) return;
    this.registration.activate();
    this.changeDetector.detectChanges();
    this.applyLoadedWindow();
    this.retryChecks();
  }

  deactivate(): void {
    if (!this.active()) return;
    this.finishAnimation();
    this.registration.deactivate();
  }

  destroy(): void {
    if (this.owner.signal.aborted) return;
    this.registration.release();
    try {
      this.lifecycle.destroy();
    } finally {
      this.owner.abort();
    }
  }
  // TODO: Apply explicit query/conversation empty evidence in the scene transaction.
  // Missing initialization or a trimmed window is not an empty conversation.
  readonly confirmedEmpty = signal(false);
  private readonly presentation = signal<
    'unbound' | 'loading' | 'history' | 'blocked' | 'error'
  >('unbound');
  readonly interactionActive = computed(() => {
    const state = this.lifecycle.state();
    return this.active() && state.phase === 'bound';
  });
  readonly composerBinding = computed(() =>
    this.blockedPeer() ||
    this.friendshipEnded() ||
    this.readOnlyGroup() ||
    this.sendPaused()
      ? undefined
      : this.lifecycle.binding,
  );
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
  readonly selectedMessageIds = signal<ReadonlySet<number>>(new Set());
  readonly selectedCount = computed(() => this.selectedMessageIds().size);

  toggleSelection(seqs: readonly number[]): void {
    if (!seqs.length) return;
    this.selectionMode.set(true);
    this.selectedMessageIds.update(selected => toggleSelectedSeqs(selected, seqs));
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
    effect((onCleanup) => {
      const state = this.lifecycle.state();
      const composer = this.composerElement()?.nativeElement;
      const safeArea = this.safeAreaRef()?.nativeElement;
      const enabled = !!this.composerBinding();
      const retainedHistory = this.friendshipEnded();
      if (state.phase !== 'bound' || !safeArea) return;
      const binding = state.binding;
      const producer = new ChatboxComposerPadding((change) => {
        if (this.lifecycle.binding === binding && !binding.signal.aborted)
          this.requestPadding(change);
      });
      // Never seed from the global native cache: it can belong to another context.
      let nativeHeight: number | null = null;
      const measure = () => {
        if (binding.signal.aborted) return;
        const safeHeight = safeArea.offsetHeight;
        if (!enabled) producer.observeWeb(retainedHistory ? safeHeight : 0);
        else if (this.nativeComposer.supported)
          producer.observeNative(nativeHeight, safeHeight);
        else if (composer) producer.observeWeb(composer.offsetHeight);
      };
      const observer = new ResizeObserver(measure);
      observer.observe(safeArea);
      if (composer) observer.observe(composer);
      const subscription = this.nativeComposer.events$.subscribe((event) => {
        if (
          event.kind !== 'geometry' ||
          event.contextId !== this.nativeComposerContextId ||
          binding.signal.aborted
        ) return;
        nativeHeight = Math.trunc(event.composerHeightPx);
        measure();
      });
      untracked(measure);
      const detach = () => {
        observer.disconnect();
        subscription.unsubscribe();
        producer.detach();
      };
      binding.signal.addEventListener('abort', detach, { once: true });
      onCleanup(() => {
        binding.signal.removeEventListener('abort', detach);
        detach();
      });
    });
    effect(() => {
      const showSelfAvatar = this.appearance.showSelfAvatar();
      untracked(() =>
        this.enqueueChange({ kind: 'avatar-preference', showSelfAvatar }),
      );
    });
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
      const active = this.active();
      const dialogOpen = this.chatboxDialogOpen();
      if (!active || !thread) {
        this.openedAnnouncementKey = null;
        return;
      }
      if (thread.type !== 'GROUP') return;
      if (dialogOpen) {
        const displayed = this.panelDialogs
          .dialogs()
          .find((dialog) => dialog.component === GroupAnnouncementComponent);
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
    this.nativeComposer.events$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((event) => {
        if (event.contextId !== this.nativeComposerContextId) return;
        untracked(() =>
          this.onComposerInput(normalizeNativeComposerInput(event)),
        );
      });
  }

  onComposerInput(event: ComposerInputEvent): void {
    switch (event.kind) {
      case 'draft':
        if (event.source === 'native') {
          if (event.contextId !== this.nativeComposerContextId) return;
          this.nativeDraftRevision++;
          this.nativeDraft.set(event.text);
          this.saveNativeComposerDraft();
        }
        // Web retains its existing editor/session draft owner. Text, selection and
        // composition are facts, never guessed padding deltas. TODO: consume these
        // facts in the Chatbox check owner once its rendering transaction exists.
        return;
      case 'send':
        this.onSendIntent(event.request);
        return;
      case 'native-action':
        this.dispatchNativeComposerEvent(event.event);
        return;
    }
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

  private dispatchNativeComposerEvent(
    event: Exclude<NativeComposerEvent, { kind: 'draft' }>,
  ): void {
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
  // finishAnimation settles accepted relative motion without consuming pending checks.
  // It must not consume queued changes or fabricate a player completion.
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
    const source = new HttpItemSource(
      binding.threadId, this.messageRepository, this.sendOutbox, binding.signal,
      this.database.tombstoneCommitted$, this.messages,
    );
    this.source = source;
    const tombs = source.tombs;
    // Binding abort completes this stream; no parallel subscription lifetime.
    tombs.subscribe((batch) => {
      this.selectedMessageIds.update(selected => excludeTombs(selected, batch));
    });
    this.messageTombs.set(tombs);
    // TODO: Interaction surfaces consume tombs in their owning components; the
    // host only supplies binding-filtered facts and never centrally clears them.
    this.loadInitialWindow(binding, binding.initialReadSeq);
  }

  private initialTarget: ChatboxWindowTarget = { kind: 'read', seq: null };

  private loadInitialWindow(binding: ChatSurfaceBinding, seq: number | null): void {
    this.initialTarget = { kind: 'read', seq };
    this.requestInitialWindow(binding);
  }

  private requestInitialWindow(binding: ChatSurfaceBinding): void {
    this.initialLoadFailed.set(false);
    this.initialLoading.set(true);
    this.presentation.set('loading');
    this.loadWindow(this.initialTarget,
      (result) => {
        if (this.lifecycle.binding !== binding || binding.signal.aborted)
          return;
        this.initialLoading.set(false);
        this.initialLoadFailed.set(result.status === 'failed');
        this.presentation.set(
          result.status === 'completed' ? 'history' : 'error',
        );
        this.retryChecks();
      },
    );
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
    const binding = this.lifecycle.binding;
    if (!binding || binding.signal.aborted || !this.source) {
      onComplete({ status: 'cancelled' });
      return;
    }
    const previous = this.windowOperation;
    this.player.cancel();
    if (this.windowOperation && this.windowOperation !== previous) {
      onComplete({ status: 'cancelled' });
      return;
    }
    const unsettledPrevious = this.windowOperation;
    this.windowOperation = undefined;
    unsettledPrevious?.complete({ status: 'cancelled' });
    if (this.windowOperation || this.lifecycle.binding !== binding) {
      onComplete({ status: 'cancelled' });
      return;
    }
    if (target.kind === 'message' && target.anchor.kind !== 'local') {
      onComplete({
        status: 'failed',
        error: new Error(
          'Origin window queries are not supported by this source contract',
        ),
      });
      return;
    }
    const operation = { binding, target, complete: onComplete };
    this.windowOperation = operation;
    const abort = () => {
      if (this.windowOperation !== operation) return;
      this.windowOperation = undefined;
      operation.complete({ status: 'cancelled' });
    };
    binding.signal.addEventListener('abort', abort, { once: true });
    const seq = windowSeq(target);
    const request = target.kind === 'latest' ? { kind: 'latest' as const, count: 40 } : seq === null || seq <= 0
      ? { kind: 'start' as const, count: 40 }
      : { kind: 'around' as const, messageId: seq, olderCount: 20, newerCount: 20 };
    void this.source
      .loadWindow(request, binding.signal)
      .then((result) => {
        if (
          this.windowOperation !== operation ||
          binding.signal.aborted ||
          this.lifecycle.binding !== binding
        )
          return;
        this.windowOperation.result = result;
        this.applyLoadedWindow();
      })
      .catch((error: unknown) => {
        if (this.windowOperation !== operation) return;
        this.windowOperation = undefined;
        operation.complete({ status: 'failed', error });
      });
  }

  private applyLoadedWindow(): void {
    const operation = this.windowOperation;
    if (
      !operation?.result ||
      !this.interactionActive() ||
      this.rendering ||
      !this.entriesRef()
    )
      return;
    if (
      operation.binding.signal.aborted ||
      this.lifecycle.binding !== operation.binding
    )
      return;
    const result = operation.result;
    operation.result = undefined;
    const next = this.buildEntries([...result.older, ...result.newer]);
    // Until directional source consumers are mounted, retain explicit edge markers.
    const items = [...result.older, ...result.newer];
    const first = items[0];
    const last = items[items.length - 1];
    if (result.hasOld && first)
      next.unshift({
        kind: 'spinner',
        renderId: uuid(),
        requestId: uuid(),
        slot: 'top-spinner',
        direction: 'older',
        cursor: 'seq' in first ? first.seq : first.left,
      });
    if (result.hasNew && last)
      next.push({
        kind: 'spinner',
        renderId: uuid(),
        requestId: uuid(),
        slot: 'bottom-spinner',
        direction: 'newer',
        cursor: 'seq' in last ? last.seq : last.right,
      });
    const rendered = this.traverseEntries(
      next,
      this.unreadSeq,
      this.showSelfAvatar,
    );
    this.commitEntries(rendered, undefined, undefined, undefined, 0, true);
    this.noNewer = !result.hasNew;
    if (this.windowOperation !== operation || operation.binding.signal.aborted)
      return;
    const viewport = this.viewportRef()!.nativeElement;
    const geometry = this.motionGeometry();
    const intent = operation.target;
    const seq = windowSeq(intent);
    let target = intent.kind === 'latest' ? geometry.maximum : 0;
    if (seq !== null && seq > 0) {
      const index = rendered.findIndex(entry => entry.kind === 'message'
        ? entry.message.seq === seq
        : entry.kind === 'album' && entry.messages.some(message => message.seq === seq));
      const element = this.entriesRef()!.nativeElement.children[index] as
        | HTMLElement
        | undefined;
      if (!element && intent.kind === 'message') {
        this.windowOperation = undefined;
        operation.complete({
          status: 'failed',
          error: new Error('Requested message is not in the returned window'),
        });
        return;
      }
      // The read boundary may be deleted or inside a gap. Keep the window at zero.
      if (element) target = Math.max(
        0,
        Math.min(
          geometry.maximum,
          element.offsetTop - viewport.clientHeight / 2,
        ),
      );
    }
    this.confirmedEmpty.set(
      items.length === 0 && !result.hasOld && !result.hasNew,
    );
    const firstInitialization = !this.initializedWindow;
    this.initializedWindow = true;
    const complete = (result: ScrollCompletion) => {
      if (this.windowOperation !== operation) return;
      this.windowOperation = undefined;
      operation.complete(result);
    };
    if (firstInitialization) {
      // Initial content is positioned synchronously before the next paint. Replace
      // the complete visual coordinate, never clear residual translation first.
      this.positionGeometry(target);
      complete({ status: 'completed' });
    } else {
      const firstElement = this.entriesRef()!.nativeElement.children[0] as
        | HTMLElement
        | undefined;
      if (firstElement)
        this.positionGeometry(firstElement.offsetTop - viewport.clientHeight);
      this.scrolling = true;
      this.player.travel(target - this.motionGeometry().position, complete);
      this.scrolling = this.player.running;
    }
  }

  private readonly database = inject(ClientStorage);

  private readonly clipboard = inject(MessageClipboard);
  readonly copying = signal(false);

  async copySelectedMessages(): Promise<void> {
    const source = this.source;
    const binding = this.lifecycle.binding;
    const selected = this.selectedMessageIds();
    if (!source || !binding || binding.signal.aborted || !selected.size || this.copying()) return;
    const current = () => this.lifecycle.binding === binding && !binding.signal.aborted &&
      this.source === source && this.selectedMessageIds() === selected && this.selectionMode();
    this.copying.set(true);
    try {
      const copied = await this.clipboard.copySelection(async () => {
        const rows = await source.readTargets([...selected], binding.signal);
        if (rows.length !== selected.size) throw new Error('Selected message unavailable');
        return rows;
      }, current);
      if (copied && current()) this.exitSelectionMode();
    } finally {
      this.copying.set(false);
    }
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
    this.selectedMessageIds.set(new Set());
  }

  // TODO: Owning message menus perform copy/reference/forward eligibility checks
  // and confirmed withdraw/report actions via MsgService. HTTP success must not
  // remove a row; committed tombs drive component deletion state.

  openSelectedForwardDialog(mode: ForwardMode, rowSeqs?: readonly number[]): void {
    const binding = this.lifecycle.binding;
    const source = this.source;
    const thread = this.userMsgTrd();
    if (!binding || binding.signal.aborted || !source || thread?.threadId !== binding.threadId) return;
    const selected = this.selectedMessageIds();
    const seqs = [...new Set(rowSeqs ?? selected)].sort((a,b) => a-b);
    if (!seqs.length) return;
    this.forwarding.open({
      threadId: binding.threadId, seqs, signal: binding.signal, tombs: source.tombs,
      read: signal => source.readTargets(seqs, signal),
    }, mode, thread.type === 'GROUP' ? 'group' : 'chat', () => {
      if (!rowSeqs && this.lifecycle.binding === binding && !binding.signal.aborted &&
          [...this.selectedMessageIds()].every(seq => selected.has(seq))) this.exitSelectionMode();
    });
  }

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
      const upload = this.transfers.execute(task);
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
    await this.transfers.execute(task);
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
    await this.transfers.execute(task);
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
      void this.transfers.execute(task).catch(() => undefined);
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
    this.scrollToBottom(() => {});
  }

  scrollToBottom(
    complete: (
      result: ScrollCompletion | { status: 'failed'; error: unknown },
    ) => void,
  ): void {
    if (!this.canRender()) {
      complete({ status: 'cancelled' });
      return;
    }
    if (!this.noNewer) {
      this.loadWindow({ kind: 'latest' }, complete);
      return;
    }
    const geometry = this.motionGeometry();
    this.scrolling = true;
    this.player.travel(geometry.maximum - geometry.position, complete);
    this.scrolling = this.player.running;
  }

  /** End binding-owned work. Workspace owns exit animation and composer hiding. */
  unbind(): void {
    // TODO: Freeze outgoing composer presentation without clearing its text.
    // File-paste resources belong to the internal dialog, not the composer;
    // rebind/destruction cleans that dialog. Reject late writes by binding identity.
    // Keep the dialog stack and its presentation. Dialogs use their captured
    // binding lifetime to stop asynchronous work; unbind does not close windows.
    this.deactivate();
    // Freeze the last rendered view, not a second copy of the binding identity.
    this.changeDetector.detach();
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
    const trd = this.convList.items().find(item => item.threadId === input.threadId);
    if (!vp || !ct || !trd) throw new Error('Chatbox binding requires mounted content and conversation data');
    if (this.lifecycle.binding?.threadId === input.threadId) return;
    this.unbind();
    this.entries.set([]);
    this.source = undefined;
    this.changeDetector.reattach();
    // Rebinding replaces the content owner, unlike unbind alone. Close old windows
    // without business results before admitting the new binding.
    this.panelDialogs.closeAllDialogs();
    // Transitional embedded paste ownership; move this release into PasteDlg.
    this.pasteQueue.cancel();
    this.exitSelectionMode();
    const binding = this.lifecycle.bind(input);
    if (binding.signal.aborted || this.lifecycle.binding !== binding) return;
    this.panelDialogs.bind(binding.signal);
    this.initializeChecks(binding);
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
    this.requestInitialWindow(this.lifecycle.binding);
  }

  reopen(readSeq: number | null): void {
    const binding = this.lifecycle.binding;
    if (!binding || !this.source || !this.active()) return;
    this.enqueueChange({ kind: 'unread', seq: readSeq });
    if (!this.initializedWindow) this.loadInitialWindow(binding, readSeq);
    else if (readSeq !== null && this.entries().some(entry => entry.kind === 'message'
      ? entry.message.seq === readSeq
      : entry.kind === 'album' && entry.messages.some(message => message.seq === readSeq))) {
      this.jumpTo({ kind: 'local', seq: readSeq });
    } else this.loadWindow({ kind: 'read', seq: readSeq }, () => {});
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
    this.player.cancel();
    const complete = (
      result: ScrollCompletion | { status: 'failed'; error: unknown },
    ) => {
      if (result.status === 'completed' && target.kind === 'local')
        this.enqueueChange({ kind: 'highlight', change: { seq: target.seq } });
    };
    this.checkChanges();
    const mounted =
      target.kind === 'local' &&
      this.entries().some((entry) =>
        entry.kind === 'message'
          ? entry.message.seq === target.seq
          : entry.kind === 'album' &&
            entry.messages.some((message) => message.seq === target.seq),
      );
    if (mounted && target.kind === 'local')
      this.scrollToMessage(target.seq, complete);
    else this.loadWindow({ kind: 'message', anchor: target }, complete);
  }

  private jumpToQuoteAnchor(anchor: HistoryAnchor): void {
    this.jumpTo(anchor);
  }

  ngOnDestroy(): void {
    try {
      this.destroy();
    } finally {
      this.panelDialogs.closeAllDialogs();
      // Until the file-paste panel is dialog-owned, release its unsubmitted media.
      this.pasteQueue.cancel();
    }
  }
}

function windowSeq(target: ChatboxWindowTarget): number | null {
  if (target.kind === 'read') return target.seq;
  return target.kind === 'message' && target.anchor.kind === 'local' ? target.anchor.seq : null;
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
