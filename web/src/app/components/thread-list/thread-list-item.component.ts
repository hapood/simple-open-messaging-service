import {
  ChangeDetectionStrategy,
  Component,
  afterRenderEffect,
  ElementRef,
  viewChild,
  input,
  output,
  signal,
  computed,
  OnChanges,
  SimpleChanges,
  DestroyRef,
  inject,
  effect,
  Injector,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ConversationService } from '../../services/conversation.service';
import type { ConversationOperationKey } from '../../services/conversation/operation-state';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { LanguageService } from '../../services/language.service';
import { SessionStateService } from '../../services/session-state.service';
import { ConversationItem } from '../../services/model';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import {
  conversationAvatarType,
  conversationAvatarAccount,
  conversationAvatarNamespaceId,
} from '../user-avatar/conversation-avatar.util';
import {
  conversationAvatarProfile,
  avatarProfileDemand,
} from '../../services/avatar-profile-ref';
import { ProfileRepository } from '../../services/profile-store.service';
import { ProfileNamespaceRepository } from '../../services/profile-namespace-store.service';
import { namespaceDisplayDomain } from '../../services/profile-namespace-domain';
import { IconComponent, AppIconType } from '../icon/icon.component';
import { UserIdentityLabelComponent } from '../user-identity-label/user-identity-label.component';
import { OutboxIndicatorComponent } from '../message-header/outbox-indicator.component';
import { TextFaceComponent } from '../text-face/text-face.component';
import { UnreadCountComponent } from '../unread-count/unread-count.component';
import { MotionRailComponent } from '../motion-rail/motion-rail.component';

/** A keyed, input-only row. Domain state and list ordering belong to its parent. */
@Component({
  selector: 'app-thread-list-item',
  imports: [
    TranslocoPipe,
    DemandAvatarComponent,
    IconComponent,
    UserIdentityLabelComponent,
    OutboxIndicatorComponent,
    TextFaceComponent,
    UnreadCountComponent,
    MotionRailComponent,
  ],
  templateUrl: './thread-list-item.component.html',
  styleUrl: './thread-list-item.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ThreadListItemComponent implements OnChanges {
  readonly thread = input.required<ConversationItem>();
  readonly active = input(false);
  readonly unreadCount = input(0);
  readonly name = input('');
  readonly preview = input('');
  private readonly injector = inject(Injector);
  private readonly senderName = signal('');
  private readonly senderDomain = signal<string | null>(null);
  private readonly session = inject(SessionStateService);
  private readonly language = inject(LanguageService);
  private readonly transloco = inject(TranslocoService);
  private readonly senderKind = computed(() => {
    const t = this.thread();
    if (this.hasDraft()) return 'self';
    if (
      t.unreadCount === -1 ||
      !this.preview() ||
      (!t.lastMessagePreview && t.lastMessageStatus !== 'USER_RETRACTION' &&
        t.lastMessageStatus !== 'MODERATION_REMOVAL') ||
      t.lastMessagePreview?.kind === 'system' ||
      !t.lastMessageSenderAccount ||
      t.lastMessageSenderAccount === '$system' ||
      t.lastMessageSenderNamespaceId == null
    ) return undefined;
    // Profile namespace IDs belong to the publisher's space. Remote groups
    // assign our home server their own ID; zero there is the origin itself.
    const viewer = this.session.account();
    const home = t.type === 'GROUP' && t.publisherNamespaceId !== 0
      ? t.selfMentionNamespaceId
      : viewer?.namespaceId;
    if (viewer?.account === t.lastMessageSenderAccount && home === t.lastMessageSenderNamespaceId)
      return 'self';
    return t.type === 'GROUP' ? 'peer' : undefined;
  });
  readonly senderRef = computed(() => {
    const t = this.thread();
    if (this.senderKind() !== 'peer' || !t.lastMessageSenderAccount ||
        t.lastMessageSenderNamespaceId == null) return undefined;
    return {
      account: t.lastMessageSenderAccount,
      publisherNamespaceId: t.publisherNamespaceId,
      profileNamespaceId: t.lastMessageSenderNamespaceId,
      rev: t.lastMessageSenderProfileRev,
      linked: t.conversationState === 'ACTIVE',
      groupAccount: t.account,
    };
  });
  // Outbox activity owns the alternate face. Its exit reveals the latest
  // saved draft, otherwise the current message, through the same flip owner.
  readonly outboxActive = computed(() =>
    this.messageCount() > 0 || this.uploadCount() > 0 || this.failedCount() > 0,
  );
  readonly draftText = input('');
  readonly hasDraft = computed(() => !!this.draftText());
  readonly previewBody = computed(() => this.draftText() || this.preview());
  readonly draftPrefix = computed(() => {
    this.language.lang();
    return this.hasDraft() ? this.transloco.translate('threadList.draftPrefix') : '';
  });
  readonly senderPrefix = computed(() => {
    this.language.lang();
    if (this.senderKind() === 'self')
      return this.transloco.translate('threadList.selfPrefix');
    const ref = this.senderRef();
    if (!ref) return '';
    const domain = this.senderDomain();
    const name = this.senderName().trim() || `${ref.account}${domain ? '@' + domain : ''}`;
    return name + this.transloco.translate('threadList.senderSeparator');
  });
  readonly senderPreview = computed(() =>
    this.senderPrefix() + this.draftPrefix() + this.previewBody(),
  );
  readonly rowLabel = computed(() => {
    this.language.lang();
    if (this.thread().blocked) return this.label();
    const preview = this.outboxActive()
      ? this.transloco.translate(this.unavailable() || (!this.messageCount() && !this.uploadCount())
          ? 'transfer.statusFailed' : 'transfer.statusSending')
      : this.senderPreview();
    // The metadata label already announces syncing and unread fallbacks.
    if (!this.outboxActive() && !this.hasDraft() &&
        (this.unreadCount() === -1 || (!this.thread().lastMessagePreview && !this.thread().lastMessageStatus)))
      return this.label();
    return [this.label(), preview].filter(Boolean).join(', ');
  });
  readonly time = input('');
  readonly label = input('');
  readonly joinRequests = input(false);
  readonly messageCount = input(0);
  readonly uploadCount = input(0);
  readonly failedCount = input(0);
  readonly unavailable = input(false);
  readonly select = output<void>();
  readonly navigate = output<KeyboardEvent>();
  readonly pinExitToken = input(0);
  readonly pinExited = output<number>();
  private unreadAnimation?: Animation;
  private previousUnread?: { cue: number | undefined; threadId: number };
  private readonly unreadBadge = viewChild.required<
    UnreadCountComponent,
    ElementRef<HTMLElement>
  >('unreadBadge', { read: ElementRef });
  private pinAnimation?: Animation;
  private overlay?: HTMLElement;
  private lastPinned?: boolean;
  readonly pinVisible = signal(false);
  readonly statusIcons = computed(() => [
    ...(this.joinRequests()
      ? [{ key: 'requests', width: 14, data: 'requests' }]
      : []),
    ...(this.hasDraft() ? [{ key: 'draft', width: 14, data: 'draft' }] : []),
  ]);
  readonly muteIcons = computed(() =>
    this.thread().muted ? [{ key: 'mute', width: 14, data: 'mute' }] : [],
  );
  private readonly pin = viewChild.required<ElementRef<HTMLElement>>('pin');
  readonly AppIconType = AppIconType;
  readonly avatarType = conversationAvatarType;
  readonly avatarAccount = conversationAvatarAccount;
  readonly avatarNamespaceId = conversationAvatarNamespaceId;
  readonly avatarProfile = conversationAvatarProfile;

  ngOnChanges(changes: SimpleChanges): void {
    // Seed the first render before styles are resolved. Virtualized remounts show
    // current state directly, rather than replaying an offscreen pin operation.
    if (changes['thread']?.firstChange) {
      this.lastPinned = this.thread().pinned;
      this.pinVisible.set(this.thread().pinned);
    }
  }

  private readonly glowingOperations = signal<ReadonlyMap<symbol, ConversationOperationKey>>(new Map());
  private renderedFeed?: { threadId: number; feedId: number };
  readonly glow = computed(() => new Set(this.glowingOperations().values()));

  constructor() {
    inject(ConversationService).operationEvents$.pipe(takeUntilDestroyed()).subscribe(event => {
      if (event.threadId !== this.thread().threadId) return;
      if (event.phase === 'success') return;
      this.glowingOperations.update(current => {
        const next = new Map(current);
        if (event.phase === 'pending') next.set(event.id, event.key);
        else next.delete(event.id);
        return next;
      });
    });
    afterRenderEffect(() => {
      const item = this.thread();
      const previous = this.renderedFeed;
      if (previous && (previous.threadId !== item.threadId || item.threadFeedId > previous.feedId)) {
        this.glowingOperations.set(new Map());
      }
      this.renderedFeed = { threadId: item.threadId, feedId: item.threadFeedId };
    });
    effect((onCleanup) => {
      const ref = this.senderRef();
      this.senderName.set('');
      this.senderDomain.set(null);
      if (!ref) return;
      const domain = this.injector
        .get(ProfileNamespaceRepository)
        .resolve({
          publisherNamespaceId: ref.publisherNamespaceId,
          profileNamespaceId: ref.profileNamespaceId,
        })
        .subscribe({
          next: (value) => this.senderDomain.set(namespaceDisplayDomain(value)),
          error: () => this.senderDomain.set(null),
        });
      // Without an exact pinned revision, render account/domain only.
      const demand =
        ref.rev != null && Number.isInteger(ref.rev) && ref.rev > 0
          ? avatarProfileDemand({ ...ref, rev: ref.rev })
          : undefined;
      const profile = demand
        ? this.injector
            .get(ProfileRepository)
            .resolve(demand)
            .subscribe({
              next: (value) => this.senderName.set(value?.name ?? ''),
              error: () => this.senderName.set(''),
            })
        : undefined;
      onCleanup(() => {
        domain.unsubscribe();
        profile?.unsubscribe();
      });
    });
    afterRenderEffect(() => {
      const count = this.unreadCount();
      const cue = this.thread().unreadCueFeedId;
      const previous = this.previousUnread;
      const threadId = this.thread().threadId;
      this.previousUnread = { cue, threadId };
      this.unreadAnimation?.cancel();
      this.unreadAnimation = undefined;
      // Only service-admitted live delivery cues animate, after keyed placement.
      // Mounts and recycled identities consume their initial cue without replay.
      if (
        !previous ||
        previous.threadId !== threadId ||
        cue == null ||
        cue === previous.cue ||
        count === 0 ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
      )
        return;
      this.unreadAnimation = this.unreadBadge().nativeElement.animate(
        [
          { transform: 'scale(1)' },
          { transform: 'scale(1.12)' },
          { transform: 'scale(1)' },
        ],
        { duration: 180, easing: 'ease-out' },
      );
    });
    afterRenderEffect(() => {
      const pinned = this.thread().pinned;
      const token = this.pinExitToken();
      untracked(() => {
        if (pinned === this.lastPinned) {
          if (!pinned && !token) this.clearPinAnimation();
          return;
        }
        this.lastPinned = pinned;
        this.clearPinAnimation();
        const pin = this.pin().nativeElement;
        this.pinVisible.set(pinned);
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
          if (!pinned) this.pinExited.emit(token);
          return;
        }
        if (pinned) {
          // Only the badge animates, after the keyed row reaches its new slot.
          this.pinAnimation = pin.animate(
            [
              { opacity: 0, transform: 'scale(2)' },
              { opacity: 1, transform: 'scale(1)' },
            ],
            { duration: 220, easing: 'ease-out' },
          );
        } else {
          if (!token) return;
          const rect = pin.getBoundingClientRect();
          const overlay = pin.cloneNode(true);
          if (!(overlay instanceof HTMLElement)) return;
          overlay.classList.add('visible');
          overlay.setAttribute('data-pin-exit', String(this.thread().threadId));
          // A body-owned fixed layer is independent of both row and CDK transforms
          // and survives scrolling without being carried or clipped by either.
          overlay.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;right:auto;width:16px;height:16px;opacity:1;z-index:1000;pointer-events:none;color:${getComputedStyle(pin).color}`;
          document.body.append(overlay);
          this.overlay = overlay;
          const animation = overlay.animate(
            [
              { opacity: 1, transform: 'translateY(0) rotate(0)' },
              {
                opacity: 0.9,
                transform: 'translateY(10px) rotate(35deg)',
                offset: 0.35,
              },
              { opacity: 0, transform: 'translateY(64px) rotate(80deg)' },
            ],
            { duration: 300, easing: 'ease-in' },
          );
          this.pinAnimation = animation;
          animation.onfinish = () => {
            if (this.pinAnimation !== animation) return;
            this.clearPinAnimation();
            this.pinExited.emit(token);
          };
        }
      });
    });
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const changed = () => {
      if (!preference.matches) return;
      this.clearPinAnimation();
      this.unreadAnimation?.cancel();
      if (!this.thread().pinned) this.pinExited.emit(this.pinExitToken());
    };
    preference.addEventListener('change', changed);
    inject(DestroyRef).onDestroy(() => {
      preference.removeEventListener('change', changed);
      this.unreadAnimation?.cancel();
      this.clearPinAnimation();
    });
  }

  private clearPinAnimation(): void {
    if (this.pinAnimation) {
      this.pinAnimation.onfinish = null;
      this.pinAnimation.cancel();
      this.pinAnimation = undefined;
    }
    this.overlay?.remove();
    this.overlay = undefined;
  }
}
