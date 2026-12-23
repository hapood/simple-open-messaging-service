import { describe, expect, it } from 'vitest';
import { contextualMediaUrl, parseMedia } from './media-content';

const url = `/uploads/msg-assets/aa/aa/${'a'.repeat(64)}`;
const resolve = (value: string) => contextualMediaUrl(value, 1, 4);
const base = {
  url,
  name: 'file',
  size: 1,
  mimeType: 'application/octet-stream',
};

describe('message media content', () => {
  it('binds only bare CAS resources to the carrier', () => {
    expect(resolve(url)).toBe(`${url}?threadId=1&seq=4`);
    expect(resolve(resolve(url))).toBe(resolve(url));
    expect(resolve('https://peer.test/audio')).toBe('https://peer.test/audio');
  });
  it('preserves repeated attachments, their order and kind-specific metadata', () => {
    const items = [
      { ...base, kind: 'IMAGE', w: 640, h: 480 },
      { ...base, kind: 'VIDEO', w: 320, h: 240, duration: 12 },
      { ...base, kind: 'AUDIO', duration: 5 },
      { ...base, kind: 'FILE' },
    ];
    items.push(items[0]);
    expect(parseMedia.GALLERY(JSON.stringify({ items }), resolve)).toEqual({
      items: items.map((item) => ({ ...item, url: resolve(url) })),
    });
    const snapshot = parseMedia.GALLERY(
      JSON.stringify({ items }),
      (value) => `/snapshot/${value.slice(-64)}`,
    );
    expect(snapshot?.items[0].url).toBe(`/snapshot/${'a'.repeat(64)}`);
  });
  it('rejects a malformed gallery as a whole, distinct from an empty gallery', () => {
    for (const invalid of [
      null,
      { kind: 'UNKNOWN' },
      { kind: 'IMAGE', digest: 'a'.repeat(64) },
    ]) {
      expect(
        parseMedia.GALLERY(
          JSON.stringify({ items: [{ ...base, kind: 'FILE' }, invalid] }),
          resolve,
        ),
      ).toBeNull();
    }
    expect(parseMedia.GALLERY('{', resolve)).toBeNull();
    expect(parseMedia.GALLERY('{"items":[]}', resolve)).toEqual({ items: [] });
  });
  it('requires metadata for the declared resource type', () => {
    const content = JSON.stringify(base);
    expect(parseMedia.FILE(content, resolve)).toEqual({
      ...base,
      url: resolve(url),
    });
    expect(parseMedia.IMAGE(content, resolve)).toBeNull();
    expect(parseMedia.AUDIO(content, resolve)).toBeNull();
    expect(
      parseMedia.VIDEO(JSON.stringify({ ...base, w: 1, h: 2 }), resolve),
    ).toBeNull();
  });
});
