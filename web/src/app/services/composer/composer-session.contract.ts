import type { Observable } from 'rxjs';
import type { ComposerSegment } from '../../../../../shared/composer-codec';
import type { MessagePreviewPresentation } from '../../../../../shared/message-preview';
import type { NativeUploadSelection } from '../native-upload.service';

export type ComposerQuoteView =
  | { readonly seq: number; readonly state: 'loading' }
  | {
      readonly seq: number;
      readonly state: 'ready';
      readonly preview: MessagePreviewPresentation;
    }
  | { readonly seq: number; readonly state: 'missing' };

export type ComposerLinkStatus = 'idle' | 'pending' | 'succeeded' | 'failed';

export interface ComposerLinkView {
  readonly url: string | null;
  readonly status: ComposerLinkStatus;
  readonly generationId?: string;
  readonly expiresAt?: number;
  readonly favicon?: string;
  readonly triggered: boolean;
}

export const IDLE_COMPOSER_LINK_VIEW: ComposerLinkView = Object.freeze({
  url: null,
  status: 'idle',
  triggered: false,
});

export interface ComposerSnapshot {
  readonly contextId: string;
  readonly threadId: number;
  readonly segments: readonly ComposerSegment[];
  readonly quote: ComposerQuoteView | null;
  readonly link: ComposerLinkView;
}

export type ComposerSendRejectReason = 'quote-missing';

export type ComposerSessionEvent =
  | { readonly kind: 'replace'; readonly snapshot: ComposerSnapshot }
  | {
      readonly kind: 'quote';
      readonly contextId: string;
      readonly quote: ComposerQuoteView | null;
    }
  | {
      readonly kind: 'link';
      readonly contextId: string;
      readonly link: ComposerLinkView;
    }
  | {
      readonly kind: 'sendRejected';
      readonly contextId: string;
      readonly reason: ComposerSendRejectReason;
    };

export type ComposerHostEvent =
  | {
      readonly kind: 'geometry';
      readonly contextId: string;
      readonly composerHeightPx: number;
    }
  | { readonly kind: 'interaction'; readonly contextId: string }
  | {
      readonly kind: 'openLinkCard';
      readonly contextId: string;
      readonly url: string;
      readonly text: string;
      readonly generationId?: string;
    }
  | {
      readonly kind: 'pickAttachment';
      readonly contextId: string;
      readonly source: 'gallery' | 'file';
    }
  | { readonly kind: 'pickContact'; readonly contextId: string }
  | {
      readonly kind: 'confirmPaste';
      readonly contextId: string;
      readonly files: readonly NativeUploadSelection[];
    }
  | {
      readonly kind: 'jumpToQuote';
      readonly contextId: string;
      readonly seq: number;
    }
  | {
      readonly kind: 'sendRejected';
      readonly contextId: string;
      readonly reason: ComposerSendRejectReason;
    }
  | {
      readonly kind: 'admitTextSend';
      readonly sessionId: string | null;
      readonly contextId: string;
      readonly threadId: number;
      readonly clientMessageId: string;
      readonly canonicalText: string;
      readonly quoteSeq?: number;
    }
  | {
      readonly kind: 'draftCommitted';
      readonly sessionId: string | null;
      readonly threadId: number;
    };

export interface ComposerNativePresentationOptions {
  readonly placeholder: string;
  readonly mentionsEnabled: boolean;
  readonly mentionAllLabel: string;
  readonly enabled: boolean;
  readonly theme: 'light' | 'dark' | 'system';
}

export interface ComposerBounds {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Unified platform composer capability exposed via PlatformBridge / ComposerSessionPort.
 * Typing, deletion and cursor movement stay local to the presenter buffer; only coarse
 * lifecycle, link, quote, send and detach transitions cross this boundary. */
export interface PlatformComposer {
  /** Stable pane identity across binding changes and workspace collapse. */
  readonly composerId: string;
  /** True when an OS-native overlay owns the composer UI (Android); false when Web renders `<app-chat-input>`. */
  readonly usesNativeSurface: boolean;
  /** Session state updates pushed to the active Web presenter (Browser & Desktop). */
  readonly sessionEvents$: Observable<ComposerSessionEvent>;
  /** Host-level requests pushed to the active Chatbox / Workspace / Admission coordinator. */
  readonly hostEvents$: Observable<ComposerHostEvent>;

  attach(
    contextId: string,
    threadId: number,
    presentation?: ComposerNativePresentationOptions,
  ): Promise<ComposerSnapshot>;
  updatePresentation(
    contextId: string,
    patch: Partial<ComposerNativePresentationOptions>,
  ): Promise<void>;
  setBounds(contextId: string, bounds: ComposerBounds): void;
  hideNativeSurface(contextId: string): void;

  /** Debounced (500 ms) URL candidate change from the local editor buffer. */
  setDetectedLink(contextId: string, url: string | null): Promise<void>;
  openLinkCard(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<void>;
  retryLinkCard(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<void>;
  recordLinkGeneration(
    contextId: string,
    url: string,
    generationId: string,
    expiresAt: number,
    status: ComposerLinkStatus,
    favicon?: string,
  ): Promise<void>;
  completeLinkSend(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<boolean>;

  setQuote(contextId: string, seq: number): Promise<void>;
  clearQuote(contextId: string): Promise<void>;
  activateQuote(contextId: string): Promise<void>;

  appendText(contextId: string, text: string): Promise<void>;
  send(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): Promise<'sent' | 'empty' | 'rejected'>;
  /** Terminal release after the last detach, never on focus loss. */
  destroy(): void;
  /** Single save exit on session replacement or workspace collapse. */
  detach(
    contextId: string,
    segments?: readonly ComposerSegment[],
  ): Promise<boolean>;
}
