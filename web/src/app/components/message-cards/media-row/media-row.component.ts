import {
  Component,
  computed,
  input,
  output,
  inject,
  ChangeDetectionStrategy,
  linkedSignal,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { TranslocoPipe } from '@jsverse/transloco';
import { MessageEntryDirective } from '../message-entry.directive';
import type {
  AlbumEntry,
  MessageEntry,
  EntryChange,
} from '../../../lib/chat-box/chatbox-entry.contract';
import type { SourceMessage } from '../../message-thread/source-message';
import type { GalleryEntry } from '../media-content';
import { DemandAvatarComponent } from '../../user-avatar/demand-avatar.component';
import { messageAuthorAvatarProfile } from '../../../services/avatar-profile-ref';
import { UserAvatarType } from '../../user-avatar/model';
import { layoutAlbum } from './layout';
import { formatBytes } from '../file-meta.util';
import { AlbumMediaCellComponent } from './album-media-cell.component';

function attachments(message: SourceMessage): readonly GalleryEntry[] {
  if (!message.content) return [];
  switch (message.contentType) {
    case 'GALLERY':
      return message.content.items;
    case 'IMAGE':
      return [{ ...message.content, kind: 'IMAGE' }];
    case 'VIDEO':
      return [{ ...message.content, kind: 'VIDEO' }];
    case 'AUDIO':
      return [{ ...message.content, kind: 'AUDIO' }];
    default:
      return [];
  }
}

@Component({
  selector: 'app-msg-media-row',
  hostDirectives: [
    { directive: MessageEntryDirective, inputs: ['tombs', 'bindingSignal'] },
  ],
  imports: [
    DatePipe,
    DemandAvatarComponent,
    TranslocoPipe,
    AlbumMediaCellComponent,
  ],
  templateUrl: './media-row.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './media-row.component.scss',
})
export class MediaRowComponent {
  readonly entry = input.required<MessageEntry | AlbumEntry>();
  readonly selectionMode = input(false);
  readonly selectionChange = output<readonly number[]>();
  readonly entryChange = output<EntryChange>();
  readonly openImage = output<{ seq: number; index: number }>();
  readonly formatBytes = formatBytes;
  private readonly lifetime = inject(MessageEntryDirective);
  private readonly removed = linkedSignal(() => {
    this.lifetime.bindingSignal();
    return new Set<number>();
  });
  readonly messages = computed(() => {
    const entry = this.entry();
    return entry.kind === 'album' ? entry.messages : [entry.message];
  });
  readonly first = computed(() => this.messages()[0]);
  readonly gallery = computed(() => this.first().contentType === 'GALLERY');
  readonly profile = computed(() => messageAuthorAvatarProfile(this.first()));
  readonly avatarType = computed(() =>
    this.entry().view.isSelf ? UserAvatarType.SELF : UserAvatarType.OTHER,
  );
  readonly side = computed(() => (this.entry().view.isSelf ? 'self' : 'other'));
  readonly members = computed(() =>
    this.messages().flatMap((message) => {
      const items = attachments(message);
      return items.map((media, index) => ({
        media,
        seq: message.seq,
        index,
        key: `${message.seq}:${index}`,
      }));
    }),
  );
  readonly liveSeqs = computed(() =>
    this.messages()
      .map((m) => m.seq)
      .filter((seq) => !this.removed().has(seq)),
  );
  readonly state = computed(() => {
    const seqs = this.liveSeqs();
    const selected = this.entry().selections();
    const count = seqs.filter((seq) => selected.has(seq)).length;
    return !count ? 'none' : count === seqs.length ? 'all' : 'mixed';
  });
  readonly layout = computed(() =>
    layoutAlbum(
      this.members().map(({ media }) => {
        switch (media.kind) {
          case 'IMAGE':
            return { kind: 'image' as const, w: media.w, h: media.h };
          case 'VIDEO':
            return { kind: 'video' as const, w: media.w, h: media.h };
          case 'AUDIO':
            return { kind: 'audio' as const, duration: media.duration };
          case 'FILE':
            return { kind: 'file' as const };
        }
      }),
    ),
  );
  readonly isAudioOnly = computed(
    () =>
      !this.gallery() &&
      this.members().length === 1 &&
      this.members()[0].media.kind === 'AUDIO',
  );
  readonly metaBar = computed(() => {
    const members = this.members();
    return {
      images: members.filter((m) => m.media.kind === 'IMAGE').length,
      videos: members.filter((m) => m.media.kind === 'VIDEO').length,
      audios: members.filter((m) => m.media.kind === 'AUDIO').length,
      files: members.length,
      bytes: members.reduce((sum, m) => sum + m.media.size, 0),
    };
  });
  constructor() {
    this.lifetime.tomb.subscribe((batch) => {
      const removed = new Set(this.removed());
      for (const { seq } of this.messages())
        if (batch.has(seq)) removed.add(seq);
      if (removed.size === this.removed().size) return;
      this.removed.set(removed);
      const items = this.messages().filter((m) => !removed.has(m.seq));
      const { renderId } = this.entry();
      this.entryChange.emit(
        items.length
          ? { kind: 'replace', renderId, items }
          : { kind: 'remove', renderId },
      );
    });
  }
  selected(seq: number) {
    return !this.removed().has(seq) && this.entry().selections().has(seq);
  }
  toggleRow() {
    if (!this.lifetime.bindingSignal().aborted && this.liveSeqs().length)
      this.selectionChange.emit(this.liveSeqs());
  }
  activate({ seq, index }: { seq: number; index: number }) {
    if (this.lifetime.bindingSignal().aborted || this.removed().has(seq))
      return;
    if (this.selectionMode()) this.selectionChange.emit([seq]);
    else this.openImage.emit({ seq, index });
  }
}
