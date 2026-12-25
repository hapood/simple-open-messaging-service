import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  signal,
  inject,
  Injector,
  input,
  output,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { TranslocoPipe } from '@jsverse/transloco';
import type { Message } from '../../../services/model';
import type { HistoryAnchor } from '../../../../../../shared/quote-chain';
import { MediaFileProgressService } from '../../../services/media-file-progress.service';
import { mediaPreviewUrl } from '../../../services/media-url';
import { injectPlatform } from '../../../services/platform-bridge';
import { SnapshotAvatarComponent } from '../../user-avatar/snapshot-avatar.component';
import { UserAvatarType } from '../../user-avatar/model';

interface QuoteContent {
  readonly author?: string;
  readonly body?: string;
  readonly contentType?: Message['contentType'];
  readonly image?: string;
  readonly imageLabel?: string;
  readonly imageIdentity?: string;
  readonly imageShape?: 'thumbnail' | 'avatar';
}

export type QuotePreview =
  | { kind: 'unavailable'; status: 'PENDING' | 'NOT_FOUND'; seq?: number }
  | (QuoteContent & { kind: 'snapshot' })
  | (QuoteContent & { kind: 'jumpable'; anchor?: HistoryAnchor; seq?: number });

/** Presentation-only reply context shared by text and attachment cards. */
@Component({
  selector: 'app-msg-quote-block',
  standalone: true,
  imports: [NgTemplateOutlet, TranslocoPipe, SnapshotAvatarComponent],
  templateUrl: './quote-block.component.html',
  styleUrl: './quote-block.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.quote-self]': 'isSelf()' },
})
export class QuoteBlockComponent {
  readonly quote = input<QuotePreview>();
  readonly isSelf = input(false);
  readonly quoteJump = output<HistoryAnchor>();
  private readonly injector = inject(Injector);
  readonly displayQuote = computed(() => this.quote());
  readonly anchor = computed<HistoryAnchor | undefined>(() => {
    const quote = this.displayQuote();
    if (!quote || quote.kind !== 'jumpable') return undefined;
    return (
      quote.anchor ??
      (quote.seq && quote.seq > 0
        ? { kind: 'local', seq: quote.seq }
        : undefined)
    );
  });
  private readonly platform = injectPlatform();
  readonly previewUrl = signal('');

  constructor() {
    effect((cleanup) => {
      const quote = this.quote();
      this.previewUrl.set('');
      if (
        !quote ||
        quote.kind === 'unavailable' ||
        quote.imageShape === 'avatar' ||
        !quote.image
      )
        return;
      const src = quote.image;
      const subscription = this.injector
        .get(MediaFileProgressService)
        .observe({ url: src })
        .subscribe({
          next: (state) =>
            this.previewUrl.set(
              mediaPreviewUrl(this.platform.mediaUrl, src, state),
            ),
          error: () => this.previewUrl.set(''),
        });
      cleanup(() => subscription.unsubscribe());
    });
  }
  readonly avatarType = computed(() => {
    const quote = this.displayQuote();
    return quote &&
      quote.kind !== 'unavailable' &&
      quote.imageIdentity?.startsWith('!')
      ? UserAvatarType.GROUP
      : UserAvatarType.OTHER;
  });
}
