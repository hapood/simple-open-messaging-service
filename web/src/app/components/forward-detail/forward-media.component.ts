import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, OnDestroy, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { DownloadService } from '../../services/download.service';
import { injectPlatform } from '../../services/platform-bridge';
import type { GalleryEntry } from '../message-cards/media-content';

@Component({
  selector: 'app-forward-media',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe],
  template: `
    @let asset = item();
    @if (failed()) {
      <span role="alert">{{ 'forward.unavailable' | transloco }}</span>
    } @else {
      @switch (asset.kind) {
        @case ('IMAGE') {
          <img loading="lazy" decoding="async" [src]="src()" [alt]="asset.name" (error)="failed.set(true)" />
        }
        @case ('VIDEO') {
          <video controls playsinline preload="none" [src]="src()" [attr.aria-label]="asset.name"
            (play)="checkPlayback()" (error)="failed.set(true)"></video>
        }
        @case ('AUDIO') {
          <audio controls preload="none" [src]="src()" [attr.aria-label]="asset.name"
            (play)="checkPlayback()" (error)="failed.set(true)"></audio>
        }
      }
    }
    <button type="button" [disabled]="saving()" (click)="save()">
      {{ 'common.save' | transloco }} · {{ asset.name }}
    </button>
    @if (saveFailed()) { <span role="alert">{{ 'gallery.saveFailed' | transloco }}</span> }
  `,
  styles: [`
    :host { display: grid; gap: 6px; margin-top: 8px; min-width: 0; }
    img, video { width: 100%; height: 240px; object-fit: contain; border-radius: 8px; }
    audio { width: 100%; height: 54px; }
    button { justify-self: start; max-width: 100%; overflow-wrap: anywhere; line-height: 22px; padding: 6px 10px; }
  `],
})
export class ForwardMediaComponent implements OnDestroy {
  readonly item = input.required<GalleryEntry>();
  readonly threadId = input.required<number>();
  readonly playable = input.required<boolean>();
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly platform = injectPlatform();
  private readonly downloads = inject(DownloadService);
  protected readonly src = computed(() => this.platform.mediaUrl.assetUrl(this.item().url));
  protected readonly failed = signal(false);
  protected readonly saving = signal(false);
  protected readonly saveFailed = signal(false);

  protected checkPlayback(): void {
    if (!this.playable()) this.pause();
  }

  pause(): void {
    this.element.nativeElement.querySelector<HTMLMediaElement>('audio,video')?.pause();
  }

  ngOnDestroy(): void { this.pause(); }

  protected async save(): Promise<void> {
    if (this.saving() || !this.playable()) return;
    const { url, name, mimeType } = this.item();
    this.saving.set(true);
    this.saveFailed.set(false);
    try {
      await this.downloads.download({ threadId: this.threadId(), path: url, filename: name, mimeType });
    } catch {
      this.saveFailed.set(true);
    } finally {
      this.saving.set(false);
    }
  }
}
