import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  untracked,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { fromEvent, takeUntil } from 'rxjs';
import type {
  MessageEntry,
  QuotePreviewChange,
  QuotePreviewData,
} from '../../lib/chat-box/chatbox-entry.contract';
import { injectPlatform } from '../../services/platform-bridge';
import { SessionStateService } from '../../services/session-state.service';
import type { HttpItemSource } from '../message-thread/http-item-source';
import type { SourceMessage } from '../message-thread/source-message';
import { GapDemand } from './gap-demand';
import {
  QuoteBlockComponent,
  type QuotePreview,
} from './quote-block/quote-block.component';

function matches(entry: MessageEntry, message: SourceMessage): boolean {
  const target = entry.message.quoteTarget;
  if (
    !target ||
    message.isDeleted ||
    message.threadId !== entry.message.threadId ||
    !Number.isSafeInteger(message.seq) ||
    message.seq < 1
  )
    return false;
  return target.kind === 'local'
    ? message.seq === target.seq
    : message.publisherNamespaceId === target.namespaceId &&
        message.originSeq === target.originSeq;
}

@Component({
  selector: 'app-quote-preview',
  standalone: true,
  imports: [QuoteBlockComponent, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .quote-placeholder {
      box-sizing: border-box;
      min-height: 47px;
      max-width: 420px;
      margin-bottom: 7px;
      padding: 7px 9px 8px;
      font-size: 12px;
      line-height: 16px;
      background: var(--bubble-subtle, var(--chat-subtle-incoming));
      border-radius: 4px;
    }
    button {
      box-sizing: border-box;
      min-height: 32px;
      padding: 6px 8px;
      border: 0;
      line-height: 20px;
    }
  `,
  template: `
    @if (entry().message.quoteTarget) {
      @if (entry().previewData?.kind === 'loading') {
        <div class="quote-placeholder" role="status" aria-busy="true">
          {{ 'chat.quoteNotFetched' | transloco }}
        </div>
      } @else if (entry().previewData?.kind === 'failed') {
        <button type="button" (click)="retry()">
          {{ 'common.retry' | transloco }}
        </button>
      } @else {
        <app-msg-quote-block
          [quote]="quote()"
          [isSelf]="!!entry().view.isSelf"
          (quoteJump)="open($event)"
        />
      }
    }
  `,
})
export class QuotePreviewComponent {
  readonly entry = input.required<MessageEntry>();
  readonly bindingSignal = input.required<AbortSignal>();
  readonly source = input.required<HttpItemSource>();
  readonly previewChange = output<QuotePreviewChange>();
  readonly openQuote = output<number>();
  private readonly platform = injectPlatform();
  private readonly session = inject(SessionStateService);
  private readonly i18n = inject(TranslocoService);
  private live = () => false;

  readonly quote = computed<QuotePreview | undefined>(() => {
    const entry = this.entry();
    const data = entry.previewData;
    if (!data) return undefined;
    if (data.kind === 'syncing')
      return {
        kind: 'snapshot',
        body: this.i18n.translate('chat.serverGapPending'),
      };
    if (data.kind === 'loading' || data.kind === 'failed') return undefined;
    if (data.kind !== 'ready' || !matches(entry, data.message))
      return { kind: 'unavailable', status: 'NOT_FOUND' };
    const message = data.message;
    return {
      kind: 'jumpable',
      seq: message.seq,
      author: message.creator.account,
      contentType: message.contentType,
      body: this.body(message),
      image: message.contentType === 'IMAGE' ? message.content?.url : undefined,
    };
  });

  private body(message: SourceMessage): string | undefined {
    switch (message.contentType) {
      case 'PURE_TEXT':
        return message.content?.text;
      case 'LINK':
        return message.content.title || message.content.url;
      case 'CONTACT_CARD':
        return message.content?.displayName || message.content?.account;
      case 'FILE':
        return message.content?.name;
      case 'IMAGE':
        return this.i18n.translate('chat.preview.photo');
      case 'VIDEO':
        return this.i18n.translate('chat.preview.video');
      case 'AUDIO':
        return this.i18n.translate('chat.preview.voice');
      case 'FORWARD':
        return this.i18n.translate('forward.previewLabel');
      case 'SYSTEM':
        return this.i18n.translate('chat.preview.system');
      case 'GALLERY':
        return undefined;
    }
  }

  open(anchor: QuotePreviewChange['target']) {
    const data = this.entry().previewData;
    if (
      this.live() &&
      data?.kind === 'ready' &&
      anchor.kind === 'local' &&
      anchor.seq === data.message.seq &&
      matches(this.entry(), data.message)
    ) {
      this.openQuote.emit(anchor.seq);
    }
  }

  retry() {
    const {
      renderId,
      message: { quoteTarget: target },
      previewData,
    } = this.entry();
    if (this.live() && target && previewData?.kind === 'failed') {
      this.previewChange.emit({
        kind: 'quote-preview',
        renderId,
        target,
        previewData: { kind: 'loading' },
      });
    }
  }

  constructor() {
    effect((cleanup) => {
      const entry = this.entry(),
        source = this.source(),
        binding = this.bindingSignal();
      const { renderId, message, previewData } = entry;
      const target = message.quoteTarget;
      if (
        binding.aborted ||
        !target ||
        !previewData ||
        previewData.kind === 'missing'
      )
        return;
      const owner = new AbortController();
      cleanup(() => owner.abort());
      const signal = AbortSignal.any([owner.signal, binding]);
      const live = () =>
        !signal.aborted &&
        this.entry() === entry &&
        this.source() === source &&
        this.bindingSignal() === binding;
      this.live = live;
      const emit = (data: QuotePreviewData) => {
        if (live())
          this.previewChange.emit({
            kind: 'quote-preview',
            renderId,
            target,
            previewData: data,
          });
      };
      const missing = () => {
        emit({ kind: 'missing' });
        owner.abort();
      };
      // Origin lookups may first reveal the local seq in the server response.
      let seq =
        previewData.kind === 'ready'
          ? previewData.message.seq
          : target.kind === 'local'
            ? target.seq
            : target.localSeq;
      const deleted = new Set<number>();
      source.tombs
        .pipe(takeUntil(fromEvent(signal, 'abort')))
        .subscribe((batch) => {
          if (!live()) return;
          if (batch.has(message.seq)) return owner.abort();
          if (seq !== undefined && batch.has(seq)) return missing();
          if (seq === undefined) for (const id of batch.keys()) deleted.add(id);
        });
      if (
        !live() ||
        previewData.kind === 'ready' ||
        previewData.kind === 'failed'
      )
        return;

      // Stop interval work at a terminal result, but keep listening for tombs
      // until the parent applies the change to the Entry.
      const request = new AbortController();
      const demand = AbortSignal.any([signal, request.signal]);
      const receive = (data: QuotePreviewData) => {
        if (!live() || demand.aborted) return;
        if (data.kind === 'syncing' && previewData.kind === 'syncing') return;
        request.abort();
        if (data.kind === 'ready') {
          seq = data.message.seq;
          if (!matches(entry, data.message) || deleted.has(seq))
            return missing();
        }
        emit(data);
      };
      const fail = () => receive({ kind: 'failed' });
      const read = () => source.loadQuotePreview(target, demand);
      untracked(() => {
        try {
          if (previewData.kind === 'loading') {
            void read().then(receive, fail);
            return;
          }
          const userId = this.session.account()?.userId;
          if (!userId || target.kind !== 'origin') return fail();
          const { namespaceId, originSeq } = target;
          const wakes = this.platform.historyInterval.observeOrigin(
            { threadId: message.threadId, namespaceId, originSeq },
            demand,
            userId,
          );
          new GapDemand(wakes, demand, read, receive, fail);
        } catch {
          fail();
        }
      });
    });
  }
}
