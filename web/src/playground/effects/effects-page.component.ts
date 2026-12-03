import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
} from '@angular/core';
import { TextRowComponent } from '../../app/components/message-cards/text-row/text-row.component';
import { TailActivityRowComponent } from '../../app/components/message-thread/tail-activity-row.component';
import { ThreadListItemComponent } from '../../app/components/thread-list/thread-list-item.component';
import { PageNotFoundComponent } from '../../app/pages/page-not-found/page-not-found.component';
import { ForbiddenPageComponent } from '../../app/pages/forbidden-page/forbidden-page.component';
import { MessageWindowStatusComponent } from '../../app/components/message-thread/message-window-status.component';
import { AvatarComponent } from '../../app/components/user-avatar/avatar.component';
import { UserAvatarType } from '../../app/components/user-avatar/model';
import { SendingTaskIndicatorComponent } from '../../app/components/message-header/sending-task-indicator.component';
import { UserService } from '../../app/services/user.service';
import { pulseVisibleMention } from '../../app/components/message-thread/mention-pulse';
import { MessageSceneComponent } from '../message-scene.component';
import { message, thread } from '../fixtures';
import { EntrySceneComponent } from '../entry-scene.component';
import { EditorSceneComponent } from '../editor-scene.component';
import { MediaSceneComponent } from '../media-scene.component';
import { StickyDateSceneComponent } from '../sticky-date-scene.component';
import { LoginSceneComponent } from '../login-scene.component';
import { LoginGateSceneComponent } from '../login-gate-scene.component';
import { AlbumScrollSceneComponent } from '../album-scroll-scene.component';
import { StickyAvatarSceneComponent } from '../sticky-avatar-scene.component';
import { ThreadOrderSceneComponent } from '../thread-order-scene.component';
import { ThreadWindowSceneComponent } from '../thread-window-scene.component';
import { TransferSceneComponent } from '../transfer-scene.component';

@Component({
  selector: 'app-effects-page',
  imports: [
    EntrySceneComponent,
    EditorSceneComponent,
    MediaSceneComponent,
    StickyDateSceneComponent,
    TextRowComponent,
    TailActivityRowComponent,
    ThreadListItemComponent,
    PageNotFoundComponent,
    ForbiddenPageComponent,
    MessageWindowStatusComponent,
    AvatarComponent,
    SendingTaskIndicatorComponent,
    MessageSceneComponent,
    LoginSceneComponent,
    LoginGateSceneComponent,
    AlbumScrollSceneComponent,
    StickyAvatarSceneComponent,
    ThreadOrderSceneComponent,
    ThreadWindowSceneComponent,
    TransferSceneComponent,
  ],
  providers: [
    { provide: UserService, useValue: { sessionProfile: () => undefined } },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './effects-page.component.scss',
  template: `
    <div class="showcase">
      <div class="toolbar">
        <strong>UI showcase</strong>
        <div class="controls">
          <button type="button" (click)="narrow.set(!narrow())">
            {{ narrow() ? 'Wide preview' : 'Narrow preview' }}
          </button>
        </div>
      </div>
      <nav aria-label="Effect categories">
        <button type="button" (click)="scrollTo('entry')">Chat entry</button>
        <button type="button" (click)="scrollTo('messages')">
          Messages & scrolling
        </button>
        <button type="button" (click)="scrollTo('activity')">
          3-dot activity
        </button>
        <button type="button" (click)="scrollTo('sticky-date')">
          Sticky dates
        </button>
        <button type="button" (click)="scrollTo('sticky-avatar')">
          Sticky avatars
        </button>
        <button type="button" (click)="scrollTo('album-scroll')">
          Album growth
        </button>
        <button type="button" (click)="scrollTo('media')">Media states</button>
        <button type="button" (click)="scrollTo('editor')">
          Editor & suggestions
        </button>
        <button type="button" (click)="scrollTo('mentions')">
          Mentions & quotes
        </button>
        <button type="button" (click)="scrollTo('threads')">
          Thread items
        </button>
        <button type="button" (click)="scrollTo('loading')">Loading</button>
        <button type="button" (click)="scrollTo('login')">Login</button>
        <button type="button" (click)="scrollTo('transfer')">Transfers</button>
        <button type="button" (click)="scrollTo('pages')">Pages</button>
      </nav>
      <main [class.narrow]="narrow()">
        <div class="intro">
          <span class="eyebrow">PRODUCTION COMPONENTS · LOCAL FIXTURES</span>
          <h1>A closer look at every interaction.</h1>
          <p>
            Trigger one effect at a time. No chat account, mock backend, or
            simulated messaging system.
          </p>
        </div>
        <section id="entry">
          <h2>Chat entry & exit</h2>
          <code>CompactOverlayMotion</code><app-entry-scene />
        </section>
        <section id="messages">
          <h2>Messages & scrolling</h2>
          <code>ChatBoxScroller + TextRowComponent</code>
          <app-message-scene />
        </section>
        <section id="sticky-date">
          <h2>Sticky date handoff</h2>
          <code
            >DateRowComponent + StickyDateOverlayComponent + production geometry
            helpers</code
          >
          <app-sticky-date-scene />
        </section>
        <section id="sticky-avatar">
          <h2>Sticky avatar handoff</h2>
          <code>createMsgCbElement + ChatboxStickyOverlaysComponent</code>
          <app-sticky-avatar-scene />
        </section>
        <section id="album-scroll">
          <h2>Album growth and scroll compensation</h2>
          <code>ChatBoxScroller + absorbAlbumTail + MediaRowComponent</code>
          <app-album-scroll-scene />
        </section>
        <section id="media">
          <h2>Media download & thumbnails</h2>
          <code>MediaDownloadOverlayComponent + MediaThumbnailComponent</code>
          <app-media-scene />
        </section>
        <section id="editor">
          <h2>Editor & mention suggestions</h2>
          <code>ChatEditorComponent · production Tiptap editor</code>
          <app-editor-scene />
        </section>
        <section id="activity">
          <h2>Tail activity · 3-dot</h2>
          <code>TailActivityRowComponent</code>
          <div class="controls">
            <button (click)="peer.set(!peer())">Toggle incoming</button
            ><button (click)="self.set(!self())">Toggle sending</button>
            <button (click)="status.set('normal'); self.set(true)">
              Sending
            </button>
            <button (click)="status.set('mixed'); self.set(true)">
              Mixed failures
            </button>
            <button (click)="status.set('failed'); self.set(true)">
              Failed
            </button>
            <button (click)="group.set(!group()); peer.set(true)">
              Direct / group activity
            </button>
            <button
              (click)="
                overlap.set(overlap() ? 0 : 4); group.set(true); peer.set(true)
              "
            >
              Overlapping authors
            </button>
            <button (click)="continuation.set(!continuation())">
              Toggle grouping
            </button>
          </div>
          <div class="preview activity">
            <app-msg-text-row [data]="sample" [isShowHead]="true" />
            <app-tail-activity-row
              [enabled]="true"
              [peerVisible]="peer()"
              [selfVisible]="self()"
              [selfStatus]="status()"
              [groupConversation]="group()"
              [overlapPeers]="visiblePeers()"
              [hasOverflow]="overlap() > 3"
              [peerContinuation]="continuation()"
              [selfContinuation]="continuation()"
              [hasPreviousMessage]="true"
              primaryPeerAccount="alex"
              [primaryPeerNamespaceId]="0"
              (openPanel)="detail.set(!detail())"
            />
          </div>
          <app-sending-task-indicator
            identity="alex"
            bio="A short bio from the real header indicator."
            [composerActive]="composer()"
            [messageCount]="messageTasks()"
            [uploadCount]="uploadTasks()"
            [failedCount]="failedTasks()"
            [publishedSeq]="publishedSeq()"
            [previewSeq]="previewSeq()"
            (openPanel)="detail.set(true)"
          />
          <div class="controls">
            <button (click)="composer.set(!composer())">Composer active</button>
            <button (click)="messageTasks.set(messageTasks() ? 0 : 2)">
              Message tasks
            </button>
            <button (click)="uploadTasks.set(uploadTasks() ? 0 : 1)">
              Upload tasks
            </button>
            <button
              (click)="
                failedTasks.set(failedTasks() ? 0 : 1);
                messageTasks.set(0);
                uploadTasks.set(0)
              "
            >
              Failed tasks only
            </button>
            <button
              (click)="
                publishedSeq.set(publishedSeq() + 1);
                previewSeq.set(publishedSeq())
              "
            >
              Successful exit
            </button>
          </div>
          <p>
            These are presentation states, not a fake send pipeline. The
            indicator and sending dots emit the real detail action. The transfer
            dialog itself is in the Transfers section.
          </p>
          @if (detail()) {
            <output
              >Detail action received. The business transfer panel is not
              mounted here.</output
            >
          }
        </section>
        <section id="mentions">
          <h2>Mentions & quotes</h2>
          <code>TextRowComponent + production visibility cue</code>
          @for (item of mentions; track item.msgId) {
            <div class="controls">
              <button (click)="pulse(item, preview)">
                Replay
                {{
                  item.mentionState === 'none'
                    ? '@other (no pulse)'
                    : '@' + item.mentionState
                }}
              </button>
            </div>
            <div #preview class="preview">
              <app-msg-text-row [data]="item" [isShowHead]="true" />
            </div>
          }
          <div class="preview">
            <app-msg-text-row [data]="quoted" [isShowHead]="true" />
          </div>
        </section>
        <section id="threads">
          <h2>Thread item transitions</h2>
          <code>ThreadListItemComponent · MotionRail · FlipCount</code>
          <div class="controls">
            <button (click)="unread.set(unread() + 1)">New unread</button
            ><button (click)="unread.set(0)">Mark read</button>
            <button (click)="toggle('pinned')">Pin / unpin</button
            ><button (click)="toggle('muted')">Mute / unmute</button>
            <button (click)="mention()">Toggle mention</button
            ><button (click)="draft.set(!draft())">Draft</button>
            <button (click)="requests.set(!requests())">Join requests</button>
            <button (click)="sending.set(sending() ? 0 : 3)">
              Sending count
            </button>
            <button (click)="failed.set(failed() ? 0 : 1)">Failed count</button>
          </div>
          <div class="preview">
            <app-thread-list-item
              [thread]="thread()"
              name="Alex"
              preview="A message preview from the real thread item."
              time="10:24"
              [unreadCount]="unread()"
              [active]="active()"
              [hasDraft]="draft()"
              [joinRequests]="requests()"
              [messageCount]="sending()"
              [failedCount]="failed()"
              [pinExitToken]="pinToken()"
              (select)="active.set(!active())"
            />
          </div>
          <p>
            Click the row to toggle selection. Ordering below uses the
            production merge, not this isolated row.
          </p>
          <h3>Thread order</h3>
          <app-thread-order-scene />
          <h3>Virtual thread window</h3>
          <app-thread-window-scene />
        </section>
        <section id="loading">
          <h2>Window status</h2>
          <code>MessageWindowStatusComponent</code>
          <div class="controls">
            <button (click)="windowStatus.set('skeleton')">Loading</button>
            <button (click)="windowStatus.set('load-failed')">
              History failed
            </button>
            <button (click)="windowStatus.set('jump-failed')">
              Jump failed
            </button>
            <button (click)="windowStatus.set('jump-missing')">
              Message missing
            </button>
            <button (click)="windowStatus.set('empty')">Empty thread</button>
          </div>
          <div class="preview window-status">
            <app-message-window-status
              [status]="windowStatus()"
              emptyTitle="Alex"
              emptySubtitle="No messages yet"
              (retry)="windowAction.set('retry')"
              (returnToLatest)="windowAction.set('latest')"
            >
              <span class="status-avatar"
                ><app-avatar [view]="statusAvatar"
              /></span>
            </app-message-window-status>
          </div>
          <output>Window action: {{ windowAction() }}</output>
        </section>
        <section id="login">
          <h2>Login presentation</h2>
          <code>LoginComponent · fixed public method policy</code>
          <app-login-scene />
          <h3>Config gate</h3>
          <app-login-gate-scene />
        </section>
        <section id="transfer">
          <h2>Transfer details</h2>
          <code>UploadDetailDialogComponent · fixed snapshot</code>
          <app-transfer-scene />
        </section>
        <section id="pages">
          <h2>Page states</h2>
          <code>Production error pages</code>
          <div class="controls">
            <button (click)="forbidden.set(false)">404</button
            ><button (click)="forbidden.set(true)">403</button>
          </div>
          <div class="page-preview" inert>
            @if (forbidden()) {
              <app-forbidden />
            } @else {
              <app-page-not-found />
            }
          </div>
          <p>Navigation is disabled inside page previews.</p>
        </section>
      </main>
    </div>
  `,
})
export class EffectsPageComponent {
  readonly narrow = signal(false);
  readonly group = signal(false);
  readonly overlap = signal(0);
  readonly peers = ['Sam', 'Taylor', 'Robin', 'Jordan'].map((account) => ({
    key: account,
    account,
    namespaceId: 0,
  }));
  readonly visiblePeers = computed(() => this.peers.slice(0, this.overlap()));
  readonly peer = signal(false);
  readonly self = signal(false);
  readonly status = signal<'normal' | 'mixed' | 'failed'>('normal');
  readonly continuation = signal(false);
  readonly detail = signal(false);
  readonly composer = signal(false);
  readonly messageTasks = signal(0);
  readonly uploadTasks = signal(0);
  readonly failedTasks = signal(0);
  readonly publishedSeq = signal(0);
  readonly previewSeq = signal(0);
  readonly thread = signal(thread);
  readonly unread = signal(0);
  readonly active = signal(false);
  readonly draft = signal(false);
  readonly requests = signal(false);
  readonly sending = signal(0);
  readonly failed = signal(0);
  readonly pinToken = signal(0);
  readonly forbidden = signal(false);
  readonly windowStatus = signal<
    'skeleton' | 'load-failed' | 'jump-failed' | 'jump-missing' | 'empty'
  >('skeleton');
  readonly windowAction = signal('none');
  readonly statusAvatar = {
    name: 'Alex',
    imageUrl: null,
    type: UserAvatarType.OTHER,
  };
  readonly sample = message(1);
  readonly mentions = [
    message(2, false, 'me'),
    message(3, false, 'all'),
    message(4, false, 'other'),
  ];
  readonly quoted = {
    ...message(5, true),
    quote: {
      kind: 'snapshot' as const,
      author: 'Alex',
      body: 'A quoted message with its production presentation.',
    },
  };
  toggle(key: 'pinned' | 'muted') {
    this.thread.update((value) => ({ ...value, [key]: !value[key] }));
    if (key === 'pinned') this.pinToken.update((value) => value + 1);
  }
  mention() {
    this.thread.update((value) => ({
      ...value,
      mentionUnread: value.mentionUnread.length ? [] : ['me'],
    }));
    this.unread.set(Math.max(1, this.unread()));
  }
  pulse(item: typeof this.sample, preview: HTMLElement) {
    const host = preview.querySelector('app-msg-text-row');
    if (host instanceof HTMLElement) pulseVisibleMention(item, host);
  }
  scrollTo(sectionId: string) {
    document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth' });
  }
}
