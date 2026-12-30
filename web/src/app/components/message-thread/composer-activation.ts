import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';
import type { ComposerSegment } from '../../../../../shared/composer-codec';
import type {
  ChatInputComponent,
  ChatSendIntent,
} from '../../lib/chat-input/chat-input.component';
import { uuid } from '../../lib/uuid';
import type { ChatboxActiveInfo } from '../../services/chatbox-activation.service';
import { COMPOSER_ADAPTER } from '../../services/composer/composer-adapter.provider';
import { NativeComposerGeometryService } from '../../services/composer/native-composer-geometry.service';
import {
  IDLE_COMPOSER_LINK_VIEW,
  type ComposerHostEvent,
  type ComposerLinkStatus,
  type ComposerLinkView,
  type ComposerNativePresentationOptions,
  type ComposerQuoteView,
  type ComposerSessionEvent,
  type ComposerSnapshot,
} from '../../services/composer/composer-session.contract';
import type { DialogService } from '../../services/dialog.service';
import { ThemeService } from '../../services/theme.service';
import type { ChatMember } from '../chat-editor/chat-editor.component';
import type {
  ChatSurfaceBinding,
  ChatSurfaceLifecycle,
} from './chat-surface-lifecycle';

type Caller = Signal<ChatboxActiveInfo | null>;

export type ActiveComposerHostEvent = Exclude<
  ComposerHostEvent,
  { readonly kind: 'geometry' | 'draftCommitted' }
>;

export interface ComposerDependencies {
  binding: ChatSurfaceBinding;
  lifecycle: ChatSurfaceLifecycle;
  dialogs: DialogService;
  enabled: boolean;
  retainedHistory: boolean;
  mentionsEnabled: boolean;

  memberSearch: (query: string) => Promise<ChatMember[]>;
  onMediaIntent: (intent: ChatSendIntent) => void;
  onHostEvent: (event: ActiveComposerHostEvent) => void;
  report: (height: number) => void;
}

type Receiver = ComposerDependencies & { info: Caller; contextId: string };

/**
 * One editor and one session binding lifetime per pane, independent of focus.
 * Unbinding, switching threads, disabling, or hiding the workspace routes through a
 * single `adapter.detach(contextId, segments)` exit so live local edits save once.
 * Temporary avoidance leases (dialogs, selection mode, full-screen calls) hide the
 * composer surface without detaching or clearing the active session.
 */
@Injectable()
export class ComposerActivation {
  private readonly adapter = inject(COMPOSER_ADAPTER);
  private readonly nativeGeometry = inject(NativeComposerGeometryService);
  private readonly theme = inject(ThemeService);
  private readonly i18n = inject(TranslocoService);

  readonly isNative = this.adapter.usesNativeSurface;
  readonly composerId = this.adapter.composerId;

  private readonly content = signal<Receiver | null>(null);
  readonly context = this.content.asReadonly();

  private readonly workspaceVisible = signal(false);
  private readonly paneVisible = signal(true);

  /** Offscreen browser tabs keep their live editor and draft attached. */
  setPaneVisible(visible: boolean): void {
    this.paneVisible.set(visible);
  }
  private readonly hidden = signal(true);
  private readonly enabled = signal(false);
  private readonly resizing = signal(false);
  private readonly avoidanceOwners = signal<ReadonlySet<object>>(new Set());

  readonly avoided = computed(() => this.avoidanceOwners().size > 0);
  readonly visible = computed(
    () =>
      this.workspaceVisible() &&
      this.paneVisible() &&
      !this.resizing() &&
      !this.hidden() &&
      !this.avoided(),
  );
  readonly interactive = computed(() => this.visible() && this.enabled());

  readonly quoteView = signal<ComposerQuoteView | null>(null);
  readonly linkView = signal<ComposerLinkView>(IDLE_COMPOSER_LINK_VIEW);

  private bounds?: DOMRectReadOnly;
  private editor?: ChatInputComponent;
  private safeArea?: HTMLElement;
  private nativeHeight?: number;
  private lastHeight?: number;
  // A binding can detach and reattach with the same context UUID.
  private attachment?: { contextId: string; threadId: number };
  private get attachedContextId(): string | null {
    return this.attachment?.contextId ?? null;
  }
  private latestSnapshot: ComposerSnapshot | null = null;
  private readonly abort = () => this.reset();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.reset();
      this.adapter.destroy();
    });

    this.adapter.sessionEvents$
      .pipe(takeUntilDestroyed())
      .subscribe((event) => this.handleSessionEvent(event));

    this.adapter.hostEvents$
      .pipe(takeUntilDestroyed())
      .subscribe((event) => this.handleHostEvent(event));
  }

  /**
   * Acquire a reference-counted avoidance lease. While at least one lease is active,
   * the composer surface hides without unmounting or detaching the active session.
   */
  acquireAvoidance(owner: object = {}): () => void {
    let released = false;
    this.avoidanceOwners.update((prev) => {
      if (prev.has(owner)) return prev;
      const next = new Set(prev);
      next.add(owner);
      return next;
    });
    this.syncNativeVisibility();
    return () => {
      if (released) return;
      released = true;
      this.avoidanceOwners.update((prev) => {
        if (!prev.has(owner)) return prev;
        const next = new Set(prev);
        next.delete(owner);
        return next;
      });
      this.syncNativeVisibility();
    };
  }

  private current(receiver: Receiver | null): receiver is Receiver {
    return (
      !!receiver &&
      receiver === this.context() &&
      !receiver.binding.signal.aborted &&
      receiver.lifecycle.binding === receiver.binding
    );
  }

  mount(safeArea: HTMLElement, editor?: ChatInputComponent): () => void {
    this.safeArea = safeArea;
    this.editor = editor;
    const receiver = this.context();
    if (
      editor &&
      receiver &&
      this.latestSnapshot &&
      this.latestSnapshot.contextId === receiver.contextId
    ) {
      editor.applySnapshot(this.latestSnapshot);
    }
    const observer = new ResizeObserver(() => {
      const id = editor?.contextId();
      if (id) this.measureWeb(id);
      else this.measure(this.context());
    });
    observer.observe(safeArea);
    if (editor) {
      observer.observe(editor.hostElement.nativeElement, { box: 'border-box' });
    }
    return () => {
      observer.disconnect();
      if (this.editor === editor) this.editor = undefined;
      if (this.safeArea === safeArea) this.safeArea = undefined;
    };
  }

  measureWeb(contextId: string): void {
    const receiver = this.context();
    if (receiver?.contextId === contextId) this.measure(receiver);
  }

  private measure(receiver: Receiver | null): void {
    if (
      !this.current(receiver) ||
      !this.safeArea ||
      (this.hidden() && receiver.enabled)
    ) {
      return;
    }
    let height: number;
    if (!receiver.enabled) {
      height = receiver.retainedHistory ? this.safeArea.offsetHeight : 0;
    } else if (this.isNative) {
      if (this.nativeHeight === undefined) return;
      height = this.nativeHeight + this.safeArea.offsetHeight;
    } else {
      if (this.editor?.contextId() !== receiver.contextId) return;
      height = this.editor.measuredHeight(receiver.binding);
      if (!height) return;
    }
    if (height === this.lastHeight) return;
    this.lastHeight = height;
    receiver.report(height);
  }

  apply(info: Caller, deps: ComposerDependencies): void {
    const { binding } = deps;
    if (
      (this.context() !== null && this.context()?.info !== info) ||
      binding.signal.aborted ||
      deps.lifecycle.binding !== binding
    ) {
      return;
    }
    const previous = this.context();
    const sameBinding = previous?.binding === binding;

    if (!sameBinding) {
      this.detachCurrentSession();
      previous?.binding.signal.removeEventListener('abort', this.abort);
      binding.signal.addEventListener('abort', this.abort, { once: true });
      this.nativeHeight = this.lastHeight = undefined;
    }

    const contextId = sameBinding && previous ? previous.contextId : uuid();
    const receiver: Receiver = { ...deps, info, contextId };
    this.content.set(receiver);
    this.enabled.set(deps.enabled);
    this.hidden.set(!deps.enabled);

    if (!deps.enabled) {
      this.detachCurrentSession();
      this.nativeGeometry.setActive(false, true);
      queueMicrotask(() => this.measure(receiver));
      return;
    }

    this.ensureSessionAttached(receiver);
    if (sameBinding && this.attachedContextId === receiver.contextId) {
      void this.adapter
        .updatePresentation(
          receiver.contextId,
          this.presentationOptions(receiver),
        )
        .catch(() => undefined);
    }
    this.syncNativeVisibility();
  }

  private presentationOptions(
    receiver: Receiver,
  ): ComposerNativePresentationOptions {
    return {
      placeholder: this.i18n.translate('chat.messagePlaceholder') || '',
      mentionsEnabled: receiver.mentionsEnabled,
      mentionAllLabel: this.i18n.translate('chat.mentionAll') || '',
      enabled: receiver.enabled,
      theme: this.theme.effective?.() ?? 'light',
    };
  }

  private ensureSessionAttached(receiver: Receiver): void {
    if (!this.workspaceVisible() && this.isNative) {
      return;
    }
    if (
      this.attachedContextId === receiver.contextId &&
      this.attachment?.threadId === receiver.binding.threadId
    ) {
      return;
    }
    this.detachCurrentSession();
    const contextId = receiver.contextId;
    const threadId = receiver.binding.threadId;
    const attachment = { contextId, threadId };
    this.attachment = attachment;
    this.quoteView.set(null);
    this.linkView.set(IDLE_COMPOSER_LINK_VIEW);
    this.latestSnapshot = null;

    void this.adapter
      .attach(contextId, threadId, this.presentationOptions(receiver))
      .then((snapshot) => {
        if (this.attachment !== attachment) return;
        this.applyIncomingSnapshot(snapshot);
        this.syncNativeVisibility();
      }, () => {
        // A failed attach must not suppress a later retry or clear a newer owner.
        if (this.attachment !== attachment) return;
        this.attachment = undefined;
        if (this.isNative) this.nativeGeometry.setActive(false);
      });
  }

  private detachCurrentSession(): void {
    const contextId = this.attachedContextId;
    if (!contextId) return;
    let segments: readonly ComposerSegment[] | undefined;
    if (!this.isNative && this.editor && this.editor.contextId() === contextId) {
      segments = this.editor.getSegments();
    }
    this.attachment = undefined;
    this.latestSnapshot = null;
    this.quoteView.set(null);
    this.linkView.set(IDLE_COMPOSER_LINK_VIEW);
    if (this.isNative) {
      this.nativeGeometry.setActive(false);
      this.adapter.hideNativeSurface(contextId);
    }
    void this.adapter.detach(contextId, segments).catch(() => undefined);
  }

  private syncNativeVisibility(): void {
    if (!this.isNative) return;
    const receiver = this.context();
    const contextId = this.attachedContextId;
    if (!this.current(receiver) || !contextId || receiver.contextId !== contextId) {
      this.nativeGeometry.setActive(false);
      if (contextId) this.adapter.hideNativeSurface(contextId);
      return;
    }
    if (!this.visible() || !this.enabled()) {
      this.nativeGeometry.setActive(false);
      this.adapter.hideNativeSurface(contextId);
      return;
    }
    this.nativeGeometry.setActive(true);
    if (this.bounds) {
      this.adapter.setBounds(contextId, {
        left: this.bounds.left,
        top: this.bounds.top,
        width: this.bounds.width,
        height: this.bounds.height,
      });
    }
  }

  setWorkspaceGeometry(bounds: DOMRectReadOnly, stable: boolean): void {
    this.bounds = bounds;
    const wasResizing = this.resizing();
    this.resizing.set(!stable);
    const receiver = this.context();
    if (!this.current(receiver) || !this.isNative) return;
    if (!stable) {
      if (!wasResizing && this.attachedContextId) {
        this.adapter.hideNativeSurface(this.attachedContextId);
      }
      return;
    }
    if (!this.interactive()) return;
    this.ensureSessionAttached(receiver);
    this.syncNativeVisibility();
  }

  disable(info: Caller): void {
    if (this.context()?.info !== info) return;
    this.enabled.set(false);
    this.detachCurrentSession();
  }

  hide(info: Caller): void {
    if (this.context() && this.context()?.info !== info) return;
    this.enabled.set(false);
    this.hidden.set(true);
    this.detachCurrentSession();
  }

  setWorkspaceVisible(visible: boolean): void {
    if (visible === this.workspaceVisible()) return;
    this.workspaceVisible.set(visible);
    if (!visible) {
      this.detachCurrentSession();
      return;
    }
    const receiver = this.context();
    if (this.current(receiver) && this.enabled()) {
      this.ensureSessionAttached(receiver);
      this.syncNativeVisibility();
    }
  }

  // ---------- Web presenter & Chatbox actions forwarded to session ----------

  onDetectedLinkChange(contextId: string, url: string | null): void {
    if (this.attachedContextId !== contextId) return;
    void this.adapter.setDetectedLink(contextId, url).catch(() => undefined);
  }

  onRequestSend(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): void {
    const receiver = this.context();
    if (
      !this.current(receiver) ||
      receiver.contextId !== contextId ||
      !this.enabled()
    ) {
      return;
    }
    void this.adapter.send(contextId, segments).catch(() => undefined);
  }

  onRequestOpenLinkCard(
    contextId: string,
    segments: readonly ComposerSegment[],
  ): void {
    const receiver = this.context();
    if (
      !this.current(receiver) ||
      receiver.contextId !== contextId ||
      !this.enabled()
    ) {
      return;
    }
    void this.adapter.openLinkCard(contextId, segments).catch(() => undefined);
  }

  retryLinkCard(contextId: string): void {
    if (this.attachedContextId !== contextId) return;
    const segments =
      !this.isNative && this.editor?.contextId() === contextId
        ? this.editor.getSegments()
        : (this.latestSnapshot?.segments ?? []);
    void this.adapter.retryLinkCard(contextId, segments).catch(() => undefined);
  }

  recordLinkGeneration(
    contextId: string,
    url: string,
    generationId: string,
    expiresAt: number,
    status: ComposerLinkStatus,
    favicon?: string,
  ): void {
    if (this.attachedContextId !== contextId) return;
    void this.adapter
      .recordLinkGeneration(
        contextId,
        url,
        generationId,
        expiresAt,
        status,
        favicon,
      )
      .catch(() => undefined);
  }

  completeLinkSend(contextId: string): void {
    if (this.attachedContextId !== contextId) return;
    const segments =
      !this.isNative && this.editor?.contextId() === contextId
        ? this.editor.getSegments()
        : (this.latestSnapshot?.segments ?? []);
    void this.adapter
      .completeLinkSend(contextId, segments)
      .catch(() => undefined);
  }

  setQuote(info: Caller, seq: number): void {
    const receiver = this.context();
    if (
      !this.current(receiver) ||
      receiver.info !== info ||
      !this.enabled() ||
      this.attachedContextId !== receiver.contextId
    ) {
      return;
    }
    void this.adapter
      .setQuote(receiver.contextId, seq)
      .catch(() => undefined);
  }

  onRequestClearQuote(contextId: string): void {
    if (this.attachedContextId !== contextId) return;
    void this.adapter.clearQuote(contextId).catch(() => undefined);
  }

  onRequestActivateQuote(contextId: string): void {
    if (this.attachedContextId !== contextId) return;
    void this.adapter.activateQuote(contextId).catch(() => undefined);
  }

  onMediaIntent(contextId: string, intent: ChatSendIntent): void {
    const receiver = this.context();
    if (
      !this.current(receiver) ||
      receiver.contextId !== contextId ||
      !this.enabled()
    ) {
      return;
    }
    receiver.onMediaIntent(intent);
  }

  append(info: Caller, text: string): void {
    const receiver = this.context();
    if (
      !this.current(receiver) ||
      receiver.info !== info ||
      !this.enabled() ||
      !text
    ) {
      return;
    }
    if (this.isNative) {
      if (this.attachedContextId === receiver.contextId) {
        void this.adapter
          .appendText(receiver.contextId, text)
          .catch(() => undefined);
      }
      return;
    }
    if (this.editor?.contextId() === receiver.contextId) {
      this.editor.appendText(text);
    } else if (this.attachedContextId === receiver.contextId) {
      void this.adapter
        .appendText(receiver.contextId, text)
        .catch(() => undefined);
    }
  }

  private applyIncomingSnapshot(snapshot: ComposerSnapshot): void {
    if (this.attachedContextId !== snapshot.contextId || this.attachment?.threadId !== snapshot.threadId) return;
    this.latestSnapshot = snapshot;
    this.quoteView.set(snapshot.quote);
    this.linkView.set(snapshot.link);
    if (!this.isNative && this.editor?.contextId() === snapshot.contextId) {
      this.editor.applySnapshot(snapshot);
    }
  }

  private handleSessionEvent(event: ComposerSessionEvent): void {
    switch (event.kind) {
      case 'replace':
        this.applyIncomingSnapshot(event.snapshot);
        return;
      case 'quote':
        if (this.attachedContextId !== event.contextId) return;
        this.quoteView.set(event.quote);
        if (this.latestSnapshot) {
          this.latestSnapshot = {
            ...this.latestSnapshot,
            quote: event.quote,
          };
        }
        return;
      case 'link':
        if (this.attachedContextId !== event.contextId) return;
        this.linkView.set(event.link);
        if (this.latestSnapshot) {
          this.latestSnapshot = {
            ...this.latestSnapshot,
            link: event.link,
          };
        }
        return;
      case 'sendRejected':
        return;
    }
  }

  private handleHostEvent(event: ComposerHostEvent): void {
    if (event.kind === 'draftCommitted') {
      return;
    }
    const receiver = this.context();
    if (!this.current(receiver) || event.contextId !== receiver.contextId) {
      return;
    }
    // A send already accepted by the presenter still needs durable admission.
    // UI events, in contrast, must not reach a detached pane.
    if (event.kind === 'admitTextSend') {
      if (event.threadId !== receiver.binding.threadId) return;
    } else if (this.attachedContextId !== event.contextId) return;
    if (event.kind === 'geometry') {
      const height = Math.trunc(event.composerHeightPx);
      if (height > 0) {
        this.nativeHeight = height;
        this.measure(receiver);
      }
      return;
    }
    untracked(() => receiver.onHostEvent(event));
  }

  private reset(): void {
    this.detachCurrentSession();
    this.context()?.binding.signal.removeEventListener('abort', this.abort);
    this.content.set(null);
    this.enabled.set(false);
    this.hidden.set(true);
    this.nativeHeight = this.lastHeight = undefined;
  }
}
