import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { LinkPreviewService } from './link-preview.service.js';

/** In-memory AssetDownloadService stand-in: runs the task, records the row, serves find/markLanded. */
function downloadsMock() {
  const rows = new Map<
    string,
    {
      requestKey: string;
      status: 'STAGED' | 'LANDED';
      digest: string | null;
      tmpKey: string;
      bytes: number | null;
    }
  >();
  return {
    rows,
    run: vi.fn(
      async (
        requestKey: string,
        _kind: string,
        _sourceUrl: string,
        task: (report: unknown) => Promise<unknown>,
      ) => {
        const artifact = (await task(() => {})) as {
          digest: string | null;
          tmpKey?: string;
          bytes?: number;
        };
        rows.set(requestKey, {
          requestKey,
          status: 'STAGED',
          digest: artifact.digest,
          tmpKey: artifact.tmpKey ?? randomUUID(),
          bytes: artifact.bytes ?? null,
        });
        return artifact;
      },
    ),
    find: vi.fn(async (requestKey: string) => rows.get(requestKey)),
    markLanded: vi.fn(async (digest: string) => {
      for (const row of rows.values()) {
        if (row.digest === digest) row.status = 'LANDED';
      }
    }),
    progress: vi.fn(() => undefined),
  };
}

function uploadsMock(stageGeneratedBuffer = vi.fn()) {
  return {
    stageGeneratedBuffer,
    landStagedGenerated: vi.fn(async () => 'landed' as const),
  };
}

function serviceWith(
  safeFetch: Record<string, unknown>,
  meta: Record<string, unknown>,
  stageGeneratedBuffer = vi.fn(),
  downloads = downloadsMock(),
): {
  service: LinkPreviewService;
  downloads: ReturnType<typeof downloadsMock>;
} {
  const service = new LinkPreviewService(
    safeFetch as never,
    { parse: vi.fn().mockReturnValue(meta) } as never,
    uploadsMock(stageGeneratedBuffer) as never,
    downloads as never,
  );
  return { service, downloads };
}

/** Spy on the private thumbnail step; the cast keeps the service's public surface untouched. */
function spyThumbnail(service: LinkPreviewService): ReturnType<typeof vi.fn> {
  return vi.spyOn(
    service as unknown as {
      thumbnail: (buf: Buffer, asset?: 'image' | 'favicon') => Promise<Buffer>;
    },
    'thumbnail',
  );
}

describe('LinkPreviewService card generation', () => {
  it('uses page metadata and ignores surrounding text when description exists', async () => {
    const { service } = serviceWith(
      {
        fetchHtml: vi.fn().mockResolvedValue({
          body: '<html>',
          finalUrl: 'https://example.com/final',
        }),
        fetchImage: vi.fn().mockResolvedValue(null),
      },
      { title: 'Page', description: 'Meta description' },
    );
    await expect(
      service.buildCardContent(
        'https://example.com/start',
        'shared words https://example.com/start',
      ),
    ).resolves.toEqual({
      url: 'https://example.com/final',
      title: 'Page',
      description: 'Meta description',
      image: undefined,
      favicon: undefined,
    });
  });

  it('stages image and favicon outside the CAS and returns preview URLs', async () => {
    const stageGeneratedBuffer = vi
      .fn()
      .mockResolvedValueOnce({
        tmpKey: randomUUID(),
        digest: 'a'.repeat(64),
        bytes: 4,
      })
      .mockResolvedValueOnce({
        tmpKey: randomUUID(),
        digest: 'b'.repeat(64),
        bytes: 5,
      });
    const { service } = serviceWith(
      {
        fetchHtml: vi.fn().mockResolvedValue({
          body: '<html>',
          finalUrl: 'https://example.com/',
        }),
        fetchImage: vi.fn().mockResolvedValue({ buf: Buffer.from('not-used') }),
      },
      {
        image: 'https://example.com/image',
        favicon: 'https://example.com/icon',
      },
      stageGeneratedBuffer,
    );
    spyThumbnail(service).mockResolvedValue(Buffer.from('webp'));

    const card = await service.buildCardContent('https://example.com');

    expect(card.image).toMatch(/^\/uploads\/link-staging\//);
    expect(card.favicon).toMatch(/^\/uploads\/link-staging\//);
    expect(card.image).not.toBe(card.favicon);
    expect(stageGeneratedBuffer).toHaveBeenCalledTimes(2);
  });

  it('logs the optional asset type and failure stage without failing the card', async () => {
    const { service } = serviceWith(
      {
        fetchHtml: vi.fn().mockResolvedValue({
          body: '<html>',
          finalUrl: 'https://example.com/',
        }),
        fetchImage: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ buf: Buffer.from('broken') }),
      },
      {
        image: 'https://cdn.example.com/cover.jpg?token=secret',
        favicon: 'https://static.example.com/favicon.ico',
      },
    );
    spyThumbnail(service).mockRejectedValue(new Error('unsupported image'));
    const warn = vi.spyOn(
      (service as unknown as { logger: { warn: (message: string) => void } })
        .logger,
      'warn',
    );

    const card = await service.buildCardContent('https://example.com');
    expect(card.image).toBeUndefined();
    expect(card.favicon).toBeUndefined();
    expect(warn.mock.calls.flat().join(' ')).toContain(
      'asset=link-image stage=download',
    );
    expect(warn.mock.calls.flat().join(' ')).toContain(
      'asset=link-favicon stage=decode',
    );
    expect(warn.mock.calls.flat().join(' ')).not.toContain('token=secret');
  });

  it('logs staging failures separately for optional assets', async () => {
    const { service } = serviceWith(
      {
        fetchHtml: vi.fn().mockResolvedValue({
          body: '<html>',
          finalUrl: 'https://example.com/',
        }),
        fetchImage: vi.fn().mockResolvedValue({ buf: Buffer.from('image') }),
      },
      { favicon: 'https://example.com/favicon.ico' },
      vi.fn().mockRejectedValue(new Error('disk unavailable')),
    );
    spyThumbnail(service).mockResolvedValue(Buffer.from('webp'));
    const warn = vi.spyOn(
      (service as unknown as { logger: { warn: (message: string) => void } })
        .logger,
      'warn',
    );

    const card = await service.buildCardContent('https://example.com');
    expect(card.favicon).toBeUndefined();
    expect(warn.mock.calls.flat().join(' ')).toContain(
      'asset=link-favicon stage=stage host=example.com reason=disk unavailable',
    );
  });

  it('decodes a traditional BMP/DIB ICO favicon before converting it to WebP', async () => {
    const tmpKey = randomUUID();
    const stageGeneratedBuffer = vi.fn().mockResolvedValue({
      tmpKey,
      digest: 'a'.repeat(64),
      bytes: 70,
    });
    const { service } = serviceWith(
      {
        fetchHtml: vi.fn().mockResolvedValue({
          body: '<html>',
          finalUrl: 'https://example.com/',
        }),
        fetchImage: vi.fn().mockResolvedValue({
          buf: dibIco(),
          contentType: 'image/x-icon',
        }),
      },
      { favicon: 'https://example.com/favicon.ico' },
      stageGeneratedBuffer,
    );

    await expect(
      service.buildCardContent('https://example.com'),
    ).resolves.toMatchObject({
      favicon: `/uploads/link-staging/${tmpKey}`,
    });
    const saved = stageGeneratedBuffer.mock.calls[0][0] as Buffer;
    await expect(
      import('sharp').then(({ default: sharp }) => sharp(saved).metadata()),
    ).resolves.toMatchObject({ format: 'webp', width: 96, height: 96 });
  });

  it('fills only description from normalized user text and keeps title required', async () => {
    const { service } = serviceWith(
      {
        fetchHtml: vi.fn().mockResolvedValue({
          body: '<html>',
          finalUrl: 'https://example.com/',
        }),
        fetchImage: vi.fn().mockResolvedValue(null),
      },
      {},
    );
    await expect(
      service.buildCardContent(
        'https://example.com',
        '  hello\n https://example.com   world  ',
      ),
    ).resolves.toMatchObject({ title: '', description: 'hello world' });
  });

  it('builds a domain card when the page cannot be fetched', async () => {
    const { service } = serviceWith(
      { fetchHtml: vi.fn().mockResolvedValue(null) },
      {},
    );
    await expect(
      service.buildCardContent(
        'https://www.example.com/path',
        'Read this https://www.example.com/path later',
      ),
    ).resolves.toEqual({
      url: 'https://www.example.com/path',
      title: 'example.com',
      description: 'Read this later',
    });
  });

  it('keeps an async generation private, gates its staged assets and lands them at consume', async () => {
    const digest = 'a'.repeat(64);
    const tmpKey = randomUUID();
    const { service, downloads } = serviceWith(
      {
        fetchHtml: vi.fn().mockResolvedValue({
          body: '<html>',
          finalUrl: 'https://example.com/',
        }),
        fetchImage: vi.fn().mockResolvedValue({ buf: Buffer.from('image') }),
      },
      { image: 'https://example.com/image' },
      vi.fn().mockResolvedValue({ tmpKey, digest, bytes: 5 }),
    );
    spyThumbnail(service).mockResolvedValue(Buffer.from('webp'));

    const started = service.startGeneration(7, 'https://example.com');
    expect(service.getGeneration(7, started.generationId)?.status).toBe(
      'pending',
    );
    expect(service.getGeneration(8, started.generationId)).toBeUndefined();

    await vi.waitFor(() => {
      expect(service.getGeneration(7, started.generationId)?.status).toBe(
        'succeeded',
      );
    });
    const result = service.getGeneration(7, started.generationId);
    expect(result?.content?.image).toBe(`/uploads/link-staging/${tmpKey}`);
    // Staged reads are authorized per-user through a live generation reference.
    expect(service.canReadStagedAsset(7, tmpKey)).toBe(true);
    expect(service.canReadStagedAsset(8, tmpKey)).toBe(false);
    expect(service.canReadStagedAsset(7, randomUUID())).toBe(false);

    // Consume is the send barrier: land into the CAS, rewrite to the CAS URL.
    await expect(
      service.consumeGeneration(7, started.generationId),
    ).resolves.toMatchObject({
      image: `/uploads/msg-assets/aa/aa/${digest}`,
    });
    expect(downloads.markLanded).toHaveBeenCalledWith(digest);
    // A consumed generation keeps serving its preview until finished.
    expect(service.canReadStagedAsset(7, tmpKey)).toBe(true);
  });

  it('completes generation with a default card when metadata cannot be fetched', async () => {
    const { service } = serviceWith(
      { fetchHtml: vi.fn().mockResolvedValue(null) },
      {},
    );
    const started = service.startGeneration(7, 'https://example.com');

    await vi.waitFor(() => {
      expect(service.getGeneration(7, started.generationId)?.status).toBe(
        'succeeded',
      );
    });
    expect(service.getGeneration(7, started.generationId)?.content).toEqual({
      url: 'https://example.com/',
      title: 'example.com',
      description: 'https://example.com/',
    });
    await expect(
      service.consumeGeneration(7, started.generationId),
    ).resolves.toEqual({
      url: 'https://example.com/',
      title: 'example.com',
      description: 'https://example.com/',
    });
  });

  it('lets the backend reuse a live task or replace a failed task on retry', async () => {
    let resolveHtml!: (value: { body: string; finalUrl: string }) => void;
    const pendingHtml = new Promise<{ body: string; finalUrl: string }>(
      (resolve) => {
        resolveHtml = resolve;
      },
    );
    const { service } = serviceWith(
      {
        fetchHtml: vi
          .fn()
          .mockReturnValueOnce(pendingHtml)
          .mockResolvedValueOnce(null)
          .mockReturnValueOnce(pendingHtml),
        fetchImage: vi.fn().mockResolvedValue(null),
      },
      {},
    );

    const pending = service.startGeneration(7, 'https://example.com');
    const reused = service.startGeneration(
      7,
      'https://example.com',
      '',
      pending.generationId,
    );
    expect(reused.generationId).toBe(pending.generationId);

    const failed = service.startGeneration(7, 'not-a-url');
    await vi.waitFor(() => {
      expect(service.getGeneration(7, failed.generationId)?.status).toBe(
        'failed',
      );
    });
    const replaced = service.startGeneration(
      7,
      'not-a-url',
      '',
      failed.generationId,
    );
    expect(replaced.generationId).not.toBe(failed.generationId);
    expect(replaced.status).toBe('pending');

    resolveHtml({ body: '<html>', finalUrl: 'https://example.com' });
  });

  it('serves a cached card without re-fetching or re-staging', async () => {
    const fetchHtml = vi.fn().mockResolvedValue({
      body: '<html>',
      finalUrl: 'https://example.com/',
    });
    const fetchImage = vi.fn().mockResolvedValue({ buf: Buffer.from('image') });
    const stageGeneratedBuffer = vi.fn().mockResolvedValue({
      tmpKey: randomUUID(),
      digest: 'a'.repeat(64),
      bytes: 5,
    });
    const { service } = serviceWith(
      { fetchHtml, fetchImage },
      { image: 'https://example.com/image' },
      stageGeneratedBuffer,
    );
    spyThumbnail(service).mockResolvedValue(Buffer.from('webp'));

    await service.buildCardContent('https://example.com', '');
    await service.buildCardContent('https://example.com', '');

    expect(fetchHtml).toHaveBeenCalledTimes(1);
    expect(fetchImage).toHaveBeenCalledTimes(1);
    expect(stageGeneratedBuffer).toHaveBeenCalledTimes(1);
  });
});

/** Minimal 1x1, 32-bit ICO whose image payload is a traditional DIB rather than PNG. */
function dibIco(): Buffer {
  const result = Buffer.alloc(70);
  result.writeUInt16LE(0, 0);
  result.writeUInt16LE(1, 2);
  result.writeUInt16LE(1, 4);
  result[6] = 1;
  result[7] = 1;
  result.writeUInt16LE(1, 10);
  result.writeUInt16LE(32, 12);
  result.writeUInt32LE(48, 14);
  result.writeUInt32LE(22, 18);
  result.writeUInt32LE(40, 22);
  result.writeInt32LE(1, 26);
  result.writeInt32LE(2, 30);
  result.writeUInt16LE(1, 34);
  result.writeUInt16LE(32, 36);
  result.writeUInt32LE(4, 42);
  result.set([0x20, 0x80, 0xff, 0xff], 62);
  return result;
}
