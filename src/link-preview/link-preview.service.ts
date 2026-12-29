import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { decodeIco, isIco, type DecodeImage } from 'icojs';
import sharp from 'sharp';
import type { LinkContent } from '../upload/file-content.js';
import { UploadService } from '../upload/upload.service.js';
import {
  AssetDownloadService,
  type AssetDownloadProgress,
} from '../asset-download/asset-download.service.js';
import { SafeFetchService } from './safe-fetch.service.js';
import { OpenGraphService } from './open-graph.service.js';

/**
 * Orchestrates LINK card construction for a URL: SSRF-safe HTML fetch → OpenGraph parse → og:image
 * downscaled to a small WebP thumbnail → staged outside the CAS → landed into the shared message CAS
 * at send time. The result is server-authoritative — the client supplies only the URL, so a sender
 * cannot forge the metadata/assets.
 *
 * Memory holds only the downloader-side view: thin per-user generation records (ownership,
 * consume-once, preview authorization) plus the AssetDownloadService's in-flight coalescing. All
 * durable download state lives in the AssetDownload table (claim via the request_key unique index,
 * STAGED/LANDED lifecycle); generation expiry and orphan cleanup are a later database-driven step,
 * so no in-memory TTL sweeper exists here.
 *
 * A page-fetch failure produces a safe metadata-free card so a valid public URL remains shareable even
 * when its page blocks crawlers or is temporarily unavailable. Optional image/favicon failures merely
 * omit those fields; absent metadata becomes required empty strings. Results are memoized in a bounded
 * LRU so a repeatedly-shared URL (and the send path + the live-preview endpoint) hits the cache
 * instead of re-fetching + re-exposing the server's egress IP.
 */
@Injectable()
export class LinkPreviewService {
  private readonly logger = new Logger(LinkPreviewService.name);
  private readonly cache = new Map<
    string,
    { card: BuiltCard; expires: number }
  >();
  private readonly generations = new Map<string, LinkCardGeneration>();

  constructor(
    private readonly safeFetch: SafeFetchService,
    private readonly og: OpenGraphService,
    private readonly uploads: UploadService,
    private readonly downloads: AssetDownloadService,
  ) {}

  startGeneration(
    userId: number,
    rawUrl: string,
    fallbackText = '',
    requestedGenerationId?: string,
  ): LinkCardGenerationResult {
    if (requestedGenerationId) {
      const existing = this.getOwnedGeneration(userId, requestedGenerationId);
      if (existing && existing.status !== 'failed') {
        return this.generationResult(existing);
      }
      if (existing) this.generations.delete(existing.id);
    }
    const id = randomUUID();
    this.generations.set(id, {
      id,
      userId,
      status: 'pending',
      createdAt: Date.now(),
    });
    void this.runGeneration(id, rawUrl, fallbackText);
    return {
      generationId: id,
      status: 'pending',
      // Advisory only: the client's poll-abandon deadline. Server-side removal is
      // the later database-driven cleanup, not this value.
      expiresAt: Date.now() + GENERATION_TTL_MS,
    };
  }

  getGeneration(
    userId: number,
    id: string,
  ): LinkCardGenerationResult | undefined {
    const generation = this.getOwnedGeneration(userId, id);
    if (!generation) return undefined;
    return this.generationResult(generation);
  }

  private generationResult(
    generation: LinkCardGeneration,
  ): LinkCardGenerationResult {
    return {
      generationId: generation.id,
      status: generation.status,
      expiresAt: generation.createdAt + GENERATION_TTL_MS,
      ...(generation.card
        ? { content: previewContentOf(generation.card) }
        : {}),
      ...(generation.status === 'pending' && generation.progressKey
        ? { progress: this.downloads.progress(generation.progressKey) }
        : {}),
    };
  }

  /**
   * Consume a succeeded generation for message persistence: land every staged artifact into the
   * CAS (the two-phase send barrier — the MediaAsset row must exist before writeMsgToThread's
   * transaction reads it for the wire payload digest), rewrite the preview URLs to their CAS form
   * and return exactly the card the user reviewed.
   */
  async consumeGeneration(
    userId: number,
    id: string,
  ): Promise<LinkContent | undefined> {
    const generation = this.getOwnedGeneration(userId, id);
    if (generation?.status !== 'succeeded' || !generation.card) {
      return undefined;
    }
    const content: LinkContent = { ...generation.card.content };
    for (const asset of generation.card.assets) {
      const row = await this.downloads.find(asset.requestKey);
      if (row?.status !== 'LANDED') {
        await this.uploads.landStagedGenerated(
          asset.tmpKey,
          asset.digest,
          asset.bytes ?? 0,
        );
        await this.downloads.markLanded(asset.digest);
      }
      const url = casUrl(asset.digest);
      if (asset.kind === 'link-image') content.image = url;
      else if (asset.kind === 'link-favicon') content.favicon = url;
    }
    return content;
  }

  finishGeneration(userId: number, id: string): void {
    const generation = this.generations.get(id);
    if (generation?.userId === userId) this.generations.delete(id);
  }

  /**
   * Pre-send asset authorization for the staging route: a logged-in user may read a staged
   * artifact's bytes only while one of their live generations references it. Ownership of the
   * underlying download row is irrelevant (rows are shared across users by request key); what
   * this gate proves is "this user is actively previewing a card that contains this artifact".
   */
  canReadStagedAsset(userId: number, tmpKey: string): boolean {
    for (const generation of this.generations.values()) {
      if (generation.userId !== userId || !generation.card) continue;
      if (generation.card.assets.some((asset) => asset.tmpKey === tmpKey)) {
        return true;
      }
    }
    return false;
  }

  /** Public card form (staging preview URLs) — also the live-preview entry point. */
  async buildCardContent(
    rawUrl: string,
    fallbackText = '',
  ): Promise<LinkContent> {
    return previewContentOf(await this.buildCard(rawUrl, fallbackText));
  }

  private async runGeneration(
    id: string,
    rawUrl: string,
    fallbackText: string,
  ): Promise<void> {
    const generation = this.generations.get(id);
    if (!generation) return;
    try {
      const card = await this.buildCard(rawUrl, fallbackText, generation);
      const live = this.generations.get(id);
      if (!live) return;
      live.card = card;
      live.status = 'succeeded';
    } catch {
      const live = this.generations.get(id);
      if (live) live.status = 'failed';
    }
  }

  private getOwnedGeneration(
    userId: number,
    id: string,
  ): LinkCardGeneration | undefined {
    const generation = this.generations.get(id);
    if (!generation || generation.userId !== userId) return undefined;
    return generation;
  }

  private async buildCard(
    rawUrl: string,
    fallbackText: string,
    generation?: LinkCardGeneration,
  ): Promise<BuiltCard> {
    const key = JSON.stringify([
      this.normalizeUrl(rawUrl),
      this.descriptionFallback(fallbackText, rawUrl),
    ]);
    const hit = this.cacheGet(key);
    if (hit) return hit;

    try {
      const page = await this.downloadPage(rawUrl, generation);
      if (!page) {
        throw new LinkPreviewGenerationError('page could not be fetched');
      }
      const meta = this.og.parse(page.body, page.finalUrl, 'first', 'first');
      const image = await this.localizeImage(
        meta.image,
        'link-image',
        generation,
      );
      const favicon = await this.localizeImage(
        meta.favicon,
        'link-favicon',
        generation,
      );
      const card: BuiltCard = {
        content: {
          url: page.finalUrl,
          title: meta.title ?? '',
          description:
            meta.description ?? this.descriptionFallback(fallbackText, rawUrl),
          siteName: meta.siteName,
        },
        assets: [...(image ? [image] : []), ...(favicon ? [favicon] : [])],
      };
      this.cacheSet(key, card);
      return card;
    } catch (e) {
      this.logger.debug(
        `link-preview metadata unavailable for ${rawUrl}: ${(e as Error).message}`,
      );
      const card: BuiltCard = {
        content: this.buildDefaultCard(rawUrl, fallbackText),
        assets: [],
      };
      this.cacheSet(key, card);
      return card;
    }
  }

  /**
   * Page fetches ride the generic downloader: one row (kind link-page, digest stays null) per
   * normalized URL, so concurrent generations of the same page coalesce into one physical fetch
   * and share progress. The row is a coordination/audit record only — the HTML bytes are not
   * persisted; completed cards memoize in the LRU instead.
   */
  private async downloadPage(
    rawUrl: string,
    generation?: LinkCardGeneration,
  ): Promise<{ body: string; finalUrl: string } | null> {
    const requestKey = `link-page:${this.normalizeUrl(rawUrl)}`;
    if (generation) generation.progressKey = requestKey;
    let page: { body: string; finalUrl: string } | null = null;
    await this.downloads.run(
      requestKey,
      'link-page',
      rawUrl,
      async (report) => {
        page = await this.safeFetch.fetchHtml(rawUrl, report);
        if (!page) {
          throw new LinkPreviewGenerationError('page could not be fetched');
        }
        return { digest: null };
      },
    );
    return page;
  }

  /** Download, normalize and stage an optional card artifact outside the CAS. */
  private async localizeImage(
    imageUrl: string | undefined,
    kind: 'link-image' | 'link-favicon',
    generation?: LinkCardGeneration,
  ): Promise<StagedCardAsset | undefined> {
    if (!imageUrl) return undefined;
    const requestKey = `${kind}:${this.normalizeUrl(imageUrl)}`;
    if (generation) generation.progressKey = requestKey;
    try {
      const artifact = await this.downloads.run(
        requestKey,
        kind,
        imageUrl,
        async (report) => {
          const img = await this.safeFetch.fetchImage(imageUrl, report);
          if (!img) {
            throw new LinkPreviewGenerationError('asset could not be fetched');
          }
          let thumb: Buffer;
          try {
            thumb = await this.thumbnail(
              img.buf,
              kind === 'link-favicon' ? 'favicon' : 'image',
            );
          } catch (error) {
            this.logger.warn(
              `link-preview optional asset omitted asset=${kind} stage=decode host=${safeAssetHost(imageUrl)} format=${assetFormat(img.buf)} contentType=${img.contentType ?? 'unknown'} bytes=${img.buf.length} reason=${assetErrorMessage(error)}`,
            );
            throw new LinkPreviewGenerationError('asset could not be decoded', {
              cause: error,
            });
          }
          try {
            return await this.uploads.stageGeneratedBuffer(thumb);
          } catch (error) {
            this.logger.warn(
              `link-preview optional asset omitted asset=${kind} stage=stage host=${safeAssetHost(imageUrl)} reason=${assetErrorMessage(error)}`,
            );
            throw new LinkPreviewGenerationError('asset could not be staged', {
              cause: error,
            });
          }
        },
      );
      if (!artifact.digest || !artifact.tmpKey) {
        throw new LinkPreviewGenerationError('asset produced no artifact');
      }
      return {
        requestKey,
        kind,
        digest: artifact.digest,
        tmpKey: artifact.tmpKey,
        ...(artifact.bytes !== undefined ? { bytes: artifact.bytes } : {}),
      };
    } catch (error) {
      // The row records the failure for the next attempt; the asset is optional,
      // so the card succeeds without it.
      this.logger.warn(
        `link-preview optional asset omitted asset=${kind} stage=download host=${safeAssetHost(imageUrl)} reason=${assetErrorMessage(error)}`,
      );
      return undefined;
    }
  }

  /** Build the server-authoritative fallback shown when the target exposes no usable preview. */
  private buildDefaultCard(rawUrl: string, fallbackText: string): LinkContent {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch (cause) {
      throw new LinkPreviewGenerationError('invalid link URL', { cause });
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new LinkPreviewGenerationError('unsupported link URL protocol');
    }
    const canonicalUrl = url.toString();
    const title = url.hostname.replace(/^www\./i, '').slice(0, MAX_TITLE_LEN);
    return {
      url: canonicalUrl,
      title,
      description:
        this.descriptionFallback(fallbackText, rawUrl) ||
        canonicalUrl.slice(0, MAX_DESC_LEN),
    };
  }

  private descriptionFallback(text: string, targetUrl: string): string {
    const withoutUrl = text.split(targetUrl).join(' ');
    const normalized = withoutUrl.replace(/\s+/g, ' ').trim();
    return normalized.slice(0, MAX_DESC_LEN);
  }

  /** og:image → small square thumbnail: EXIF-orient + cover-crop to THUMB_PX + webp. A pixel cap on the
   *  SOURCE decode defuses decompression bombs (a tiny file expanding into a huge canvas). Mirrors the
   *  avatar pipeline's rotate+resize+webp + pixel-cap shape. */
  private async thumbnail(
    buf: Buffer,
    asset: 'image' | 'favicon' = 'image',
  ): Promise<Buffer> {
    const source =
      asset === 'favicon' && isIco(buf)
        ? Buffer.from(this.selectIcoFrame(await decodeIco(buf)).buffer)
        : buf;
    const meta = await sharp(source).metadata();
    if ((meta.width ?? 0) * (meta.height ?? 0) > MAX_SRC_PIXELS) {
      throw new Error('og:image too large in pixels');
    }
    return sharp(source)
      .rotate()
      .resize(THUMB_PX, THUMB_PX, { fit: 'cover', position: 'center' })
      .webp({ quality: 85 })
      .toBuffer();
  }

  private selectIcoFrame(frames: DecodeImage[]): DecodeImage {
    if (frames.length === 0) throw new Error('ICO contains no images');
    return frames.sort((left, right) => {
      const leftLargeEnough = left.width >= THUMB_PX && left.height >= THUMB_PX;
      const rightLargeEnough =
        right.width >= THUMB_PX && right.height >= THUMB_PX;
      if (leftLargeEnough !== rightLargeEnough) return leftLargeEnough ? -1 : 1;

      const leftArea = left.width * left.height;
      const rightArea = right.width * right.height;
      if (leftArea !== rightArea)
        return leftLargeEnough ? leftArea - rightArea : rightArea - leftArea;
      return right.bpp - left.bpp;
    })[0];
  }

  /** Canonical cache key: drop fragment, lowercase host, strip default port, sort query, drop trailing
   *  slash. Query is kept (many sites key content on it) but ordered so equivalent URLs collide. */
  private normalizeUrl(rawUrl: string): string {
    let u: URL;
    try {
      u = new URL(rawUrl);
    } catch {
      return rawUrl;
    }
    u.hash = '';
    u.hostname = u.hostname.toLowerCase();
    if (
      (u.protocol === 'http:' && u.port === '80') ||
      (u.protocol === 'https:' && u.port === '443')
    ) {
      u.port = '';
    }
    u.searchParams.sort();
    let s = u.toString();
    if (s.endsWith('/')) s = s.slice(0, -1);
    return s;
  }

  private cacheGet(key: string): BuiltCard | undefined {
    const e = this.cache.get(key);
    if (!e) return undefined;
    if (e.expires < Date.now()) {
      this.cache.delete(key);
      return undefined;
    }
    // LRU refresh: re-insert at the tail (Map preserves insertion order).
    this.cache.delete(key);
    this.cache.set(key, e);
    return e.card;
  }

  private cacheSet(key: string, card: BuiltCard, ttlMs = CACHE_TTL): void {
    this.cache.set(key, { card, expires: Date.now() + ttlMs });
    while (this.cache.size > CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}

const THUMB_PX = 96;
const MAX_SRC_PIXELS = 4000 * 4000; // source-decode cap (decompression-bomb guard)

const CACHE_TTL = 24 * 60 * 60 * 1000; // 24h for a successfully-built card
const CACHE_MAX = 512;
const MAX_DESC_LEN = 500;
const MAX_TITLE_LEN = 300;
const GENERATION_TTL_MS = 5 * 60 * 1000; // advisory client poll deadline only

type LinkCardGenerationStatus = 'pending' | 'succeeded' | 'failed';

/** A staged card artifact as the generation and cache reference it. */
interface StagedCardAsset {
  requestKey: string;
  kind: 'link-image' | 'link-favicon';
  digest: string;
  tmpKey: string;
  bytes?: number;
}

/** The fully built card: display content plus its staged artifacts. */
interface BuiltCard {
  content: LinkContent;
  assets: StagedCardAsset[];
}

interface LinkCardGeneration {
  id: string;
  userId: number;
  status: LinkCardGenerationStatus;
  /** Card set when the generation succeeds; preview/persist forms derive from it. */
  card?: BuiltCard;
  /** Request key of the download currently driving this generation's progress. */
  progressKey?: string;
  createdAt: number;
}

export interface LinkCardGenerationResult {
  generationId: string;
  status: LinkCardGenerationStatus;
  expiresAt: number;
  content?: LinkContent;
  progress?: AssetDownloadProgress;
}

/** Preview URLs point at the authenticated staging route; the persisted form carries CAS URLs. */
function previewContentOf(card: BuiltCard): LinkContent {
  const content: LinkContent = { ...card.content };
  for (const asset of card.assets) {
    const url = `/uploads/link-staging/${asset.tmpKey}`;
    if (asset.kind === 'link-image') content.image = url;
    else if (asset.kind === 'link-favicon') content.favicon = url;
  }
  return content;
}

function casUrl(digest: string): string {
  return `/uploads/msg-assets/${digest.slice(0, 2)}/${digest.slice(2, 4)}/${digest}`;
}

function safeAssetHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || 'unknown';
  } catch {
    return 'invalid';
  }
}

function assetErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}

function assetFormat(buf: Buffer): string {
  if (isIco(buf)) return 'ico';
  if (buf.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return 'unknown';
}

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

export class LinkPreviewGenerationError extends Error {}
