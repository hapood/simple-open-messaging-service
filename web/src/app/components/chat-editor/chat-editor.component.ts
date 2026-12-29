import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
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
import { Editor, Extension, type JSONContent } from '@tiptap/core';
import { Document } from '@tiptap/extension-document';
import { HardBreak } from '@tiptap/extension-hard-break';
import { Link } from '@tiptap/extension-link';
import { Mention } from '@tiptap/extension-mention';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Placeholder } from '@tiptap/extension-placeholder';
import { Text } from '@tiptap/extension-text';
import { UndoRedo } from '@tiptap/extensions';
import { baseKeymap } from '@tiptap/pm/commands';
import { Subscription } from 'rxjs';
import {
  normalizeComposerSegments,
  serializeComposerSegments,
  type ComposerSegment,
} from '../../../../../shared/composer-codec';
import { detectComposerUrls } from '../../../../../shared/composer-url';
import { ALL_MENTION_ID } from '../../lib/message-entity';
import type { AvatarProfileRef } from '../../services/avatar-profile-ref';
import { InputDeviceService } from '../../services/input-device.service';
import { LanguageService } from '../../services/language.service';
import { AvatarPresentationService } from '../user-avatar/avatar-presentation.service';
import { avatarBackground, avatarInitial } from '../user-avatar/avatar-view';

/** A mention candidate — id is stored on the chip (data-id, a SOMFP user chip id or audience id),
 *  label is shown. Produced by the host's memberSearch lookup. */
export interface ChatMember {
  id: string;
  label: string;
  profile?: AvatarProfileRef;
}

export interface ComposerLinkMarker {
  href: string;
  start: number;
  end: number;
}

export interface MentionRowView {
  readonly member: ChatMember;
  readonly isAll: boolean;
  readonly label: string;
  readonly initial: string;
  readonly background: string;
  readonly imageUrl: string | null;
}

interface EditorJsonNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: EditorJsonNode[];
}

/** Extract structured ComposerSegment[] from Tiptap document blocks. */
export function extractEditorSegments(blocks: readonly EditorJsonNode[]): ComposerSegment[] {
  const segments: ComposerSegment[] = [];
  blocks.forEach((block, blockIndex) => {
    if (blockIndex > 0) {
      segments.push({ kind: 'text', text: '\n' });
    }
    collectInlineSegments(block.content ?? [], segments);
  });
  return normalizeComposerSegments(segments);
}

function collectInlineSegments(
  nodes: readonly EditorJsonNode[],
  out: ComposerSegment[],
): void {
  for (const node of nodes) {
    if (node.type === 'mention') {
      const id = typeof node.attrs?.['id'] === 'string' ? node.attrs['id'] : '';
      const label =
        typeof node.attrs?.['label'] === 'string' ? node.attrs['label'] : '';
      if (id && label) {
        out.push({ kind: 'mention', id, label });
      } else if (label) {
        out.push({ kind: 'text', text: `@${label}` });
      }
      continue;
    }
    if (node.type === 'hardBreak') {
      out.push({ kind: 'text', text: '\n' });
      continue;
    }
    if (typeof node.text === 'string' && node.text.length > 0) {
      out.push({ kind: 'text', text: node.text });
    }
    if (node.content) {
      collectInlineSegments(node.content, out);
    }
  }
}

/** Convert structured ComposerSegment[] into Tiptap document JSON content. */
export function segmentsToTiptapDoc(
  segments: readonly ComposerSegment[],
): JSONContent {
  const inline: JSONContent[] = [];
  for (const segment of normalizeComposerSegments(segments)) {
    if (segment.kind === 'mention') {
      inline.push({
        type: 'mention',
        attrs: { id: segment.id, label: segment.label },
      });
      continue;
    }
    const lines = segment.text.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (index > 0) inline.push({ type: 'hardBreak' });
      if (line.length > 0) inline.push({ type: 'text', text: line });
    });
  }
  return {
    type: 'doc',
    content: [
      inline.length > 0
        ? { type: 'paragraph', content: inline }
        : { type: 'paragraph' },
    ],
  };
}

/** Reactive mention-suggestion controller resolving avatar/name demands cleanly per suggestion page. */
export class MentionSuggestionController {
  readonly open = signal(false);
  readonly rows = signal<readonly MentionRowView[]>([]);
  readonly selectedIndex = signal(0);
  readonly clientRect = signal<(() => DOMRect | null) | null>(null);

  private subscriptions = new Subscription();
  private command: ((member: ChatMember) => void) | null = null;

  constructor(
    private readonly presentations: Pick<
      AvatarPresentationService,
      'resolve' | 'initialView'
    >,
  ) {}

  start(props: {
    items: ChatMember[];
    clientRect?: (() => DOMRect | null) | null;
    command: (m: ChatMember) => void;
  }): void {
    this.open.set(true);
    this.applyPage(props);
  }

  update(props: {
    items: ChatMember[];
    clientRect?: (() => DOMRect | null) | null;
    command: (m: ChatMember) => void;
  }): void {
    this.applyPage(props);
  }

  onKeyDown(event: KeyboardEvent): boolean {
    if (!this.open()) return false;
    const list = this.rows();
    if (event.key === 'Escape') {
      this.close();
      return true;
    }
    if (list.length === 0) return false;
    if (event.key === 'ArrowDown') {
      this.selectedIndex.update((idx) => (idx + 1) % list.length);
      return true;
    }
    if (event.key === 'ArrowUp') {
      this.selectedIndex.update((idx) => (idx - 1 + list.length) % list.length);
      return true;
    }
    if (event.key === 'Enter') {
      return this.confirmSelected();
    }
    return false;
  }

  confirmSelected(): boolean {
    if (!this.open()) return false;
    const row = this.rows()[this.selectedIndex()];
    if (!row || !this.command) return false;
    this.command(row.member);
    return true;
  }

  selectRow(index: number, event?: Event): void {
    event?.preventDefault();
    const row = this.rows()[index];
    if (!row || !this.command) return;
    this.selectedIndex.set(index);
    this.command(row.member);
  }

  markAvatarBroken(index: number): void {
    this.rows.update((current) =>
      current.map((row, i) =>
        i === index ? { ...row, imageUrl: null } : row,
      ),
    );
  }

  close(): void {
    this.subscriptions.unsubscribe();
    this.subscriptions = new Subscription();
    this.command = null;
    this.open.set(false);
    this.rows.set([]);
    this.selectedIndex.set(0);
    this.clientRect.set(null);
  }

  private applyPage(props: {
    items: ChatMember[];
    clientRect?: (() => DOMRect | null) | null;
    command: (m: ChatMember) => void;
  }): void {
    this.subscriptions.unsubscribe();
    this.subscriptions = new Subscription();
    this.command = props.command;
    this.selectedIndex.set(0);
    this.clientRect.set(props.clientRect ?? null);

    const initialRows: MentionRowView[] = props.items.map((member, index) => {
      if (member.id === ALL_MENTION_ID) {
        return {
          member,
          isAll: true,
          label: `@${member.label}`,
          initial: '',
          background: '',
          imageUrl: null,
        };
      }
      const identity = member.profile
        ? {
            account: member.profile.account,
            identity: {
              publisherNamespaceId: member.profile.publisherNamespaceId,
              profileNamespaceId: member.profile.profileNamespaceId,
            },
          }
        : { account: member.id, identity: undefined };
      const snapshotView = this.presentations.initialView
        ? this.presentations.initialView({
            kind: 'snapshot',
            name: member.label,
            imageUrl: null,
            ...identity,
          })
        : undefined;
      const initialRow: MentionRowView = {
        member,
        isAll: false,
        label: member.label,
        initial: avatarInitial(member.label),
        background: snapshotView ? avatarBackground(snapshotView) : '',
        imageUrl: null,
      };
      if (member.profile && this.presentations.resolve) {
        this.subscriptions.add(
          this.presentations
            .resolve({
              kind: 'demand',
              profile: member.profile,
              account: member.profile.account,
              fallbackName: member.label,
              identity: identity.identity,
            })
            .subscribe((view) => {
              member.label = view.name;
              this.rows.update((current) =>
                current.map((row, i) =>
                  i === index && row.member === member
                    ? {
                        ...row,
                        label: view.name,
                        initial: avatarInitial(view.name),
                        background: avatarBackground(view),
                        imageUrl: view.imageUrl ?? null,
                      }
                    : row,
                ),
              );
            }),
        );
      }
      return initialRow;
    });

    this.rows.set(initialRows);
  }
}

/**
 * Minimal chat composer built on Tiptap (ProseMirror): plain text, hard breaks, atomic @mention chips,
 * paint-only link highlighting, undo/redo, and an Angular-driven mention suggestion overlay.
 *
 * Schema intentionally omits bold/italic/code/headings/lists so the editor cannot display rich formatting
 * that SOMFP PURE_TEXT messages cannot transmit. Typing and selection remain 100% local to ProseMirror;
 * no per-keystroke draft or selection payloads cross out to the session owner.
 */
@Component({
  selector: 'app-chat-editor',
  standalone: true,
  imports: [TranslocoModule],
  templateUrl: './chat-editor.component.html',
  styleUrl: './chat-editor.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class ChatEditorComponent implements OnDestroy {
  readonly memberSearch = input<
    ((query: string) => Promise<ChatMember[]>) | undefined
  >();
  readonly mentionsEnabled = input(false);
  readonly placeholder = input('');

  private readonly transloco = inject(TranslocoService);
  private readonly language = inject(LanguageService);
  private readonly presentations = inject(AvatarPresentationService);
  private readonly inputDevice = inject(InputDeviceService);

  /** Scheme-based URL candidates emitted locally so the presenter can debounce URL changes. */
  readonly linkMarkers = output<readonly ComposerLinkMarker[]>();
  /** Fires on Enter (desktop, non-empty) when no mention popup selection consumes the key. */
  readonly send = output<void>();
  /** Fires only when a paste contains real clipboard files. */
  readonly attachmentPaste = output<ClipboardEvent>();
  readonly focusChange = output<boolean>();

  private readonly editorEl = viewChild<ElementRef<HTMLDivElement>>('editor');
  private readonly mentionPopupEl =
    viewChild<ElementRef<HTMLDivElement>>('mentionPopup');
  private editor?: Editor;

  readonly mentions = new MentionSuggestionController(this.presentations);
  readonly mentionPosition = signal<{ left: number; top: number }>({
    left: 8,
    top: 8,
  });

  /** True when the editor has no text or mention atoms. */
  readonly isEmpty = signal(true);
  /** Monotonic local edit counter so callers can detect local edits across async round-trips. */
  readonly editRevision = signal(0);
  readonly hasDraft = computed(() => !this.isEmpty());

  private readonly refreshPlaceholder = effect(() => {
    this.language.lang();
    const ed = this.editor;
    if (ed) ed.view.dispatch(ed.state.tr.setMeta('langChanged', true));
  });

  constructor() {
    afterRenderEffect(() => {
      if (!this.mentions.open()) return;
      this.mentions.rows();
      const rectFn = this.mentions.clientRect();
      const popup = this.mentionPopupEl()?.nativeElement;
      if (!popup || !rectFn) return;
      untracked(() => this.updateMentionPopupPosition(popup, rectFn));
    });
  }

  private readonly initEditor = effect((onCleanup) => {
    const el = this.editorEl()?.nativeElement;
    if (!el || this.editor) return;
    const editor = new Editor({
      element: el,
      extensions: [
        SendKeymapExtension({
          onConfirmMention: () =>
            this.mentions.open() && this.mentions.confirmSelected(),
          onSend: () => this.onEnterSend(),
          enterToSend: () => this.inputDevice.enterToSend(),
        }),
        Document,
        Paragraph,
        Text,
        HardBreak,
        UndoRedo,
        Link.configure({
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
        }),
        Placeholder.configure({
          placeholder: () =>
            this.placeholder() ||
            this.transloco.translate('chat.inputPlaceholder'),
        }),
        Mention.configure({
          HTMLAttributes: { class: 'cb-mention' },
          suggestion: {
            char: '@',
            allowSpaces: false,
            allow: () => this.mentionsEnabled(),
            items: ({ query }) => this.memberSearch()?.(query) ?? [],
            render: () => ({
              onStart: (props) => this.mentions.start(props),
              onUpdate: (props) => this.mentions.update(props),
              onKeyDown: ({ event }) => this.mentions.onKeyDown(event),
              onExit: () => this.mentions.close(),
            }),
          },
        }),
      ],
      editorProps: {
        handlePaste: (_view, event) => {
          if (!event.clipboardData || event.clipboardData.files.length === 0)
            return false;
          this.attachmentPaste.emit(event);
          return true;
        },
        attributes: {
          class: 'cb-editor-prose',
          role: 'textbox',
          'aria-multiline': 'true',
        },
      },
    });
    editor.on('update', () => {
      this.isEmpty.set(editor.isEmpty);
      this.editRevision.update((rev) => rev + 1);
      this.linkMarkers.emit(this.getLinkMarkers());
    });
    editor.on('focus', () => this.focusChange.emit(true));
    editor.on('blur', () => this.focusChange.emit(false));
    this.editor = editor;
    onCleanup(() => {
      this.mentions.close();
      editor.destroy();
      this.editor = undefined;
    });
  });

  ngOnDestroy(): void {
    this.mentions.close();
  }

  private updateMentionPopupPosition(
    popup: HTMLElement,
    rectFn: () => DOMRect | null,
  ): void {
    const r = rectFn();
    if (!r) return;
    const gap = 6;
    const margin = 8;
    const width = popup.offsetWidth;
    const height = popup.offsetHeight;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    const left = Math.min(
      Math.max(r.left, margin),
      Math.max(margin, viewportWidth - width - margin),
    );
    const fitsBelow = r.bottom + gap + height <= viewportHeight - margin;
    const top = fitsBelow
      ? r.bottom + gap
      : Math.max(margin, r.top - gap - height);
    this.mentionPosition.set({
      left: Math.round(left),
      top: Math.round(top),
    });
  }

  private onEnterSend(): void {
    if (this.editor && !this.editor.isEmpty) this.send.emit();
  }

  // ---------- imperative API (parent drives via viewChild) ----------

  focus(): void {
    this.editor?.commands.focus();
  }

  isFocused(): boolean {
    return this.editor?.isFocused ?? false;
  }

  blur(): void {
    this.editor?.commands.blur();
  }

  clear(): void {
    this.editor?.commands.clearContent(true);
  }

  /** Replace editor content from structured ComposerSegment[]. */
  setSegments(segments: readonly ComposerSegment[]): void {
    const editor = this.editor;
    if (!editor) return;
    if (segments.length === 0) {
      editor.commands.clearContent(true);
      return;
    }
    editor.commands.setContent(segmentsToTiptapDoc(segments), {
      emitUpdate: true,
    });
  }

  /** Read structured ComposerSegment[] from the live editor buffer. */
  getSegments(): ComposerSegment[] {
    const doc = this.editor?.getJSON() as EditorJsonNode | undefined;
    if (!doc?.content) return [];
    return extractEditorSegments(doc.content);
  }

  /** Canonical SOMFP PURE_TEXT body serialized directly from structured editor segments. */
  getCanonicalText(): string {
    return serializeComposerSegments(this.getSegments());
  }

  /** Plain-text display view of the editor content (mention atoms render as `@label`). */
  getText(): string {
    return this.editor?.getText() ?? '';
  }

  /** Scan textblocks with inline atoms as boundaries, matching the native editor's URL rules. */
  getLinkMarkers(): ComposerLinkMarker[] {
    const editor = this.editor;
    if (!editor) return [];
    const markers: ComposerLinkMarker[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return;
      const text = node.textBetween(0, node.content.size, '', ' ');
      for (const marker of detectComposerUrls(text)) {
        markers.push({
          href: marker.href,
          start: pos + 1 + marker.start,
          end: pos + 1 + marker.end,
        });
      }
      return false;
    });
    return markers;
  }

  insertText(content: string, focus = true): void {
    const chain = this.editor?.chain();
    if (!chain) return;
    if (focus) chain.focus();
    chain.insertContent(content).run();
  }

  appendText(content: string, focus = true): void {
    if (!content || !this.editor) return;
    const inlineContent = content
      .split(/\r?\n/)
      .flatMap((line, index) => [
        ...(index ? [{ type: 'hardBreak' }] : []),
        ...(line ? [{ type: 'text', text: line }] : []),
      ]);
    if (this.editor.getText()) inlineContent.unshift({ type: 'hardBreak' });
    const chain = this.editor.chain();
    if (focus) chain.focus();
    chain
      .setTextSelection(this.editor.state.doc.content.size)
      .insertContent(inlineContent)
      .run();
  }

  deleteBackward(focus = true): void {
    const editor = this.editor;
    if (!editor) return;
    if (focus) editor.commands.focus();
    baseKeymap['Backspace']?.(
      editor.state,
      (transaction) => editor.view.dispatch(transaction),
      editor.view,
    );
  }
}

function SendKeymapExtension(opts: {
  onConfirmMention: () => boolean;
  onSend: () => void;
  enterToSend: () => boolean;
}) {
  return Extension.create({
    name: 'sendKeymap',
    priority: 1000,
    addKeyboardShortcuts() {
      return {
        Enter: ({ editor }) => {
          if (opts.onConfirmMention()) {
            return true;
          }
          if (opts.enterToSend()) {
            opts.onSend();
            return true;
          }
          editor.commands.setHardBreak();
          return true;
        },
        'Shift-Enter': ({ editor }) => {
          editor.commands.setHardBreak();
          return true;
        },
        'Mod-Enter': ({ editor }) => {
          editor.commands.setHardBreak();
          return true;
        },
      };
    },
  });
}
