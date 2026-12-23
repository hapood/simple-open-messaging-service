import {
  Component,
  inject,
  computed,
  ChangeDetectionStrategy,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { CardRow } from '../card-row';
import { MessageEntryDirective } from '../message-entry.directive';
import { DemandAvatarComponent } from '../../user-avatar/demand-avatar.component';
import { injectPlatform } from '../../../services/platform-bridge';
import { ExternalLinkService } from '../../../services/external-link.service';
import { DialogService } from '../../../services/dialog.service';
import { linkCardSource } from '../../../lib/link-card-display';
import { LinkCardContentComponent } from '../link-card-content/link-card-content.component';

@Component({
  selector: 'app-msg-link-row',
  standalone: true,
  hostDirectives: [
    { directive: MessageEntryDirective, inputs: ['tombs', 'bindingSignal'] },
  ],
  imports: [DemandAvatarComponent, DatePipe, LinkCardContentComponent],
  templateUrl: './link-row.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './link-row.component.scss',
})
export class LinkRowComponent extends CardRow {
  private readonly platform = injectPlatform();
  private readonly externalLinks = inject(ExternalLinkService);
  private readonly dialogs = inject(DialogService);
  readonly link = computed(() => {
    const message = this.entry().message;
    if (message.contentType !== 'LINK') throw new Error('Expected LINK entry');
    return message.content;
  });
  readonly faviconSrc = computed(() =>
    this.platform.mediaUrl.assetUrl(this.link().favicon),
  );
  readonly source = computed(() =>
    linkCardSource(this.link().url, this.link().siteName),
  );

  /** Attempt to open the shared target via the OS handler (Tauri) or browser. */
  async openUrl(): Promise<void> {
    if (!this.canOpen()) return;
    const url = this.link().url;
    if (!url) return;
    try {
      await this.externalLinks.open(url, this.dialogs);
    } catch (error) {
      console.error('[link-row] Failed to open external URL', error);
    }
  }
}
