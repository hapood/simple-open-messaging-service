import { EnvironmentInjector, inject, Injectable } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { ClientStorage } from '../client-storage';
import { ComposerDraftService } from '../composer-draft.service';
import { LinkCardGenerationService } from '../link-card-generation.service';
import { MessageRepository } from '../message-repository.service';
import { MsgService } from '../message.service';
import { SessionLifecycleService } from '../session-lifecycle.service';
import type {
  ComposerBounds,
  ComposerLinkStatus,
  ComposerNativePresentationOptions,
  ComposerSnapshot,
  PlatformComposer,
} from './composer-session.contract';
import { TsComposerSession } from './ts-composer-session';
import type { ComposerSegment } from '../../../../../shared/composer-codec';

@Injectable({ providedIn: 'root' })
export class BrowserComposerAdapter implements PlatformComposer {
  private readonly session: TsComposerSession;

  get composerId(): string { return this.session.composerId; }
  readonly usesNativeSurface = false;

  destroy(): void { this.session.destroy(); }
  readonly sessionEvents$;
  readonly hostEvents$;

  constructor() {
    const drafts = inject(ComposerDraftService);
    const repo = inject(MessageRepository);
    const transport = inject(MsgService);
    const storage = inject(ClientStorage);
    const links = inject(LinkCardGenerationService);
    const sessionLifecycle = inject(SessionLifecycleService);
    const injector = inject(EnvironmentInjector);

    this.session = new TsComposerSession({
      drafts,
      repo,
      transport,
      tombs$: storage.tombstoneCommitted$,
      links: {
        begin$: (url, text, generationId) => links.begin$(url, text, generationId),
        resume: (gen) => links.resume(gen),
        forget: (id) => links.forget(id),
        pause: (id) => links.pause(id),
        snapshot: (id) => links.snapshot(id),
        observe: (id) => toObservable(links.state(id), { injector }),
      },
      sessionLifecycle,
    });
    this.sessionEvents$ = this.session.sessionEvents$;
    this.hostEvents$ = this.session.hostEvents$;
  }

  attach(
    contextId: string,
    threadId: number,
    presentation?: ComposerNativePresentationOptions,
  ): Promise<ComposerSnapshot> {
    return this.session.attach(contextId, threadId, presentation);
  }

  updatePresentation(
    contextId: string,
    patch: Partial<ComposerNativePresentationOptions>,
  ): Promise<void> {
    return this.session.updatePresentation(contextId, patch);
  }

  setBounds(contextId: string, bounds: ComposerBounds): void {
    this.session.setBounds(contextId, bounds);
  }

  hideNativeSurface(contextId: string): void {
    this.session.hideNativeSurface(contextId);
  }

  setDetectedLink(contextId: string, url: string | null): Promise<void> {
    return this.session.setDetectedLink(contextId, url);
  }

  openLinkCard(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<void> {
    return this.session.openLinkCard(contextId, segments);
  }

  retryLinkCard(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<void> {
    return this.session.retryLinkCard(contextId, segments);
  }

  recordLinkGeneration(
    contextId: string,
    url: string,
    generationId: string,
    expiresAt: number,
    status: ComposerLinkStatus,
    favicon?: string,
  ): Promise<void> {
    return this.session.recordLinkGeneration(
      contextId,
      url,
      generationId,
      expiresAt,
      status,
      favicon,
    );
  }

  completeLinkSend(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<boolean> {
    return this.session.completeLinkSend(contextId, segments);
  }

  setQuote(contextId: string, seq: number): Promise<void> {
    return this.session.setQuote(contextId, seq);
  }

  clearQuote(contextId: string): Promise<void> {
    return this.session.clearQuote(contextId);
  }

  activateQuote(contextId: string): Promise<void> {
    return this.session.activateQuote(contextId);
  }

  appendText(contextId: string, text: string): Promise<void> {
    return this.session.appendText(contextId, text);
  }

  send(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<'sent' | 'empty' | 'rejected'> {
    return this.session.send(contextId, segments);
  }

  detach(
    contextId: string,
    segments?: readonly ComposerSegment[],
  ): Promise<boolean> {
    return this.session.detach(contextId, segments);
  }
}
