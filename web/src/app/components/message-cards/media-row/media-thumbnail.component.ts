import {
  ChangeDetectionStrategy,
  Component,
  effect,
  input,
  signal,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';

/** A derivative load failure never changes original-file readiness. */
@Component({
  selector: 'app-media-thumbnail',
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) {
      <span
        class="failure"
        role="img"
        [attr.aria-label]="'gallery.failed' | transloco"
      >
        <svg
          class="broken-icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <path d="m3 15 4-3.5 3 2.5 4-4 7 6" />
          <path d="m14.5 4-2 4 3 1.5-2.5 4.5" />
        </svg>
      </span>
    } @else {
      <img [src]="src()" decoding="async" alt="" (error)="failed.set(true)" />
    }
  `,
  styles: `
    :host,
    img,
    .failure {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
    }
    img {
      display: block;
      object-fit: cover;
      pointer-events: none;
    }
    .failure {
      display: grid;
      place-items: center;
      background: var(--app-surface-elevated, #eee);
    }
    .broken-icon {
      display: block;
      width: 24px;
      height: 24px;
    }
  `,
})
export class MediaThumbnailComponent {
  readonly src = input.required<string>();
  readonly failed = signal(false);
  constructor() {
    effect(() => {
      this.src();
      this.failed.set(false);
    });
  }
}
