import { DestroyRef, inject, Injectable } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import type { ComposerSegment } from '../../../../../shared/composer-codec';
import { ComposerDraftService } from '../composer-draft.service';
import { PLATFORM } from '../platform-bridge';
import { uuid } from '../../lib/uuid';
import { listenEvent, tauriInvoke } from '../platform/internal/native-ipc';
import type {
  ComposerBounds,
  ComposerHostEvent,
  ComposerLinkStatus,
  ComposerNativePresentationOptions,
  ComposerSessionEvent,
  ComposerSnapshot,
  PlatformComposer,
} from './composer-session.contract';

@Injectable({ providedIn: 'root' })
class NativeComposerEvents {
  private readonly drafts = inject(ComposerDraftService);

  // Android panes share one OS input surface. Finish the outgoing detach
  // before the incoming pane attaches, even across different adapter UUIDs.
  readonly surfaceQueue = { tail: Promise.resolve() };
  private readonly sessionSubject = new Subject<ComposerSessionEvent>();
  private readonly hostSubject = new Subject<ComposerHostEvent>();
  readonly sessionEvents$: Observable<ComposerSessionEvent> =
    this.sessionSubject.asObservable();
  readonly hostEvents$: Observable<ComposerHostEvent> =
    this.hostSubject.asObservable();

  constructor() {
    let unlistenSession: (() => void) | undefined;
    let unlistenHost: (() => void) | undefined;
    let disposed = false;

    void listenEvent<ComposerSessionEvent>(
      'native-composer-session',
      ({ payload }) => {
        if (!disposed) this.sessionSubject.next(payload);
      },
    )
      .then((stop) => {
        if (disposed) stop();
        else unlistenSession = stop;
      })
      .catch(() => undefined);

    void listenEvent<ComposerHostEvent>('native-composer-host', ({ payload }) => {
      if (disposed) return;
      if (payload.kind === 'draftCommitted') {
        void this.drafts.refreshFromStorage();
      }
      this.hostSubject.next(payload);
    })
      .then((stop) => {
        if (disposed) stop();
        else unlistenHost = stop;
      })
      .catch(() => undefined);

    inject(DestroyRef).onDestroy(() => {
      disposed = true;
      unlistenSession?.();
      unlistenHost?.();
      this.sessionSubject.complete();
      this.hostSubject.complete();
    });
  }

}

/** One RPC identity per pane. The event transport is shared; receivers filter by context UUID. */
@Injectable({ providedIn: 'root' })
export class NativeComposerAdapter implements PlatformComposer {
  private readonly events = inject(NativeComposerEvents);
  private readonly drafts = inject(ComposerDraftService);
  readonly usesNativeSurface = inject(PLATFORM).kind === 'android';
  readonly composerId = uuid();
  readonly sessionEvents$ = this.events.sessionEvents$;
  readonly hostEvents$ = this.events.hostEvents$;
  private readonly queue = this.usesNativeSurface ? this.events.surfaceQueue : { tail: Promise.resolve() };
  private disposed = false;
  private started = false;

  private invoke<T = void>(command: string, args: Record<string, unknown>): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('Composer destroyed'));
    const result = this.queue.tail.then(() => tauriInvoke<T>(command, { ...args, composerId: this.composerId }));
    // A failed command must not block a later detach or terminal destroy.
    this.queue.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  destroy(): void {
    if (this.disposed) return;
    if (this.started) void this.invoke('native_composer_destroy', {});
    this.disposed = true;
  }

  attach(
    contextId: string,
    threadId: number,
    presentation?: ComposerNativePresentationOptions,
  ): Promise<ComposerSnapshot> {
    this.started = true;
    return this.invoke<ComposerSnapshot>('native_composer_attach', {
      contextId,
      threadId,
      presentation: presentation ?? null,
    });
  }

  updatePresentation(
    contextId: string,
    patch: Partial<ComposerNativePresentationOptions>,
  ): Promise<void> {
    return this.invoke('native_composer_update_presentation', {
      contextId,
      patch,
    });
  }

  setBounds(contextId: string, bounds: ComposerBounds): void {
    void this.invoke('native_composer_set_bounds', {
      contextId,
      bounds,
    }).catch(() => undefined);
  }

  hideNativeSurface(contextId: string): void {
    void this.invoke('native_composer_hide_surface', {
      contextId,
    }).catch(() => undefined);
  }

  setDetectedLink(contextId: string, url: string | null): Promise<void> {
    return this.invoke('native_composer_set_detected_link', {
      contextId,
      url,
    });
  }

  openLinkCard(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<void> {
    return this.invoke('native_composer_open_link_card', {
      contextId,
      segments,
    });
  }

  retryLinkCard(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<void> {
    return this.invoke('native_composer_retry_link_card', {
      contextId,
      segments,
    });
  }

  recordLinkGeneration(
    contextId: string,
    url: string,
    generationId: string,
    expiresAt: number,
    status: ComposerLinkStatus,
    favicon?: string,
  ): Promise<void> {
    return this.invoke('native_composer_record_link_generation', {
      contextId,
      url,
      generationId,
      expiresAt,
      status,
      favicon: favicon ?? null,
    });
  }

  completeLinkSend(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<boolean> {
    return this.invoke<boolean>('native_composer_complete_link_send', {
      contextId,
      segments,
    });
  }

  setQuote(contextId: string, seq: number): Promise<void> {
    return this.invoke('native_composer_set_quote', {
      contextId,
      seq,
    });
  }

  clearQuote(contextId: string): Promise<void> {
    return this.invoke('native_composer_clear_quote', {
      contextId,
    });
  }

  activateQuote(contextId: string): Promise<void> {
    return this.invoke('native_composer_activate_quote', {
      contextId,
    });
  }

  appendText(contextId: string, text: string): Promise<void> {
    return this.invoke('native_composer_append_text', {
      contextId,
      text,
    });
  }

  send(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<'sent' | 'empty' | 'rejected'> {
    return this.invoke<'sent' | 'empty' | 'rejected'>('native_composer_send', {
      contextId,
      segments,
    });
  }

  async detach(
    contextId: string,
    segments?: readonly ComposerSegment[],
  ): Promise<boolean> {
    const committed = await this.invoke<boolean>('native_composer_detach', {
      contextId,
      segments: segments ?? null,
    });
    if (committed) {
      await this.drafts.refreshFromStorage();
    }
    return committed;
  }
}
