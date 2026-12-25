import { inject, Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { PLATFORM } from './platform-bridge';
import { KeyboardInsetService } from './keyboard-inset.service';

export interface NativeComposerContext {
  contextId: string;
  threadId: string;
  placeholder: string;
  initialDraft: string;
  canRecord: boolean;
  canUpload: boolean;
  mentionsEnabled: boolean;
  userId: number;
  mentionAllLabel: string;
  quote?: { seq: number; preview: string };
  theme: 'light' | 'dark' | 'system';
}

interface NativeComposerBounds {
  contextId: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export type NativeComposerEvent =
  | {
      contextId: string;
      kind: 'openLinkCard';
      text: string;
      url: string;
    }
  | {
      contextId: string;
      kind: 'interaction';
    }
  | {
      contextId: string;
      kind: 'geometry';
      composerHeightPx: number;
    }
  | {
      contextId: string;
      kind: 'draft';
      text: string;
      selectionStart: number;
      selectionEnd: number;
    }
  | {
      contextId: string;
      kind: 'linkMarkers';
      text: string;
      links: NativeComposerLinkMarker[];
    }
  | {
      contextId: string;
      /** The native composer is actually being destroyed, not temporarily hidden by an overlay. */
      kind: 'destroy';
      text: string;
    }
  | {
      contextId: string;
      kind: 'sendText';
      text: string;
      mentions?: NativeComposerMention[];
    }
  | {
      contextId: string;
      kind: 'cancelQuote';
    }
  | {
      contextId: string;
      kind: 'openContactCard';
    }
  | {
      contextId: string;
      kind: 'pickAttachment';
      source: 'gallery' | 'file';
    }
  | {
      contextId: string;
      kind: 'pasteFiles';
      files: import('./native-upload.service').NativeUploadSelection[];
    }
  | {
      contextId: string;
      kind: 'recording';
      phase: 'started' | 'cancelled' | 'completed' | 'failed';
      durationMs?: number;
      error?: string;
      selection?: import('./native-upload.service').NativeUploadSelection;
    };

interface NativeComposerMention {
  start: number;
  end: number;
  kind: 'user' | 'all';
  id: string;
  label: string;
}

interface NativeComposerLinkMarker {
  href: string;
  start: number;
  end: number;
}

@Injectable({ providedIn: 'root' })
export class NativeComposerService {
  private readonly platform = inject(PLATFORM);
  readonly supported = this.platform.kind === 'android';
  /** Native composer height after its latest completed layout; excludes keyboard and safe-area insets. */
  readonly composerHeight = signal<number | null>(null);
  private readonly eventSubject = new Subject<NativeComposerEvent>();
  /** Synchronous delivery preserves every accepted event, including same-turn draft/send bursts. */
  readonly events$ = this.eventSubject.asObservable();

  private readonly activeState = signal(false);
  /** Whether the native composer currently owns a visible chat surface. Cached geometry may outlive it. */
  readonly active = this.activeState.asReadonly();

  private activeContextId: string | null = null;
  private readonly keyboardInset = inject(KeyboardInsetService);
  private readonly keyboardLayoutOwner = {};

  constructor() {
    if (typeof window === 'undefined') return;
    window.__SOMS_COMPOSER_EVENT__ = (raw: NativeComposerEvent) => {
      if (
        raw?.contextId !== this.activeContextId ||
        this.activeContextId === null
      ) {
        return;
      }
      if (raw.kind === 'geometry') {
        if (
          !Number.isFinite(raw.composerHeightPx) ||
          raw.composerHeightPx < 0
        ) return;
        const composerHeight = Math.trunc(raw.composerHeightPx);
        this.composerHeight.set(composerHeight);
        document.documentElement.style.setProperty(
          '--soms-composer-height',
          `${composerHeight}px`,
        );
        // The split geometry still owns the complete native bottom occupation. Suppress the separate
        // Angular IME transform while the native composer owns the chat so it cannot double-compensate.
        this.keyboardInset.setLayoutOverride(this.keyboardLayoutOwner, 0);
      }
      this.eventSubject.next(raw);
    };
  }

  owns(contextId: string): boolean {
    return this.activeContextId === contextId;
  }

  show(context: NativeComposerContext): void {
    if (!this.supported) return;
    this.activeContextId = context.contextId;
    this.activeState.set(true);
    this.platform.shell.showComposer(JSON.stringify(context));
  }

  setBounds(contextId: string, rect: DOMRectReadOnly): void {
    if (!this.supported || this.activeContextId !== contextId) return;
    this.platform.shell.setComposerBounds(
      JSON.stringify({
        contextId,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      } satisfies NativeComposerBounds),
    );
  }

  update(contextId: string, patch: Record<string, unknown>): void {
    if (!this.supported || this.activeContextId !== contextId) return;
    this.platform.shell.updateComposer(
      JSON.stringify({ contextId, ...patch }),
    );
  }

  refresh(
    contextId: string,
    nextContextId: string,
    patch: Record<string, unknown>,
  ): void {
    if (!this.supported || !this.owns(contextId)) return;
    // Native can report geometry synchronously during updateComposer.
    this.activeContextId = nextContextId;
    this.platform.shell.updateComposer(
      JSON.stringify({
        contextId,
        nextContextId,
        ...patch,
        requestGeometry: true,
      }),
    );
  }

  hide(contextId: string): void {
    if (!this.supported || this.activeContextId !== contextId) return;
    this.hideActive();
  }

  /** Release the native surface at navigation start, before the outgoing pane finishes its lifecycle. */
  hideActive(): void {
    if (!this.supported || this.activeContextId === null) return;
    const contextId = this.activeContextId;
    // Clear ownership before calling native: hideComposer emits a zero-height geometry event
    // synchronously on some WebViews. Reject that event so temporary hides keep the last real measurement.
    this.activeContextId = null;
    this.activeState.set(false);
    this.platform.shell.hideComposer(contextId);
    this.keyboardInset.setLayoutOverride(this.keyboardLayoutOwner, null);
  }

  /** A retained non-friend thread has no composer to restore, so unlike temporary hides its geometry is zero. */
  resetGeometry(): void {
    this.composerHeight.set(0);
    document.documentElement.style.setProperty('--soms-composer-height', '0px');
  }
}
