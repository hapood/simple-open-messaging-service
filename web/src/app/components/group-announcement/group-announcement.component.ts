import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  OnDestroy,
  signal,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import dayjs from 'dayjs';
import { firstValueFrom } from 'rxjs';
import { DialogRef, DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { GroupService } from '../../services/group.service';
import { DialogActionFooterComponent } from '../dialog-action-footer/dialog-action-footer.component';
import { ModalHeaderComponent } from '../modal-header/modal-header.component';

/** Conversation-scoped, plain-text announcement. Acknowledgement is tied to
 * the coordinate captured when this particular dialog opened. */
@Component({
  selector: 'app-group-announcement',
  imports: [ModalHeaderComponent, DialogActionFooterComponent, TranslocoPipe],
  template: `
    <section class="announcement">
      <app-modal-header
        [title]="'group.announcement' | transloco"
        (closed)="close()"
      />
      <div class="announcement-text">{{ text() }}</div>
      <app-dialog-action-footer
        [secondaryLabel]="
          failed() ? ('group.announcementRetry' | transloco) : undefined
        "
        [secondaryColor]="failed() ? 'warn' : undefined"
        [primaryLabel]="'common.confirm' | transloco"
        (secondaryTriggered)="acknowledge()"
        (confirmed)="confirm()"
      >
        <div dialogFooterLeading class="announcement-times">
          <span class="announcement-time">{{
            'group.announcementReceivedAt'
              | transloco: { time: receivedAtLabel() }
          }}</span>
        </div>
      </app-dialog-action-footer>
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        box-sizing: border-box;
      }
      .announcement {
        display: flex;
        flex-direction: column;
        max-height: 100%;
        box-sizing: border-box;
        background: var(--app-surface);
        color: var(--app-text);
      }
      .announcement-text {
        min-height: 0;
        flex: 1 1 auto;
        white-space: pre-wrap;
        overflow-y: auto;
        overflow-wrap: anywhere;
        font-size: 15px;
        line-height: 24px;
        padding: 16px 20px;
        color: var(--app-text);
      }
      .announcement-times {
        min-width: 0;
        display: flex;
        align-items: center;
      }
      .announcement-time {
        display: inline-block;
        font-size: 12px;
        line-height: 16px;
        color: var(--app-text-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GroupAnnouncementComponent implements OnDestroy, DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 480,
    backdropDismiss: false,
  };

  private readonly dialogRef = inject(DialogRef);

  requestBack(): void {
    /* This notice requires explicit acknowledgement. */
  }

  readonly threadId = input.required<number>();
  readonly feedId = input.required<string>();
  readonly text = input.required<string>();
  readonly createdAt = input.required<number>();
  readonly originCreatedAt = input.required<number | null>();
  /** Origin publication time; the serving origin carries it in createdAt. */
  readonly publishedAtLabel = computed(() =>
    dayjs(this.originCreatedAt() ?? this.createdAt()).format(
      'YYYY-MM-DD HH:mm',
    ),
  );
  readonly receivedAtLabel = computed(() =>
    dayjs(this.createdAt()).format('YYYY-MM-DD HH:mm'),
  );
  readonly failed = signal(false);
  private readonly group = inject(GroupService);
  private pending = false;
  private destroyed = false;
  private frame: number | null = null;

  constructor() {
    afterNextRender(() => {
      if (this.destroyed) return;
      // A read belongs to a popup that actually reached the chatbox surface.
      // The second frame excludes a dialog opened and removed before first paint.
      this.frame = requestAnimationFrame(() => {
        this.frame = requestAnimationFrame(() => {
          this.frame = null;
          if (!this.destroyed) void this.acknowledge();
        });
      });
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
  }

  async acknowledge(): Promise<void> {
    if (this.pending || this.destroyed || this.dialogRef.signal.aborted) return;
    this.pending = true;
    this.failed.set(false);
    try {
      const result = await firstValueFrom(
        this.group.markAnnouncementRead(this.threadId(), Number(this.feedId())),
      );
      if (result.code !== 0) throw new Error('announcement read rejected');
      // The acknowledgement is not a local projection commit. The shared
      // conversation feed owns the read marker, including other open surfaces.
    } catch {
      if (!this.destroyed && !this.dialogRef.signal.aborted)
        this.failed.set(true);
    } finally {
      this.pending = false;
    }
  }

  async confirm(): Promise<void> {
    if (this.failed()) {
      await this.acknowledge();
      if (!this.failed()) {
        this.close();
      }
      return;
    }
    this.close();
  }

  close(): void {
    this.dialogRef.close();
  }
}
