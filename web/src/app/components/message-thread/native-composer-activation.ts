import { inject, untracked } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { ComposerDraftService } from '../../services/composer-draft.service';
import { LinkCardGenerationService } from '../../services/link-card-generation.service';
import { NativeComposerService } from '../../services/native-composer.service';
import { SessionStateService } from '../../services/session-state.service';
import { ThemeService } from '../../services/theme.service';
import type { ChatSurfaceBinding } from './chat-surface-lifecycle';
import { NativeComposerDraftController } from './native-composer-draft.controller';


/** A binding retains its draft across temporary hides. Only a visible native
 * presentation owns a bridge context, and each new presentation gets a fresh ID. */
export class NativeComposerActivation {
  private readonly native = inject(NativeComposerService);
  private readonly session = inject(SessionStateService);
  private readonly theme = inject(ThemeService);
  private readonly i18n = inject(TranslocoService);
  readonly draft = new NativeComposerDraftController(
    inject(ComposerDraftService),
    inject(LinkCardGenerationService),
  );

  private binding?: ChatSurfaceBinding;
  private id: string | null = null;
  private readonly abort = () => this.release();

  get contextId(): string | null {
    return this.id !== null && this.native.owns(this.id) ? this.id : null;
  }

  get threadId(): number | null {
    return this.binding?.threadId ?? null;
  }

  apply(
    binding: ChatSurfaceBinding,
    mentionsEnabled: boolean,
    bounds: DOMRectReadOnly,
    id: string,
  ): void {
    if (!this.native.supported || binding.signal.aborted) return;
    if (this.id !== null && !this.native.owns(this.id)) return;
    if (this.binding !== binding) {
      // A visible successor replaces the native view in place. Calling hide
      // first would dismiss the IME and start an unnecessary exit animation.
      this.id = null;
      this.release();
      this.binding = binding;
      binding.signal.addEventListener('abort', this.abort, { once: true });
      untracked(() => this.draft.open(binding.threadId));
    }
    const contextId = this.contextId;
    const settings = {
      mentionsEnabled,
      mentionAllLabel: this.i18n.translate('chat.mentionAll'),
      placeholder: this.i18n.translate('chat.messagePlaceholder'),
      theme: this.theme.effective(),
    };
    this.id = id;
    if (contextId !== null) {
      this.native.refresh(contextId, id, { ...settings, enabled: true });
      this.native.setBounds(id, bounds);
      return;
    }
    this.native.show({
      version: 1,
      contextId: id,
      threadId: String(binding.threadId),
      userId: this.session.account()?.userId ?? 0,
      initialDraft: untracked(this.draft.text),
      canRecord: true,
      canUpload: true,
      ...settings,
    });
    this.native.setBounds(id, bounds);
  }

  hide(): void {
    const id = this.id;
    this.id = null;
    if (id !== null) this.native.hide(id);
  }

  release(): void {
    if (!this.binding) return;
    this.binding.signal.removeEventListener('abort', this.abort);
    this.binding = undefined;
    this.hide();
    this.draft.reset();
  }
}
