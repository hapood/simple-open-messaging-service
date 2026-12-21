export interface PlatformMediaUrl {
  assetUrl(path: string | null | undefined): string;
  chatThumbnailUrl(path: string | null | undefined): string;
}

/** Native prefixes target Rust's authenticated media proxy; browser paths stay same-origin. */
export function createMediaUrl(
  prefix: '' | 'http://media.localhost' | 'media://localhost',
): PlatformMediaUrl {
  const assetUrl = (path: string | null | undefined): string => {
    if (!path) return '';
    return path.startsWith('/') ? `${prefix}${path}` : path;
  };
  return {
    assetUrl,
    chatThumbnailUrl(path) {
      return assetUrl(
        path?.startsWith('/uploads/msg-assets/')
          ? path.replace('/uploads/msg-assets/', '/uploads/thumbnails/')
          : path,
      );
    },
  };
}
