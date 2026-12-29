import {
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch, type Dispatcher } from 'undici';

/** undici fetch's Response type (its module does not export a named `Response` re-export reliably
 *  across versions, so derive it from the function return). */
type UndiciResponse = Awaited<ReturnType<typeof undiciFetch>>;
import ipaddr from 'ipaddr.js';

/**
 * SSRF-safe outbound fetch for the link-preview feature. This is the ONLY place in the codebase that
 * fetches an arbitrary user-supplied URL — every other outbound HTTP (federation) is scoped to
 * admin-trusted peer domains. Fetching a user-controlled target is an SSRF amplification surface, so
 * every request here passes through:
 *
 * 1. Shape validation — http(s) only, no userinfo, no .onion/.i2p, bounded length.
 * 2. DNS resolution + IP classification — reject private/loopback/link-local/reserved/CGNAT/0.0.0.0/8
 *    /multicast addresses (and IPv4-mapped IPv6, the classic ::ffff:0:0/96 bypass).
 * 3. Connect-time IP pinning — the TCP connect uses a custom `lookup` returning the address we already
 *    validated, with NO second DNS call. This closes DNS rebinding (a host that returns a public IP to
 *    the validator then a private IP at connect time cannot be reached).
 * 4. Manual redirect handling — each `Location` hop is re-resolved + re-classified from scratch, capped
 *    at MAX_REDIRECTS, so a chain cannot land on an internal address at hop N.
 * 5. Hard limits — connect + overall timeouts, a streaming body-size cap (aborts mid-download rather
 *    than buffering an attacker's terabyte stream), and content-type enforcement.
 *
 * Ordinary fetch failures return null; shutdown rejects admission and propagates cancellation.
 * The caller decides whether unavailable HTML or an optional asset permits a fallback card.
 */
/** Byte-level progress for an in-flight body transfer. `total` is the final hop's Content-Length
 *  when the server declared one, else null. Fired per received chunk; the caller owns throttling. */
export type SafeFetchProgress = (
  received: number,
  total: number | null,
) => void;

/** Thrown for transport-level failures worth one bounded retry (connect failure, timeout, or a
 *  body truncated below its declared Content-Length). Permanent rejections never retry. */
class RetryableFetchError extends Error {}

@Injectable()
export class SafeFetchService
  implements OnModuleDestroy, BeforeApplicationShutdown
{
  private readonly logger = new Logger(SafeFetchService.name);
  private readonly shutdown = new AbortController();
  private readonly requests = new Set<Promise<unknown>>();

  onModuleDestroy(): void {
    // Close network admission before any module's before-shutdown hook waits for
    // business work which might otherwise start another preview request.
    this.shutdown.abort(new Error('link-preview network shutting down'));
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.onModuleDestroy();
    const results = await Promise.allSettled([...this.requests]);
    const errors = results.flatMap((result) =>
      result.status === 'rejected' &&
      result.reason !== this.shutdown.signal.reason
        ? [result.reason as unknown]
        : [],
    );
    if (errors.length)
      throw new AggregateError(errors, 'link-preview network shutdown failed');
  }

  /** Fetch a text/html document. Returns the body + the final (post-redirect) URL, or null. */
  async fetchHtml(
    rawUrl: string,
    onProgress?: SafeFetchProgress,
  ): Promise<{ body: string; finalUrl: string } | null> {
    const r = await this.safeGet(
      rawUrl,
      'text/html,application/xhtml+xml',
      MAX_HTML_BYTES,
      onProgress,
    );
    if (!r) return null;
    if (!r.contentType.startsWith('text/html')) {
      this.logger.warn(
        `link-preview html rejected host=${safeHostname(r.finalUrl)} contentType=${r.contentType || 'missing'}`,
      );
      return null;
    }
    return { body: r.body.toString('utf8'), finalUrl: r.finalUrl };
  }

  /** Fetch an image. Returns the raw bytes + content-type, or null. */
  async fetchImage(
    rawUrl: string,
    onProgress?: SafeFetchProgress,
  ): Promise<{ buf: Buffer; contentType: string } | null> {
    const r = await this.safeGet(
      rawUrl,
      'image/*',
      MAX_IMAGE_BYTES,
      onProgress,
    );
    if (!r) return null;
    if (!r.contentType.startsWith('image/')) return null;
    return { buf: r.body, contentType: r.contentType };
  }

  /** Core SSRF-safe GET with bounded retry on transport-level failures. Permanent rejections
   *  (SSRF shape/DNS classification, HTTP status, content-type) return null immediately. */
  private async safeGet(
    rawUrl: string,
    accept: string,
    maxBytes: number,
    onProgress?: SafeFetchProgress,
  ): Promise<{ body: Buffer; finalUrl: string; contentType: string } | null> {
    this.shutdown.signal.throwIfAborted();
    const request = Promise.resolve().then(() =>
      this.safeGetWithRetry(rawUrl, accept, maxBytes, onProgress),
    );
    this.requests.add(request);
    try {
      return await request;
    } finally {
      this.requests.delete(request);
    }
  }

  /** One attempt = the full redirect chain. Transport-level failures (connect, timeout, truncation)
   *  are retried up to FETCH_ATTEMPTS times with a short backoff; the retry mirrors the federation
   *  media client's bounded-retry discipline so a flaky hop does not immediately degrade the card. */
  private async safeGetWithRetry(
    rawUrl: string,
    accept: string,
    maxBytes: number,
    onProgress?: SafeFetchProgress,
  ): Promise<{ body: Buffer; finalUrl: string; contentType: string } | null> {
    for (let attempt = 1; ; attempt++) {
      let retryable: RetryableFetchError | undefined;
      try {
        return await this.safeGetWithSignal(
          rawUrl,
          accept,
          maxBytes,
          this.shutdown.signal,
          onProgress,
        );
      } catch (error) {
        if (error instanceof RetryableFetchError) retryable = error;
        else throw error;
      }
      if (attempt >= FETCH_ATTEMPTS || this.shutdown.signal.aborted) {
        this.logger.warn(
          `link-preview fetch rejected host=${safeHostname(rawUrl)} reason=${retryable!.message}`,
        );
        return null;
      }
      await delay(RETRY_BACKOFF_MS, this.shutdown.signal);
    }
  }

  private async safeGetWithSignal(
    rawUrl: string,
    accept: string,
    maxBytes: number,
    signal: AbortSignal,
    onProgress?: SafeFetchProgress,
  ): Promise<{ body: Buffer; finalUrl: string; contentType: string } | null> {
    signal.throwIfAborted();
    let url: URL;
    try {
      url = this.validateUrlShape(rawUrl);
    } catch (error) {
      this.logger.warn(
        `link-preview URL rejected host=${safeHostname(rawUrl)} reason=${errorMessage(error)}`,
      );
      return null;
    }
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        signal.throwIfAborted();
        const ips = await this.resolveAndClassify(url.hostname);
        signal.throwIfAborted();
        const r = await this.fetchHop(
          url,
          ips,
          accept,
          maxBytes,
          signal,
          onProgress,
        );
        signal.throwIfAborted();
        if (!r) return null;
        if (r.kind === 'redirect') {
          url = r.url;
          onProgress?.(0, null); // a redirect resets the progress baseline
          continue;
        }
        return { body: r.body, finalUrl: url.href, contentType: r.contentType };
      }
      return null; // too many redirects
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof RetryableFetchError) throw error;
      this.logger.warn(
        `link-preview fetch rejected host=${url.hostname} reason=${errorMessage(error)}`,
      );
      return null;
    }
  }

  /** One SSRF-pinned fetch + its redirect/body decision. The pinned Agent is created here and CLOSED in
   *  the finally — each redirect hop needs its own IP pin, so one Agent per hop; closing it releases the
   *  keep-alive socket pool instead of leaking it across a redirect chain. */
  private async fetchHop(
    url: URL,
    ips: Array<{ address: string; family: number }>,
    accept: string,
    maxBytes: number,
    shutdownSignal: AbortSignal,
    onProgress?: SafeFetchProgress,
  ): Promise<
    | { kind: 'redirect'; url: URL }
    | { kind: 'ok'; body: Buffer; contentType: string }
    | null
  > {
    shutdownSignal.throwIfAborted();
    const signal = AbortSignal.any([
      shutdownSignal,
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ]);
    const dispatcher = this.pinnedDispatcher(ips);
    try {
      let res: UndiciResponse;
      try {
        res = await undiciFetch(url, {
          method: 'GET',
          redirect: 'manual',
          dispatcher,
          headers: { 'User-Agent': USER_AGENT, Accept: accept },
          signal,
        });
      } catch (e) {
        if (shutdownSignal.aborted) throw e;
        // Connect-level failures (DNS stall, refused socket, timeout) are worth one bounded retry;
        // the per-attempt warn stays so operators see each hop's failure.
        this.logger.warn(
          `link-preview connect failed host=${url.hostname} reason=${errorMessage(e)}`,
        );
        throw new RetryableFetchError(
          `connect failed host=${safeHostname(url.href)} reason=${errorMessage(e)}`,
        );
      }
      // 3xx: drain + follow the Location as a freshly re-validated target.
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        await this.drain(res);
        if (!loc) {
          this.logger.warn(
            `link-preview redirect rejected host=${url.hostname} reason=missing-location`,
          );
          return null;
        }
        try {
          return {
            kind: 'redirect',
            url: this.validateUrlShape(new URL(loc, url.href).href),
          };
        } catch (error) {
          this.logger.warn(
            `link-preview redirect rejected host=${url.hostname} reason=${errorMessage(error)}`,
          );
          return null;
        }
      }
      if (res.status < 200 || res.status >= 300) {
        await this.drain(res);
        this.logger.warn(
          `link-preview HTTP rejected host=${url.hostname} status=${res.status}`,
        );
        return null;
      }
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      const declared = parseContentLength(res.headers.get('content-length'));
      const body = await this.readCapped(
        res.body,
        maxBytes,
        declared,
        onProgress,
      );
      // Truncation guard: a stream that ends below its declared Content-Length is a transport
      // failure, not a format problem — classify it for the bounded retry instead of letting the
      // truncated bytes flow into the decode stage with a misleading error.
      if (declared !== null && body.length < declared) {
        throw new RetryableFetchError(
          `body truncated host=${safeHostname(url.href)} received=${body.length} declared=${declared}`,
        );
      }
      return { kind: 'ok', body, contentType };
    } finally {
      await dispatcher.close().catch((error: unknown) => {
        this.logger.error('Could not close link-preview dispatcher', error);
        throw error;
      });
    }
  }

  /** Stream a response body into a Buffer, aborting (and throwing) once `maxBytes` is exceeded — a
   *  streaming cap so an attacker cannot exhaust memory with an endless body. Reports byte-level
   *  progress to the caller (per chunk; the caller owns throttling). */
  private async readCapped(
    body: UndiciResponse['body'],
    maxBytes: number,
    declaredBytes: number | null,
    onProgress?: SafeFetchProgress,
  ): Promise<Buffer> {
    if (!body) {
      if (onProgress && declaredBytes !== null && declaredBytes > 0) {
        onProgress(0, declaredBytes);
      }
      return Buffer.alloc(0);
    }
    const stream = body as unknown as ReadableStream<Uint8Array>;
    const reader = stream.getReader();
    const chunks: Buffer[] = [];
    let received = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`body exceeds ${maxBytes} bytes`);
        }
        chunks.push(Buffer.from(value));
        onProgress?.(received, declaredBytes);
      }
      return Buffer.concat(chunks);
    } finally {
      reader.releaseLock();
    }
  }

  /** Consume + discard a response body so its socket returns to the keep-alive pool (undici's
   *  Response.dump). Best-effort — a failure simply tears the connection down. */
  private async drain(res: UndiciResponse): Promise<void> {
    try {
      await (res as unknown as { dump?: () => Promise<unknown> }).dump?.();
    } catch {
      // ignore
    }
  }

  /** Build an undici Agent whose connect pins to one of the pre-validated IPs. The validator resolved
   *  the host once; connect never re-resolves, so DNS rebinding (public at validate time, private at
   *  connect time) is impossible. */
  private pinnedDispatcher(
    ips: Array<{ address: string; family: number }>,
  ): Dispatcher {
    return new Agent({
      connect: {
        timeout: CONNECT_TIMEOUT_MS,
        lookup: this.pinnedLookup(ips),
      },
    });
  }

  /** Node may request either one address or every address (`options.all`). Undici enables the latter
   *  for dual-stack connection selection; returning the single-address callback shape in that case makes
   *  Node interpret the string as an address record and eventually connect to `undefined`. */
  private pinnedLookup(
    ips: Array<{ address: string; family: number }>,
  ): LookupFunction {
    return (_host, options, callback) => {
      if (options.all) {
        callback(null, ips);
        return;
      }

      const selected =
        options.family === 4 || options.family === 6
          ? ips.find((entry) => entry.family === options.family)
          : ips[0];
      if (!selected) {
        const error = new Error('no validated address for requested family');
        (error as NodeJS.ErrnoException).code = 'ENOTFOUND';
        callback(error as NodeJS.ErrnoException, '', 0);
        return;
      }
      callback(null, selected.address, selected.family);
    };
  }

  /** Resolve the hostname and reject if ANY resolved address is non-public (it takes only one private
   *  record to be an SSRF vector). Returns the validated addresses for connect pinning. */
  private async resolveAndClassify(
    host: string,
  ): Promise<Array<{ address: string; family: number }>> {
    let entries: Array<{ address: string; family: number }>;
    try {
      entries = await dnsLookup(host, { all: true, verbatim: true });
    } catch {
      throw new Error(`dns lookup failed: ${host}`);
    }
    if (entries.length === 0) throw new Error(`no dns records: ${host}`);
    for (const e of entries) {
      if (!this.isPublicIp(e.address)) {
        throw new Error(`blocked address ${e.address} for ${host}`);
      }
    }
    return entries;
  }

  /** Classify a resolved IP as public. ipaddr.js `range()` names the standard private/reserved
   *  ranges; we additionally block CGNAT (100.64.0.0/10) and 0.0.0.0/8 explicitly (range() treats the
   *  former as ordinary internet), and unwrap IPv4-mapped IPv6 before classifying. */
  private isPublicIp(address: string): boolean {
    let parsed: ipaddr.IPv4 | ipaddr.IPv6;
    try {
      parsed = ipaddr.parse(address);
    } catch {
      return false;
    }
    if (parsed.kind() === 'ipv6') {
      // IPv4-mapped IPv6 (::ffff:a.b.c.d): unwrap + classify the inner IPv4 (the standard bypass).
      try {
        parsed = (parsed as ipaddr.IPv6).toIPv4Address();
      } catch {
        // genuine IPv6 — classify below
      }
    }
    if (BLOCKED_RANGES.has(parsed.range())) return false;
    if (parsed.kind() === 'ipv4') {
      const v4 = parsed as ipaddr.IPv4;
      for (const [net, bits] of EXTRA_BLOCKED_IPV4) {
        if (v4.match(net, bits)) return false;
      }
    }
    return true;
  }

  /** Reject non-http(s), userinfo, darknet, empty-host, or overlong URLs. */
  private validateUrlShape(rawUrl: string): URL {
    if (rawUrl.length > MAX_URL_LEN) throw new Error('url too long');
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new Error('invalid url');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`disallowed scheme ${url.protocol}`);
    }
    if (!url.hostname) throw new Error('empty host');
    if (url.username || url.password) throw new Error('userinfo not allowed');
    const host = url.hostname.toLowerCase();
    if (host.endsWith('.onion') || host.endsWith('.i2p')) {
      throw new Error('darknet host');
    }
    return url;
  }
}

const USER_AGENT = 'SOMSLinkPreview/1.0 (+link card)';
const CONNECT_TIMEOUT_MS = 5000;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_HTML_BYTES = 1024 * 1024; // 1 MB
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB og:image download cap
const MAX_REDIRECTS = 5;
const FETCH_ATTEMPTS = 3; // initial attempt plus two bounded retries
const RETRY_BACKOFF_MS = 250;

/** Content-Length as a non-negative safe integer, else null (chunked / malformed). */
function parseContentLength(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('aborted'));
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
const MAX_URL_LEN = 2048;

/** ipaddr.js `range()` values that must never be an outbound target. */
const BLOCKED_RANGES = new Set([
  'unspecified',
  'private',
  'loopback',
  'linkLocal',
  'reserved',
  'multicast',
  'broadcast',
  'uniqueLocal',
]);

/** IPv4 ranges ipaddr.js `range()` does NOT classify as non-internet, blocked explicitly here. */
const EXTRA_BLOCKED_IPV4: Array<[ipaddr.IPv4, number]> = [
  ipaddr.parseCIDR('100.64.0.0/10') as [ipaddr.IPv4, number], // CGNAT
  ipaddr.parseCIDR('0.0.0.0/8') as [ipaddr.IPv4, number], // "this network"
];

function safeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || 'invalid';
  } catch {
    return 'invalid';
  }
}

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';

  const details: string[] = [error.message];
  let cause = error.cause;
  while (cause instanceof Error && details.length < 4) {
    const code = (cause as NodeJS.ErrnoException).code;
    details.push(code ? `${cause.message} (${code})` : cause.message);
    cause = cause.cause;
  }
  return details.join(': ');
}
