import { injectPlatform } from '../../../services/platform-bridge';
import {
  Component,
  computed,
  inject,
  input,
  output,
  ChangeDetectionStrategy,
} from '@angular/core';
import { MessageEntryDirective } from '../message-entry.directive';
import type { EntryChange, MessageEntry } from '../../../lib/chat-box/chatbox-entry.contract';
import { TranslocoPipe } from '@jsverse/transloco';
import type { LinkMessageItem } from '../chat-item';
import { QuoteBlockComponent } from '../quote-block/quote-block.component';
import type { HistoryAnchor } from '../../../services/history-anchor';
import { AvatarComponent } from '../../user-avatar/avatar.component';
import type { AvatarView } from '../../user-avatar/avatar-view';
import { messageSenderPresentation } from '../message-sender';
import { ExternalLinkService } from '../../../services/external-link.service';
import { DialogService } from '../../../services/dialog.service';
import { linkCardHost, linkCardSource } from '../../../lib/link-card-display';
import { LinkCardContentComponent } from '../link-card-content/link-card-content.component';

/** The LINK card payload stored as JSON in Message.content (built authoritatively server-side). */
interface LinkCard {
  url: string;
  title: string;
  description: string;
  siteName?: string;
  image?: string;
  favicon?: string;
}

/**
 * LINK message row — a tappable target card with optional artwork, title, description and source.
 * Tapping asks the operating system (Tauri) or browser to open the target.
 *
 * `data.text` is the raw JSON written server-side by LinkPreviewService. Shape:
 * `{ url, title, description, image?, favicon? }`. The card renders entirely from this stored
 * metadata — no page fetch on open. Optional artwork is served through the authenticated local CAS.
 *
 * The host (or scheme for non-web targets) is surfaced in the meta bar. All text renders via `{{ }}` interpolation — auto-escaped, so a hostile page title/description
 * is inert (no [innerHTML]).
 */
@Component({
  selector: 'app-msg-link-row',
  host: { '[attr.data-render-id]': 'entry().renderId' },
  standalone: true,
  hostDirectives: [{
    directive: MessageEntryDirective,
    inputs: ['tombs', 'bindingSignal'],
  }],
  imports: [
    QuoteBlockComponent,
    AvatarComponent,
    TranslocoPipe,
    LinkCardContentComponent,
  ],
  templateUrl: './link-row.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './link-row.component.scss',
})
export class LinkRowComponent {
  private readonly platform = injectPlatform();
  readonly entry = input.required<MessageEntry>();
  readonly selectionMode = input(false);
  readonly selected = computed(() => this.entry().selections.has(this.data().msgId));
  readonly entryChange = output<EntryChange>();
  private readonly tombSubscription = inject(MessageEntryDirective);
  private deleted = false;

  constructor() {
    // TODO: Consume preview-target tombs/updates separately and report fresh previewData
    // through replace; a preview tomb must never remove this referring message.
    this.tombSubscription.tomb.subscribe((seqs) => {
      const entry = this.entry();
      if (this.deleted || !seqs.has(this.data().msgId)) return;
      // Disable navigation while the host defers removal; no request is owned here.
      this.deleted = true;
      this.entryChange.emit({ kind: 'remove', renderId: entry.renderId });
    });
  }

  private readonly externalLinks = inject(ExternalLinkService);
  private readonly dialogs = inject(DialogService);
  readonly senderView = input<AvatarView>();
  readonly data = input.required<LinkMessageItem>();
  readonly quoteJump = output<HistoryAnchor>();
  readonly isShowHead = input(false);
  readonly isGroupStart = input(false);
  /** Whether a date-separator pill should render above this row (first message of its day). */

  readonly sender = messageSenderPresentation(
    this.data,
    this.isShowHead,
    this.senderView,
  );
  readonly side = this.sender.side;
  readonly showAvatar = this.sender.showAvatar;
  readonly showName = this.sender.showName;
  readonly pos = computed(() => (this.isShowHead() ? 'head' : 'body'));

  /** The parsed card payload, derived from `data().text` so an in-place update re-parses automatically:
   *  the optimistic bare `{ url }` card is swapped for the server-built rich card (title/image/...) via
   *  the canonical message refresh, which routes through CbElement.update (setInput('data') + detectChanges) —
   *  NOT a remount — so a ngOnInit-once parse would freeze the bare card. A computed re-derives on data
   *  change. */
  readonly link = computed<LinkCard>(() => {
    try {
      return JSON.parse(this.data().text) as LinkCard;
    } catch {
      return { url: this.data().text, title: '', description: '' };
    }
  });
  readonly faviconSrc = computed(() => this.platform.mediaUrl.assetUrl(this.link().favicon));
  /** The host or non-web scheme shown as the card source. */
  readonly host = computed(() => {
    return linkCardHost(this.link().url);
  });
  readonly source = computed(() =>
    linkCardSource(this.link().url, this.link().siteName),
  );

  /** Attempt to open the shared target via the OS handler (Tauri) or browser. */
  async openUrl(): Promise<void> {
    if (this.tombSubscription.bindingSignal().aborted ||
        this.deleted) return;
    const url = this.link().url;
    if (!url) return;
    try {
      await this.externalLinks.open(url, this.dialogs);
    } catch (error) {
      console.error('[link-row] Failed to open external URL', error);
    }
  }
}
