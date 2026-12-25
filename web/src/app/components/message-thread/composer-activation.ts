import { DestroyRef, Injectable, computed, inject, signal, type Signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { ChatInputComponent } from '../../lib/chat-input/chat-input.component';
import { uuid } from '../../lib/uuid';
import { ChatboxActivationService, type ChatboxActiveInfo } from '../../services/chatbox-activation.service';
import { NativeComposerService } from '../../services/native-composer.service';
import { normalizeNativeComposerInput, type ComposerInputEvent } from '../../services/composer-input.contract';
import type { DialogService } from '../../services/dialog.service';
import type { ChatMember } from '../chat-editor/chat-editor.component';
import type { ChatSurfaceBinding, ChatSurfaceLifecycle } from './chat-surface-lifecycle';
import { NativeComposerActivation } from './native-composer-activation';

type Caller = Signal<ChatboxActiveInfo | null>;
export interface ComposerDependencies {
  binding: ChatSurfaceBinding;
  lifecycle: ChatSurfaceLifecycle;
  dialogs: DialogService;
  enabled: boolean;
  retainedHistory: boolean;
  avoided: boolean;
  mentionsEnabled: boolean;

  memberSearch: (query: string) => Promise<ChatMember[]>;
  input: (event: ComposerInputEvent) => void;
  report: (height: number) => void;
}

type Receiver = ComposerDependencies & { info: Caller; contextId: string };

/** One editor and one observation lifetime per Workspace. The active registration
 * is the sole authority; retained editor content does not grant permissions. */
@Injectable()
export class ComposerActivation {
  private readonly activation = inject(ChatboxActivationService);
  private readonly service = inject(NativeComposerService);
  readonly native = new NativeComposerActivation();
  readonly isNative = this.service.supported;
  private readonly content = signal<Receiver | null>(null);
  readonly context = this.content.asReadonly();
  private readonly workspaceVisible = signal(false);
  private readonly hidden = signal(true);
  private readonly enabled = signal(false);
  private readonly resizing = signal(false);
  private bounds?: DOMRectReadOnly;
  readonly visible = computed(() => this.workspaceVisible() && !this.resizing() && !this.hidden() && !this.context()?.avoided);
  readonly interactive = computed(() => this.visible() && this.enabled());
  private editor?: ChatInputComponent;
  private safeArea?: HTMLElement;
  private nativeHeight?: number;
  private lastHeight?: number;
  private readonly abort = () => this.reset();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.reset());
    this.service.events$.pipe(takeUntilDestroyed()).subscribe(event => {
      const receiver = this.context();
      if (!this.current(receiver) || event.contextId !== receiver.contextId) return;
      if (event.kind === 'geometry') {
        const height = Math.trunc(event.composerHeightPx);
        if (height > 0) {
          this.nativeHeight = height;
          this.measure(receiver);
        }
      } else this.input(event.contextId, normalizeNativeComposerInput(event));
    });
  }

  private current(receiver: Receiver | null): receiver is Receiver {
    return !!receiver && receiver === this.context() && this.activation.active() === receiver.info &&
      !receiver.binding.signal.aborted && receiver.lifecycle.binding === receiver.binding;
  }

  /** Resize notifications are hints only. Read the live editor, never a queued entry's size. */
  mount(safeArea: HTMLElement, editor?: ChatInputComponent): () => void {
    this.safeArea = safeArea;
    this.editor = editor;
    const observer = new ResizeObserver(() => {
      const id = editor?.contextId();
      if (id) this.measureWeb(id);
      else this.measure(this.context());
    });
    observer.observe(safeArea);
    if (editor) observer.observe(editor.hostElement.nativeElement, { box: 'border-box' });
    return () => {
      observer.disconnect();
      this.editor = undefined;
      this.safeArea = undefined;
    };
  }

  measureWeb(contextId: string): void {
    const receiver = this.context();
    if (receiver?.contextId === contextId) this.measure(receiver);
  }

  private measure(receiver: Receiver | null): void {
    if (!this.current(receiver) || !this.safeArea || (this.hidden() && receiver.enabled)) return;
    let height: number;
    if (!receiver.enabled) height = receiver.retainedHistory ? this.safeArea.offsetHeight : 0;
    else if (this.isNative) {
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
    if (this.activation.active() !== info || binding.signal.aborted || deps.lifecycle.binding !== binding) return;
    const previous = this.context();
    if (previous?.binding !== binding) {
      previous?.binding.signal.removeEventListener('abort', this.abort);
      binding.signal.addEventListener('abort', this.abort, { once: true });
    }
    const receiver = { ...deps, info, contextId: uuid() };
    this.content.set(receiver);
    this.nativeHeight = this.lastHeight = undefined;
    this.enabled.set(deps.enabled);
    this.hidden.set(!deps.enabled);
    if (!deps.enabled) this.native.release();
    else this.presentNative(receiver);
    if (!deps.enabled) queueMicrotask(() => this.measure(receiver));
  }

  private presentNative(receiver: Receiver): void {
    if (!this.isNative || !this.current(receiver)) return;
    if (!this.visible()) this.native.hide();
    else if (this.enabled() && this.bounds) this.native.apply(receiver.binding, receiver.mentionsEnabled,
      this.bounds, receiver.contextId);
  }

  setWorkspaceGeometry(bounds: DOMRectReadOnly, stable: boolean): void {
    this.bounds = bounds;
    const wasResizing = this.resizing();
    this.resizing.set(!stable);
    const receiver = this.context();
    if (!this.current(receiver) || !this.isNative) return;
    if (!stable) {
      if (!wasResizing) this.native.hide();
      return;
    }
    if (!this.interactive()) return;
    const id = this.native.contextId;
    if (id) this.service.setBounds(id, bounds);
    else this.apply(receiver.info, receiver);
  }

  disable(info: Caller): void {
    if (this.activation.active() !== info) return;
    this.enabled.set(false);
    const id = this.native.contextId;
    if (id !== null) this.service.update(id, { enabled: false });
  }

  hide(info: Caller): void {
    if (this.activation.active() !== info) return;
    this.enabled.set(false);
    this.hidden.set(true);
    this.native.hide();
  }

  setWorkspaceVisible(visible: boolean): void {
    if (visible === this.workspaceVisible()) return;
    this.workspaceVisible.set(visible);
    if (!visible) this.native.hide();
    else {
      const receiver = this.context();
      if (this.current(receiver) && this.isNative && this.enabled()) this.apply(receiver.info, receiver);
    }
  }

  input(contextId: string, event: ComposerInputEvent): void {
    const receiver = this.context();
    if (this.current(receiver) && receiver.contextId === contextId && this.enabled()) receiver.input(event);
  }

  append(info: Caller, text: string): void {
    const receiver = this.context();
    if (!this.current(receiver) || receiver.info !== info || !this.enabled()) return;
    if (this.isNative) this.native.draft.append(text);
    else this.editor?.appendText(text);
  }

  private reset(): void {
    this.context()?.binding.signal.removeEventListener('abort', this.abort);
    this.content.set(null);
    this.enabled.set(false);
    this.hidden.set(true);
    this.nativeHeight = this.lastHeight = undefined;
    this.native.release();
  }
}
