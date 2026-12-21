import { describe, expect, it } from 'vitest';
import { normalizeNativeComposerInput } from './composer-input.contract';
import type { NativeComposerEvent } from './native-composer.service';

describe('composer input normalization', () => {
  const draft: Extract<NativeComposerEvent, { kind: 'draft' }> = {
    version: 1,
    contextId: 7,
    sequence: 1,
    kind: 'draft',
    text: '😀a',
    selectionStart: 2,
    selectionEnd: 3,
  };

  it('preserves native text and UTF-16 selection without inventing composition', () => {
    expect(normalizeNativeComposerInput(draft)).toEqual({
      kind: 'draft',
      source: 'native',
      contextId: 7,
      sequence: 1,
      text: '😀a',
      composition: 'unknown',
      selection: { kind: 'known', unit: 'utf16', anchor: 2, head: 3 },
    });
  });

  it('reports unavailable or invalid selection explicitly, without guessing a caret', () => {
    for (const selectionStart of [-1, NaN, 0.5, 4]) {
      expect(
        normalizeNativeComposerInput({ ...draft, selectionStart }),
      ).toMatchObject({
        kind: 'draft',
        selection: { kind: 'unknown' },
      });
    }
  });

  it('keeps send action identity and acknowledgement inputs separate from draft facts', () => {
    const event: NativeComposerEvent = {
      version: 1,
      contextId: 7,
      sequence: 2,
      kind: 'sendText',
      actionId: 19,
      text: 'hello',
    };
    const normalized = normalizeNativeComposerInput(event);
    expect(normalized.kind).toBe('native-action');
    if (normalized.kind === 'native-action')
      expect(normalized.event).toBe(event);
  });
});
