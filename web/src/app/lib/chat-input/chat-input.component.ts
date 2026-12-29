import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  HostListener,
  inject,
  input,
  OnDestroy,
  output,
  signal,
  untracked,
  viewChild,
  ViewEncapsulation,
} from '@angular/core';
import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import {
  COMPOSER_POLICY,
  hasNonWhitespaceSegments,
  type ComposerSegment,
} from '../../../../../shared/composer-codec';
import {
  ChatEditorComponent,
  type ChatMember,
  type ComposerLinkMarker,
} from '../../components/chat-editor/chat-editor.component';
import {
  AppIconType,
  IconComponent,
} from '../../components/icon/icon.component';
import type {
  ChatSurfaceBinding,
  ChatSurfaceLifecycle,
} from '../../components/message-thread/chat-surface-lifecycle';
import { previewPresentation } from '../../components/thread-list/preview-presentation';
import { PreventFocusStealDirective } from '../../directives/prevent-focus-steal.directive';
import {
  IDLE_COMPOSER_LINK_VIEW,
  type ComposerLinkView,
  type ComposerQuoteView,
  type ComposerSnapshot,
} from '../../services/composer/composer-session.contract';
import { PopupType } from '../../services/dialog-contracts';
import { DialogService } from '../../services/dialog.service';
import type { LinkCardContent } from '../../services/link-card-generation.service';
import type { ContactCardPreview } from '../../services/model';
import {
  NativeUploadService,
  type NativeUploadSelection,
} from '../../services/native-upload.service';
import { injectPlatform } from '../../services/platform-bridge';
import { ToastService } from '../../services/toast.service';
import { EmojiPickerComponent } from './emoji-picker.component';
import { VoiceRecorderController } from './voice-recorder.controller';

/**
 * Structured media/card/paste intent emitted directly by the Web composer presenter.
 * Text sends, link card generation, quote lifecycle, and draft persistence are owned by ComposerSession.
 */
export type ChatSendIntent =
  | { kind: 'text'; text: string; quoteSeq?: number }
  | { kind: 'image'; files: readonly File[] }
  | { kind: 'file'; files: readonly File[] }
  | { kind: 'native-files'; files: readonly NativeUploadSelection[] }
  | { kind: 'link'; generationId: string; content: LinkCardContent }
  | ({ kind: 'contact' } & ContactCardPreview)
  | { kind: 'paste'; text: string; files: readonly File[] }
  | { kind: 'audio'; blob: Blob; duration: number; mimeType: string };

/**
 * Pure presentation Web chat composer (Browser/PWA and Tauri Desktop).
 *
 * Owns only local editing chrome: Tiptap editor buffer, EmojiPickerComponent, VoiceRecorderController,
 * isomorphic text-only quote preview bar, attachment drawer, and 500ms URL candidate debouncing.
 * Never reads or writes storage directly and never emits per-keystroke events across the session boundary.
 */
@Component({
  selector: 'app-chat-input',
  imports: [
    ChatEditorComponent,
    EmojiPickerComponent,
    PreventFocusStealDirective,
    IconComponent,
    TranslocoModule,
  ],
  templateUrl: './chat-input.component.html',
  styleUrl: './chat-input.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class ChatInputComponent implements OnDestroy {
  private readonly platform = injectPlatform();
  readonly AppIconType = AppIconType;
  private readonly nativeUploads = inject(NativeUploadService);
  private readonly toast = inject(ToastService);
  private readonly transloco = inject(TranslocoService);

  readonly memberSearch = input<
    ((query: string) => Promise<ChatMember[]>) | undefined
  >();
  readonly mentionsEnabled = input(false);
  readonly placeholder = input('');
  readonly threadId = input<number>();
  readonly enabled = input(true);
  readonly lifecycle = input<ChatSurfaceLifecycle>();
  readonly active = input.required<() => boolean>();
  readonly compact = input(false);
  readonly contextId = input<string>();
  readonly dialogs = input<DialogService>();
  readonly quoteView = input<ComposerQuoteView | null>(null);
  readonly linkView = input<ComposerLinkView>(IDLE_COMPOSER_LINK_VIEW);

  readonly detectedLinkChange = output<{
    contextId: string;
    url: string | null;
  }>();
  readonly requestSend = output<{
    contextId: string;
    segments: readonly ComposerSegment[];
  }>();
  readonly requestOpenLinkCard = output<{
    contextId: string;
    segments: readonly ComposerSegment[];
  }>();
  readonly requestClearQuote = output<{ contextId: string }>();
  readonly requestActivateQuote = output<{ contextId: string }>();
  readonly mediaIntent = output<{
    contextId: string;
    intent: ChatSendIntent;
  }>();

  private readonly defaultDialogs = inject(DialogService);
  private get route(): DialogService {
    return this.dialogs() ?? this.defaultDialogs;
  }

  readonly interactive = signal(false);
  private boundContext?: ChatSurfaceBinding;
  private imagePickerBinding?: ChatSurfaceBinding;
  private filePickerBinding?: ChatSurfaceBinding;

  readonly hostElement = inject(ElementRef<HTMLElement>);

  measuredHeight(binding: ChatSurfaceBinding): number {
    return this.boundContext === binding && !binding.signal.aborted
      ? this.hostElement.nativeElement.offsetHeight
      : 0;
  }

  private readonly editor = viewChild(ChatEditorComponent);
  private readonly emojiPicker = viewChild(EmojiPickerComponent);
  private readonly inputBar =
    viewChild<ElementRef<HTMLFormElement>>('inputBar');
  private readonly attachInput =
    viewChild<ElementRef<HTMLInputElement>>('attachInput');
  private readonly fileInput =
    viewChild<ElementRef<HTMLInputElement>>('fileInput');
  private readonly recordCancelTarget =
    viewChild<ElementRef<HTMLElement>>('recordCancelTarget');

  readonly emojiOpen = signal(false);
  readonly attachOpen = signal(false);

  private linkTimer?: ReturnType<typeof setTimeout>;
  private pendingLinkUrl: string | null = null;
  private lastReportedLinkUrl: string | null = null;
  private pendingSnapshot: ComposerSnapshot | null = null;

  readonly hasDraft = computed(() => {
    const ed = this.editor();
    if (!ed) return false;
    ed.editRevision();
    return !ed.isEmpty();
  });

  readonly showSendGlyph = computed(
    () =>
      this.hasDraft() && !this.voice.micArmed() && !this.voice.recording(),
  );

  readonly linkUrl = computed(() => this.linkView().url);
  readonly linkState = computed(() => this.linkView().status);
  readonly linkFavicon = computed(() =>
    this.platform.mediaUrl.assetUrl(this.linkView().favicon),
  );

  readonly quoteSummaryText = computed(() => {
    const quote = this.quoteView();
    if (!quote) return '';
    if (quote.state === 'loading') {
      return this.transloco.translate('chat.quoteLoading');
    }
    if (quote.state === 'missing') {
      return this.transloco.translate('chat.quoteMissing');
    }
    return previewPresentation(
      0,
      quote.preview,
      (key, params) => this.transloco.translate(key, params),
      'LIVE',
    );
  });

  readonly voice = new VoiceRecorderController({
    hasDraft: () => this.hasDraft(),
    onSendTap: () => this.triggerSend(),
    onPrepareRecord: () => {
      this.closeEmoji();
      this.closeAttach();
      this.editor()?.blur();
    },
    onRecorded: (clip) => {
      this.emitMediaIntent({
        kind: 'audio',
        blob: clip.blob,
        duration: clip.duration,
        mimeType: clip.mimeType,
      });
    },
  });

  readonly attachEntries = [
    {
      kind: 'action',
      key: 'photo',
      labelKey: 'chat.sendPhoto',
      icon: AppIconType.IMAGE,
    },
    {
      kind: 'action',
      key: 'file',
      labelKey: 'chat.sendFile',
      icon: AppIconType.FILE,
    },
    {
      kind: 'action',
      key: 'contact',
      labelKey: 'contactCard.send',
      icon: AppIconType.FRIEND_REQUESTS,
    },
  ] as const;

  constructor() {
    effect((onCleanup) => {
      const lifecycle = this.lifecycle();
      if (!lifecycle) return;
      const subscription = lifecycle.state$.subscribe((state) =>
        untracked(() => {
          this.interactive.set(
            state.phase === 'bound' && this.active()() && this.enabled(),
          );
          this.synchronizeBinding(
            state.phase === 'bound' ? state.binding : undefined,
          );
        }),
      );
      onCleanup(() => subscription.unsubscribe());
    });
    effect(() => {
      const lifecycle = this.lifecycle();
      const enabled = this.enabled();
      const active = this.active()();
      const editor = this.editor();
      const state = lifecycle?.state();
      untracked(() => {
        this.interactive.set(state?.phase === 'bound' && active && enabled);
        this.synchronizeBinding(
          state?.phase === 'bound' ? state.binding : undefined,
        );
        if (editor && this.pendingSnapshot) {
          const snap = this.pendingSnapshot;
          if (snap.contextId === this.contextId()) {
            this.pendingSnapshot = null;
            this.applySnapshotToEditor(editor, snap);
          }
        }
      });
    });
  }

  private synchronizeBinding(binding: ChatSurfaceBinding | undefined): void {
    if (this.boundContext !== binding) {
      this.resetLocalTransientState();
      if (binding?.signal.aborted) return;
      this.boundContext = binding;
    }
  }

  /** Apply an authoritative session snapshot (`attach` or `replace`) into the local editor buffer. */
  applySnapshot(snapshot: ComposerSnapshot): void {
    clearTimeout(this.linkTimer);
    this.pendingLinkUrl = snapshot.link.url;
    this.lastReportedLinkUrl = snapshot.link.url;
    const editor = this.editor();
    if (!editor) {
      this.pendingSnapshot = snapshot;
      return;
    }
    this.pendingSnapshot = null;
    this.applySnapshotToEditor(editor, snapshot);
  }

  private applySnapshotToEditor(
    editor: ChatEditorComponent,
    snapshot: ComposerSnapshot,
  ): void {
    clearTimeout(this.linkTimer);
    this.pendingLinkUrl = snapshot.link.url;
    this.lastReportedLinkUrl = snapshot.link.url;
    editor.setSegments(snapshot.segments);
    // setSegments fires editor 'update' synchronously, which schedules linkTimer; cancel that redundant timer
    // because the session snapshot already carries the authoritative restored link state.
    clearTimeout(this.linkTimer);
    this.pendingLinkUrl = snapshot.link.url;
    this.lastReportedLinkUrl = snapshot.link.url;
  }

  /** Read the live local editor buffer segments (used by ComposerActivation on single-exit detach). */
  getSegments(): ComposerSegment[] {
    if (this.pendingSnapshot && this.pendingSnapshot.contextId === this.contextId()) {
      return [...this.pendingSnapshot.segments];
    }
    return this.editor()?.getSegments() ?? [];
  }

  appendText(text: string): void {
    this.editor()?.appendText(text);
  }

  insertText(text: string, focus = true): void {
    this.editor()?.insertText(text, focus);
  }

  clearText(): void {
    clearTimeout(this.linkTimer);
    this.pendingLinkUrl = null;
    this.lastReportedLinkUrl = null;
    this.pendingSnapshot = null;
    this.editor()?.clear();
  }

  onLinkMarkers(markers: readonly ComposerLinkMarker[]): void {
    this.pendingLinkUrl = markers[0]?.href ?? null;
    clearTimeout(this.linkTimer);
    const capturedContextId = this.contextId();
    this.linkTimer = setTimeout(() => {
      if (!capturedContextId || this.contextId() !== capturedContextId) return;
      const nextUrl = this.pendingLinkUrl;
      if (nextUrl === this.lastReportedLinkUrl) return;
      this.lastReportedLinkUrl = nextUrl;
      this.detectedLinkChange.emit({
        contextId: capturedContextId,
        url: nextUrl,
      });
    }, COMPOSER_POLICY.linkDebounceMs);
  }

  onLinkClick(): void {
    const contextId = this.contextId();
    if (!contextId || !this.linkUrl()) return;
    this.requestOpenLinkCard.emit({
      contextId,
      segments: this.getSegments(),
    });
  }

  onQuoteClick(): void {
    const contextId = this.contextId();
    if (!contextId || !this.quoteView()) return;
    this.requestActivateQuote.emit({ contextId });
  }

  onQuoteClearClick(event: MouseEvent): void {
    event.stopPropagation();
    const contextId = this.contextId();
    if (!contextId || !this.quoteView()) return;
    this.requestClearQuote.emit({ contextId });
  }

  onAttachmentPaste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    if (!data) return;
    const files = Array.from(data.files);
    if (files.length === 0) return;
    this.closeEmoji();
    this.closeAttach();
    this.emitMediaIntent({
      kind: 'paste',
      text: data.getData('text/plain'),
      files,
    });
  }

  toggleEmoji(): void {
    if (this.emojiOpen()) {
      this.closeEmoji();
      return;
    }
    this.closeAttach();
    this.emojiPicker()?.prepareOpen();
    this.emojiOpen.set(true);
    this.editor()?.focus();
  }

  closeEmoji(): void {
    this.emojiOpen.set(false);
  }

  insertEmoji(glyph: string): void {
    this.editor()?.insertText(glyph);
  }

  @HostListener('document:pointerdown', ['$event'])
  onDocumentPointerDown(event: PointerEvent): void {
    if (!this.emojiOpen() && !this.attachOpen()) return;
    const target = event.target;
    if (!(target instanceof Node)) {
      this.closeEmoji();
      this.closeAttach();
      return;
    }

    const inputBar = this.inputBar()?.nativeElement;
    if (!inputBar?.contains(target)) this.closeEmoji();

    const element =
      target instanceof Element
        ? target
        : target.parentNode instanceof Element
          ? target.parentNode
          : null;
    if (
      this.attachOpen() &&
      !element?.closest('.ci-attach, .ci-attach-drawer-shell')
    ) {
      this.closeAttach();
    }
  }

  onEditorSend(): void {
    this.triggerSend();
  }

  onSendClick(): void {
    if (!this.voice.consumeSendClick()) return;
    if (this.hasDraft()) this.triggerSend();
  }

  onMicPointerDown(event: PointerEvent): void {
    this.voice.onPointerDown(event);
  }

  onMicPointerMove(event: PointerEvent): void {
    this.voice.onPointerMove(event, this.recordCancelTarget()?.nativeElement);
  }

  onMicPointerUp(event: PointerEvent): void {
    this.voice.onPointerUp(event, this.recordCancelTarget()?.nativeElement);
  }

  onMicPointerCancel(): void {
    this.voice.onPointerCancel();
  }

  private triggerSend(): void {
    if (!this.boundContext || this.boundContext.signal.aborted) return;
    const contextId = this.contextId();
    if (!contextId) return;
    const segments = this.getSegments();
    if (!hasNonWhitespaceSegments(segments)) return;
    this.closeEmoji();
    this.closeAttach();
    this.requestSend.emit({ contextId, segments });
  }

  private emitMediaIntent(intent: ChatSendIntent): void {
    const contextId = this.contextId();
    if (contextId) {
      this.mediaIntent.emit({ contextId, intent });
    }
  }

  onAttachClick(): void {
    const binding = this.boundContext;
    if (!binding || binding.signal.aborted) return;
    if (this.nativeUploads.supported()) {
      void this.nativeUploads.pick('image').then(
        (files) => {
          if (binding.signal.aborted) return;
          if (files.length)
            this.emitMediaIntent({ kind: 'native-files', files });
        },
        () => {
          if (!binding.signal.aborted)
            this.toast.warn(this.transloco.translate('transfer.pickFailed'));
        },
      );
      return;
    }
    this.imagePickerBinding = binding;
    this.attachInput()?.nativeElement.click();
  }

  onAttachChange(e: Event): void {
    const inputEl = e.target as HTMLInputElement;
    if (
      this.imagePickerBinding &&
      !this.imagePickerBinding.signal.aborted &&
      inputEl.files &&
      inputEl.files.length > 0
    ) {
      this.emitMediaIntent({
        kind: 'image',
        files: Array.from(inputEl.files),
      });
    }
    inputEl.value = '';
  }

  onFileClick(): void {
    const binding = this.boundContext;
    if (!binding || binding.signal.aborted) return;
    if (this.nativeUploads.supported()) {
      void this.nativeUploads.pick('file').then(
        (files) => {
          if (binding.signal.aborted) return;
          if (files.length)
            this.emitMediaIntent({ kind: 'native-files', files });
        },
        () => {
          if (!binding.signal.aborted)
            this.toast.warn(this.transloco.translate('transfer.pickFailed'));
        },
      );
      return;
    }
    this.filePickerBinding = binding;
    this.fileInput()?.nativeElement.click();
  }

  onFileChange(e: Event): void {
    const inputEl = e.target as HTMLInputElement;
    if (
      this.filePickerBinding &&
      !this.filePickerBinding.signal.aborted &&
      inputEl.files &&
      inputEl.files.length > 0
    ) {
      this.emitMediaIntent({
        kind: 'file',
        files: Array.from(inputEl.files),
      });
    }
    inputEl.value = '';
  }

  toggleAttach(): void {
    const opening = !this.attachOpen();
    this.closeEmoji();
    if (opening) {
      this.editor()?.blur();
    }
    this.attachOpen.set(opening);
  }

  closeAttach(): void {
    this.attachOpen.set(false);
  }

  onAttachSelect(key: string): void {
    this.attachOpen.set(false);
    if (key === 'photo') this.onAttachClick();
    else if (key === 'file') this.onFileClick();
    else if (key === 'contact') {
      const binding = this.boundContext;
      this.route.popupDlg(PopupType.CONTACT_PICKER, undefined, (result) => {
        if (
          result &&
          binding === this.boundContext &&
          !binding?.signal.aborted
        ) {
          this.emitMediaIntent({ kind: 'contact', ...result });
        }
      });
    }
  }

  onAttachDrawerClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('.ci-attach-option')) {
      this.closeAttach();
    }
  }

  private resetLocalTransientState(): void {
    clearTimeout(this.linkTimer);
    this.pendingLinkUrl = null;
    this.lastReportedLinkUrl = null;
    this.pendingSnapshot = null;
    this.imagePickerBinding = undefined;
    this.filePickerBinding = undefined;
    this.boundContext = undefined;
    this.voice.reset();
    this.closeEmoji();
    this.closeAttach();
    this.editor()?.clear();
  }

  unbind(): void {
    this.resetLocalTransientState();
  }

  ngOnDestroy(): void {
    this.resetLocalTransientState();
  }
}
