import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { GalleryEntry } from '../message-cards/media-content';
import { formatBytes, formatDuration } from '../message-cards/file-meta.util';

@Component({
  selector: 'app-attachment-metadata',
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let file = media();
    <strong>{{ file.name }}</strong>
    <dl>
      <dt>{{ 'gallery.size' | transloco }}</dt>
      <dd>{{ formatBytes(file.size) }}</dd>
      @if (file.kind === 'IMAGE' || file.kind === 'VIDEO') {
        <dt>{{ 'gallery.dimensions' | transloco }}</dt>
        <dd>{{ file.w }} × {{ file.h }}</dd>
      }
      @if (file.kind === 'AUDIO' || file.kind === 'VIDEO') {
        <dt>{{ 'gallery.duration' | transloco }}</dt>
        <dd>{{ formatDuration(file.duration) }}</dd>
      }
    </dl>
  `,
  styles: `
    :host {
      display: block;
      font-size: 14px;
      line-height: 22px;
      overflow-wrap: anywhere;
      user-select: text;
    }
    dl {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 16px;
      margin: 24px 0;
    }
    dt {
      color: #b7bbc2;
    }
    dd {
      margin: 0;
      text-align: end;
      font-variant-numeric: tabular-nums;
    }
  `,
})
export class AttachmentMetadataComponent {
  readonly media = input.required<GalleryEntry>();
  readonly formatBytes = formatBytes;
  readonly formatDuration = formatDuration;
}
