import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { MediaMetadataService } from './media-metadata.service.js';
import { runMediaTool } from './media-tool.js';
import { isStoredMediaMetadata, mediaPreview } from './stored-media-metadata.js';

describe('completed-file media processing', () => {
  let root: string;
  const service = new MediaMetadataService();
  const signal = new AbortController().signal;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'media-processing-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('rejects cancelled processing before opening input and remains usable for a new execution', async () => {
    const controller = new AbortController();
    const reason = new Error('user cancelled');
    controller.abort(reason);
    await expect(
      service.processFile(join(root, 'missing'), controller.signal),
    ).rejects.toBe(reason);
    const path = join(root, 'next');
    await writeFile(path, 'ordinary file');
    expect((await service.processFile(path, signal)).meta.kind).toBe('FILE');
  });

  it('reuses small static originals and distinguishes explicit null from absent metadata', async () => {
    const path = join(root, 'small.png');
    await sharp({ create: { width: 360, height: 240, channels: 3, background: 'red' } }).png().toFile(path);
    const result = await service.processFile(path, signal);
    expect(result.meta).toMatchObject({ kind: 'IMAGE', thumbnail: null });
    expect(mediaPreview(result.meta)).toBe('original');
    expect(result.thumbnail).toBeUndefined();
    expect(isStoredMediaMetadata(result.meta)).toBe(true);
    expect(isStoredMediaMetadata({ ...result.meta, thumbnail: undefined })).toBe(false);
    expect(isStoredMediaMetadata({ ...result.meta, kind: 'VIDEO', duration: 3 })).toBe(false);
  });

  it('reuses originals within the mainstream-screen edge limit', async () => {
    const path = join(root, 'edge.png');
    await sharp({ create: { width: 1200, height: 800, channels: 3, background: 'green' } }).png().toFile(path);
    const result = await service.processFile(path, signal);
    expect(result.meta).toMatchObject({ kind: 'IMAGE', thumbnail: null });
    expect(mediaPreview(result.meta)).toBe('original');
  });

  it('keeps a derivative for a small image beyond the original size budget', async () => {
    const path = join(root, 'heavy.png');
    const noise = randomBytes(1000 * 1000 * 3);
    await sharp(noise, { raw: { width: 1000, height: 1000, channels: 3 } }).png().toFile(path);
    const result = await service.processFile(path, signal);
    expect(mediaPreview(result.meta)).toBe('thumbnail');
    expect(result.meta).toMatchObject({ thumbnail: { width: 960, height: 960 } });
  });

  it('keeps a derivative for a highly compressed but oversized image', async () => {
    const path = join(root, 'wide.png');
    await sharp({ create: { width: 1920, height: 1080, channels: 3, background: 'blue' } }).png().toFile(path);
    const result = await service.processFile(path, signal);
    expect(mediaPreview(result.meta)).toBe('thumbnail');
    expect(result.meta).toMatchObject({ thumbnail: { width: 960, height: 540 } });
    expect(result.thumbnail).toBeDefined();
  });

  it('extracts oriented image dimensions and hashes the actual thumbnail bytes', async () => {
    const path = join(root, 'input');
    await sharp({
      create: { width: 20, height: 10, channels: 3, background: 'red' },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toFile(path);
    const result = await service.processFile(path, signal);
    expect(isStoredMediaMetadata(result.meta)).toBe(true);
    expect(mediaPreview(result.meta)).toBe('thumbnail');
    expect(result.meta).toMatchObject({
      kind: 'IMAGE',
      width: 10,
      height: 20,
      thumbnail: {
        width: 10,
        height: 20,
        digest: createHash('sha256').update(result.thumbnail!).digest('hex'),
      },
    });
  });

  it.each(['mp4', 'webm'])(
    'identifies audio-only %s by streams, not container family',
    async (ext) => {
      const path = join(root, `input.${ext}`);
      await runMediaTool(
        'ffmpeg',
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:duration=0.1',
          '-c:a',
          ext === 'mp4' ? 'aac' : 'libopus',
          path,
        ],
        undefined,
        signal,
      );
      const result = await service.processFile(path, signal);
      expect(result.meta.kind).toBe('AUDIO');
      expect(result.thumbnail).toBeUndefined();
      expect(isStoredMediaMetadata(result.meta)).toBe(true);
    },
  );

  it('generates a bounded video thumbnail', async () => {
    const path = join(root, 'input.mp4');
    await runMediaTool(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=64x32:d=0.1',
        '-c:v',
        'mpeg4',
        path,
      ],
      undefined,
      signal,
    );
    const result = await service.processFile(path, signal);
    expect(result.meta).toMatchObject({
      kind: 'VIDEO',
      width: 64,
      height: 32,
    });
    expect(result.thumbnail).toBeDefined();
    expect(isStoredMediaMetadata(result.meta)).toBe(true);
  });

  it('keeps unknown files generic and rejects corrupt recognized media', async () => {
    const path = join(root, 'input');
    await writeFile(path, 'ordinary bytes');
    expect((await service.processFile(path, signal)).meta).toMatchObject({
      kind: 'FILE',
    });
    await writeFile(path, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
    await expect(service.processFile(path, signal)).rejects.toThrow();
  });
});
