import { injectPlatform } from '../../services/platform-bridge';
import type { ActivityEntry, ActivityState } from './activity-entry';
import { SpinnerEntryComponent } from '../message-cards/spinner-entry.component';
import { ActivityEntryComponent } from './activity-entry.component';
import { ChatboxHighlightMotion } from './chatbox-highlight-motion';
import {
  ChatboxRelativePlayer,
  planTargetTravel,
  type ScrollCompletion,
} from './chatbox-relative-player';
import { ChatboxCheckSchedule } from './chatbox-check-schedule';
import {
  ALBUM_MAX,
  albumNeighbours,
  entryBoundary,
  firstMessage,
  lastMessage,
} from '../message-cards/transform-chat-entries';
import { applied, existingGroup, groupWriter, presentMedia, presentActivity, separators, type PresentationContext } from './chatbox-presentation';
import { trimEdges } from './chatbox-trim';
import { buildRenderGroups } from './render-groups';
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
import type { SourceWindowResult, WindowItem } from '../../lib/chat-box/cb-source';
import { ChatboxPendingChanges, type ChangeCategory, type CapturedChanges } from './chatbox-pending-changes';
import * as chatGeometry from './chatbox-geometry';
import { atAppliedBottom, ChatboxFollow, followDistance } from './chatbox-follow';
import { ForegroundPresentation } from '../../services/foreground-presentation.service';
import { ChatboxPadding, type ChatboxPaddingHeights } from './chatbox-padding';
import { ChatboxKeyboardPadding } from './chatbox-keyboard-padding';
import {
  ComposerActivation,
  type ActiveComposerHostEvent,
} from './composer-activation';
import { KeyboardInsetService } from '../../services/keyboard-inset.service';
import type { ChatboxChange } from './chatbox-change.contract';
import type { PaddingChange } from './chatbox-padding.contract';
import type { AppliedEntry, ListEntry } from '../../lib/chat-box/chatbox-entry.contract';
import type { SpinnerSlot } from './chatbox-auxiliary.contract';
import type { SourceMessage } from './source-message';

import type { DialogRef } from '../../services/dialog-lifecycle';
import type { MessageTombs } from '../message-cards/message-entry.directive';
import {
  LinkCardGenerationService,
} from '../../services/link-card-generation.service';
import {
  ApplicationRef,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  createComponent,
  effect,
  ElementRef,
  HostListener,
  Injector,
  inject,
  isDevMode,
  OnDestroy,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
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
  type ChatSendIntent,
} from '../../lib/chat-input/chat-input.component';
import { uuid } from '../../lib/uuid';
import { AttachmentUploadQueueService } from '../../services/attachment-upload-queue.service';
import {
  avatarProfileDemand,
  conversationAvatarProfile,
  groupMemberAvatarProfile,
  type AvatarProfileRef,
} from '../../services/avatar-profile-ref';
import { BrowserSendFiles } from '../../services/browser-send-files.service';
import { GlobalDialogController } from '../../services/dialog-controller';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';
import type { ChatboxHostRef } from './chatbox-host.contract';
import { ConversationService } from '../../services/conversation.service';
import { LayoutService } from '../../services/layout.service';
import { MediaTransferService } from '../../services/media-transfer.service';
import { ClientStorage } from '../../services/client-storage';
import {
  displayThreadName,
  displayUserAccount,
  type StandardResponse,
} from '../../services/model';
import {
  NativeUploadService,
  type NativeUploadSelection,
} from '../../services/native-upload.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { SessionStateService } from '../../services/session-state.service';
import { SendingTaskPresentation } from '../../services/sending-task-presentation.service';
import { ThreadSendOutbox } from '../../services/thread-send-outbox.service';
import { ToastService } from '../../services/toast.service';
import { UserService } from '../../services/user.service';
import { WebsocketService } from '../../services/websocket.service';
import { mentionSearchPlan } from '../chat-editor/mention-candidates';
import { GalleryViewerService } from '../gallery-viewer/gallery-viewer.service';
import type { GalleryOpenIntent } from '../gallery-viewer/gallery-open-request';
import { MessageHeaderComponent } from '../message-header/message-header.component';
import {
  conversationAvatarAccount,
  conversationAvatarNamespaceId,
  conversationAvatarType,
} from '../user-avatar/conversation-avatar.util';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { MessageGroupComponent } from './message-group.component';
import { UserAvatarType } from '../user-avatar/model';
import {
  ChatSurfaceLifecycle,
  normalizeReadSeq,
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
import type { CenterEdge, ChatboxWindowTarget } from './chatbox-window-target';
import type { WindowCompletionCallback } from '../../lib/chat-box/operation-completion';
import { MemberProfileRepository } from '../../services/member-profile-store.service';
import { UnderlayMotion } from '../../lib/overlay-motion';
import { prefersReducedMotion } from '../../lib/motion-utils';
import { PanelDialogController } from '../../services/panel-dialog.service';
import type { ChatMember } from '../chat-editor/chat-editor.component';
import { ChatboxPopupComponent } from '../chatbox-popup/chatbox-popup.component';
import { GroupAnnouncementComponent } from '../group-announcement/group-announcement.component';
import { MessageWindowStatusComponent } from './message-window-status.component';
import { WindowSkeletonQueryDirective, type SkeletonDemand, type SkeletonChange } from './window-skeleton-query.directive';
import { ThreadComposerController } from './thread-composer.controller';
import { ThreadMessageSendController } from './thread-message-send.controller';
import {
  ThreadPasteQueueController,
  type ThreadPasteItem,
} from './thread-paste-queue.controller';
import { ThreadSendRetryController } from './thread-send-retry.controller';

const EMPTY_COMPOSER_HEIGHT_PX = 64;

interface EntryCommit {
  entries?: readonly AppliedEntry[];
  padding?: { heights: ChatboxPaddingHeights; previous: ChatboxPaddingHeights };
  position?: (liftDelta: number) => void;
}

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
    '[style.visibility]': "show() ? 'visible' : 'hidden'",
    '[inert]': '!show() || idle()',
    'style': 'position:absolute;inset:0',
  },
  standalone: true,
  providers: [PanelDialogController, DialogService, GalleryViewerService],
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
    WindowSkeletonQueryDirective,
    KbdOffsetDirective,
    ChatboxPopupComponent,
    DemandAvatarComponent,
    MessageGroupComponent,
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
  readonly entries = signal<readonly AppliedEntry[]>([]);
  readonly renderLayout = computed(() => buildRenderGroups(this.entries()));
  readonly renderBindingSignal = signal(new AbortController().signal);
  private pending = new ChatboxPendingChanges();
  private padding = new ChatboxPadding();
  private changeSchedule?: ChatboxCheckSchedule;
  private paddingSchedule?: ChatboxCheckSchedule;
  private trimSchedule?: ChatboxCheckSchedule;
  private readSchedule?: ChatboxCheckSchedule;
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
      if (!this.finishingMotion && this.renderEnabled()) {
        this.retryChecks();
        this.reportVisibleRead();
      }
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
    this.reportVisibleRead();
  }

  private centeredPosition(
    entries: readonly AppliedEntry[], index: number, edge: CenterEdge, maximum: number,
  ): number | null {
    if (index < 0) return null;
    // The next natural boundary is the lower edge of a message or album.
    const boundary = entries[index + (edge === 'bottom' ? 1 : 0)];
    const element = boundary
      ? chatGeometry.entryElement(this.entriesRef()!.nativeElement, boundary.renderId)
      : this.bottomPaddingRef()!.nativeElement;
    if (!element) return null;
    const midpoint = this.viewportRef()!.nativeElement.clientHeight / 2;
    return Math.max(0, Math.min(maximum, chatGeometry.entryTop(element) - midpoint));
  }

  scrollToMessage(
    seq: number,
    edge: CenterEdge,
    complete: (result: ScrollCompletion) => void,
  ): void {
    const binding = this.lifecycle.binding;
    if (!binding || binding.signal.aborted || !this.canRender()) {
      complete({ status: 'cancelled' });
      return;
    }
    this.stopFollow();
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
    const geometry = this.motionGeometry();
    const target = this.centeredPosition(this.entries(), index, edge, geometry.maximum);
    if (target === null) {
      complete({ status: 'cancelled' });
      return;
    }
    const viewportHeight = this.viewportRef()!.nativeElement.clientHeight;
    this.travelToTarget(geometry.position, target, viewportHeight, complete);
  }

  private travelToTarget(
    position: number,
    target: number,
    viewportHeight: number,
    complete: (result: ScrollCompletion) => void,
  ): void {
    const plan = planTargetTravel(position, target, viewportHeight);
    this.scrolling = true;
    const distance = plan.preJumpPosition === undefined
      ? plan.travelDistance
      : target - this.positionGeometry(plan.preJumpPosition);
    this.player.travel(distance, complete);
    this.scrolling = this.player.running;
  }

  onMotionInterrupt(): void {
    this.follow.cancel();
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
    if (change.kind === 'composer-height' &&
        change.heightPx === (this.pending.targetComposerHeight?.heightPx ?? this.currentComposerHeight()))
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
    if (this.pending.ordinaryPending || this.pending.targetComposerHeight) this.changeSchedule?.request();
    if (this.padding.hasPending) this.paddingSchedule?.request();
    if (this.trimRevision !== this.trimmedRevision)
      this.trimSchedule?.request();
  }

  private canCommitPadding(): boolean {
    return (
      !!this.lifecycle.binding &&
      !this.lifecycle.binding.signal.aborted &&
      this.renderEnabled() &&
      !this.rendering &&
      !!this.entriesRef() &&
      !!this.viewportRef()
    );
  }

  private canRender(): boolean {
    return this.canCommitPadding() && !this.initialLoading();
  }

  private checkPadding(): void {
    this.checkChanges();
  }

  private checkChanges(trigger?: SpinnerSlot | 'highlight'): void {
    if (!this.canRender()) {
      if (
        trigger !== 'highlight' &&
        this.canCommitPadding() &&
        (this.pending.targetComposerHeight || this.padding.hasPending)
      ) {
        const batch = this.pending.capture(new Set<ChangeCategory>(['padding']));
        this.commitBatch(batch);
        this.publishBottom();
        this.completeBatch(batch);
      }
      return;
    }
    const plan = new Set<ChangeCategory>(['highlight']);
    if (trigger !== 'highlight') {
      plan.add('padding');
      if (trigger) {
        // onViewportScroll has already checked proximity to this edge.
        if (!this.highlightAnimating) {
          plan.add(trigger);
          const page = this.pending.auxiliary.get(trigger);
          if (trigger === 'bottom-spinner' && page?.kind === 'spinner-result' && !page.hasMore)
            plan.add('activity');
        }
      } else {
        if (!this.hasBottomSpinner()) plan.add('activity');
        if (!this.scrolling && !this.highlightAnimating) plan.add('ordinary');
      }
    }
    const batch = this.pending.capture(plan);
    if (batch.structural) {
      const anchor = this.captureAnchor();
      const spinner = batch.spinner;
      let cut: ReturnType<typeof trimEdges>;
      if (spinner) {
        const request = spinner.request;
        const entries = this.entries();
        const index = request.slot === 'top-spinner' ? 0 : entries.length - 1;
        const edge = entries[index];
        if (edge?.kind === 'spinner' && edge.renderId === request.renderId &&
            edge.requestId === request.requestId && edge.cursor === request.cursor &&
            this.spinnerNeighbourMatches(entries, index, edge.cursor, edge.direction)) {
          cut = this.prepareTrim(edge.direction === 'older' ? 'bottom' : 'top');
        }
      }
      const boundaryId = anchor?.renderId ?? null;
      const result = cut
        ? this.stageWindow(cut.entries, !cut.bottom && this.noNewer, batch, boundaryId)
        : this.transform(batch, boundaryId);
      const live = !spinner && (batch.latest.length || batch.activity?.kind === 'activity-facts');
      const follow = live && this.followEligible() && this.noNewer && !this.windowOperation &&
        (this.follow.collecting || this.following || atAppliedBottom(this.noNewer, this.motionGeometry()));
      const prior = follow && result.arrived ? this.tailBoundary() : undefined;
      this.commitBatch(batch, {
        entries: result.entries,
        position: anchor && this.restoreBoundary(result.firstRight, anchor.top),
      });
      this.noNewer = cut?.bottom ? false : result.noNewer;
      if (!this.noNewer) this.stopFollow();
      else if (follow) {
        const growth = prior === undefined ? 0 : Math.max(0, this.tailBoundary() - prior);
        this.follow.add(growth, value => this.acceptFollow(value));
      }
      this.publishBottom();
      if (batch.entries.size || batch.quotePreviews.size || spinner) this.markTrimNeeded();
    } else if (batch.padding && (batch.targetComposerHeight || this.padding.hasPending)) {
      this.commitBatch(batch);
      this.publishBottom();
    }
    this.completeBatch(batch);
    if (trigger !== 'highlight') {
      this.recoverOffset();
      this.reportVisibleRead();
    }
  }

  private recoverOffset(): void {
    if (!this.scrolling && this.overscroll !== 0) {
      this.player.recover();
      this.scrolling = this.player.running;
    }
  }

  private commitBatch(batch: CapturedChanges, update: EntryCommit = {}): void {
    const delta = batch.targetComposerHeight ? batch.targetComposerHeight.heightPx - this.currentComposerHeight() : 0;
    const applied = batch.padding && this.padding.check(true, (heights, previous) => {
      this.commitEntries({ ...update, padding: { heights, previous } });
    }, delta);
    if (!applied && update.entries) this.commitEntries(update);
    if (batch.targetComposerHeight) this.currentComposerHeight.set(batch.targetComposerHeight.heightPx);
  }

  private hasBottomSpinner(): boolean {
    const tail = this.entries().at(-1);
    return tail?.kind === 'spinner' && tail.direction === 'newer';
  }

  private completeBatch(batch: CapturedChanges): void {
    if (batch.unread) this.unreadSeq = batch.unread.seq;
    if (batch.avatar) this.showSelfAvatar = batch.avatar.showSelfAvatar;
    batch.consume(this.hasBottomSpinner());
    if (!batch.highlights.length) return;
    this.rendering = true;
    try {
      this.paintHighlights(batch.highlights);
    } finally {
      this.rendering = false;
    }
  }

  private transformWindow(result: SourceWindowResult, target: ChatboxWindowTarget, batch: CapturedChanges) {
    const seam = Math.max(0, (windowSeq(target) ?? 0) - 1);
    const slots = [...result.older, ...result.newer];
    const localEdge = (i: number): boolean => {
      const item = slots.at(i);
      return !!item && !('seq' in item) && item.kind === 'localGap';
    };
    const hasOld = result.hasOld || (localEdge(0) && (slots.length > 1 || seam > 0));
    const hasNew = result.hasNew || localEdge(-1);
    const items = slots.slice(localEdge(0) ? 1 : 0, localEdge(-1) ? -1 : undefined);
    const next = this.buildEntries(items);
    const first = items[0];
    const last = items[items.length - 1];
    if (hasOld)
      next.unshift({
        kind: 'spinner',
        renderId: uuid(),
        requestId: uuid(),
        slot: 'top-spinner',
        direction: 'older',
        cursor: !first ? seam + 1 : 'seq' in first ? first.seq : first.left,
      });
    if (hasNew)
      next.push({
        kind: 'spinner',
        renderId: uuid(),
        requestId: uuid(),
        slot: 'bottom-spinner',
        direction: 'newer',
        cursor: !last ? seam : 'seq' in last ? last.seq : last.right,
      });
    return {
      ...this.stageWindow(next, !hasNew, batch, null),
      empty: !items.length && !hasOld && !hasNew,
    };
  }

  /** Stage raw replacements without publishing them as applied entries. */
  private stageWindow(entries: readonly ListEntry[], noNewer: boolean, batch: CapturedChanges, boundaryId: string | null) {
    const prior = this.entries().at(-1);
    const activity = prior?.kind === 'activity' ? prior : undefined;
    return this.transform(batch, boundaryId, activity, entries, noNewer);
  }

  private transform(batch: CapturedChanges, boundaryId: string | null, carried?: ActivityState,
    current: readonly ListEntry[] = this.entries(), noNewer = this.noNewer) {
    const { entries: records, spinner, activity, unread, avatar } = batch;
    const unreadSeq = unread ? unread.seq : this.unreadSeq;
    const showSelfAvatar = avatar ? avatar.showSelfAvatar : this.showSelfAvatar;
    const left = new WeakSet<ListEntry>();
    let onLeft = boundaryId !== null;
    const owner = this;
    let tailSeen = false;
    let liveAfter: number | undefined;
    let arrived = false;
    let boundary = 0;
    const activityFacts = activity?.kind === 'activity-facts' ? activity : undefined;
    function tail(entry: ActivityEntry | null): ListEntry[] {
      const output: ListEntry[] = [];
      tailSeen = true;
      const prior = entry ?? carried;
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
      // Already covered heads (including reentrant repeats) never open an empty interval.
      let pending = state.pending.filter(fact => fact.seq > boundary);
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
          });
          return output;
        }
        pending = pending.filter((fact) => !covered.has(fact));
        liveAfter = result.request.end;
        output.push(...owner.buildEntries(result.items));
        boundary = result.request.start;
      }
      pending = pending.filter(fact => fact.seq > boundary);
      const tasksVisible = self.tasksVisible ?? self.visible;
      const publication = self.publishedSeq ?? 0;
      self = { ...self, tasksVisible, visible: tasksVisible || publication > boundary };
      if (!pending.length && !sending.size && !self.visible) return output;
      const captureInput = () => ({
        start: pending.reduce((value, fact) => Math.max(value, fact.seq), Math.max(boundary, publication)),
        end: boundary,
        facts: pending.slice(),
      });
      if (entry?.kind === 'activity' && !result) {
        if (entry.start === entry.end && (pending.length || publication > boundary)) {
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
        // Cross once, before removal/replacement. The source UUID is not a
        // post-render target: the first surviving right output owns that edge.
        if (entry.renderId === boundaryId) onLeft = false;
        const output: ListEntry[] = [];
        if (entry.kind === 'date' || entry.kind === 'unread') {
          if (onLeft) left.add(entry);
          return [entry];
        }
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
            if (onLeft) left.add(value);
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
            if (continuation) {
              tailSeen = true;
              emit([continuation]);
            } else {
              boundary = cursor;
              emit(tail(null));
            }
          }
        } else if (entry.kind === 'spinner' && entry.direction === 'newer') {
          tailSeen = true;
          emit([entry]);
        } else emit([entry]);
        return output;
    };
    const projected = this.traverseEntries(
      current,
      unreadSeq,
      showSelfAvatar,
      left,
      {
        admit,
        finish: () => !tailSeen && (carried || activityFacts || batch.latest.length) ? tail(null) : [],
        media: row => {
          if (liveAfter !== undefined && lastMessage(row)!.seq > liveAfter) arrived = true;
        },
      },
    );
    return { ...projected, noNewer, arrived };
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
      const element = index < 0 ? null : chatGeometry.entryElement(
        this.entriesRef()!.nativeElement, this.entries()[index].renderId,
      );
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

  private presentationContext(unread = this.unreadSeq, showSelf = this.showSelfAvatar): PresentationContext {
    const thread = this.userMsgTrd();
    return {
      account: this.sessionState.account()?.account,
      group: thread?.type === 'GROUP',
      profile: thread?.type === 'P2P' ? conversationAvatarProfile(thread) : undefined,
      selections: this.selectedMessageIds,
      unread,
      showSelf,
    };
  }

  /** One synchronous forward cursor; split only affected album remainders. */
  private traverseEntries(
    input: readonly ListEntry[],
    unread: number | null,
    showSelf: boolean,
    left: WeakSet<ListEntry>,
    changes: {
      admit: (entry: ListEntry, index: number) => readonly ListEntry[];
      finish: () => readonly ListEntry[];
      media: (row: ListEntry, index: number) => void;
    },
  ) {
    const output: AppliedEntry[] = [];
    const writeGroup = groupWriter(output);
    const context = this.presentationContext(unread, showSelf);
    const occurrences = new Map<number, number>();
    const labelSides = new Map<string, boolean>();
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
      const id = existingGroup(entry);
      const split = id && !start ? applied(result, id) as MediaEntry : result;
      if (left.has(entry)) left.add(split);
      return split;
    };
    // Consume one source Entry at a time. Only that Entry's replacements and
    // affected album pieces are buffered; no window-wide flatten/preprocessing.
    let sourceIndex = 0;
    const sourceEnd = input.length;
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
              replacements = changes.admit(input[index], index);
            } else if (!finished) {
              finished = true;
              replacements = changes.finish();
            } else return undefined;
            replacementIndex = 0;
            continue;
          }
          entry = replacements[replacementIndex++];
        }
        if (entry.kind === 'date' || entry.kind === 'unread') {
          // Discard old derived content, retaining only its source-side evidence.
          labelSides.set(entry.renderId, left.has(entry));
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
    let firstRight: string | undefined;
    const append = (row: ListEntry, onLeft: boolean) => {
      if (!onLeft) firstRight ??= row.renderId;
      writeGroup(row);
    };
    while (current) {
      let beforeBaseline = left.has(current);
      // Merge only adjacent compatible rows. Capacity and unread boundaries stop
      // merging immediately; an unmerged suffix remains our one lookahead.
      while (lookahead) {
        if (
          current.kind === 'gap' &&
          lookahead.kind === 'gap' &&
          current.data.right === lookahead.data.left &&
          current.data.kind === lookahead.data.kind &&
          (current.data.kind === 'localGap' ||
            (lookahead.data.kind === 'serverGap' && current.data.state === lookahead.data.state))
        ) {
          beforeBaseline &&= left.has(lookahead);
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
        beforeBaseline &&= left.has(lookahead);
        const groupId: string | undefined = existingGroup(current) ?? existingGroup(lookahead);
        current = {
          ...(groupId ? { groupId } : {}),
          kind: 'album',
          renderId: current.renderId,
          messages: [head, ...members.slice(1), ...incoming.slice(0, take)],
          selections: this.selectedMessageIds,
          view: {
            isShowHead: true,
            hasAvatarColumn: true,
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
      if (current.kind === 'message' || current.kind === 'album') {
        const { date, divider } = separators(current, previousMessage, unreadPlaced ? null : unread, undefined, undefined, occurrences);
        if (divider) {
          append(divider, labelSides.get(divider.renderId) ?? beforeBaseline);
          unreadPlaced = true;
        }
        if (date) append(date, labelSides.get(date.renderId) ?? beforeBaseline);
        changes.media(current, output.length);
        current = presentMedia(previous, current, lookahead, !!divider, context);
        previousMessage = lastMessage(current);
      } else if (current.kind === 'activity') {
        current = presentActivity(previous, current, context);
      }
      append(current, beforeBaseline);
      previous = current;
      current = lookahead;
      advance();
    }
    return { entries: output, firstRight };
  }

  private captureAnchor() {
    const viewport = this.viewportRef()!.nativeElement;
    return chatGeometry.midpointBoundary(
      this.entriesRef()!.nativeElement,
      viewport.scrollTop + this.overscroll,
      viewport.clientHeight,
      this.entries(),
    );
  }

  private restoreBoundary(firstRight: string | undefined, top: number) {
    return (liftDelta: number) => this.positionGeometry(chatGeometry.boundaryPosition(
      this.entriesRef()!.nativeElement, firstRight, top,
    ) + liftDelta);
  }

  private positionGeometry(position: number): number {
    const viewport = this.viewportRef()!.nativeElement;
    const content = this.contentRef()!.nativeElement;
    this.overscroll = chatGeometry.positionGeometry(viewport, content, position);
    if (!this.rendering) this.publishBottom();
    return viewport.scrollTop + this.overscroll;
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
    if (neighbour.kind === 'spinner')
      return neighbour.direction !== direction && neighbour.cursor === cursor - step;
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

  openGallery(intent: GalleryOpenIntent): void {
    const binding = this.lifecycle.binding;
    if (!binding || binding.signal.aborted || !this.interactionActive() || this.selectionMode()) return;
    this.galleryViewer.open({ ...intent, threadId: binding.threadId });
  }

  openQuoteChain(seq: number): void {
    const binding = this.lifecycle.binding;
    const thread = this.userMsgTrd();
    if (!binding || binding.signal.aborted || !this.interactionActive() || thread?.threadId !== binding.threadId) return;
    this.nav.openDetail({kind:'quote-chain', threadId:binding.threadId, seq, recordKind:thread.type === 'GROUP' ? 'group' : 'chat'});
  }

  /** Minimal raw Entry construction; rich media/group presentation remains separate. */
  private buildEntries(items: readonly WindowItem[]): ListEntry[] {
    return items.map((item): ListEntry => {
      if (!('seq' in item)) return { kind: 'gap', renderId: uuid(), data: item };
      const { previewData, ...message } = item;
      return {
        kind: 'message',
        renderId: uuid(),
        message,
        previewData,
        selections: this.selectedMessageIds,
        view: { isShowHead: true, hasAvatarColumn: true, isGroupStart: true, groupPosition: 'single' },
      };
    });
  }

  private commitEntries({ entries: next, padding, position: place }: EntryCommit): void {
    const binding = this.lifecycle.binding!;
    const viewport = this.viewportRef()!.nativeElement;
    const position = viewport.scrollTop + this.overscroll;
    // Keyboard and composer share one committed bottom reserve. Derive the lift
    // from that transaction so failed commits cannot advance a second baseline.
    const liftDelta = padding ? padding.heights.bottom - padding.previous.bottom : 0;
    const pinned = liftDelta !== 0 && this.pinToBottom();
    const previous = next ? this.entries() : undefined;
    const setPadding = (value: ChatboxPaddingHeights) => {
      viewport.style.setProperty('--chat-date-sticky-top', `${value.top}px`);
      this.topPaddingRef()!.nativeElement.style.height = `${value.top}px`;
      this.bottomPaddingRef()!.nativeElement.style.height = `${value.bottom}px`;
    };
    this.rendering = true;
    try {
      if (padding) setPadding(padding.heights);
      if (next) {
        this.entries.set(next);
        this.changeDetector.detectChanges();
      }
      binding.signal.throwIfAborted();
      if (this.lifecycle.binding !== binding)
        throw new Error('Binding replaced during rendering');
      if (place) {
        place(liftDelta);
      } else if (next && next.length) {
        const first = chatGeometry.entryElement(this.entriesRef()!.nativeElement, next[0].renderId)!;
        this.positionGeometry(chatGeometry.entryTop(first) - viewport.clientHeight);
      } else {
        // Padding-only work never reads item geometry.
        const topDelta = padding ? padding.heights.top - padding.previous.top : 0;
        this.positionGeometry(pinned ? this.motionGeometry().maximum : position + topDelta + liftDelta);
      }
      const oldTail = previous?.at(-1);
      if (next && this.hasBottomSpinner() && oldTail?.kind === 'activity') {
        this.pending.deferActivity(oldTail);
      }
    } catch (error) {
      if (this.lifecycle.binding === binding && !binding.signal.aborted) {
        if (padding) setPadding(padding.previous);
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

  private tailBoundary(): number {
    const container = this.entriesRef()!.nativeElement;
    const last = this.entries().at(-1);
    const end = last?.kind === 'activity'
      ? chatGeometry.entryElement(container, last.renderId)!.offsetTop
      : this.bottomPaddingRef()!.nativeElement.offsetTop;
    return end - container.offsetTop;
  }

  private trimRange(side?: 'top' | 'bottom'): [number, number] {
    const viewport = this.viewportRef()!.nativeElement;
    const container = this.entriesRef()!.nativeElement;
    const height = viewport.clientHeight;
    let start = 0;
    let end = this.entries().length;
    if (height <= 0 || !end) return [start, end];
    const first = container.offsetTop;
    const rowTop = (index: number) => chatGeometry.entryTop(chatGeometry.entryElement(
      container, this.entries()[index].renderId,
    )!);
    const listEnd = this.bottomPaddingRef()!.nativeElement.offsetTop;
    if (side !== 'bottom' && viewport.scrollTop - first > 3 * height) {
      while (
        start + 1 < end &&
        rowTop(start + 1) <
          viewport.scrollTop - 2 * height
      )
        start++;
    }
    if (
      side !== 'top' &&
      listEnd - viewport.scrollTop - height >
        3 * height
    ) {
      while (
        end - 1 > start &&
        rowTop(end - 1) > viewport.scrollTop + 3 * height
      )
        end--;
    }
    return [start, end];
  }

  private prepareTrim(side?: 'top' | 'bottom') {
    const [start, end] = this.trimRange(side);
    return trimEdges(this.entries(), start, end, this.presentationContext());
  }

  private checkTrim(): void {
    if (!this.canRender() || this.scrolling || this.highlightAnimating ||
        this.trimRevision === this.trimmedRevision) return;
    const revision = this.trimRevision;
    const cut = this.prepareTrim();
    if (cut) {
      const anchor = this.captureAnchor();
      // The padding nodes live outside the cut. Keep their applied heights and
      // leave pending composer/header changes to their own scheduled check.
      this.commitEntries({
        entries: cut.entries,
        position: anchor && this.restoreBoundary(anchor.renderId, anchor.top),
      });
      if (cut.bottom) this.noNewer = false;
      this.publishBottom();
      this.recoverOffset();
      this.reportVisibleRead();
    }
    this.trimmedRevision = revision;
  }

  onViewportScroll(arrival?: SpinnerSlot): void {
    if (!this.renderEnabled()) return;
    const viewport = this.viewportRef()?.nativeElement;
    const content = this.contentRef()?.nativeElement;
    if (!viewport || !content) {
      if (!arrival) {
        this.scrolling = true;
        this.atBottom.set(false);
      }
      return;
    }
    // Single layout sample per scroll tick: avoids interleaved style writes and double reflows.
    const metrics = chatGeometry.readViewportMetrics(viewport, content, this.overscroll);
    // A result rechecks its own edge without starting a scroll or admitting ordinary work.
    if (!arrival) {
      this.scrolling = true;
      this.publishBottom(metrics);
    }
    if (metrics.clientHeight <= 0) return;
    if (arrival !== 'bottom-spinner' && metrics.scrollTop <= metrics.clientHeight)
      this.checkChanges('top-spinner');
    if (
      arrival !== 'top-spinner' &&
      metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <=
      metrics.clientHeight
    )
      this.checkChanges('bottom-spinner');
    if (!arrival) this.checkPadding();
  }

  onViewportScrollEnd(): void {
    if (this.player.running) return;
    this.scrolling = false;
    if (this.renderEnabled()) this.player.recover();
    this.scrolling = this.player.running;
    this.retryChecks();
    this.reportVisibleRead();
  }

  private initializeChecks(binding: ChatSurfaceBinding): void {
    this.player.cancel();
    this.highlights.cancel();
    this.initializedWindow = false;
    this.clearJump();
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
    this.atBottom.set(false);
    binding.signal.addEventListener('abort', () => this.follow.cancel(), { once: true });
    this.showSelfAvatar = this.appearance.showSelfAvatar();
    // Seed the layout before the first window, without lifting it as a resize.
    const initialHeight = this.composerBinding() ? EMPTY_COMPOSER_HEIGHT_PX : 0;
    this.padding = new ChatboxPadding(initialHeight);
    this.currentComposerHeight.set(initialHeight);
    this.overscroll = 0;
    if (this.contentRef())
      this.contentRef()!.nativeElement.style.transform = '';
    if (this.topPaddingRef())
      this.topPaddingRef()!.nativeElement.style.height = '0px';
    if (this.bottomPaddingRef())
      this.bottomPaddingRef()!.nativeElement.style.height = `${this.padding.current.bottom}px`;
    this.scrolling = false;
    this.viewportRef()?.nativeElement.style.removeProperty('--chat-date-sticky-top');
    this.trimRevision = this.trimmedRevision = 0;
    this.changeSchedule = new ChatboxCheckSchedule(binding.signal, () =>
      this.checkChanges(),
    );
    this.paddingSchedule = new ChatboxCheckSchedule(binding.signal, () =>
      this.checkPadding(),
    );
    this.readSchedule = new ChatboxCheckSchedule(binding.signal, () => this.measureVisibleRead());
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
  readonly currentComposerHeight = signal(0);
  private readonly underlayRef =
    viewChild<ElementRef<HTMLDivElement>>('underlay');
  private readonly underlayMotion = new UnderlayMotion({
    element: () => this.underlayRef()?.nativeElement,
    applyState: (state) => {
      this.underlayRef()?.nativeElement.classList.toggle(
        'underlay-moving',
        state === 'moving',
      );
    },
  });
  private unregisterPanelBase?: () => void;
  private readonly viewportRef =
    viewChild<ElementRef<HTMLDivElement>>('viewport');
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
  private readonly sendingTasks = inject(SendingTaskPresentation);
  private readonly bindingInjector = inject(Injector);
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
    text: (intent) =>
      this.messageSender.text(intent.text, {
        ...(intent.quoteSeq !== undefined ? { quoteSeq: intent.quoteSeq } : {}),
      }),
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
  private readonly linkGenerations = inject(LinkCardGenerationService);
  private readonly memberProfiles = inject(MemberProfileRepository);
  private readonly profileSession = inject(SessionLifecycleService);
  protected readonly composerSurface = inject(ComposerActivation, {
    optional: true,
  }) ?? {
    isNative: false,
    visible: () => true,
    context: () => null,
    acquireAvoidance: () => () => {},
    apply: () => {},
    disable: () => {},
    hide: () => {},
    append: () => {},
    setQuote: () => {},
    retryLinkCard: () => {},
    recordLinkGeneration: () => {},
    completeLinkSend: () => {},
  };
  readonly composerPlaceholderVisible = computed(
    () => !!this.composerBinding() && !this.composerSurface.visible(),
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

  private readonly shown = signal(false);
  private readonly idling = signal(true);
  readonly show = this.shown.asReadonly();
  readonly idle = this.idling.asReadonly();
  private readonly renderEnabled = computed(() =>
    !this.idle() && this.lifecycle.state().phase === 'bound');

  prepareFrame(signal: AbortSignal, ready: () => void): void {
    const binding = this.lifecycle.binding;
    if (!binding) throw new Error('Cannot prepare an unbound chat');
    this.setPresentation(false, false);
    // Do not commit an empty viewport while the local window is still being read.
    const lifetime = AbortSignal.any([signal, binding.signal]);
    if (lifetime.aborted) return;
    const firstFrame = effect(onCleanup => {
      if (this.initialLoading() && !this.showWindowSkeleton()) return;
      const frame = requestAnimationFrame(() => {
        if (lifetime.aborted || this.lifecycle.binding !== binding) return;
        firstFrame.destroy();
        this.changeDetector.detectChanges();
        ready();
      });
      onCleanup(() => cancelAnimationFrame(frame));
    }, { injector: this.bindingInjector });
    lifetime.addEventListener('abort', () => firstFrame.destroy(), { once: true });
  }

  setPresentation(show: boolean, idle: boolean): void {
    if (this.lifetime.aborted) return;
    const enteringIdle = idle && !this.idle();
    const resumeComposer = show && !idle && (!this.show() || this.idle());
    this.shown.set(show);
    this.idling.set(idle);
    if (resumeComposer && !this.composerSurface.isNative && !this.active()) this.applyComposer();
    if (!show || idle) this.stopFollow();
    if (enteringIdle && this.lifecycle.binding) this.finishAnimation();
    if (!this.renderEnabled()) return;
    this.changeDetector.detectChanges();
    this.publishBottom();
    this.applyLoadedWindow();
    this.retryChecks();
  }

  activate(): void {
    if (!this.lifecycle.binding || this.lifetime.aborted) return;
    this.registration.activate();
    this.setPresentation(true, false);
    this.applyComposer();
  }

  deactivate(): void {
    if (!this.active()) return;
    if (this.composerSurface.isNative) this.composerSurface.disable(this.info);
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
  // Only a committed window with both boundaries known can confirm an empty conversation.
  readonly confirmedEmpty = signal(false);
  private readonly presentation = signal<
    'unbound' | 'loading' | 'history' | 'blocked' | 'error'
  >('unbound');
  readonly interactionActive = computed(() => {
    return this.active() && this.show() && this.renderEnabled();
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
  // The binding supplies the frozen unread boundary to transform.
  // No divider-ready flag or imperative divider application path.
  readonly atBottom = signal(false);
  private readonly foreground = inject(ForegroundPresentation).focused;
  private readonly followEligible = computed(() =>
    this.show() && this.renderEnabled() && this.foreground() && !this.blockedPeer());
  private readonly pinToBottom = computed(() => this.followEligible() && this.atBottom());
  private readonly follow = new ChatboxFollow();
  private following = false;

  private publishBottom(metrics?: { position: number; maximum: number; clientHeight?: number }): void {
    const hasHeight = metrics?.clientHeight !== undefined
      ? metrics.clientHeight > 0
      : !!this.viewportRef()?.nativeElement.clientHeight;
    this.atBottom.set(
      this.noNewer &&
        hasHeight &&
        atAppliedBottom(true, metrics ?? this.motionGeometry()),
    );
  }

  // Both hosts observe the same visible rows. Motion state never gates hit testing.
  private readonly readOwner = computed(() =>
    this.interactionActive() && this.foreground() && this.presentation() === 'history' &&
    !this.blockedPeer() ? this.lifecycle.binding : undefined);

  private reportVisibleRead(): void {
    if (this.readOwner()) this.readSchedule?.request();
  }

  private measureVisibleRead(): void {
    const binding = this.readOwner();
    if (!binding || binding.signal.aborted) return;
    const viewport = this.viewportRef()?.nativeElement;
    const container = this.entriesRef()?.nativeElement;
    if (!viewport || !container || !viewport.clientHeight) return;
    const rect = viewport.getBoundingClientRect();
    const seq = chatGeometry.visibleReadSeq(this.entries(), container,
      rect.left + viewport.clientWidth / 2,
      rect.top + this.padding.current.top,
      rect.top + viewport.clientHeight - this.padding.current.bottom);
    if (seq !== undefined) this.convList.reportVisibleRead(binding.threadId, seq);
  }

  private stopFollow(): void {
    this.follow.cancel();
    if (this.following) this.player.cancel();
  }

  private acceptFollow(growth: number): void {
    if (!this.canRender() || !this.followEligible() || !this.noNewer || this.windowOperation ||
        (this.player.running && !this.following)) return;
    const height = this.viewportRef()!.nativeElement.clientHeight;
    if (!height) return;
    const distance = followDistance(this.motionGeometry(), height, growth);
    if (!distance) return;
    this.scrolling = true;
    this.player.travel(distance, () => { this.following = false; });
    this.following = this.player.running;
    this.scrolling = this.player.running;
  }

  /** Initial window operation state, independent of workspace activation/motion.
   * Chatbox owns loading presentation; the kernel never fetches history. */
  readonly windowJumpState = signal<'idle' | 'loading' | 'missing' | 'failed'>(
    'idle',
  );

  readonly initialLoading = signal(true);
  readonly initialLoadFailed = signal(false);
  protected readonly skeletonDemand = signal<SkeletonDemand | null>(null);
  readonly showWindowSkeleton = computed(() => this.skeletonDemand() !== null);
  readonly windowLoading = computed(() =>
    this.showWindowSkeleton() ||
    this.windowJumpState() === 'loading' ||
    (this.presentation() === 'loading' && this.initialLoading() && !this.initialLoadFailed()),
  );
  readonly windowOverlayOccludesHistory = computed(
    () =>
      this.showWindowSkeleton() ||
      this.windowJumpState() === 'failed' ||
      this.windowJumpState() === 'missing' ||
      this.initialLoadFailed(),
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
  private readonly fullScreenCallActive = computed(
    () =>
      this.callEvents.callState().phase !== 'idle' &&
      !this.callPresentation.minimized(),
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
  readonly emptyHintKey = computed(() => {
    if (this.blockedPeer()) return 'chat.emptyBlockedHint';
    return this.emptyIsGroup() ? 'chat.emptyGroupHint' : 'chat.emptyP2PHint';
  });

  private openedAnnouncementKey: string | null = null;
  private pasteDialog?: DialogRef;
  private composerLinkDialog?: DialogRef;

  private readonly composerSettings = computed(() => ({
    enabled: !!this.composerBinding(),
    retainedHistory: this.friendshipEnded(),
    mentionsEnabled: this.userMsgTrd()?.type === 'GROUP',
  }));

  private applyComposer(): void {
    const binding = this.lifecycle.binding;
    if (!binding) return;
    this.composerSurface.apply(this.info, {
      ...this.composerSettings(),
      binding,
      lifecycle: this.lifecycle,
      dialogs: this.route,
      memberSearch: this.searchMentionMembers,
      onMediaIntent: (intent) => this.onSendIntent(intent),
      onHostEvent: (event) => this.onComposerHostEvent(event),
      report: (heightPx) =>
        this.enqueueChange({ kind: 'composer-height', heightPx }),
    });
  }

  onQuoteMessage(seq: number): void {
    if (!this.composerBinding() || !this.interactionActive()) return;
    this.composerSurface.setQuote(this.info, seq);
  }

  constructor() {
    effect(() => {
      if (!this.followEligible()) untracked(() => this.stopFollow());
    });
    // Avoidance belongs to each visible pane, independent of global focus.
    // panel dialogs, global dialogs, selection mode, and full-screen calls.
    effect((onCleanup) => {
      if (!this.show() || !this.chatboxDialogOpen()) return;
      const release = untracked(() =>
        this.composerSurface.acquireAvoidance({ owner: 'panel-dialogs', host: this }),
      );
      onCleanup(release);
    });
    effect((onCleanup) => {
      if (!this.show() || !this.dialogOpen()) return;
      const release = untracked(() =>
        this.composerSurface.acquireAvoidance({ owner: 'global-dialogs', host: this }),
      );
      onCleanup(release);
    });
    effect((onCleanup) => {
      if (!this.show() || !this.selectionMode()) return;
      const release = untracked(() =>
        this.composerSurface.acquireAvoidance({ owner: 'selection-mode', host: this }),
      );
      onCleanup(release);
    });
    effect((onCleanup) => {
      if (!this.show() || !this.fullScreenCallActive()) return;
      const release = untracked(() =>
        this.composerSurface.acquireAvoidance({ owner: 'fullscreen-call', host: this }),
      );
      onCleanup(release);
    });
    effect(() => {
      const settings = this.composerSettings();
      untracked(() => {
        const current = this.composerSurface.context();
        if (
          (this.active() || (this.show() && !this.composerSurface.isNative)) &&
          current?.binding === this.lifecycle.binding &&
          current &&
          (current.enabled !== settings.enabled ||
            current.retainedHistory !== settings.retainedHistory ||
            current.mentionsEnabled !== settings.mentionsEnabled)
        ) {
          this.applyComposer();
        }
      });
    });
    effect(() => {
      const showSelfAvatar = this.appearance.showSelfAvatar();
      untracked(() =>
        this.enqueueChange({ kind: 'avatar-preference', showSelfAvatar }),
      );
    });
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
      request.nonce;
      if (this.presentation() === 'history' && this.interactionActive())
        this.returnToLatest();
    });
    this.unregisterPanelBase = this.panelDialogs.registerBasePlane({
      rank: 0,
      active: true,
      occludesUnderlay: false,
      setCovered: (covered, animated, durationMs) => {
        const compact = this.layout.mode() === 'compact';
        this.underlayMotion.update(
          compact && covered,
          compact && animated && !prefersReducedMotion(),
          durationMs,
        );
      },
      holdUnderlay: () => this.underlayMotion.interrupt(),
    });
    effect(() => {
      if (this.layout.mode() !== 'compact') {
        this.underlayMotion.update(false, false);
      }
    });
    effect(() => {
      if (this.readOwner()) this.reportVisibleRead();
      else this.readSchedule?.cancel();
    });
  }

  private onComposerHostEvent(event: ActiveComposerHostEvent): void {
    switch (event.kind) {
      case 'interaction':
        if (this.chatboxDialogOpen()) this.panelDialogs.handleBack();
        return;
      case 'admitTextSend': {
        void this.messageSender
          .text(event.canonicalText, {
            ...(event.quoteSeq !== undefined
              ? { quoteSeq: event.quoteSeq }
              : {}),
            clientMessageId: event.clientMessageId,
            threadId: event.threadId,
          })
          .catch(() =>
            this.toast.warn(
              this.transloco.translate('transfer.messageFailed'),
            ),
          );
        return;
      }
      case 'jumpToQuote':
        this.jumpTo({ kind: 'local', seq: event.seq }, 'top');
        return;
      case 'sendRejected':
        if (event.reason === 'quote-missing') {
          this.toast.warn(
            this.transloco.translate('chat.quoteMissingSendBlocked'),
          );
        }
        return;
      case 'openLinkCard':
        this.openComposerLinkDialog(
          event.contextId,
          event.url,
          event.text,
          event.generationId,
        );
        return;
      case 'pickContact': {
        const binding = this.lifecycle.binding;
        if (!binding) return;
        this.route.popupDlg(PopupType.CONTACT_PICKER, undefined, (result) => {
          if (
            result &&
            !binding.signal.aborted &&
            this.lifecycle.binding === binding
          ) {
            this.onSendIntent({ kind: 'contact', ...result });
          }
        });
        return;
      }
      case 'pickAttachment':
        void this.pickNativeComposerAttachment(event.contextId, event.source);
        return;
      case 'confirmPaste':
        this.appendNativePaste(event.files);
        return;
    }
  }

  private openComposerLinkDialog(
    contextId: string,
    url: string,
    text: string,
    existingGenerationId?: string,
  ): void {
    const binding = this.lifecycle.binding;
    if (!binding || !url || this.composerLinkDialog) return;

    const presentDialog = (generationId: string) => {
      if (
        binding.signal.aborted ||
        this.lifecycle.binding !== binding ||
        !this.active() ||
        this.composerSurface.context()?.contextId !== contextId ||
        this.composerLinkDialog
      ) {
        return;
      }
      const close = () => {
        const dialog = this.composerLinkDialog;
        this.composerLinkDialog = undefined;
        dialog?.close();
      };
      binding.signal.addEventListener('abort', close, { once: true });
      this.composerLinkDialog = this.route.popupLocalDlg(
        PopupType.LINK_CARD_GENERATION,
        { generationId, originalText: text, mode: 'composer' },
        (result) => {
          binding.signal.removeEventListener('abort', close);
          this.composerLinkDialog = undefined;
          if (
            binding.signal.aborted ||
            this.lifecycle.binding !== binding ||
            !this.active() ||
            this.composerSurface.context()?.contextId !== contextId
          ) {
            return;
          }
          if (result?.kind === 'retry') {
            this.composerSurface.retryLinkCard(contextId);
          } else if (result?.kind === 'link') {
            this.onSendIntent(result);
            this.composerSurface.completeLinkSend(contextId);
          } else {
            const snap = this.linkGenerations.snapshot(generationId);
            if (snap) {
              this.composerSurface.recordLinkGeneration(
                contextId,
                url,
                snap.generationId,
                snap.expiresAt,
                snap.status,
                snap.favicon ?? snap.content?.favicon,
              );
            }
          }
        },
      );
    };

    if (existingGenerationId) {
      const cached = this.linkGenerations.snapshot(existingGenerationId);
      if (cached) {
        presentDialog(existingGenerationId);
        return;
      }
    }

    this.linkGenerations.begin$(url, text, existingGenerationId).subscribe({
      next: (state) => {
        if (binding.signal.aborted || this.lifecycle.binding !== binding) {
          return;
        }
        this.composerSurface.recordLinkGeneration(
          contextId,
          url,
          state.generationId,
          state.expiresAt,
          state.status,
          state.favicon ?? state.content?.favicon,
        );
        presentDialog(state.generationId);
      },
      error: () => {
        if (!binding.signal.aborted) {
          this.toast.warn(this.transloco.translate('linkCard.generateFailed'));
        }
      },
    });
  }

  private async pickNativeComposerAttachment(
    contextId: string,
    source: 'gallery' | 'file',
  ): Promise<void> {
    const binding = this.lifecycle.binding;
    if (!binding) return;
    try {
      const files = await this.nativeUploads.pick(
        source === 'gallery' ? 'image' : 'file',
      );
      if (
        binding.signal.aborted ||
        this.composerSurface.context()?.contextId !== contextId
      ) {
        return;
      }
      if (files.length) this.onSendIntent({ kind: 'native-files', files });
    } catch {
      if (
        binding.signal.aborted ||
        this.composerSurface.context()?.contextId !== contextId
      ) {
        return;
      }
      this.toast.warn(this.transloco.translate('transfer.pickFailed'));
    }
  }

  /** Binding-scoped deletion notifications for mounted entries. */
  readonly messageTombs = signal<Observable<MessageTombs>>(EMPTY);

  private initializeBinding(): void {
    const binding = this.lifecycle.binding;
    if (!binding || binding.signal.aborted) return;
    this.convList.observeLatest(binding.threadId, binding.signal).subscribe(({ seq, author }) => {
      if (this.lifecycle.binding === binding && !binding.signal.aborted)
        this.enqueueChange({ kind: 'latest-seq', notification: { seq, author } });
    });
    const presentation = computed(() => {
      const { messageCount, uploadCount, failedCount, publishedSeq } = this.sendingTasks.forThread(binding.threadId);
      const running = messageCount + uploadCount > 0;
      const status = failedCount ? running ? 'mixed' : 'failed' : 'normal';
      return { visible: running || failedCount > 0, status, publishedSeq } as const;
    }, { equal: (a, b) => a.visible === b.visible && a.status === b.status && a.publishedSeq === b.publishedSeq });
    let last = untracked(presentation);
    if (last.visible || last.publishedSeq)
      this.enqueueChange({ kind: 'activity', change: { kind: 'self-presentation', presentation: last } });
    const sending = effect(() => {
      const current = presentation();
      if (current === last) return;
      last = current;
      if (this.lifecycle.binding === binding && !binding.signal.aborted)
        untracked(() => this.enqueueChange({ kind: 'activity', change: { kind: 'self-presentation', presentation: current } }));
    }, { injector: this.bindingInjector });
    binding.signal.addEventListener('abort', () => sending.destroy(), { once: true });
    const source = new HttpItemSource(
      binding.threadId, this.messageRepository, binding.signal,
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

  private initialTarget: ChatboxWindowTarget = { kind: 'read', seq: 0 };

  private loadInitialWindow(binding: ChatSurfaceBinding, seq: number): void {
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
    this.stopFollow();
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
    this.clearJump();
    if (target.kind === 'message') this.windowJumpState.set('loading');
    const operation = {
      binding, target,
      complete: ((result) => {
        binding.signal.removeEventListener('abort', abort);
        this.skeletonDemand.set(null);
        if (target.kind === 'message') {
          if (result.status === 'failed') {
            this.failedJump = target;
            this.windowJumpState.set(result.error instanceof MissingJumpTarget ? 'missing' : 'failed');
          } else this.clearJump();
        }
        onComplete(result);
      }) satisfies WindowCompletionCallback,
    };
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
    const source = this.source;
    void source.loadWindow(request, binding.signal)
      .then((result) => {
        if (
          this.windowOperation !== operation ||
          binding.signal.aborted ||
          this.lifecycle.binding !== binding
        )
          return;
        if (needsWindowQuery(target, result)) {
          this.skeletonDemand.set({ source, request, signal: binding.signal });
          return;
        }
        this.windowOperation.result = result;
        this.applyLoadedWindow();
      })
      .catch((error: unknown) => {
        if (this.windowOperation !== operation) return;
        this.windowOperation = undefined;
        operation.complete({ status: 'failed', error });
      });
  }

  protected onSkeletonChange(change: SkeletonChange): void {
    const operation = this.windowOperation;
    if (!operation || change.demand !== this.skeletonDemand() || change.demand.signal.aborted) return;
    if (change.kind === 'failed') {
      this.windowOperation = undefined;
      operation.complete({ status: 'failed', error: change.error });
      return;
    }
    operation.result = change.result;
    this.applyLoadedWindow();
  }

  private applyLoadedWindow(): void {
    const operation = this.windowOperation;
    if (
      !operation?.result ||
      !this.renderEnabled() ||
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
    // Every replacement establishes a new coordinate system. Only navigation
    // within the mounted window has a meaningful scroll distance to animate.
    const batch = this.pending.capture(
      new Set<ChangeCategory>(['ordinary', 'padding', 'highlight']),
    );
    // Initial projection never infers live activity from history gaps. Queued
    // head notifications are consumed by the next incremental transform.
    const transformed = this.transformWindow(result, operation.target, batch);
    const rendered = transformed.entries;
    const intent = operation.target;
    const seq = windowSeq(intent);
    const index = seq !== null && seq > 0 ? rendered.findIndex(entry => entry.kind === 'message'
      ? entry.message.seq === seq
      : entry.kind === 'album' && entry.messages.some(message => message.seq === seq)) : -1;
    if (index < 0 && intent.kind === 'message') {
      this.windowOperation = undefined;
      operation.complete({ status: 'failed', error: new MissingJumpTarget('Requested message is not in the returned window') });
      return;
    }
    const position = () => {
      const { maximum } = this.motionGeometry();
      const target = intent.kind === 'latest' ? maximum :
        this.centeredPosition(rendered, index, intent.kind === 'read' ? 'bottom' : intent.edge, maximum) ?? 0;
      this.positionGeometry(target);
    };
    this.commitBatch(batch, { entries: rendered, position });
    if (this.windowOperation !== operation || operation.binding.signal.aborted) return;
    this.noNewer = transformed.noNewer;
    this.publishBottom();
    this.reportVisibleRead();
    this.completeBatch(batch);
    this.confirmedEmpty.set(transformed.empty);
    this.initializedWindow = true;
    if (this.windowOperation !== operation) return;
    this.windowOperation = undefined;
    operation.complete({ status: 'completed' });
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

  scrollToUnread(): void {
    if (!this.canRender() || this.blockedPeer() || this.unreadSeq === null) return;
    // Reload by read coordinate; the source handles missing or deleted targets.
    this.loadWindow({ kind: 'read', seq: this.unreadSeq }, result => {
      if (result.status === 'failed') this.toast.warn(this.transloco.translate('chat.messageJumpFailed'));
    });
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

  onSendIntent(intent: ChatSendIntent): void {
    if (!this.composerBinding() || !this.interactionActive()) return;
    void this.composer.dispatch(intent).catch(() =>
      this.toast.warn(this.transloco.translate('transfer.messageFailed')),
    );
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
          secondaryKey: 'chat.multiSend.separate',
          danger: false,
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
    this.openPasteDialog();
  }

  private appendNativePaste(files: readonly NativeUploadSelection[]): void {
    this.pasteQueue.appendNative(files);
    this.openPasteDialog();
  }

  private openPasteDialog(): void {
    const binding = this.lifecycle.binding;
    if (!binding || this.pasteQueue.items().length === 0 || this.pasteDialog) {
      return;
    }
    this.pasteDialog = this.route.popupLocalDlg(
      PopupType.PASTE_CONFIRM,
      {
        queue: this.pasteQueue,
        onTextPaste: (text) => this.appendComposerText(text),
      },
      (result) => {
        this.pasteDialog = undefined;
        if (!result || result.kind !== 'send') return;
        if (binding.signal.aborted || this.lifecycle.binding !== binding) {
          for (const item of result.items) this.pasteQueue.release(item);
          return;
        }
        void this.sendSubmittedPasteItems(result.items);
      },
    );
  }

  private async sendSubmittedPasteItems(
    items: readonly ThreadPasteItem[],
  ): Promise<void> {
    if (items.length === 0) return;
    const combined = await this.chooseCombinedSend(items.length);
    if (combined === null) {
      for (const item of items) this.pasteQueue.release(item);
      return;
    }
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
    this.composerSurface.append(this.info, text);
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

  private failedJump?: Extract<ChatboxWindowTarget, { kind: 'message' }>;

  private clearJump(): void {
    this.failedJump = undefined;
    this.windowJumpState.set('idle');
  }

  retryWindowJump(): void {
    const target = this.failedJump;
    if (target) this.jumpTo(target.anchor, target.edge);
  }

  returnToLatest(): void {
    this.clearJump();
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
    this.stopFollow();
    if (this.pending.latest.length || !this.noNewer) {
      this.loadWindow({ kind: 'latest' }, complete);
      return;
    }
    const viewportHeight = this.viewportRef()!.nativeElement.clientHeight;
    const geometry = this.motionGeometry();
    this.travelToTarget(
      geometry.position,
      geometry.maximum,
      viewportHeight,
      complete,
    );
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
    // Explicit bind replaces the session even for a replay of the same thread.
    this.deactivate();
    this.lifecycle.unbind();
    this.entries.set([]);
    this.source = undefined;
    // Rebinding replaces the content owner. Close old windows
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

  reopen(seq: number | null): void {
    const binding = this.lifecycle.binding;
    if (!binding || !this.source || !this.active()) return;
    const readSeq = normalizeReadSeq(seq);
    this.enqueueChange({ kind: 'unread', seq: readSeq });
    if (!this.initializedWindow) this.loadInitialWindow(binding, readSeq);
    else if (this.entries().some(entry => entry.kind === 'message'
      ? entry.message.seq === readSeq
      : entry.kind === 'album' && entry.messages.some(message => message.seq === readSeq))) {
      this.jumpTo({ kind: 'local', seq: readSeq }, 'bottom');
    } else this.loadWindow({ kind: 'read', seq: readSeq }, () => {});
  }

  // ---------- chat header MORE-menu integration ----------

  /** Chatbox navigation owns loading/missing/error presentation. */
  onSearchJump(id: number): void {
    this.jumpTo({ kind: 'local', seq: id }, 'top');
  }

  jumpTo(target: HistoryAnchor, edge: CenterEdge): void {
    this.clearJump();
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
      this.scrollToMessage(target.seq, edge, complete);
    else this.loadWindow({ kind: 'message', anchor: target, edge }, complete);
  }

  private jumpToQuoteAnchor(anchor: HistoryAnchor): void {
    this.jumpTo(anchor, 'top');
  }

  ngOnDestroy(): void {
    try {
      this.destroy();
    } finally {
      this.unregisterPanelBase?.();
      this.underlayMotion.destroy();
      this.panelDialogs.closeAllDialogs();
      // Until the file-paste panel is dialog-owned, release its unsubmitted media.
      this.pasteQueue.cancel();
    }
  }
}

class MissingJumpTarget extends Error {}

function needsWindowQuery(target: ChatboxWindowTarget, result: SourceWindowResult): boolean {
  if (target.kind === 'read') return target.seq > (result.cacheEnd ?? 0);
  if (target.kind === 'latest') {
    const tail = result.older.at(-1);
    return result.hasNew || (!!tail && !('seq' in tail) && tail.kind === 'localGap');
  }
  if (target.anchor.kind !== 'local') return false;
  const seq = target.anchor.seq;
  // The source splits at the first item reaching the target, including a
  // gap spanning the seam. A missing row in covered history is not a miss.
  const item = result.newer[0];
  return !!item && !('seq' in item) && item.kind === 'localGap' && item.left < seq && seq <= item.right;
}

function windowSeq(target: ChatboxWindowTarget): number | null {
  if (target.kind === 'read') return target.seq;
  return target.kind === 'message' && target.anchor.kind === 'local' ? target.anchor.seq : null;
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
