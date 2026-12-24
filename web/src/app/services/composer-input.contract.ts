import type { ChatSendIntent } from '../lib/chat-input/chat-input.component';
import type { NativeComposerEvent } from './native-composer.service';

/** Positions retain their producer's coordinate space; never treat document positions as text offsets. */
export type ComposerSelection =
  | { readonly kind: 'unknown' }
  | {
      readonly kind: 'known';
      readonly unit: 'utf16' | 'prosemirror';
      readonly anchor: number;
      readonly head: number;
    };

export interface ComposerDraftChange {
  readonly kind: 'draft';
  readonly text: string;
  readonly composition: 'composing' | 'idle' | 'unknown';
  readonly selection: ComposerSelection;
}

/** Notification entrance, not a second draft store or a geometry/padding producer. */
export type ComposerInputEvent =
  | (ComposerDraftChange & { readonly source: 'web' })
  | (ComposerDraftChange & {
      readonly source: 'native';
      readonly contextId: string;
    })
  | {
      readonly kind: 'send';
      readonly source: 'web';
      readonly request: ChatSendIntent;
    }
  | {
      readonly kind: 'native-action';
      readonly source: 'native';
      readonly event: Exclude<NativeComposerEvent, { kind: 'draft' }>;
    };

export function normalizeNativeComposerInput(
  event: NativeComposerEvent,
): ComposerInputEvent {
  if (event.kind !== 'draft')
    return { kind: 'native-action', source: 'native', event };
  const known =
    Number.isSafeInteger(event.selectionStart) &&
    Number.isSafeInteger(event.selectionEnd) &&
    event.selectionStart >= 0 &&
    event.selectionEnd >= 0 &&
    event.selectionStart <= event.text.length &&
    event.selectionEnd <= event.text.length;
  return {
    kind: 'draft',
    source: 'native',
    contextId: event.contextId,
    text: event.text,
    composition: 'unknown', // The native wire contract does not report composition.
    selection: known
      ? {
          kind: 'known',
          unit: 'utf16',
          anchor: event.selectionStart,
          head: event.selectionEnd,
        }
      : { kind: 'unknown' },
  };
}
