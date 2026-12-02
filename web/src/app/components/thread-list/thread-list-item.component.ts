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
  untracked,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { ConversationItem } from '../../services/model';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import {
  conversationAvatarType,
  conversationAvatarAccount,
  conversationAvatarNamespaceId,
} from '../user-avatar/conversation-avatar.util';
import { conversationAvatarProfile } from '../../services/avatar-profile-ref';
import { IconComponent, AppIconType } from '../icon/icon.component';
import { UserIdentityLabelComponent } from '../user-identity-label/user-identity-label.component';
import { SendingTaskIndicatorComponent } from '../message-header/sending-task-indicator.component';
import { FlipCountComponent } from '../message-header/flip-count.component';
import { MotionRailComponent } from '../motion-rail/motion-rail.component';

/** A keyed, input-only row. Domain state and list ordering belong to its parent. */
@Component({
  selector: 'app-thread-list-item',
  imports: [
    TranslocoPipe,
    DemandAvatarComponent,
    IconComponent,
    UserIdentityLabelComponent,
    SendingTaskIndicatorComponent,
    FlipCountComponent,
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
  readonly time = input('');
  readonly label = input('');
  readonly joinRequests = input(false);
  readonly hasDraft = input(false);
  readonly messageCount = input(0);
  readonly uploadCount = input(0);
  readonly failedCount = input(0);
  readonly publishedSeq = input(0);
  readonly unavailable = input(false);
  readonly select = output<void>();
  readonly navigate = output<KeyboardEvent>();
  readonly pinExitToken = input(0);
  readonly pinExited = output<number>();
  private pinAnimation?: Animation;
  private overlay?: HTMLElement;
  private lastPinned?: boolean;
  readonly pinVisible = signal(false);
  readonly statusIcons = computed(() => [
    ...(this.joinRequests()
      ? [{ key: 'requests', width: 14, data: 'requests' }]
      : []),
    ...(this.unreadCount() > 0 && this.thread().mentionUnread.length
      ? [{ key: 'mention', width: 14, data: 'mention' }]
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

  constructor() {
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
      if (!this.thread().pinned) this.pinExited.emit(this.pinExitToken());
    };
    preference.addEventListener('change', changed);
    inject(DestroyRef).onDestroy(() => {
      preference.removeEventListener('change', changed);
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
