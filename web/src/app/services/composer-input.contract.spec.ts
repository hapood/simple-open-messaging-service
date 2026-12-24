import { describe, expect, it } from 'vitest';
import { normalizeNativeComposerInput } from './composer-input.contract';
import type { NativeComposerEvent } from './native-composer.service';

describe('composer input normalization', () => {
  const draft: Extract<NativeComposerEvent, { kind: 'draft' }> = {
    version: 1,
    contextId: '22fd4301-d9cb-485b-9244-9dbf4caec3dc',
    kind: 'draft',
    text: '😀a',
    selectionStart: 2,
    selectionEnd: 3,
  };

  it('preserves native text and UTF-16 selection without inventing composition', () => {
    expect(normalizeNativeComposerInput(draft)).toEqual({
      kind: 'draft',
      source: 'native',
      contextId: draft.contextId,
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

  it('forwards the original send event without normalizing it as a draft', () => {
    const event: NativeComposerEvent = {
      version: 1,
      contextId: draft.contextId,
      kind: 'sendText',
      text: 'hello',
    };
    const normalized = normalizeNativeComposerInput(event);
    expect(normalized.kind).toBe('native-action');
    if (normalized.kind === 'native-action')
      expect(normalized.event).toBe(event);
  });
});
