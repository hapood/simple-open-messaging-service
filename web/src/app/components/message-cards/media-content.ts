export interface ResourceContent {
  url: string;
  name: string;
  size: number;
  mimeType: string;
}

type ImageContent = ResourceContent & { w: number; h: number };
type VideoContent = ImageContent & { duration: number };
type AudioContent = ResourceContent & { duration: number };
export type GalleryEntry =
  | (ImageContent & { kind: 'IMAGE' })
  | (VideoContent & { kind: 'VIDEO' })
  | (AudioContent & { kind: 'AUDIO' })
  | (ResourceContent & { kind: 'FILE' });

const BARE_CAS_URL_RE =
  /^\/uploads\/msg-assets\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{64}$/;

/** Only bare local resources need the carrier's authorization coordinates. */
export function contextualMediaUrl(
  url: string,
  threadId: number,
  seq: number,
): string {
  return BARE_CAS_URL_RE.test(url)
    ? `${url}?threadId=${threadId}&seq=${seq}`
    : url;
}

type ResolveUrl = (url: string) => string;
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function resource(value: unknown, resolve: ResolveUrl): ResourceContent | null {
  if (!record(value)) return null;
  const { url, name, size, mimeType } = value;
  if (
    typeof url !== 'string' ||
    typeof name !== 'string' ||
    !finite(size) ||
    typeof mimeType !== 'string'
  )
    return null;
  return { url: resolve(url), name, size, mimeType };
}
function image(value: unknown, resolve: ResolveUrl): ImageContent | null {
  const base = resource(value, resolve);
  if (!base || !record(value)) return null;
  const { w, h } = value;
  return finite(w) && finite(h) ? { ...base, w, h } : null;
}
function video(value: unknown, resolve: ResolveUrl): VideoContent | null {
  const base = image(value, resolve);
  if (!base || !record(value)) return null;
  const duration = value['duration'];
  return finite(duration) ? { ...base, duration } : null;
}
function audio(value: unknown, resolve: ResolveUrl): AudioContent | null {
  const base = resource(value, resolve);
  if (!base || !record(value)) return null;
  const duration = value['duration'];
  return finite(duration) ? { ...base, duration } : null;
}
function galleryEntry(
  value: unknown,
  resolve: ResolveUrl,
): GalleryEntry | null {
  if (!record(value)) return null;
  const kind = value['kind'];
  switch (kind) {
    case 'IMAGE': {
      const item = image(value, resolve);
      return item && { ...item, kind };
    }
    case 'VIDEO': {
      const item = video(value, resolve);
      return item && { ...item, kind };
    }
    case 'AUDIO': {
      const item = audio(value, resolve);
      return item && { ...item, kind };
    }
    case 'FILE': {
      const item = resource(value, resolve);
      return item && { ...item, kind };
    }
    default:
      return null;
  }
}
function gallery(value: unknown, resolve: ResolveUrl) {
  if (!record(value) || !Array.isArray(value['items'])) return null;
  const items: GalleryEntry[] = [];
  for (const raw of value['items']) {
    const item = galleryEntry(raw, resolve);
    // Never silently shift later members by dropping an invalid element.
    if (!item) return null;
    items.push(item);
  }
  return { items };
}

function decoder<T>(decode: (value: unknown, resolve: ResolveUrl) => T | null) {
  return (content: string, resolve: ResolveUrl): T | null => {
    let value: unknown;
    try {
      value = JSON.parse(content);
    } catch {
      return null;
    }
    return decode(value, resolve);
  };
}

export const parseMedia = {
  FILE: decoder(resource),
  IMAGE: decoder(image),
  VIDEO: decoder(video),
  AUDIO: decoder(audio),
  GALLERY: decoder(gallery),
};
