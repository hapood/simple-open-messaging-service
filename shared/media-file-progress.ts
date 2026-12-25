export type MediaPreview = 'original' | 'thumbnail' | null;

export type MediaFileProgress = {
  loaded: number;
  total: number | null;
} & (
  | { status: 'pending' | 'failed'; bytesPerSecond: null }
  | { status: 'downloading'; bytesPerSecond: number }
  | { status: 'ready'; bytesPerSecond: null; preview: MediaPreview }
);
