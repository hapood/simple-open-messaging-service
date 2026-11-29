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

export interface TailOverlapPeerAvatar {
  readonly key: string;
  readonly account: string;
  readonly namespaceId: number;
  readonly domainSource?: AvatarDomainSource;
  readonly profile?: AvatarProfileRef;
}

/**
 * Shared live-tail activity row hosting peer-side incoming 3dots and self-side
 * sending/incoming 3dots on one horizontal line. Adding a second side never
 * adds a second row height.
 */
@Component({
  selector: 'app-tail-activity-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DemandAvatarComponent, TranslocoPipe, MotionRailComponent],
  template: `
    <div class="tail-activity-row" [style.display]="visible() ? null : 'none'">
      <div class="tail-peer">
        <ng-template #peerContent let-peer>
          <div class="tail-side">
            <div class="msg-avatar tail-avatar-slot">
              @if (!peerContinuation()) {
                <app-demand-avatar
                  [profile]="peer.profile"
                  [account]="peer.account"
                  [domainSource]="peer.domainSource"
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
        </ng-template>
        <app-motion-rail
          [items]="primaryItems()"
          [template]="peerContent"
          [height]="40"
          (occupied)="peerOccupied.set($event)"
        />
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
            <span class="overlap-more">…</span>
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

      <div class="tail-side tail-self">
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
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      line-height: 20px;
      padding: var(--chat-timeline-gap-compact)
        var(--chat-timeline-inset-inline) 0;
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
      width: 24px;
      height: 24px;
      border-radius: 50%;
      overflow: hidden;
      flex: 0 0 24px;
    }
    .overlap-more {
      margin-left: 4px;
      height: 24px;
      line-height: 24px;
      font-size: 14px;
      opacity: 0.72;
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
            key: `${this.primaryPeerNamespaceId()}\0${this.primaryPeerAccount()}`,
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
  readonly overlapItems = computed(() =>
    this.enabled() && this.peerVisible()
      ? [
          ...this.overlapPeers().map((peer) => ({
            key: peer.key,
            width: 24,
            data: peer as TailOverlapPeerAvatar | null,
          })),
          ...(this.hasOverflow()
            ? [{ key: 'overflow', width: 24, data: null }]
            : []),
        ]
      : [],
  );
  protected readonly visible = computed(
    () =>
      this.enabled() &&
      (this.selfVisible() ||
        this.peerVisible() ||
        this.peerOccupied() ||
        this.overlapOccupied()),
  );
}
