import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { UserAvatarType, type AvatarDomainSource } from '../user-avatar/model';
import type { AvatarProfileRef } from '../../services/avatar-profile-ref';
import { MotionRailComponent } from '../motion-rail/motion-rail.component';
import { TAIL_OVERLAP_AVATAR_LIMIT } from './tail-author-cache';

export interface TailOverlapPeerAvatar {
  readonly key: string;
  readonly account: string;
  readonly namespaceId: number;
  readonly domainSource?: AvatarDomainSource;
  readonly profile?: AvatarProfileRef;
}

/**
 * Shared live-tail activity row hosting peer-side incoming 3dots and self-side
 * sending/incoming 3dots on one horizontal line. Each side owns its grouping
 * gap; the measured row height is the larger of the two independent sides.
 */
@Component({
  selector: 'app-tail-activity-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DemandAvatarComponent, TranslocoPipe, MotionRailComponent],
  template: `
    <div class="tail-activity-row" [style.display]="visible() ? null : 'none'">
      <div
        class="tail-peer"
        [class.tail-group-start]="hasPreviousMessage()"
        [class.tail-continuation]="peerContinuation()"
        [style.display]="
          peerVisible() || overlapOccupied() ? null : 'none'
        "
      >
        @if (enabled() && peerVisible()) {
          <div class="tail-side">
            <div class="msg-avatar tail-avatar-slot">
              @if (!groupConversation() && !peerContinuation()) {
                <app-demand-avatar
                  [profile]="primaryPeerProfile()"
                  [account]="primaryPeerAccount() ?? undefined"
                  [domainSource]="effectivePrimaryPeerDomainSource()"
                  [type]="otherType"
                />
              }
            </div>
            <div
              class="msg-bubble msg-other tail-bubble"
              [class.msg-tail]="peerContinuation()"
              [class.msg-single]="!peerContinuation()"
            >
              <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
            </div>
          </div>
        }
        <ng-template #overlapContent let-peer>
          @if (peer) {
            <span class="overlap-avatar">
              <app-demand-avatar
                [profile]="peer.profile"
                [account]="peer.account"
                [domainSource]="overlapPeerDomainSource(peer)"
                [type]="otherType"
              />
            </span>
          } @else {
            <span class="overlap-more">⋯</span>
          }
        </ng-template>
        <app-motion-rail
          class="overlap-avatars"
          aria-hidden="true"
          [items]="overlapItems()"
          [template]="overlapContent"
          [gap]="-8"
          [leading]="8"
          [height]="24"
          (occupied)="overlapOccupied.set($event)"
        />
      </div>

      <div
        class="tail-side tail-self"
        [class.tail-group-start]="hasPreviousMessage()"
        [class.tail-continuation]="selfContinuation()"
        [style.display]="enabled() && selfVisible() ? null : 'none'"
      >
        @if (enabled() && selfVisible()) {
          <div
            class="msg-bubble msg-self tail-bubble"
            [class.msg-tail]="selfContinuation()"
            [class.msg-single]="!selfContinuation()"
          >
            <button
              type="button"
              class="dots"
              [class.mixed]="selfStatus() === 'mixed'"
              [class.failed]="selfStatus() === 'failed'"
              [attr.aria-label]="'transfer.openDetails' | transloco"
              (click)="openPanel.emit()"
            >
              <i></i><i></i><i></i>
            </button>
          </div>
          <div class="msg-avatar tail-avatar-slot">
            @if (!selfContinuation()) {
              <app-demand-avatar [type]="selfType" />
            }
          </div>
        }
      </div>
    </div>
  `,
  styles: `
    @use '../message-cards/row-base';
    :host {
      display: block;
    }
    .tail-activity-row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      line-height: 20px;
      padding: 0 var(--chat-timeline-inset-inline);
      box-sizing: border-box;
    }
    .tail-side {
      display: flex;
      align-items: center;
      gap: 8px;
      height: 40px;
      min-width: 0;
    }
    .tail-peer {
      display: flex;
      align-items: center;
      min-width: 0;
    }
    .tail-peer,
    .tail-self {
      padding-top: var(--chat-timeline-gap-item);
      box-sizing: content-box;
      &.tail-group-start {
        padding-top: var(--chat-timeline-gap-group);
      }
      &.tail-continuation {
        padding-top: var(--chat-timeline-gap-compact);
      }
    }
    .dots.mixed {
      color: var(--app-warning);
    }
    .dots.failed {
      color: var(--app-danger);
    }
    .tail-self {
      margin-left: auto;
      justify-content: flex-end;
    }
    // Primary avatars inherit the normal message row's 40px, top-aligned slot.
    .tail-self .tail-avatar-slot {
      display: none;
    }
    :host-context([data-show-self-avatar='true']) .tail-self .tail-avatar-slot {
      display: block;
    }
    .tail-bubble {
      width: max-content;
      overflow: hidden;
      box-sizing: border-box;
      height: 40px;
      padding: 10px 12px;
      line-height: 20px;
    }
    .dots {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 20px;
      border: 0;
      padding: 0;
      background: transparent;
      color: inherit;
    }
    button.dots {
      cursor: pointer;
    }
    .dots i {
      display: block;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
      animation: tail-dot-pulse 1100ms ease-in-out infinite;
    }
    .dots i:nth-child(2) {
      animation-delay: 140ms;
    }
    .dots i:nth-child(3) {
      animation-delay: 280ms;
    }
    .overlap-avatars {
      display: inline-flex;
      align-items: center;
      height: 24px;
      line-height: 24px;
    }
    .overlap-avatar {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      flex: 0 0 24px;

      app-demand-avatar {
        display: block;
        width: 24px;
        height: 24px;
        --avatar-size: 24px;
        font-size: 11px;
      }
    }
    .overlap-more {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      border-radius: 20%;
      box-sizing: border-box;
      border: 1px solid var(--app-border-strong);
      background: var(--app-bg-muted);
      color: var(--app-text-muted);
      box-shadow: 0 0 0 2px var(--app-bg);
      font-size: 12px;
      font-weight: 600;
      line-height: 22px;
    }
    @keyframes tail-dot-pulse {
      0%,
      100% {
        transform: scale(0.65);
        opacity: 0.45;
      }
      50% {
        transform: scale(1);
        opacity: 1;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .dots i {
        animation: none;
      }
    }
  `,
})
export class TailActivityRowComponent {
  readonly enabled = input(false);
  readonly selfVisible = input(false);
  readonly selfStatus = input<'normal' | 'mixed' | 'failed'>('normal');
  readonly peerOccupied = signal(false);
  readonly overlapOccupied = signal(false);
  readonly hasPreviousMessage = input(false);
  readonly groupConversation = input(false);
  readonly selfContinuation = input(false);
  readonly peerVisible = input(false);
  readonly peerContinuation = input(false);
  readonly primaryPeerProfile = input<AvatarProfileRef | undefined>(undefined);
  readonly primaryPeerAccount = input<string | null>(null);
  readonly primaryPeerNamespaceId = input<number | null>(null);
  readonly primaryPeerDomainSource = input<AvatarDomainSource | undefined>(
    undefined,
  );
  readonly overlapPeers = input<readonly TailOverlapPeerAvatar[]>([]);
  readonly hasOverflow = input(false);
  readonly openPanel = output<void>();

  protected readonly selfType = UserAvatarType.SELF;
  protected readonly otherType = UserAvatarType.OTHER;

  protected readonly effectivePrimaryPeerDomainSource = computed<
    AvatarDomainSource | undefined
  >(() => {
    const explicit = this.primaryPeerDomainSource();
    if (explicit) return explicit;
    const namespaceId = this.primaryPeerNamespaceId();
    return namespaceId === null
      ? undefined
      : { type: 'namespace', namespaceId };
  });

  protected overlapPeerDomainSource(
    peer: TailOverlapPeerAvatar,
  ): AvatarDomainSource {
    return (
      peer.domainSource ?? {
        type: 'namespace',
        namespaceId: peer.namespaceId,
      }
    );
  }

  readonly primaryItems = computed(() =>
    this.enabled() && this.peerVisible()
      ? [
          {
            // Group author changes animate only the trailing avatars, not the dots.
            key: this.groupConversation()
              ? 'group-dots'
              : `${this.primaryPeerNamespaceId()}\0${this.primaryPeerAccount()}`,
            width: 98,
            data: {
              profile: this.primaryPeerProfile(),
              account: this.primaryPeerAccount(),
              domainSource: this.effectivePrimaryPeerDomainSource(),
            },
          },
        ]
      : [],
  );
  readonly overlapItems = computed(() => {
    if (!this.enabled() || !this.peerVisible()) return [];
    const account = this.primaryPeerAccount();
    const namespaceId = this.primaryPeerNamespaceId();
    const primary: TailOverlapPeerAvatar[] =
      this.groupConversation() && account !== null && namespaceId !== null
        ? [
            {
              key: `${namespaceId}\0${account}`,
              account,
              namespaceId,
              profile: this.primaryPeerProfile(),
              domainSource: this.effectivePrimaryPeerDomainSource(),
            },
          ]
        : [];
    // Include the primary group author in the same keyed rail so promotion from
    // an overlapping author retains its avatar instance and animates its position.
    const peers = [...primary, ...this.overlapPeers()];
    return [
      ...peers.slice(0, TAIL_OVERLAP_AVATAR_LIMIT).map((peer) => ({
        key: peer.key,
        width: 24,
        data: peer as TailOverlapPeerAvatar | null,
      })),
      ...(this.hasOverflow() || peers.length > TAIL_OVERLAP_AVATAR_LIMIT
        ? [{ key: 'overflow', width: 24, data: null }]
        : []),
    ];
  });
  protected readonly visible = computed(
    () =>
      this.enabled() &&
      (this.selfVisible() ||
        this.peerVisible() ||
        this.peerOccupied() ||
        this.overlapOccupied()),
  );
}
