import {
  DestroyRef,
  Directive,
  DOCUMENT,
  ElementRef,
  effect,
  inject,
  input,
  output,
} from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { ExclusiveMenuService } from '../../services/exclusive-menu.service';
import type {
  AlbumEntry,
  MessageEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import { positionMessageContextMenu } from '../message-thread/message-context-menu-position';
import { MessageEntryDirective } from './message-entry.directive';
import { MessageClipboard } from '../message-thread/message-clipboard.service';
import { MessagePressGesture } from './message-press-gesture';

/** Mounted on the row host. Only an open menu creates a top-layer surface. */
@Directive({ selector: '[messageMenu]' })
export class MessageMenuDirective {
  readonly messageMenu = input.required<MessageEntry | AlbumEntry>();
  readonly selecting = input.required<boolean>();
  readonly menuSelection = output<readonly number[]>();
  readonly menuForward = output<readonly number[]>();
  readonly menuQuote = output<number>();
  private readonly owner = inject(MessageEntryDirective);
  private readonly menus = inject(ExclusiveMenuService);
  private readonly document = inject(DOCUMENT);
  private readonly i18n = inject(TranslocoService);
  private readonly clipboard = inject(MessageClipboard);
  private readonly destroyed = inject(DestroyRef);
  private readonly gesture = new MessagePressGesture();
  private readonly removed = new Set<number>();
  private release?: () => void;
  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const cancel = () => {
      clearTimeout(this.timer);
      this.gesture.cancelPointer();
    };
    const dismiss = () => {
      cancel();
      this.release?.();
    };
    effect((onCleanup) => {
      const binding = this.owner.bindingSignal();
      this.removed.clear();
      binding.addEventListener('abort', dismiss, { once: true });
      onCleanup(() => {
        binding.removeEventListener('abort', dismiss);
        dismiss();
      });
    });
    effect(() => {
      this.messageMenu();
      this.selecting();
      dismiss();
    });
    this.owner.tomb.subscribe((batch) => {
      for (const seq of this.seqs()) {
        if (!batch.has(seq)) continue;
        this.removed.add(seq);
        dismiss();
      }
    });
    let startX = 0,
      startY = 0;
    host.addEventListener(
      'pointerdown',
      (event) => {
        cancel();
        const touch =
          event.isPrimary && event.pointerType === 'touch' && !this.selecting();
        this.gesture.beginPointer(touch);
        if (!touch) return;
        startX = event.clientX;
        startY = event.clientY;
        this.timer = setTimeout(() => {
          if (this.gesture.commitLongPress()) this.open(startX, startY);
        }, 500);
      },
      options,
    );
    host.addEventListener(
      'pointermove',
      (event) => {
        if (Math.hypot(event.clientX - startX, event.clientY - startY) > 10)
          cancel();
      },
      options,
    );
    host.addEventListener('pointerup', cancel, options);
    host.addEventListener('pointercancel', cancel, options);
    host.addEventListener(
      'contextmenu',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (this.gesture.shouldSuppressSynthetic()) return;
        clearTimeout(this.timer);
        this.gesture.commitLongPress();
        this.open(event.clientX, event.clientY);
      },
      options,
    );
    host.addEventListener(
      'click',
      (event) => {
        const synthetic =
          event.detail !== 0 && this.gesture.shouldSuppressSynthetic();
        if (
          !synthetic &&
          (!this.selecting() ||
            this.messageMenu().kind === 'album' ||
            this.isMedia())
        )
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!synthetic) this.select();
      },
      { ...options, capture: true },
    );
    this.destroyed.onDestroy(() => {
      listeners.abort();
      dismiss();
    });
  }

  private isMedia() {
    const entry = this.messageMenu();
    return (
      entry.kind === 'message' &&
      ['IMAGE', 'VIDEO', 'AUDIO', 'FILE', 'GALLERY'].includes(entry.message.contentType)
    );
  }

  private quotableSeq(): number | undefined {
    const entry = this.messageMenu();
    if (entry.kind === 'message' && entry.message.contentType === 'SYSTEM') {
      return undefined;
    }
    const seqs = this.seqs();
    return seqs.length > 0 ? seqs[0] : undefined;
  }

  private seqs() {
    const entry = this.messageMenu();
    return (entry.kind === 'album' ? entry.messages : [entry.message])
      .map((m) => m.seq)
      .filter((seq) => !this.removed.has(seq));
  }

  private select() {
    const seqs = this.seqs();
    if (!this.owner.bindingSignal().aborted && seqs.length)
      this.menuSelection.emit(seqs);
  }

  private open(x: number, y: number) {
    if (
      this.owner.bindingSignal().aborted ||
      this.selecting() ||
      !this.seqs().length
    )
      return;
    const entry = this.messageMenu();
    const binding = this.owner.bindingSignal();
    const current = () =>
      !this.destroyed.destroyed &&
      !binding.aborted &&
      this.owner.bindingSignal() === binding &&
      this.messageMenu() === entry &&
      !this.selecting() &&
      this.seqs().length > 0;
    const menu = this.document.createElement('div');
    menu.popover = 'manual';
    menu.style.cssText =
      'position:fixed;inset:auto;margin:0;padding:4px;border:1px solid var(--app-border);border-radius:10px;background:var(--app-surface,#fff);color:var(--app-text,#222);box-shadow:0 3px 16px #0003';
    menu.onclick = (event) => event.stopPropagation();
    const action = (key: string, run: () => void) => {
      const button = this.document.createElement('button');
      button.type = 'button';
      button.style.cssText =
        'display:block;text-align:start;width:100%;padding:10px 16px;line-height:20px;border:none;background:transparent;color:inherit;cursor:pointer';
      button.textContent = this.i18n.translate(key);
      button.onclick = () => {
        if (this.release !== release) return;
        release();
        if (current()) run();
      };
      menu.append(button);
    };
    const text =
      entry.kind === 'message' ? this.clipboard.single(entry.message) : '';
    if (text)
      action(
        'chat.selection.copy',
        () => void this.clipboard.write(text, 1, current),
      );
    const quoteSeq = this.quotableSeq();
    if (quoteSeq !== undefined) {
      action('chat.selection.quote', () => this.menuQuote.emit(quoteSeq));
    }
    action('chat.selection.multiSelect', () => this.select());
    action('chat.selection.forward', () => this.menuForward.emit(this.seqs()));
    this.document.body.append(menu);
    menu.showPopover();
    const root = this.document.documentElement;
    const point = positionMessageContextMenu(
      { x, y },
      { left: 0, top: 0, right: root.clientWidth, bottom: root.clientHeight },
      { width: menu.offsetWidth, height: menu.offsetHeight },
      8,
    );
    menu.style.left = `${point.x}px`;
    menu.style.top = `${point.y}px`;
    const release = this.menus.register(() => {
      menu.remove();
      this.release = undefined;
    });
    this.release = release;
    menu.querySelector('button')?.focus({ preventScroll: true });
  }
}
