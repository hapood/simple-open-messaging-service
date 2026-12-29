import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  afterRenderEffect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ChatboxComponent } from '../../app/components/message-thread/chatbox.component';
import { ThreadListItemComponent } from '../../app/components/thread-list/thread-list-item.component';
import { HomeHeaderComponent } from '../../app/components/home-header/home-header.component';
import {
  createGroupConversation,
  createP2PConversation,
} from '../../app/services/model';
import {
  directShowcaseMessages,
  groupShowcaseMessages,
  groupShowcaseReplies,
} from '../showcase-fixtures';
import { ShowcaseRuntime } from '../showcase-runtime';
import { showcaseProviders } from '../showcase-providers';

export type ShowcaseScene = 'direct' | 'group';

@Component({
  selector: 'app-showcase',
  imports: [ChatboxComponent, ThreadListItemComponent, HomeHeaderComponent],
  providers: showcaseProviders,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './app-showcase.component.scss',
  template: `
    <div class="phone-frame" aria-label="SOMS production chat preview">
      <div class="status-bar" aria-hidden="true">
        <span>10:24</span><span>5G · 100%</span>
      </div>
      <div class="screen">
        <div
          class="view view--list"
          [class.view--hidden]="view() === 'chat'"
          [attr.inert]="view() === 'chat' ? '' : null"
        >
          <app-home-header />
          @if (runtime.conversation(); as thread) {
            <app-thread-list-item
              [thread]="thread"
              [name]="activeScene() === 'group' ? 'Design & Core' : 'Maya'"
              preview="Open conversation"
              time="10:24"
              (click)="view.set('chat')"
            />
          }
        </div>
        <div
          class="view view--chat"
          [class.view--active]="view() === 'chat'"
          [attr.inert]="view() !== 'chat' ? '' : null"
        >
          <app-chatbox />
        </div>
      </div>
      <div class="home-indicator" aria-hidden="true"><span></span></div>
    </div>
  `,
})
export class AppShowcaseComponent implements AfterViewInit, OnDestroy {
  readonly scene = input<ShowcaseScene>('direct');
  readonly chain = input(true);
  readonly sceneChange = output<ShowcaseScene>();
  readonly finished = output<void>();
  readonly stageChange = output<string>();
  readonly runtime = inject(ShowcaseRuntime);
  readonly view = signal<'list' | 'chat'>('list');
  readonly activeScene = signal<ShowcaseScene>('direct');
  private readonly thread = viewChild(ChatboxComponent);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private generation = 0;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private boundConversation?: object;

  constructor() {
    this.runtime.appended
      .pipe(takeUntilDestroyed())
      .subscribe((seq) => this.thread()?.jumpTo({ kind: 'local', seq }, 'top'));
    afterRenderEffect(() => {
      const conversation = this.runtime.conversation();
      const thread = this.thread();
      if (!thread || !conversation || conversation === this.boundConversation)
        return;
      const replay = this.boundConversation !== undefined;
      this.boundConversation = conversation;
      if (replay) thread.unbind();
      thread.bind({
        kind: 'chat',
        threadId: conversation.threadId,
        readSeq: null,
      });
      thread.activate();
    });
  }

  ngAfterViewInit(): void {
    this.play(this.scene());
  }

  play(scene: ShowcaseScene): void {
    this.cancel();
    const generation = this.generation;
    this.activeScene.set(scene);
    this.sceneChange.emit(scene);
    this.view.set('list');
    const conversation =
      scene === 'group'
        ? createGroupConversation({
            threadId: 2,
            account: '!playground',
            publisherNamespaceId: 0,
            profileRev: 1,
            profile: { name: 'Design & Core', bio: '', avatarDigest: null },
          })
        : createP2PConversation({
            threadId: 1,
            account: 'Maya',
            publisherNamespaceId: 0,
            profileRev: 1,
            profile: {
              name: 'Maya',
              bio: 'Product & scroll kernel',
              avatarDigest: 'playground:maya',
            },
          });
    const rows = (
      scene === 'direct' ? directShowcaseMessages : groupShowcaseMessages
    ).map((row) => ({ ...row, threadId: conversation.threadId }));
    this.runtime.reset(conversation, rows);
    this.stageChange.emit('Opening the production conversation');
    this.later(1400, generation, () => this.view.set('chat'));
    if (scene === 'direct') {
      const text = 'All checks passed.\nDeploying now ';
      Array.from(text).forEach((_, index) => {
        this.later(2200 + index * 52, generation, () => {
          this.stageChange.emit('Typing in composer');
          const editor = this.host.nativeElement.querySelector<HTMLElement>(
            '[contenteditable="true"]',
          );
          // ProseMirror observes the same editable DOM mutations made by browser input.
          // Never write the component's draft signal or bypass its send admission.
          if (editor) {
            editor.textContent = text.slice(0, index + 1);
            editor.dispatchEvent(
              new InputEvent('input', {
                bubbles: true,
                inputType: 'insertText',
              }),
            );
          }
        });
      });
      this.later(4500, generation, () => {
        this.stageChange.emit('Picking emoji');
        this.click('.ci-input-ico[aria-expanded]');
      });
      this.later(5400, generation, () =>
        this.click('.ci-emoji-grid--active [data-emoji="😄"]'),
      );
      this.later(5900, generation, () =>
        this.click('.ci-input-ico[aria-expanded="true"]'),
      );
      this.later(6500, generation, () => {
        this.stageChange.emit('Sending message');
        this.click('.ci-send');
      });
    } else {
      ['Noah', 'Liam', 'Ivy', 'Jordan'].forEach((account, index) => {
        this.later(2300 + index * 650, generation, () => {
          this.stageChange.emit('Receiving group activity');
          this.runtime.announce(11 + index, account);
        });
      });
      this.later(6500, generation, () => {
        this.stageChange.emit('Receiving the group message batch');
        this.runtime.append(
          groupShowcaseReplies.map((row) => ({
            ...row,
            threadId: conversation.threadId,
          })),
        );
      });
    }
    this.later(9500, generation, () => {
      if (this.chain()) this.play(scene === 'direct' ? 'group' : 'direct');
      else this.finished.emit();
    });
  }

  private click(selector: string): void {
    this.host.nativeElement.querySelector<HTMLElement>(selector)?.click();
  }

  private later(ms: number, generation: number, action: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (generation === this.generation) action();
    }, ms);
    this.timers.add(timer);
  }

  private cancel(): void {
    this.generation++;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  ngOnDestroy(): void {
    this.cancel();
  }
}
