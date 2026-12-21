import { inject, Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { PLATFORM } from './platform-bridge';
import { KeyboardInsetService } from './keyboard-inset.service';

export interface NativeComposerContext {
  version: 1;
  contextId: number;
  threadId: string;
  placeholder: string;
  initialDraft: string;
  sending: boolean;
  canRecord: boolean;
  canUpload: boolean;
  mentionsEnabled: boolean;
  userId: number;
  mentionAllLabel: string;
  quote?: { seq: number; preview: string };
  theme: 'light' | 'dark' | 'system';
}

interface NativeComposerBounds {
  version: 1;
  contextId: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export type NativeComposerEvent =
  | {
      version: 1;
      contextId: number;
      sequence: number;
      kind: 'openLinkCard';
      text: string;
      url: string;
    }
  | {
      version: 1;
      contextId: number;
      sequence: number;
      kind: 'interaction';
    }
  | {
      version: 1;
      contextId: number;
      sequence: number;
      kind: 'geometry';
      composerHeightPx: number;
    }
  | {
      version: 1;
      contextId: number;
      sequence: number;
      kind: 'draft';
      text: string;
      selectionStart: number;
      selectionEnd: number;
    }
  | {
      version: 1;
      contextId: number;
      sequence: number;
      kind: 'linkMarkers';
      text: string;
      links: NativeComposerLinkMarker[];
    }
  | {
      version: 1;
      contextId: number;
      sequence: number;
      /** The native composer is actually being destroyed, not temporarily hidden by an overlay. */
      kind: 'destroy';
      text: string;
    }
  | {
      version: 1;
      contextId: number;
      sequence: number;
      kind: 'sendText';
      actionId: number;
      text: string;
      mentions?: NativeComposerMention[];
    }
  | {
      version: 1;
      contextId: number;
      sequence: number;
      kind: 'cancelQuote';
    }
  | {
      version: 1;
      contextId: number;
      sequence: number;
      kind: 'pickAttachment';
      actionId: number;
      source: 'gallery' | 'file';
    }
  | {
      version: 1;
      contextId: number;
      sequence: number;
      kind: 'pasteFiles';
      files: import('./native-upload.service').NativeUploadSelection[];
    }
  | {
      version: 1;
      contextId: number;
      sequence: number;
      kind: 'recording';
      phase: 'started' | 'cancelled' | 'completed' | 'failed';
      actionId: number;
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
  private lastSequence = 0;

  private readonly activeState = signal(false);
  /** Whether the native composer currently owns a visible chat surface. Cached geometry may outlive it. */
  readonly active = this.activeState.asReadonly();

  private activeContextId: number | null = null;
  private readonly keyboardInset = inject(KeyboardInsetService);
  private readonly keyboardLayoutOwner = {};

  constructor() {
    if (typeof window === 'undefined') return;
    window.__SOMS_COMPOSER_EVENT__ = (raw: NativeComposerEvent) => {
      if (
        raw?.version !== 1 ||
        raw.contextId !== this.activeContextId ||
        this.activeContextId === null ||
        !Number.isSafeInteger(raw.sequence) ||
        raw.sequence <= this.lastSequence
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
      this.lastSequence = raw.sequence;
      this.eventSubject.next(raw);
    };
  }

  show(context: NativeComposerContext): void {
    if (!this.supported) return;
    // showComposer starts a new native sequence, including re-showing a retained context.
    this.lastSequence = 0;
    this.activeContextId = context.contextId;
    this.activeState.set(true);
    this.platform.shell.showComposer(JSON.stringify(context));
  }

  setBounds(contextId: number, rect: DOMRectReadOnly): void {
    if (!this.supported || this.activeContextId !== contextId) return;
    this.platform.shell.setComposerBounds(
      JSON.stringify({
        version: 1,
        contextId,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      } satisfies NativeComposerBounds),
    );
  }

  update(contextId: number, patch: Record<string, unknown>): void {
    if (!this.supported || this.activeContextId !== contextId) return;
    this.platform.shell.updateComposer(
      JSON.stringify({ version: 1, contextId, ...patch }),
    );
  }

  acknowledge(actionId: number, accepted: boolean): void {
    if (!this.supported) return;
    this.platform.shell.acknowledgeComposerAction(actionId, accepted);
  }

  hide(contextId: number): void {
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
