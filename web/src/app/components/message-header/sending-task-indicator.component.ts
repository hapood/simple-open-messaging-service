import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  signal,
  untracked,
  output,
} from '@angular/core';
import { OutboxIndicatorComponent } from './outbox-indicator.component';
import { TextFaceComponent } from '../text-face/text-face.component';

/** Shared input-driven bio/preview and outbox presentation. */
@Component({
  selector: 'app-sending-task-indicator',
  standalone: true,
  imports: [OutboxIndicatorComponent, TextFaceComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.empty]': 'empty()',
  },
  template: `
    <app-text-face
      class="faces"
      [text]="bio()"
      [alternateActive]="visible()"
      [identity]="identity()"
      [reverseOnChange]="successfulExit()"
    >
      <app-outbox-indicator
        class="tasks"
        [interactive]="interactive()"
        [active]="visible()"
        [unavailable]="unavailable()"
        [messageCount]="messageCount()"
        [uploadCount]="uploadCount()"
        [failedCount]="failedCount()"
        (openPanel)="openPanel.emit()"
      />
    </app-text-face>
  `,
  styleUrl: './sending-task-indicator.component.scss',
})
export class SendingTaskIndicatorComponent {
  readonly identity = input<string | number>('');
  readonly unavailable = input(false);
  readonly interactive = input(true);
  readonly suppressed = input(false);
  readonly bio = input('');
  readonly composerActive = input(false);
  readonly publishedSeq = input(0);
  readonly previewSeq = input(0);
  private readonly entryPublicationSeq = signal(0);
  private presentationIdentity: string | number | undefined;
  private wasVisible = false;
  readonly successfulExit = computed(
    () =>
      !this.suppressed() &&
      this.publishedSeq() > this.entryPublicationSeq() &&
      this.previewSeq() >= this.publishedSeq(),
  );

  constructor() {
    effect(() => {
      const identity = this.identity();
      const visible = this.visible();
      untracked(() => {
        if (
          identity !== this.presentationIdentity ||
          (visible && !this.wasVisible)
        ) {
          this.entryPublicationSeq.set(this.publishedSeq());
        }
        this.presentationIdentity = identity;
        this.wasVisible = visible;
      });
    });
  }
  readonly messageCount = input(0);
  readonly uploadCount = input(0);
  readonly failedCount = input(0);
  readonly openPanel = output<void>();
  readonly hasBio = computed(() => this.bio().trim().length > 0);
  readonly visible = computed(
    () =>
      !this.suppressed() &&
      (this.composerActive() ||
        this.messageCount() > 0 ||
        this.uploadCount() > 0 ||
        this.failedCount() > 0),
  );
  readonly empty = computed(() => !this.hasBio() && !this.visible());
}
