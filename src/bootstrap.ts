import { ValidationPipe, RequestMethod } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fastifyHelmet from '@fastify/helmet';
import fastifyCompress from '@fastify/compress';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import { mkdirSync, createReadStream } from 'fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { AllExceptionsFilter } from './common/exception.filter.js';
import { SerializeInterceptor } from './common/serialize.interceptor.js';
import {
  MEDIA_TOKEN_COOKIE,
  refreshSessionCookies,
} from './auth/media-token.js';
import { BusinessException } from './common/business.exception.js';
import { BearerAuthService } from './auth/bearer-auth.service.js';
import { MediaAccessService } from './upload/media-access.service.js';
import { LinkPreviewService } from './link-preview/link-preview.service.js';
import { BusinessCode } from './common/business-code.js';
import {
  CLIENT_API_PREFIX,
  FEDERATION_API_PREFIX,
  FEDERATION_DISCOVERY_PATH,
} from './federation/federation-protocol.js';
import { dataDirectory } from './common/data-directory.js';
import { readStartupConfig } from './common/startup-config.js';
import { ResumableUploadService } from './upload/resumable-upload.service.js';
import { UploadActivityService } from './upload/upload-activity.service.js';
import { registerUploadActivityTransport } from './upload/upload-activity.transport.js';
import { HttpAdmissionService } from './http/http-admission.service.js';

// Keep the buffered multipart compatibility transport bounded independently of message file size.
// Browser and native message attachments use resumable chunks; raising their complete-file limit
// must not allow a whole GiB to be buffered by a single multipart upload. Avatar validation keeps
// its separate format, dimension, and byte limits.
const MULTIPART_LIMIT = 100 * 1024 * 1024;

/** Browser/WebView cache lifetimes for authenticated uploads. Images are useful to retain briefly;
 * video/audio get a shorter window to limit WebView disk growth. */
const IMAGE_CACHE_MAX_AGE_SECONDS = 3 * 24 * 60 * 60;
const VIDEO_AUDIO_CACHE_MAX_AGE_SECONDS = 24 * 60 * 60;
const FILE_CACHE_MAX_AGE_SECONDS = 14 * 24 * 60 * 60;

/** Federation owns its entire protocol namespace outside the client prefix.
 * New S2S controllers inherit this boundary without duplicating their routes here. */
export const GLOBAL_PREFIX_EXCLUSIONS = [
  { path: FEDERATION_DISCOVERY_PATH, method: RequestMethod.GET },
  {
    path: `${FEDERATION_API_PREFIX}/{*path}`,
    method: RequestMethod.ALL,
  },
] as const;

/** Matches a CAS shard URL at the start of a request path and captures the 64-hex digest. The
 *  /uploads/ preHandler uses this to decide whether a request needs per-object authorization (a
 *  shard path → yes; avatars → no, auth-n-only). No `g` flag: .exec is stateless
 *  across requests, which the shared hook requires. */
const SHARD_DIGEST_GATE_RE =
  /^\/uploads\/(?:msg-assets|thumbnails)\/[0-9a-f]{2}\/[0-9a-f]{2}\/([0-9a-f]{64})(?:\?|$)/;

/** Extract the token from an `Authorization: Bearer <token>` header, case-insensitive. Used as
 *  the cross-origin fallback for /uploads/* (native <img> can't set headers → they use the
 *  media_token cookie; the Tauri media proxy + other native clients send Bearer instead). */
function extractBearer(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^\s*Bearer\s+(.+?)\s*$/i.exec(header);
  return match ? match[1] : undefined;
}

/** Media extensions served INLINE from /uploads. Images (magic-byte-verified at POST /upload) plus
 *  video/audio containers — the latter so <video src>/<audio src> can stream-play rather than being
 *  forced to download. Everything else (generic files: .html/.svg/.exe/...) is forced to download so
 *  it can never inline-render in this origin (XSS via the same-origin httpOnly media_token cookie). */
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'flv', 'avi']);
const AUDIO_EXTS = new Set(['mp3', 'ogg', 'opus', 'wav', 'm4a', 'flac', 'aac']);

function resourceExtension(resourcePath: string): string {
  const dot = resourcePath.lastIndexOf('.');
  return dot < 0 ? '' : resourcePath.slice(dot + 1).toLowerCase();
}

/** Whether a /uploads resource path should be served inline (image/video/audio via <img>/<video>/
 *  <audio src>) or forced to a download. Non-media user uploads MUST download. */
function isInlineMedia(resourcePath: string): boolean {
  const ext = resourceExtension(resourcePath);
  return IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext);
}

/** Cache policy for one authenticated upload response. Exported so the policy is pinned by a focused
 * unit test without booting Fastify or touching the filesystem. */
export function uploadCacheControl(resourcePath: string): string {
  const ext = resourceExtension(resourcePath);
  if (VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext)) {
    return `private, max-age=${VIDEO_AUDIO_CACHE_MAX_AGE_SECONDS}, immutable`;
  }
  if (IMAGE_EXTS.has(ext)) {
    return `private, max-age=${IMAGE_CACHE_MAX_AGE_SECONDS}, immutable`;
  }
  return `private, max-age=${FILE_CACHE_MAX_AGE_SECONDS}, immutable`;
}

/**
 * Shared Fastify/Nest wiring — the single place plugins, global pipes/filters/interceptors,
 * the API prefix, Swagger UI, and static serving are configured. Called by both main.ts
 * (production) and the e2e harness so tests exercise the real adapter config (multipart parser,
 * static mounts, etc.) instead of a stripped-down stand-in.
 *
 * Must be called after the app context is initialized (NestFactory.create inits implicitly;
 * the e2e harness calls app.init() first) so SwaggerModule.createDocument can see the routes.
 */
export async function configureApp(
  app: NestFastifyApplication,
  adapter: FastifyAdapter,
): Promise<void> {
  app.get(HttpAdmissionService).register(adapter.getInstance());
  // Security headers first, before any route is registered, so no response slips out
  // unprotected. Defaults mirror the previous Express helmet() posture.
  await app.register(fastifyHelmet);
  // gzip/brotli for static assets + API responses (replaces Express compression()).
  await app.register(fastifyCompress);
  // multipart/form-data parsing for the image-upload routes (replaces multer).
  await app.register(fastifyMultipart, {
    limits: { fileSize: MULTIPART_LIMIT },
  });
  // Body parsing precedes Nest's guard. Authenticate the session AND upload ownership before
  // admitting a receive lease; otherwise a guessed taskId could keep another user's upload alive.
  const uploadActivity = app.get(UploadActivityService);
  const resumableUploads = app.get(ResumableUploadService);
  const uploadAuth = app.get(BearerAuthService);
  registerUploadActivityTransport(
    adapter.getInstance(),
    uploadActivity,
    async (request, taskId) => {
      const fromCookie = request.cookies?.[MEDIA_TOKEN_COOKIE];
      const raw = fromCookie ?? extractBearer(request.headers.authorization);
      const principal = await uploadAuth.resolve(raw, { ip: request.ip });
      if (!principal) {
        throw new BusinessException(
          BusinessCode.UNAUTHENTICATED,
          'unauthenticated',
          401,
        );
      }
      if (principal.mustChangePassword) {
        throw new BusinessException(
          BusinessCode.MUST_CHANGE_PASSWORD,
          'password must be changed before continuing',
        );
      }
      const handle = await resumableUploads.activityForReceive(
        principal.userId,
        taskId,
      );
      if (principal.slid && fromCookie) {
        (
          request as FastifyRequest & { sessionSlideToken?: string }
        ).sessionSlideToken = fromCookie;
      }
      return handle;
    },
  );
  // Cookie parsing for the httpOnly media_token cookie that authenticates same-origin /uploads/*
  // requests (native <img>/<a download> can't send the Authorization header). @fastify/cookie is
  // fp-wrapped, so it decorates the root instance and request.cookies is reachable both here and in
  // the /uploads/ preHandler hook (registered in registerStaticServing).
  await app.register(fastifyCookie);

  // S2S raw-body capture: RFC 9421 content-digest verification needs the EXACT body bytes the sender
  // signed — re-serialized JSON would not match. Scoped to /somfp/v1/* so only S2S requests pay
  // the double-buffer cost; every other route passes through untouched. S2sSignatureGuard reads
  // req.rawBody.
  adapter.getInstance().addHook('preParsing', async (req, _reply, payload) => {
    if (!req.url.startsWith(`/${FEDERATION_API_PREFIX}/`)) return payload;
    const chunks: Buffer[] = [];
    for await (const chunk of payload as AsyncIterable<Buffer>)
      chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    req.rawBody = raw;
    const stream = new Readable();
    stream.push(raw);
    stream.push(null);
    return stream;
  });

  // Echo the request correlation id on the response. request.id is already set by Fastify at the
  // onRequest stage (honored from the inbound X-Request-Id header, else the UUID from the adapter's
  // genReqId in main.ts); pino-http reuses that same id, so the echoed value matches the req.id in
  // every access + app log line for the request — a client or support can grep the full trail. Set in
  // onRequest (not onSend): onSend has payload-return semantics a void header-setting hook would
  // violate (it hung the response); reply headers accumulate and are sent once at final send.
  // Scoped to API routes (static assets / SPA HTML carry no correlation value; hijacked SSE responses
  // skip Fastify's lifecycle entirely anyway).
  adapter
    .getInstance()
    .addHook(
      'onRequest',
      async (request: FastifyRequest, reply: FastifyReply) => {
        if (
          !request.url.startsWith('/api/') &&
          !request.url.startsWith('/somfp/')
        )
          return;
        reply.header('X-Request-Id', String(request.id));
      },
    );

  // CORS posture — fully open: reflect any Origin, NO credentialed cross-origin.
  //
  // CORS is a BROWSER-side gate against "another site rides the user's credentials" (CSRF); it is NOT
  // an access-control mechanism for this API. That gate is moot here because authentication is Bearer
  // tokens held in JS and sent via the Authorization header (see AuthInterceptor) — a cross-origin
  // attacker page can neither read those tokens nor forge the header, and the Authorization header
  // itself crosses origins fine via Access-Control-Allow-Headers (which @fastify/cors allows by
  // default). No `credentials: true` is needed for Bearer auth.
  //
  // The only cookie the API sets is the httpOnly media_token, and it is `SameSite=Strict`
  // (media-token.ts) — so it NEVER travels on a cross-origin request regardless of the
  // credentials flag. Media therefore authenticates one of two ways, neither credentialed-CORS:
  //   - same-origin web deploy (single-image): CORS doesn't apply at all;
  //   - Tauri/Android: the media:// Rust proxy injects a Bearer header.
  // So `credentials: true` would be dead config that only broadens the credentialed-CORS surface for
  // no benefit — it is left off.
  //
  // Revisit if a `SameSite=None` cookie or cookie-session auth is ever introduced: that would create a
  // real cross-origin credential surface and warrant both `credentials: true` AND an explicit Origin
  // allowlist. The former ALLOWED_ORIGINS env + dev/prod split was removed because the split's prod
  // branch (origin:false) was exactly what broke cross-origin Tauri/Android clients.
  app.enableCors({ origin: true });

  app.useGlobalPipes(
    new ValidationPipe({
      // Undeclared fields are STRIPPED, never rejected: handlers never see them (anti
      // mass-assignment), but clients keep working across contract drift — an older client
      // sending a field a newer backend no longer declares (or vice versa) must not 400.
      // Rejecting unknown fields outright would freeze the request contract against any
      // forward evolution, so forbidNonWhitelisted stays off.
      whitelist: true,
      transform: true, // convert plain objects to DTO instances and coerce scalars via @Type
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new SerializeInterceptor(app.get(Reflector)));

  // Client HTTP endpoints (incl. SSE /events) live under /api/v1. Federation is an independently
  // versioned machine-to-machine surface under /somfp/v1 and is excluded from that client prefix.
  // The prefix must be set
  // before Swagger createDocument so doc paths include it). The interactive docs mount at
  // /api/v1/docs only by explicit configuration — see the gate below. somfp/discovery is excluded — it must
  // be served at the bare path per RFC 8615 (peers fetch it without knowing our /api/v1 prefix).
  app.setGlobalPrefix(CLIENT_API_PREFIX, {
    exclude: [...GLOBAL_PREFIX_EXCLUSIONS],
  });

  // Interactive API docs are disabled in every mode unless explicitly enabled in startup.json.
  // This live console should only be exposed intentionally, for example behind a protected proxy.
  if (readStartupConfig().swaggerEnabled) {
    const config = new DocumentBuilder()
      .setTitle('Simple Open Messaging Service API')
      .setDescription('Third-party IM integration API (P1a contract layer)')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/v1/docs', app, document);
  }

  await registerStaticServing(app, adapter);
}

/**
 * Static asset serving: uploaded images at /uploads/* and, when the built frontends are
 * present, the web + admin SPAs.
 *
 * Replaces @nestjs/serve-static, which on the Fastify path silently drops most options
 * (nestjs/serve-static#187 — maxAge was ineffective) and typed setHeaders against an h1
 * ServerResponse. Serving both SPAs via @fastify/static with a prefix-aware not-found
 * handler gives correct long-cache headers on hashed assets, no-cache on index.html, and an
 * index.html fallback for client-side deep links while preserving JSON 404s for /api and
 * /uploads so API clients and broken image URLs never receive HTML.
 *
 * In dev the frontends run on their own dev servers (ng serve / vite), so public/ is absent
 * and only the /uploads mount is registered.
 */
async function registerStaticServing(
  app: NestFastifyApplication,
  adapter: FastifyAdapter,
) {
  const uploadsDir = dataDirectory('uploads');
  const casDir = dataDirectory('cas');
  // @fastify/static throws at registration if root is missing; ensure it exists (matches the
  // lazy mkdir UploadService.ensureDir already does for the write path).
  mkdirSync(uploadsDir, { recursive: true });
  mkdirSync(casDir, { recursive: true });

  // Auth-gate /uploads/*: native <img src="/uploads/..."> and <a download> requests can't carry
  // the Authorization header, so the session token is also placed in an httpOnly `media_token`
  // cookie by the auth endpoints. Validate it here with the SAME BearerAuthService the global guard
  // uses — a revoked session (logout / password change / session invalidate) therefore loses media
  // access too. Registered on the root instance as a global preHandler; Fastify propagates parent
  // hooks into the @fastify/static child context that owns the /uploads/ route.
  const bearerAuth = app.get(BearerAuthService);
  const mediaAccess = app.get(MediaAccessService);
  const linkPreview = app.get(LinkPreviewService);
  adapter
    .getInstance()
    .addHook(
      'preHandler',
      async (request: FastifyRequest, reply: FastifyReply) => {
        if (!request.url.startsWith('/uploads/')) return; // only the media mount is gated
        // Native <img>/<a download> can't send Authorization → they ride the httpOnly media_token
        // cookie (same-origin browser path). Cross-origin clients (the Tauri media proxy, any
        // native client) can't use that cookie — SameSite=Strict suppresses it cross-origin — so
        // also accept a Bearer header. BearerAuthService resolves the session token, so the API and
        // media surfaces enforce identical auth (and revocation) rules.
        const fromCookie = request.cookies?.[MEDIA_TOKEN_COOKIE];
        const raw = fromCookie ?? extractBearer(request.headers.authorization);
        // Static Fastify hooks do not pass through Nest's exception filter.
        let principal: Awaited<ReturnType<BearerAuthService['resolve']>>;
        try {
          principal = await bearerAuth.resolve(raw, { ip: request.ip });
        } catch (error) {
          if (
            error instanceof BusinessException &&
            error.bizCode === BusinessCode.RATE_LIMITED
          ) {
            return reply.code(error.getStatus()).type('application/json').send({
              code: error.bizCode,
              message: error.message,
              data: error.data,
            });
          }
          throw error;
        }
        if (!principal) {
          return reply.code(401).type('application/json').send({
            statusCode: 401,
            code: BusinessCode.UNAUTHENTICATED,
            message: 'unauthenticated',
            data: null,
          });
        }
        request.user = {
          userId: principal.userId,
          sessionId: principal.sessionId,
        };
        // Cookie sliding (same as the SessionAuthGuard): a cookie-authed persistent session that just slid its
        // deadline re-issues the cookie so its maxAge tracks the session. Media loads count as activity.
        if (principal.slid && fromCookie) {
          refreshSessionCookies(reply, fromCookie);
        }

        // Per-object authorization — chat media ONLY. A CAS URL embeds only the sha256 digest.
        // embeds the digest, so a logged-in user could otherwise read any other user's/group's media by
        // guessing/leaking the URL. Require an active thread membership for the digest. Avatars
        // (/uploads/avatars/*) match neither the shard shape nor any MediaMessage
        // row → they stay auth-n-only (avatars must render cross-thread). Link-card previews are
        // gated separately on the /uploads/link-staging route (a live generation reference), so they
        // carry no query parameters here.
        const shard = SHARD_DIGEST_GATE_RE.exec(request.url);
        if (shard) {
          const parsed = new URL(request.url, 'http://localhost');
          const threadValues = parsed.searchParams.getAll('threadId');
          const seqValues = parsed.searchParams.getAll('seq');
          const threadId = parseStrictNonNegativeInt(threadValues[0]);
          const seq = parseStrictNonNegativeInt(seqValues[0]);
          const allowed =
            threadValues.length === 1 &&
            seqValues.length === 1 &&
            threadId !== null &&
            threadId > 0 &&
            seq !== null &&
            (await mediaAccess.canReadMessageAsset(
              principal.userId,
              threadId,
              seq,
              shard[1],
            ));
          if (!allowed) {
            return reply.code(404).type('application/json').send({
              statusCode: 404,
              code: BusinessCode.NOT_FOUND,
              message: 'not found',
              data: null,
            });
          }
        }
      },
    );

  // Link-card preview artifacts before their send-time CAS landing. The /uploads/* preHandler has
  // already authenticated the session; this route adds the per-object gate — a live generation of
  // the requesting user must reference the staged artifact. Bytes are WebP thumbnails the server
  // itself produced, hence the fixed content type; no-cache because the URL outlives the artifact
  // (after landing the rendered card switches to its /uploads/msg-assets URL).
  adapter
    .getInstance()
    .get('/uploads/link-staging/:tmpKey', async (request, reply) => {
      const { tmpKey } = request.params as { tmpKey: string };
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
          tmpKey,
        )
      ) {
        return reply.code(404).send();
      }
      const userId = (request as FastifyRequest & { user?: { userId: number } })
        .user?.userId;
      if (
        userId === undefined ||
        !linkPreview.canReadStagedAsset(userId, tmpKey)
      ) {
        return reply.code(404).send();
      }
      const path = join(dataDirectory('cas', 'tmp'), `${tmpKey}.part`);
      const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!info?.isFile()) return reply.code(404).send();
      return reply
        .type('image/webp')
        .header('Content-Length', info.size)
        .header('Cache-Control', 'private, no-cache')
        .header('Vary', 'Cookie, Authorization')
        .header('X-Content-Type-Options', 'nosniff')
        .send(createReadStream(path));
    });

  // The URL identifies the authorized original; only its verified metadata selects derivative bytes.
  adapter
    .getInstance()
    .get('/uploads/thumbnails/:a/:b/:digest', async (request, reply) => {
      const { a, b, digest } = request.params as {
        a: string;
        b: string;
        digest: string;
      };
      if (
        !/^[a-f0-9]{64}$/.test(digest) ||
        a !== digest.slice(0, 2) ||
        b !== digest.slice(2, 4)
      )
        return reply.code(404).send();
      const thumbnail = await mediaAccess.thumbnail(digest);
      if (!thumbnail) return reply.code(404).send();
      const path = join(
        dataDirectory('thumbnails'),
        thumbnail.digest.slice(0, 2),
        thumbnail.digest.slice(2, 4),
        thumbnail.digest,
      );
      const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!info?.isFile() || info.size !== thumbnail.size)
        return reply.code(404).send();
      return reply
        .type('image/webp')
        .header('Content-Length', thumbnail.size)
        .header('X-Thumbnail-Digest', thumbnail.digest)
        .header('Cache-Control', 'private, no-cache')
        .header('Vary', 'Cookie, Authorization')
        .header('X-Content-Type-Options', 'nosniff')
        .send(createReadStream(path));
    });

  // CAS blobs are immutable, extensionless and presentation-neutral. Message metadata tells clients
  // how to display/save them; this endpoint only transfers authenticated bytes.
  await app.register(fastifyStatic, {
    root: casDir,
    prefix: '/uploads/msg-assets/',
    decorateReply: false,
    cacheControl: false,
    setHeaders: (res: { setHeader: (name: string, value: string) => void }) => {
      res.setHeader('Cache-Control', 'private, max-age=1209600, immutable');
      res.setHeader('Vary', 'Cookie');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
    },
  });

  // Avatar files are served at /uploads/*. decorateReply:false because we never use
  // reply.sendFile (the SPA fallback reads index.html directly), and multiple @fastify/static
  // registrations must not re-decorate the reply.
  // cacheControl:false makes the `send` stream omit its own Cache-Control (otherwise it emits
  // "public, max-age=0" and @fastify/static applies it AFTER setHeaders, clobbering ours). With it
  // off, setHeaders controls the directive: images remain private for 3 days, video/audio for 1 day,
  // and generic downloads retain the existing 14-day policy. Vary:Cookie keeps cookie-authenticated
  // variants apart.
  //
  // Open upload model (any file type accepted at POST /upload/file): serving-side headers carry
  // the security the old whitelist used to. nosniff is set on EVERYTHING so the extension's
  // Content-Type is honored, never sniffed into text/html. Non-image responses get
  // Content-Disposition: attachment — the browser downloads them, never navigates/renders, so an
  // uploaded .html/.svg/.exe cannot execute in this origin. send/Content-Type is left untouched
  // (Content-Disposition alone is sufficient and avoids fighting @fastify/static's Content-Type,
  // which it sets after setHeaders). Images stay inline so <img src> renders.
  await app.register(fastifyStatic, {
    root: uploadsDir,
    prefix: '/uploads/',
    decorateReply: false,
    cacheControl: false,
    setHeaders: (
      res: { setHeader: (name: string, value: string) => void },
      resourcePath: string,
    ) => {
      res.setHeader('Cache-Control', uploadCacheControl(resourcePath));
      res.setHeader('Vary', 'Cookie');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (!isInlineMedia(resourcePath)) {
        res.setHeader('Content-Disposition', 'attachment');
      }
    },
  });

  // Frontend static serving (web + admin SPA) moved to Caddy — it serves the built dist via
  // file_server + try_files SPA fallback in the generated Caddyfile (see src/edge/edge-caddyfile.renderer.ts). Fastify is
  // API-only here (/api/* routes) plus the auth-gated /uploads registered above. (Previously @fastify/static
  // also mounted the frontend here, registering a not-found handler Fastify rejected as "already set".)
}

function parseStrictNonNegativeInt(value: string | undefined): number | null {
  if (value === undefined || !/^(?:0|[1-9][0-9]*)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}
