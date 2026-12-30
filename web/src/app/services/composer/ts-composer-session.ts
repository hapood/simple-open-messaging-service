import { Subject, Subscription, type Observable } from 'rxjs';
import type { AccountComposerDraft } from '../../../../../shared/account-state';
import {
  composerCanonicalToDisplayText,
  deriveComposerQuotePreview,
  normalizeComposerSegments,
  parseComposerSegments,
  serializeComposerSegments,
  trimComposerSegments,
  type ComposerSegment,
} from '../../../../../shared/composer-codec';
import { detectComposerUrls } from '../../../../../shared/composer-url';
import { QuoteChainSource } from '../../components/quote-chain/quote-chain-source';
import { SourceTombs, type TombCommit } from '../../components/message-thread/source-tombs';
import { uuid } from '../../lib/uuid';
import type { LinkCardGeneration, LinkGenerationView } from '../link-card-generation.service';
import type { MessageRepository } from '../message-repository.service';
import type { MsgService } from '../message.service';
import type { SessionLifecycleService } from '../session-lifecycle.service';
import {
  IDLE_COMPOSER_LINK_VIEW,
  type ComposerHostEvent,
  type ComposerLinkStatus,
  type ComposerLinkView,
  type ComposerNativePresentationOptions,
  type ComposerQuoteView,
  type ComposerSessionEvent,
  type ComposerSnapshot,
  type PlatformComposer,
} from './composer-session.contract';

export interface ComposerDraftRepository {
  get(threadId: number): AccountComposerDraft | undefined;
  save(draft: AccountComposerDraft): Promise<boolean>;
  clear(threadId: number): Promise<boolean>;
}

export interface ComposerLinkClient {
  begin$(
    url: string,
    text?: string,
    generationId?: string,
  ): Observable<LinkGenerationView>;
  resume(generation: LinkCardGeneration): void;
  forget(generationId: string): void;
  pause(generationId: string): void;
  snapshot(generationId: string): LinkGenerationView | undefined;
  observe?(generationId: string): Observable<LinkGenerationView | undefined>;
}

export interface TsComposerSessionDeps {
  readonly drafts: ComposerDraftRepository;
  readonly repo: Pick<MessageRepository, 'readQuoteTarget' | 'commitTargets'>;
  readonly transport: Pick<MsgService, 'queryQuoteChain'>;
  readonly tombs$: Observable<TombCommit>;
  readonly links: ComposerLinkClient;
  readonly sessionLifecycle?: Pick<
    SessionLifecycleService,
    'capture' | 'isCurrent'
  >;
  readonly now?: () => number;
  readonly createId?: () => string;
}

interface ActiveContext {
  readonly contextId: string;
  readonly threadId: number;
  readonly abort: AbortController;
  segments: ComposerSegment[];
  quote: ComposerQuoteView | null;
  quoteAbort?: AbortController;
  link: ComposerLinkView;
  linkSub?: Subscription;
}

interface ThreadLinkAssociation {
  url: string;
  generationId: string;
}

export class TsComposerSession implements PlatformComposer {
  readonly usesNativeSurface = false;
  readonly composerId = uuid();
  private destroyed = false;

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.active) this.teardownActiveRuntime(this.active);
    this.active = null;
    this.threadLinks.clear();
    this.sessionSubject.complete();
    this.hostSubject.complete();
  }
  private readonly sessionSubject = new Subject<ComposerSessionEvent>();
  private readonly hostSubject = new Subject<ComposerHostEvent>();
  readonly sessionEvents$ = this.sessionSubject.asObservable();
  readonly hostEvents$ = this.hostSubject.asObservable();

  private active: ActiveContext | null = null;
  /** In-memory only: ephemeral link generation associations per threadId. Never persisted to DB. */
  private readonly threadLinks = new Map<number, ThreadLinkAssociation>();
  private readonly now: () => number;
  private readonly createId: () => string;

  constructor(private readonly deps: TsComposerSessionDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.createId = deps.createId ?? (() => uuid());
  }

  async attach(
    contextId: string,
    threadId: number,
    _presentation?: ComposerNativePresentationOptions,
  ): Promise<ComposerSnapshot> {
    if (!contextId || !Number.isSafeInteger(threadId) || threadId <= 0) {
      throw new Error('Invalid composer attach parameters');
    }
    if (this.active && this.active.contextId !== contextId) {
      await this.detach(this.active.contextId);
    } else if (this.active) {
      this.teardownActiveRuntime(this.active);
      this.active = null;
    }

    if (this.destroyed) throw new Error('Composer destroyed');
    const stored = this.deps.drafts.get(threadId);
    const segments = stored?.text ? parseComposerSegments(stored.text) : [];
    const quoteSeq =
      stored?.quote &&
      Number.isSafeInteger(stored.quote.seq) &&
      stored.quote.seq > 0
        ? stored.quote.seq
        : null;

    const ctx: ActiveContext = {
      contextId,
      threadId,
      abort: new AbortController(),
      segments,
      quote: quoteSeq !== null ? { seq: quoteSeq, state: 'loading' } : null,
      link: IDLE_COMPOSER_LINK_VIEW,
    };
    this.active = ctx;

    this.restoreLinkState(ctx);
    if (quoteSeq !== null) {
      void this.resolveQuote(ctx, quoteSeq);
    }

    const snapshot = this.snapshotOf(ctx);
    this.sessionSubject.next({ kind: 'replace', snapshot });
    return snapshot;
  }

  async updatePresentation(
    _contextId: string,
    _patch: Partial<ComposerNativePresentationOptions>,
  ): Promise<void> {}

  setBounds(_contextId: string, _bounds: import('./composer-session.contract').ComposerBounds): void {}

  hideNativeSurface(_contextId: string): void {}

  async setDetectedLink(contextId: string, url: string | null): Promise<void> {
    const ctx = this.requireCurrent(contextId);
    if (!ctx) return;
    const normalized = url?.trim() ? url.trim() : null;
    if (normalized === ctx.link.url) return;
    this.resetLinkRuntime(ctx, true);
    this.threadLinks.delete(ctx.threadId);
    ctx.link = normalized
      ? { url: normalized, status: 'idle', triggered: false }
      : IDLE_COMPOSER_LINK_VIEW;
    this.emitLink(ctx);
  }

  async openLinkCard(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<void> {
    const ctx = this.requireCurrent(contextId);
    if (!ctx || !ctx.link.url) return;
    ctx.segments = normalizeComposerSegments(segments);
    const displayText = composerCanonicalToDisplayText(
      serializeComposerSegments(ctx.segments),
    );
    const url = ctx.link.url;

    if (ctx.link.generationId) {
      const cached = this.deps.links.snapshot(ctx.link.generationId);
      if (ctx.link.status !== 'failed' || cached?.content) {
        this.hostSubject.next({
          kind: 'openLinkCard',
          contextId,
          url,
          text: displayText,
          generationId: ctx.link.generationId,
        });
        return;
      }
      await this.startLinkGeneration(
        ctx,
        url,
        displayText,
        true,
        ctx.link.generationId,
      );
      return;
    }

    await this.startLinkGeneration(ctx, url, displayText, true);
  }

  async retryLinkCard(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<void> {
    const ctx = this.requireCurrent(contextId);
    if (!ctx || !ctx.link.url) return;
    ctx.segments = normalizeComposerSegments(segments);
    const displayText = composerCanonicalToDisplayText(
      serializeComposerSegments(ctx.segments),
    );
    await this.startLinkGeneration(
      ctx,
      ctx.link.url,
      displayText,
      true,
      ctx.link.generationId,
    );
  }

  async recordLinkGeneration(
    contextId: string,
    url: string,
    generationId: string,
    expiresAt: number,
    status: ComposerLinkStatus,
    favicon?: string,
  ): Promise<void> {
    const ctx = this.requireCurrent(contextId);
    if (!ctx || ctx.link.url !== url) return;
    this.threadLinks.set(ctx.threadId, { url, generationId });
    ctx.link = {
      url,
      status,
      generationId,
      expiresAt,
      ...(favicon ? { favicon } : {}),
      triggered: true,
    };
    this.emitLink(ctx);
  }

  async completeLinkSend(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<boolean> {
    const ctx = this.requireCurrent(contextId);
    if (!ctx) return false;
    ctx.segments = [];
    ctx.quoteAbort?.abort();
    ctx.quoteAbort = undefined;
    ctx.quote = null;
    this.resetLinkRuntime(ctx, true);
    this.threadLinks.delete(ctx.threadId);
    ctx.link = IDLE_COMPOSER_LINK_VIEW;
    await this.deps.drafts.clear(ctx.threadId);
    if (this.active === ctx && !ctx.abort.signal.aborted) {
      this.sessionSubject.next({
        kind: 'replace',
        snapshot: this.snapshotOf(ctx),
      });
    }
    void segments;
    return true;
  }

  async setQuote(contextId: string, seq: number): Promise<void> {
    const ctx = this.requireCurrent(contextId);
    if (!ctx || !Number.isSafeInteger(seq) || seq <= 0) return;
    ctx.quote = { seq, state: 'loading' };
    this.emitQuote(ctx);
    await this.resolveQuote(ctx, seq);
  }

  async clearQuote(contextId: string): Promise<void> {
    const ctx = this.requireCurrent(contextId);
    if (!ctx || !ctx.quote) return;
    ctx.quoteAbort?.abort();
    ctx.quoteAbort = undefined;
    ctx.quote = null;
    this.emitQuote(ctx);
  }

  async activateQuote(contextId: string): Promise<void> {
    const ctx = this.requireCurrent(contextId);
    if (!ctx || !ctx.quote) return;
    this.hostSubject.next({
      kind: 'jumpToQuote',
      contextId,
      seq: ctx.quote.seq,
    });
  }

  async appendText(contextId: string, text: string): Promise<void> {
    const ctx = this.requireCurrent(contextId);
    if (!ctx || !text) return;
    const normalizedText = text.replace(/\r\n/g, '\n');
    const prefix =
      ctx.segments.length > 0
        ? [...ctx.segments, { kind: 'text' as const, text: `\n${normalizedText}` }]
        : [{ kind: 'text' as const, text: normalizedText }];
    ctx.segments = normalizeComposerSegments(prefix);
    this.sessionSubject.next({
      kind: 'replace',
      snapshot: this.snapshotOf(ctx),
    });
  }

  async send(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<'sent' | 'empty' | 'rejected'> {
    const ctx = this.requireCurrent(contextId);
    if (!ctx) return 'empty';
    ctx.segments = normalizeComposerSegments(segments);
    const trimmed = trimComposerSegments(ctx.segments);
    if (trimmed.length === 0) return 'empty';

    if (ctx.quote?.state === 'missing') {
      this.sessionSubject.next({
        kind: 'sendRejected',
        contextId,
        reason: 'quote-missing',
      });
      this.hostSubject.next({
        kind: 'sendRejected',
        contextId,
        reason: 'quote-missing',
      });
      return 'rejected';
    }

    const canonicalText = serializeComposerSegments(trimmed);
    const quoteSeq = ctx.quote?.seq;
    const scope = this.deps.sessionLifecycle?.capture();
    const clientMessageId = this.createId();
    const threadId = ctx.threadId;

    ctx.quoteAbort?.abort();
    ctx.quoteAbort = undefined;
    ctx.segments = [];
    ctx.quote = null;
    this.resetLinkRuntime(ctx, true);
    this.threadLinks.delete(ctx.threadId);
    ctx.link = IDLE_COMPOSER_LINK_VIEW;

    this.sessionSubject.next({
      kind: 'replace',
      snapshot: this.snapshotOf(ctx),
    });

    void this.deps.drafts.clear(threadId).then((committed) => {
      if (committed) {
        this.hostSubject.next({
          kind: 'draftCommitted',
          sessionId: scope?.sessionId ?? null,
          threadId,
        });
      }
    });

    this.hostSubject.next({
      kind: 'admitTextSend',
      sessionId: scope?.sessionId ?? null,
      contextId,
      threadId,
      clientMessageId,
      canonicalText,
      ...(quoteSeq !== undefined ? { quoteSeq } : {}),
    });
    return 'sent';
  }

  async detach(
    contextId: string,
    segments?: readonly ComposerSegment[],
  ): Promise<boolean> {
    const ctx = this.requireCurrent(contextId);
    if (!ctx) return false;
    if (segments !== undefined) {
      ctx.segments = normalizeComposerSegments(segments);
    }
    const scope = this.deps.sessionLifecycle?.capture();
    const canonicalText = serializeComposerSegments(ctx.segments);

    const draft: AccountComposerDraft = {
      threadId: ctx.threadId,
      text: canonicalText,
      ...(ctx.quote ? { quote: { seq: ctx.quote.seq } } : {}),
      updatedAt: this.now(),
    };

    if (ctx.link.url && ctx.link.generationId) {
      this.threadLinks.set(ctx.threadId, {
        url: ctx.link.url,
        generationId: ctx.link.generationId,
      });
    } else {
      this.threadLinks.delete(ctx.threadId);
    }

    this.teardownActiveRuntime(ctx);
    if (this.active === ctx) this.active = null;

    const committed = await this.deps.drafts.save(draft);
    if (committed) {
      this.hostSubject.next({
        kind: 'draftCommitted',
        sessionId: scope?.sessionId ?? null,
        threadId: ctx.threadId,
      });
    }
    return committed;
  }

  private requireCurrent(contextId: string): ActiveContext | null {
    if (!this.active || this.active.contextId !== contextId) return null;
    if (this.active.abort.signal.aborted) return null;
    return this.active;
  }

  private snapshotOf(ctx: ActiveContext): ComposerSnapshot {
    return {
      contextId: ctx.contextId,
      threadId: ctx.threadId,
      segments: [...ctx.segments],
      quote: ctx.quote,
      link: ctx.link,
    };
  }

  private emitQuote(ctx: ActiveContext): void {
    if (this.active !== ctx || ctx.abort.signal.aborted) return;
    this.sessionSubject.next({
      kind: 'quote',
      contextId: ctx.contextId,
      quote: ctx.quote,
    });
  }

  private emitLink(ctx: ActiveContext): void {
    if (this.active !== ctx || ctx.abort.signal.aborted) return;
    this.sessionSubject.next({
      kind: 'link',
      contextId: ctx.contextId,
      link: ctx.link,
    });
  }

  /** Subscribe to thread tombs FIRST, then read local quote target, falling back to server quote-chain. */
  private async resolveQuote(ctx: ActiveContext, seq: number): Promise<void> {
    ctx.quoteAbort?.abort();
    const quoteAbort = new AbortController();
    ctx.quoteAbort = quoteAbort;
    const signal = AbortSignal.any([ctx.abort.signal, quoteAbort.signal]);
    const isLiveQuote = () =>
      this.active === ctx &&
      !signal.aborted &&
      ctx.quote !== null &&
      ctx.quote.seq === seq;

    let tombObserved = false;
    const tombs = new SourceTombs(this.deps.tombs$, signal, ctx.threadId);
    const tombSub = tombs.changes.subscribe((batch) => {
      if (!batch.has(seq) || !isLiveQuote()) return;
      tombObserved = true;
      ctx.quote = { seq, state: 'missing' };
      this.emitQuote(ctx);
    });
    signal.addEventListener(
      'abort',
      () => {
        tombSub.unsubscribe();
        tombs.destroy();
      },
      { once: true },
    );

    try {
      const anchor = { kind: 'local' as const, seq };
      let slot = await this.deps.repo.readQuoteTarget(ctx.threadId, anchor);
      if (!isLiveQuote() || tombObserved) return;

      if (!slot) {
        const source = new QuoteChainSource(
          this.deps.repo,
          this.deps.transport,
          ctx.threadId,
          signal,
          this.deps.tombs$,
        );
        try {
          await source.queryServerQuoteChain(
            { threadId: ctx.threadId, target: anchor, take: 1 },
            signal,
          );
        } catch {
          // Transport or missing-target errors settle via the post-fetch read or remain loading/missing.
        } finally {
          source.destroy();
        }
        if (!isLiveQuote() || tombObserved) return;
        slot = await this.deps.repo.readQuoteTarget(ctx.threadId, anchor);
        if (!isLiveQuote() || tombObserved) return;
      }

      // Terminal tomb check: never downgrade a tomb-marked quote back to ready.
      if (tombObserved || ctx.quote?.state === 'missing') return;

      if (slot?.kind === 'missing') {
        ctx.quote = { seq, state: 'missing' };
        this.emitQuote(ctx);
        return;
      }
      if (slot?.kind === 'message') {
        if (slot.message.isDeleted) {
          ctx.quote = { seq, state: 'missing' };
        } else {
          ctx.quote = {
            seq,
            state: 'ready',
            preview: deriveComposerQuotePreview(
              slot.message.contentType,
              slot.message.content,
            ),
          };
        }
        this.emitQuote(ctx);
      }
    } catch {
      // Aborted or closed storage during teardown; ignore late rejection.
    }
  }

  private restoreLinkState(ctx: ActiveContext): void {
    const candidateUrl = firstDetectedUrlInSegments(ctx.segments);
    if (!candidateUrl) {
      this.threadLinks.delete(ctx.threadId);
      ctx.link = IDLE_COMPOSER_LINK_VIEW;
      return;
    }
    const remembered = this.threadLinks.get(ctx.threadId);
    if (remembered && remembered.url === candidateUrl) {
      const existing = this.deps.links.snapshot(remembered.generationId);
      if (existing && existing.expiresAt > this.now()) {
        ctx.link = {
          url: candidateUrl,
          status: existing.status,
          generationId: existing.generationId,
          expiresAt: existing.expiresAt,
          favicon: existing.favicon ?? existing.content?.favicon,
          triggered: true,
        };
        if (existing.status === 'pending' && !existing.polling) {
          this.deps.links.resume(existing);
        }
        this.watchLinkGeneration(ctx, existing.generationId);
        return;
      }
      this.threadLinks.delete(ctx.threadId);
    }
    ctx.link = {
      url: candidateUrl,
      status: 'idle',
      triggered: false,
    };
  }

  private async startLinkGeneration(
    ctx: ActiveContext,
    url: string,
    displayText: string,
    openWhenStarted: boolean,
    requestedGenerationId?: string,
  ): Promise<void> {
    this.resetLinkRuntime(ctx, false);
    ctx.link = {
      url,
      status: 'pending',
      ...(requestedGenerationId ? { generationId: requestedGenerationId } : {}),
      triggered: true,
    };
    this.emitLink(ctx);

    await new Promise<void>((resolve) => {
      const sub = this.deps.links
        .begin$(url, displayText, requestedGenerationId)
        .subscribe({
          next: (state) => {
            if (this.active !== ctx || ctx.abort.signal.aborted || ctx.link.url !== url) {
              resolve();
              return;
            }
            if (
              requestedGenerationId &&
              requestedGenerationId !== state.generationId
            ) {
              this.deps.links.forget(requestedGenerationId);
            }
            this.threadLinks.set(ctx.threadId, {
              url,
              generationId: state.generationId,
            });
            ctx.link = {
              url,
              status: state.status,
              generationId: state.generationId,
              expiresAt: state.expiresAt,
              favicon: state.favicon ?? state.content?.favicon,
              triggered: true,
            };
            this.emitLink(ctx);
            this.watchLinkGeneration(ctx, state.generationId);
            if (openWhenStarted) {
              this.hostSubject.next({
                kind: 'openLinkCard',
                contextId: ctx.contextId,
                url,
                text: displayText,
                generationId: state.generationId,
              });
            }
            resolve();
          },
          error: () => {
            if (this.active === ctx && !ctx.abort.signal.aborted && ctx.link.url === url) {
              ctx.link = {
                url,
                status: 'failed',
                ...(requestedGenerationId
                  ? { generationId: requestedGenerationId }
                  : {}),
                triggered: true,
              };
              this.emitLink(ctx);
            }
            resolve();
          },
        });
      ctx.linkSub = sub;
    });
  }

  private watchLinkGeneration(ctx: ActiveContext, generationId: string): void {
    if (!this.deps.links.observe) return;
    ctx.linkSub?.unsubscribe();
    ctx.linkSub = this.deps.links.observe(generationId).subscribe((view) => {
      if (
        !view ||
        this.active !== ctx ||
        ctx.abort.signal.aborted ||
        ctx.link.generationId !== generationId
      ) {
        return;
      }
      ctx.link = {
        ...ctx.link,
        status: view.status,
        expiresAt: view.expiresAt,
        favicon: view.favicon ?? view.content?.favicon,
      };
      this.emitLink(ctx);
    });
  }

  private resetLinkRuntime(ctx: ActiveContext, forgetGeneration: boolean): void {
    ctx.linkSub?.unsubscribe();
    ctx.linkSub = undefined;
    if (ctx.link.generationId) {
      if (forgetGeneration) this.deps.links.forget(ctx.link.generationId);
      else this.deps.links.pause(ctx.link.generationId);
    }
  }

  private teardownActiveRuntime(ctx: ActiveContext): void {
    ctx.quoteAbort?.abort();
    ctx.quoteAbort = undefined;
    this.resetLinkRuntime(ctx, false);
    ctx.abort.abort();
  }
}

/** Detect the first URL candidate across plain-text segments, treating mention atoms as boundaries. */
function firstDetectedUrlInSegments(
  segments: readonly ComposerSegment[],
): string | null {
  for (const segment of segments) {
    if (segment.kind !== 'text') continue;
    const markers = detectComposerUrls(segment.text);
    if (markers.length > 0) return markers[0]!.href;
  }
  return null;
}
