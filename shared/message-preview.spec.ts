import { describe, expect, it } from 'vitest';
import { deriveMessagePreviewPresentation } from './message-preview.js';

describe('semantic message preview presentation', () => {
  it('keeps literal media-looking text distinct from media', () => {
    expect(
      deriveMessagePreviewPresentation('PURE_TEXT', '{"text":"[Photo]"}'),
    ).toEqual({ kind: 'text', text: '[Photo]' });
    expect(deriveMessagePreviewPresentation('IMAGE', '{}')).toEqual({
      kind: 'photo',
    });
  });

  it.each([
    ['VIDEO', 'video'],
    ['FILE', 'file'],
    ['AUDIO', 'voice'],
  ])('encodes %s without English marker strings', (type, kind) => {
    expect(deriveMessagePreviewPresentation(type, '{}')).toEqual({ kind });
  });

  it('carries file-set counts as parameters', () => {
    expect(
      deriveMessagePreviewPresentation('GALLERY', '{"items":[{},{}]}'),
    ).toEqual({ kind: 'file-set', count: 2 });
    expect(deriveMessagePreviewPresentation('GALLERY', 'invalid')).toEqual({
      kind: 'file-set',
    });
  });

  it('keeps contact and forwarded summary text separate from their label', () => {
    expect(
      deriveMessagePreviewPresentation(
        'CONTACT_CARD',
        '{"displayName":" Alice "}',
      ),
    ).toEqual({ kind: 'contact', text: 'Alice' });
    expect(
      deriveMessagePreviewPresentation(
        'FORWARD',
        '{"summaryLines":["hello\\nworld"]}',
      ),
    ).toEqual({ kind: 'history', text: 'hello world' });
  });

  it('bounds optional summary text and tolerates non-object metadata', () => {
    expect(
      deriveMessagePreviewPresentation(
        'CONTACT_CARD',
        JSON.stringify({ displayName: 'a'.repeat(500) }),
      ).text,
    ).toHaveLength(200);
    expect(deriveMessagePreviewPresentation('GALLERY', 'null')).toEqual({
      kind: 'file-set',
    });
    expect(deriveMessagePreviewPresentation('CONTACT_CARD', '[]')).toEqual({
      kind: 'contact',
    });
  });

  it('does not interpret arbitrary system payloads as calls', () => {
    expect(
      deriveMessagePreviewPresentation('SYSTEM', '{"type":"FRIEND_ADDED"}'),
    ).toEqual({ kind: 'system' });
  });
});
