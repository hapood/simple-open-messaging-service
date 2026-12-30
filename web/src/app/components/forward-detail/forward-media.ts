import { parseMedia, type GalleryEntry } from '../message-cards/media-content';
import type { ForwardManifestMessage, ForwardWireBundle } from './forward-bundle.model';

/** Only the root response can authorize assets, including those in nested bundles. */
export function forwardAssetPaths(root: Pick<ForwardWireBundle, 'assets' | 'accessContext'>) {
  const paths = new Map<string, string>();
  const { threadId, seq } = root.accessContext;
  if (![threadId, seq].every(n => Number.isSafeInteger(n) && n > 0)) return paths;
  for (const { digest } of root.assets) {
    if (!/^[a-f0-9]{64}$/.test(digest)) continue;
    const path = `/uploads/msg-assets/${digest.slice(0, 2)}/${digest.slice(2, 4)}/${digest}`;
    paths.set(path, `${path}?threadId=${threadId}&seq=${seq}`);
  }
  return paths;
}

/** Null denotes non-media. An empty list denotes malformed or unauthorized media. */
export function forwardMedia(
  row: Pick<ForwardManifestMessage, 'contentType' | 'content'>,
  paths: ReadonlyMap<string, string>,
): readonly GalleryEntry[] | null {
  const resolve = (url: string) => paths.get(url) ?? '';
  const { contentType: kind, content } = row;
  if (kind === 'GALLERY') {
    const items = parseMedia.GALLERY(content, resolve)?.items;
    return items?.every(item => item.url) ? items : [];
  }
  switch (kind) {
    case 'IMAGE':
    case 'VIDEO':
    case 'AUDIO':
    case 'FILE': {
      const item = parseMedia[kind](content, resolve);
      return item?.url ? [{ ...item, kind } as GalleryEntry] : [];
    }
    default: return null;
  }
}
