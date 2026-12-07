import { RESTORE_SYSTEM_ACCOUNT_SQL } from './support/database-baseline.js';
import { execSync } from 'node:child_process';
import { fork, type ChildProcess } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { dataDirectory } from '../src/common/data-directory.js';
import { readDatabaseOptions } from '../src/common/runtime-secret.js';
import { getEncryptedSecret } from '../src/common/settings-secret/encrypted-secret.store.js';
import { deriveSettingsKey } from '../src/common/settings-secret/settings-secret.js';
import type { TestDatabaseOptions } from './support/e2e-database-config.js';
import {
  prepareTestInstance,
  type TestStartupOverrides,
} from './support/e2e-instance.js';
import {
  E2E_PROGRAM_ROOT,
  FEDERATION_APP_MAIN,
} from './support/program-paths.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import sharp from 'sharp';
import { openSealedBox } from '../src/federation/sealed-box.js';
import type { RootKeyEntry } from '../src/federation/federation-certificate.js';
import {
  signingPrivateKeySecretKey,
  type KeypairService,
} from '../src/federation/keypair.service.js';
import { databaseSchema } from '../src/database/database-schema.js';
import type { Database } from '../src/database/database.service.js';
import { FEDERATION_HISTORY_ACCESS_SETTING_KEY } from '../src/federation/federation-history-access-setting.js';
import { signingCertificateStatement } from '../src/federation/federation-certificate.js';
import { startS2sProxy, type S2sProxy } from './federation-proxy.js';
import { ensureDatabase } from './database.js';

export type { S2sProxy };

/**
 * Federation e2e harness — boots TWO full SOMS apps in SEPARATE Node processes (appA=aaa.test on DB
 * _a, appB=bbb.test on DB _b), making real signed HTTP requests to each other over loopback. Each app
 * is a child process running the COMPILED entry (`ensureCompiledEntry` → tsc → `.e2e-build/`).
 *
 * Why separate processes (not two AppModule instances in one process, as before): a single Node process
 * shares process-global singletons — Passport's `local` strategy is registered globally, so appB's
 * registration overwrote appA's and appA's `/auth/login` was served by appB's AuthService. The old
 * shared-DB harness masked this (both apps read the same users). Separate processes give each app its
 * own V8 isolate (isolated global state) AND its own database — true cross-server isolation. Any failure
 * now is a real bug, not a test artifact.
 *
 * Why COMPILED (not tsx/ts-node): the entry is a Nest app, whose DI needs `design:paramtypes` decorator
 * metadata. esbuild (tsx) does NOT emit it → "Nest can't resolve dependencies". ts-node doesn't resolve
 * this project's `.js`-suffix ESM imports. tsc emits the metadata AND produces `.js` files matching those
 * imports, so `node` runs the compiled entry cleanly (the Fed↔Buffer forwardRef cycle that used to ESM-TDZ
 * at boot is now broken — one-way Fed→Buffer).
 *
 * Loopback without /etc/hosts/SRV: the subprocess injects a disposable request implementation
 * with fixed connection targets. Requests retain the peer domain as authority, with real HTTP,
 * signatures and (in TLS suites) domain-verified certificates.
 *
 * DUAL-DATABASE INVARIANT (enforced): appA/appB MUST be on separate databases — a group's
 * fedGroupAccount is @unique per DB; a shared DB aliases appB's mirror to appA's origin thread.
 * assertSeparateDatabases throws at boot if they share one.
 */

/** The canonical federation-test domains (single source — the spec imports these). */
export const FED_DOMAIN_A = 'aaa.test';
export const FED_DOMAIN_B = 'bbb.test';
export const FED_DOMAIN_C = 'ccc.test';

/** Path to the COMPILED subprocess entry (see ensureCompiledEntry — why it's compiled, not run via tsx). */
const APP_MAIN = FEDERATION_APP_MAIN;

/** Compile the subprocess entry + its deps to .e2e-build/ via tsc, IF missing or stale. Staleness is
 *  gated (any relevant source newer than the build → recompile) so the ~10s compile runs only when needed. */
export function ensureCompiledEntry(): void {
  const sources = 'src test tsconfig.json tsconfig.e2e.json';
  const env = { ...process.env, APP_MAIN, sources };
  const fresh =
    'test -f "${APP_MAIN}" && test -z "$(find ${sources} -newer "${APP_MAIN}" 2>/dev/null)"';
  try {
    execSync(fresh, { stdio: 'ignore', env, cwd: E2E_PROGRAM_ROOT });
    return; // up-to-date — skip the compile
  } catch {
    // missing or stale → (re)compile below
  }
  // Workers can both observe staleness at once (e.g. sources edited mid-run)
  // and would then race two tsc processes over the same .e2e-build outputs,
  // failing each other. Serialize on a lock file and re-check freshness under
  // the lock so a worker queued behind the winner skips its own compile.
  execSync(
    `mkdir -p .e2e-build && flock -w 600 .e2e-build/.compile.lock sh -c '${fresh} || npx tsc -p tsconfig.e2e.json'`,
    { stdio: 'inherit', env, cwd: E2E_PROGRAM_ROOT },
  );
}

/**
 * A `KeypairService` stand-in held entirely in memory — no file I/O, distinct keys per app.
 * `keyof` yields exactly the public surface of the real service, so a member added to
 * `KeypairService` must be added here as well. The identity is fixed for the process, which
 * makes the lifecycle and activation members no-ops, while the persisted rotation operations
 * fail loudly. Only real-keypair suites exercise rotation with the database-backed service.
 */
export interface InMemoryKeypair
  extends Pick<KeypairService, keyof KeypairService> {
  getPublicKeyB64(): string;
  getRootPublicKeyB64(): string;
  getIdentityEpoch(): number;
  getRootKeyFingerprint(): string;
}

/** The in-memory identity never changes, so a persisted rotation operation has no fixture result. */
function unsupportedRotation(operation: string): never {
  throw new Error(
    `${operation} requires the database-backed KeypairService; start the app with realKeypair`,
  );
}

export function makeInMemoryKeypair(domain: string): InMemoryKeypair {
  // Stable per test domain: restarting a subprocess models a normal process restart that reloads the
  // same on-disk identity, not catastrophic key loss. Distinct domains still receive distinct keys.
  const rootPrivateKey = createHash('sha256')
    .update(`soms-federation-e2e-root-key:${domain}`, 'utf8')
    .digest();
  const rootPublicKey = ed25519.getPublicKey(rootPrivateKey);
  const rootPublicKeyB64 = Buffer.from(rootPublicKey).toString('base64');
  const signingPrivateKey = createHash('sha256')
    .update(`soms-federation-e2e-signing-key:${domain}`, 'utf8')
    .digest();
  const signingPublicKey = ed25519.getPublicKey(signingPrivateKey);
  const signingPublicKeyB64 = Buffer.from(signingPublicKey).toString('base64');
  const rootKeyFingerprint = `sha256:${createHash('sha256')
    .update(rootPublicKey)
    .digest('base64url')}`;
  const rootGroup: RootKeyEntry[] = [
    {
      ed25519: rootPublicKeyB64,
      notBefore: 1_700_000_000_000,
      notAfter: 253_402_300_799_999,
    },
  ];
  const retainedKeys = new Map<string, Uint8Array>([
    [rootPublicKeyB64, rootPrivateKey],
    [signingPublicKeyB64, signingPrivateKey],
  ]);
  const unsignedCertificate = {
    keyId: `${domain}/key-1`,
    ed25519: signingPublicKeyB64,
    root: rootPublicKeyB64,
    notBefore: 1_700_000_000_000,
    notAfter: 253_402_300_799_999,
  };
  return {
    // The identity is fixed for the process, so the Nest hooks, startup, and a
    // confirmed-identity reload are no-ops.
    onModuleInit: async () => undefined,
    onModuleDestroy: () => undefined,
    initialize: async () => undefined,
    activateConfirmedIdentity: async () => undefined,
    assertAvailable: () => undefined,
    getStatus: () => ({ available: true }),
    getKeyId: () => `${domain}/key-1`,
    getPrivateKey: () => signingPrivateKey,
    getPublicKeyB64: () => signingPublicKeyB64,
    getRootPublicKeyB64: () => rootPublicKeyB64,
    getSigningKeyCertificates: () => [
      {
        ...unsignedCertificate,
        authorizationSignature: Buffer.from(
          ed25519.sign(
            Buffer.from(signingCertificateStatement(unsignedCertificate)),
            rootPrivateKey,
          ),
        ).toString('base64'),
      },
    ],
    getIdentityEpoch: () => 1,
    getIdentityDomain: () => domain,
    localAddress: (account: string) => ({ account, domain }),
    getRootKeyFingerprint: () => rootKeyFingerprint,
    waitUntilInitialized: async () => undefined,
    maintain: async () => unsupportedRotation('A signing-key maintenance pass'),
    rotateRoot: async () => unsupportedRotation('A root rotation'),
    unpublishRoot: async () => unsupportedRotation('Unpublishing a root'),
    getRootGroup: () => rootGroup.map((entry) => ({ ...entry })),
    getRootEpochs: () => [
      {
        id: 1,
        domain,
        rootPublicKey: rootPublicKeyB64,
        notBefore: unsignedCertificate.notBefore,
        notAfter: unsignedCertificate.notAfter,
        claimable: true,
        unpublishedAt: null,
        signingKeyCount: 1,
        claimableKeyCount: 1,
      },
    ],
    getCreatedAt: () => unsignedCertificate.notBefore,
    getRetainedPrivateKey: (publicKeyB64: string) =>
      retainedKeys.get(publicKeyB64) ?? null,
    isRetainedPublicKey: (publicKeyB64: string) =>
      retainedKeys.has(publicKeyB64),
    openCardChallenge: (publicKey: string, challenge: string) => {
      const privateKey = retainedKeys.get(publicKey);
      if (!privateKey)
        throw new Error(
          `the supplied public key is not part of this server's retained key history`,
        );
      const opened = openSealedBox(
        Uint8Array.from(Buffer.from(challenge, 'base64')),
        privateKey,
      );
      if (!opened)
        throw new Error(
          'the card challenge does not open under the supplied key',
        );
      return Buffer.from(opened).toString('base64');
    },
  };
}

/**
 * Generate a valid PNG (a solid `size`×`size` square of the given red channel) that round-trips
 * through the avatar decoder and validation pipeline. Hand-written base64 PNGs are risky because a
 * corrupt header is rejected during metadata validation.
 * `red` varies the bytes so two uploads produce distinct files (for the re-pull test).
 */
export async function makePng(
  red: number,
  size = 16,
  noisy = false,
): Promise<Buffer> {
  const raw = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    raw[i * 4] = noisy ? (red + i * 31) % 256 : red;
    if (noisy) raw[i * 4 + 1] = (red + i * 67) % 256;
    if (noisy) raw[i * 4 + 2] = (red + i * 113) % 256;
    raw[i * 4 + 3] = 255; // alpha
  }
  return sharp(raw, { raw: { width: size, height: size, channels: 4 } })
    .png()
    .toBuffer();
}

// ─── dual-DB setup ────────────────────────────────────────────────────────────

/** Derive the two per-app DB names from this fork's base fork DB (created by setup-env). */
function federationDbNames(): { a: string; b: string } {
  const worker = readDatabaseOptions().database;
  if (!/^soms_test_[a-z0-9]+_fork[0-9]+$/.test(worker)) {
    throw new Error(
      'Federation harness requires an isolated E2E worker database',
    );
  }
  return { a: `${worker}_a`, b: `${worker}_b` };
}

/** Resolve both per-app DBs prepared by global setup with explicit driver options. */
export async function ensureFederationDbs(): Promise<{
  optionsA: TestDatabaseOptions;
  optionsB: TestDatabaseOptions;
}> {
  const base = readDatabaseOptions();
  const { a, b } = federationDbNames();
  const optionsA = await ensureDatabase(base, a);
  const optionsB = await ensureDatabase(base, b);
  return { optionsA, optionsB };
}

// ─── free-port allocation (so the two subprocesses get distinct loopback ports) ────────────────

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

// ─── a booted federation app (subprocess + test-process Drizzle client) ──────────────────────

export interface FedApp {
  baseUrl: string;
  port: number;
  dataDir: string;
  database: Database;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  /** Re-fork the subprocess on the SAME database + data root. `options.domain` boots it under a
   *  different identity domain — same persisted root identity, new public name. */
  restart: (options?: { domain?: string }) => Promise<void>;
  close: () => Promise<void>;
}

interface FedAppConfig {
  domain: string;
  dbOptions: TestDatabaseOptions;
  appPort: number;
  portA: number;
  portB: number;
  dataDir: string;
  startup?: TestStartupOverrides;
  harness?: Partial<FederationProcessConfig>;
}

/** Disposable transport controls are passed by CLI file, not application environment. */
export interface FederationProcessConfig {
  domain: string;
  routes: Record<string, string>;
  realKeypair: boolean;
  caFile: string | null;
  debug: boolean;
}

/** Boot one app in a subprocess. `start()` forks the compiled entry in the app's
 *  working directory, awaits `FED_APP_READY <port>`, and exposes a Drizzle client for assertions.
 *  `stop()` SIGTERMs the child (used by the degradation test to force a real ECONNREFUSED); `restart()`
 *  re-forks on the same port (used by the re-handshake test). */
function makeFedApp(cfg: FedAppConfig): FedApp {
  let currentDomain = cfg.domain;
  const pool = new Pool(cfg.dbOptions);
  const database = drizzle({ client: pool, schema: databaseSchema });
  let child: ChildProcess | null = null;
  let stopping = false;
  const diagnostics = new WeakMap<ChildProcess, () => string>();

  const start = async (): Promise<void> => {
    // Fixture users are inserted by the Vitest process and their password hashes therefore use its
    // pepper. Copy only that test secret into each otherwise-isolated node so the child can verify
    // those hashes. Real deployments generate a distinct pepper per independently writable data root.
    const parentDataDir = dataDirectory();
    const root = dirname(cfg.dataDir);
    prepareTestInstance(root, cfg.dbOptions, {
      ...cfg.startup,
      listener: { ...cfg.startup?.listener, port: cfg.appPort },
    });
    mkdirSync(cfg.dataDir, { recursive: true });
    copyFileSync(
      join(parentDataDir, 'password-pepper.key'),
      join(cfg.dataDir, 'password-pepper.key'),
    );
    const harness: FederationProcessConfig = {
      realKeypair: false,
      caFile: null,
      debug: false,
      ...cfg.harness,
      domain: currentDomain,
      routes: {
        [FED_DOMAIN_A]: `http://127.0.0.1:${cfg.portA}`,
        [FED_DOMAIN_B]: `http://127.0.0.1:${cfg.portB}`,
        ...cfg.harness?.routes,
      },
    };
    const configFile = join(root, 'harness.json');
    writeFileSync(configFile, JSON.stringify(harness), { mode: 0o600 });
    const startedChild = fork(APP_MAIN, ['--harness-config', configFile], {
      cwd: root,
      env: {},
      execArgv: [],
      // fork() requires an IPC channel (the 4th stdio slot); we don't use it — readiness comes via
      // stdout, shutdown via SIGTERM — but the slot must be present. The entry is compiled JS (see
      // ensureCompiledEntry), so no tsx/ts-node loader — plain `node` runs it.
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    child = startedChild;
    stopping = false;
    let stdoutTail = '';
    let stderrTail = '';
    diagnostics.set(
      startedChild,
      () => `stdout tail:\n${stdoutTail}\nstderr tail:\n${stderrTail}`,
    );
    startedChild.stdout!.on('data', (d: Buffer) => {
      stdoutTail = (stdoutTail + d.toString()).slice(-2000);
      if (cfg.harness?.debug) {
        process.stdout.write(`[${cfg.domain}] ${d}`);
      }
    });
    startedChild.stderr!.on('data', (d: Buffer) => {
      stderrTail = (stderrTail + d.toString()).slice(-4000);
      if (cfg.harness?.debug) {
        process.stderr.write(`[${cfg.domain}] ${d}`);
      }
    });
    startedChild.once('exit', (code, signal) => {
      if (child === startedChild) child = null;
      if (!stopping && (code !== 0 || signal !== null)) {
        console.error(
          `${cfg.domain}: federation test app exited unexpectedly ` +
            `(code=${String(code)}, signal=${String(signal)}).\n` +
            `stdout tail:\n${stdoutTail}\nstderr tail:\n${stderrTail}`,
        );
      }
    });
    await waitForReady(startedChild, cfg);
  };

  const stop = async (): Promise<void> => {
    const c = child;
    if (!c) return;
    stopping = true;
    child = null;
    const exited = new Promise<void>((resolve, reject) => {
      c.once('exit', (code, signal) => {
        clearTimeout(timer);
        if (code === 0 && signal === null) resolve();
        else
          reject(
            new Error(
              `${cfg.domain}: shutdown failed (code=${String(code)}, signal=${String(signal)})\n${diagnostics.get(c)?.() ?? ''}`,
            ),
          );
      });
      // Allow bounded network requests and task finalization to drain before forcing exit.
      const timer = setTimeout(() => {
        console.warn(
          `${cfg.domain}: graceful shutdown exceeded 60s; forcing SIGKILL`,
        );
        c.kill('SIGKILL');
      }, 60_000);
      timer.unref();
    });
    c.kill('SIGTERM');
    await exited;
    stopping = false;
  };

  return {
    baseUrl: `http://127.0.0.1:${cfg.appPort}`,
    port: cfg.appPort,
    dataDir: cfg.dataDir,
    database,
    start,
    stop,
    restart: async (options?: { domain?: string }) => {
      if (options?.domain !== undefined) currentDomain = options.domain;
      await stop();
      await start();
    },
    close: async () => {
      await stop();
      await pool.end();
    },
  };
}

/** Await `FED_APP_READY <port>` on the child's stdout; surface errors / early exits loudly. */
function waitForReady(child: ChildProcess, cfg: FedAppConfig): Promise<void> {
  return new Promise((resolve, reject) => {
    const readyMarker = `FED_APP_READY ${cfg.appPort}`;
    const timer = setTimeout(() => {
      reject(new Error(`${cfg.domain}: timed out waiting for ${readyMarker}`));
    }, 60_000);
    let stderrTail = '';
    const onStdout = (chunk: Buffer): void => {
      if (chunk.toString().includes(readyMarker)) {
        clearTimeout(timer);
        child.stdout!.off('data', onStdout);
        resolve();
      }
    };
    child.stdout!.on('data', onStdout);
    child.stderr!.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-2000);
      if (chunk.toString().includes('FED_APP_ERROR')) {
        clearTimeout(timer);
        reject(
          new Error(`${cfg.domain} reported FED_APP_ERROR:\n${stderrTail}`),
        );
      }
    });
    child.once('exit', (code) => {
      if (code !== null && code !== 0) {
        clearTimeout(timer);
        reject(
          new Error(
            `${cfg.domain} exited (code ${code}) before ready. stderr tail:\n${stderrTail}`,
          ),
        );
      }
    });
  });
}

/** The plaintext signing key of a REAL-keypair node, for a spec that signs as that node. The key
 *  is stored encrypted under the settings key of the node's own data directory. */
export async function readNodeSigningKey(
  app: FedApp,
  keyName: string,
): Promise<string> {
  const secretKey = signingPrivateKeySecretKey(keyName);
  const settingsKey = deriveSettingsKey(
    readFileSync(join(app.dataDir, 'settings.key'), 'utf8').trim(),
  );
  const privateKey = await getEncryptedSecret(
    app.database,
    secretKey,
    settingsKey,
  );
  if (privateKey === null)
    throw new Error(`${app.baseUrl} stores no signing key '${secretKey}'`);
  return privateKey;
}

// ─── the sanctioned entry: boot the pair on separate DBs + assert isolation ────────────────────

/** Boot appA + appB in separate processes on separate DBs, wired over loopback. Tests call THIS.
 *  A transparent S2S proxy sits on the appB→appA path (appB's discovery[aaa] → proxy → appA); it relays
 *  all traffic verbatim by default and is only USED (fault injection) by the resume test, which calls
 *  `proxy.armGetFileTruncation()`. `proxyAToB` optionally adds the same relay on appA→appB.
 *  `realKeypair` enables the database-backed signer, with optional file-backed lifecycle timing.
 *
 *  `scheme: 'https'` runs the S2S loopback over TLS (both apps listen with the given cert/key and
 *  verify each other against `caFile` installed into the test process trust store): appB→appA routes
 *  DIRECT — the plain-http fault-injection proxy cannot relay TLS. `extraRoutesOnB` adds loopback
 *  routes for additional domains hosted by appB (e.g. the post-re-bind domain of the domain-change
 *  spec), wired into BOTH subprocesses. */
export async function bootFederationPair(options?: {
  proxyAToB?: boolean;
  realKeypair?: boolean;
  federation?: TestStartupOverrides['federation'];
  caFile?: string;
  debug?: boolean;
  extraRoutesOnB?: string[];
  scheme?: 'http' | 'https';
  appATls?: { cert: string; key: string };
  appBTls?: { cert: string; key: string };
}): Promise<{
  appA: FedApp;
  appB: FedApp;
  proxy: S2sProxy;
  reverseProxy?: S2sProxy;
}> {
  ensureCompiledEntry(); // compile the subprocess entry once (staleness-gated)
  const scheme = options?.scheme ?? 'http';
  if (scheme === 'https' && options?.proxyAToB)
    throw new Error('bootFederationPair: proxyAToB requires HTTP');
  if (scheme === 'https' && (!options?.appATls || !options?.appBTls))
    throw new Error(
      'bootFederationPair: scheme https requires TLS material for both apps (appATls + appBTls)',
    );
  const { optionsA, optionsB } = await ensureFederationDbs();
  const [portA, portB] = await Promise.all([pickFreePort(), pickFreePort()]);
  const proxy = await startS2sProxy(portA); // relays appB → appA (portA)
  let reverseProxy: S2sProxy | undefined;
  try {
    if (options?.proxyAToB) reverseProxy = await startS2sProxy(portB);
    const targetPortB = reverseProxy?.port ?? portB;
    const extraRoutes = Object.fromEntries(
      (options?.extraRoutesOnB ?? []).map((domain) => [
        domain,
        `${scheme}://127.0.0.1:${portB}`,
      ]),
    );
    const harness = {
      realKeypair: options?.realKeypair ?? false,
      caFile: options?.caFile ?? null,
      debug: options?.debug ?? false,
    };
    const startup = (tls?: {
      cert: string;
      key: string;
    }): TestStartupOverrides => ({
      federation: options?.federation,
      listener: { tlsCert: tls?.cert ?? null, tlsKey: tls?.key ?? null },
    });
    const federationDataRoot = join(process.cwd(), 'federation');
    const dataDirA = join(federationDataRoot, 'a', 'data');
    const dataDirB = join(federationDataRoot, 'b', 'data');
    // Each federation spec truncates this worker's databases after boot. Reset the matching node data
    // roots at the same boundary so deterministic media fixtures cannot be mistaken for already-local
    // CAS objects left by an earlier file or test run. restart() deliberately does not clean these paths:
    // restart coverage must exercise durable on-disk state within the current test pair.
    rmSync(dataDirA, { recursive: true, force: true });
    rmSync(dataDirB, { recursive: true, force: true });
    const appA = makeFedApp({
      domain: FED_DOMAIN_A,
      dbOptions: optionsA,
      appPort: portA,
      portA,
      portB: targetPortB,
      dataDir: dataDirA,
      startup: startup(options?.appATls),
      harness: {
        ...harness,
        routes: {
          [FED_DOMAIN_A]: `${scheme}://127.0.0.1:${portA}`,
          [FED_DOMAIN_B]: `${scheme}://127.0.0.1:${targetPortB}`,
          ...Object.fromEntries(
            (options?.extraRoutesOnB ?? []).map((domain) => [
              domain,
              `${scheme}://127.0.0.1:${targetPortB}`,
            ]),
          ),
        },
      },
    });
    // appB routes aaa.test through the proxy (portA field = proxy.port), so its signed media calls can
    // be fault-injected; bbb.test stays appB's own port. Over TLS the proxy leg is replaced by the
    // direct appA port — the plain-http relay cannot terminate TLS.
    const appB = makeFedApp({
      domain: FED_DOMAIN_B,
      dbOptions: optionsB,
      appPort: portB,
      portA: scheme === 'https' ? portA : proxy.port,
      portB,
      dataDir: dataDirB,
      startup: startup(options?.appBTls),
      harness: {
        ...harness,
        routes: {
          [FED_DOMAIN_A]: `${scheme}://127.0.0.1:${scheme === 'https' ? portA : proxy.port}`,
          [FED_DOMAIN_B]: `${scheme}://127.0.0.1:${portB}`,
          ...extraRoutes,
        },
      },
    });
    // Clean both persistent stores before any lifecycle hook or recovery scheduler can observe them.
    // Truncating after startup races in-memory recovery work against the replacement fixture state.
    try {
      await truncateFederationDbs(appA, appB);
      // Wait for both nodes either way: a failed boot must not leave its sibling or the relay
      // running, and the caller only receives the handles once this resolves.
      const startup = await Promise.allSettled([appA.start(), appB.start()]);
      const failure = startup.find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;
    } catch (error) {
      await Promise.allSettled([appA.close(), appB.close()]);
      throw error;
    }
    try {
      await assertSeparateDatabases(appA, appB);
    } catch (error) {
      await Promise.allSettled([appA.close(), appB.close()]);
      throw error;
    }
    return { appA, appB, proxy, reverseProxy };
  } catch (error) {
    await Promise.allSettled([proxy.close(), reverseProxy?.close()]);
    throw error;
  }
}

/** Three independent processes/databases, with observable signed HTTP on every destination. */
export async function bootFederationTriple(): Promise<{
  appA: FedApp;
  appB: FedApp;
  appC: FedApp;
  proxyA: S2sProxy;
  proxyB: S2sProxy;
  proxyC: S2sProxy;
}> {
  ensureCompiledEntry();
  const { optionsA, optionsB } = await ensureFederationDbs();
  const optionsC = await ensureDatabase(
    readDatabaseOptions(),
    federationDbNames().a.replace(/_a$/, '_c'),
  );
  const ports = new Set<number>();
  while (ports.size < 3) ports.add(await pickFreePort());
  const [portA, portB, portC] = [...ports];
  const proxies: S2sProxy[] = [];
  const apps: FedApp[] = [];
  try {
    for (const port of [portA, portB, portC]) {
      proxies.push(await startS2sProxy(port));
    }
    const [proxyA, proxyB, proxyC] = proxies;
    const dataRoot = join(process.cwd(), 'federation');
    const nodes = [
      {
        domain: FED_DOMAIN_A,
        dbOptions: optionsA,
        appPort: portA,
        suffix: 'a',
      },
      {
        domain: FED_DOMAIN_B,
        dbOptions: optionsB,
        appPort: portB,
        suffix: 'b',
      },
      {
        domain: FED_DOMAIN_C,
        dbOptions: optionsC,
        appPort: portC,
        suffix: 'c',
      },
    ];
    for (const { domain, dbOptions, appPort, suffix } of nodes) {
      const dataDir = join(dataRoot, suffix, 'data');
      rmSync(dataDir, { recursive: true, force: true });
      apps.push(
        makeFedApp({
          domain,
          dbOptions,
          appPort,
          portA: proxyA.port,
          portB: proxyB.port,
          dataDir,
          harness: {
            routes: { [FED_DOMAIN_C]: `http://127.0.0.1:${proxyC.port}` },
          },
        }),
      );
    }
    const [appA, appB, appC] = apps;
    await assertSeparateDatabases(appA, appB);
    await assertSeparateDatabases(appA, appC);
    await assertSeparateDatabases(appB, appC);
    await resetFederationApps([
      { app: appA, domain: FED_DOMAIN_A },
      { app: appB, domain: FED_DOMAIN_B },
      { app: appC, domain: FED_DOMAIN_C },
    ]);
    const startup = await Promise.allSettled(apps.map((app) => app.start()));
    const failure = startup.find((result) => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    return { appA, appB, appC, proxyA, proxyB, proxyC };
  } catch (error) {
    await Promise.allSettled(apps.map((app) => app.close()));
    await Promise.allSettled(proxies.map((proxy) => proxy.close()));
    throw error;
  }
}

/** Enforcement guard: the two apps MUST be on different physical databases. Throws loudly if not. */
export async function assertSeparateDatabases(
  appA: FedApp,
  appB: FedApp,
): Promise<void> {
  const [dbA, dbB] = await Promise.all([
    appA.database.execute(
      sql<{ current_database: string }>`SELECT current_database()`,
    ),
    appB.database.execute(
      sql<{ current_database: string }>`SELECT current_database()`,
    ),
  ]);
  if (dbA.rows[0].current_database === dbB.rows[0].current_database) {
    throw new Error(
      `federation e2e invariant violated: appA and appB share database "${dbA.rows[0].current_database}". They ` +
        `MUST be on separate DBs — a group's fedGroupAccount is @unique per DB, so a shared DB aliases ` +
        `appB's mirror to appA's origin thread and cross-server is never exercised. Use bootFederationPair().`,
    );
  }
}

/** Reset isolated federation fixtures, including profiles and media without account foreign keys.
 *  The LocalFederation identity tables are included: a previous REAL-keypair spec leaves its
 *  compressed-lifetime identity behind, and the next one would load it instead of bootstrapping
 *  with its own startup settings (stalling rotation or failing the skew-budget check at boot).
 *  EncryptedSecret goes with them: both boot helpers recreate the node data directories before
 *  this reset, which replaces the settings key protecting every stored secret, so a leftover row
 *  would fail the next REAL-keypair boot with an unknown key id. */
const FEDERATION_TRUNCATE_SQL =
  'TRUNCATE TABLE "Account", "GroupAccount", "Profile", "MessageThread", "Message", "MessageAsset", "MediaAsset", "S2SKeyCache", "PeerStateFeed", "ProfileNamespaceFeed", "ProfileNamespace", "FileSyncProgress", "ForwardBundle", "LocalFederationRoot", "LocalFederationSigningKey", "LocalFederationSigningState", "EncryptedSecret" RESTART IDENTITY CASCADE';
const FEDERATION_NAMESPACE_RESET_SQL = `
  DO $$ DECLARE dependent regclass; BEGIN
    FOR dependent IN
      SELECT conrelid::regclass FROM pg_constraint
      WHERE confrelid = '"IdentityNamespace"'::regclass AND contype = 'f'
    LOOP
      EXECUTE format('DELETE FROM %s', dependent);
    END LOOP;
  END $$;
  DELETE FROM "FederationFeedHeadReceipt";
  DELETE FROM "FederationFeedState";
  DELETE FROM "IdentityNamespace" WHERE id <> 0;`;

function resetLocalNamespaceSentinelSql(domain: string) {
  return sql`
    INSERT INTO "IdentityNamespace" (
      id,
      "signingKeyCreatedAt",
      domain,
      "rootPublicKey",
      "identityPinnedAt",
      "peerAssignedLocalNamespaceId",
      active,
      "trustLevel",
      "trustedAt",
      "lastSuccessAt",
      "degradedAt",
      "degradationReason",
      "degradationCount",
      "haltedAt",
      "haltCode",
      "haltReason",
      "peerAcceptanceConfirmed",
      "localServiceAvailable",
      "remoteServiceReachable",
      "resetAt",
      "retiredAt"
    ) VALUES (
      0,
      0,
      ${domain},
      NULL,
      NULL,
      NULL,
      false,
      'unrecognized',
      NULL,
      NULL,
      NULL,
      NULL,
      0,
      NULL,
      NULL,
      NULL,
      false,
      false,
      false,
      NULL,
      NULL
    )
    ON CONFLICT (id) DO UPDATE SET
      domain = EXCLUDED.domain,
      "rootPublicKey" = NULL,
      "identityPinnedAt" = NULL,
      "peerAssignedLocalNamespaceId" = NULL,
      active = false,
      "trustLevel" = 'unrecognized',
      "trustedAt" = NULL,
      "lastSuccessAt" = NULL,
      "degradedAt" = NULL,
      "degradationReason" = NULL,
      "degradationCount" = 0,
      "haltedAt" = NULL,
      "haltCode" = NULL,
      "haltReason" = NULL,
      "peerAcceptanceConfirmed" = false,
      "localServiceAvailable" = false,
      "remoteServiceReachable" = false,
      "resetAt" = NULL,
      "retiredAt" = NULL
  `;
}

/** Truncate BOTH apps' databases between tests (in parallel — a test cannot forget one side). */
export async function truncateFederationDbs(
  appA: FedApp,
  appB: FedApp,
): Promise<void> {
  await resetFederationApps([
    { app: appA, domain: FED_DOMAIN_A },
    { app: appB, domain: FED_DOMAIN_B },
  ]);
}

async function resetFederationApps(
  nodes: Array<{ app: FedApp; domain: string }>,
): Promise<void> {
  await Promise.all(
    nodes.map(({ app, domain }) =>
      app.database.transaction(async (tx) => {
        await tx.execute(sql.raw(FEDERATION_TRUNCATE_SQL));
        await tx.execute(sql.raw(RESTORE_SYSTEM_ACCOUNT_SQL));
        await tx.execute(sql`DELETE FROM "SystemSetting"
      WHERE key = ${FEDERATION_HISTORY_ACCESS_SETTING_KEY}`);
        await tx.execute(sql.raw(FEDERATION_NAMESPACE_RESET_SQL));
        await tx.execute(resetLocalNamespaceSentinelSql(domain));
        await tx.execute(sql`INSERT INTO "ProfileNamespaceFeedHead" (id, "endId") VALUES (0, 0)
          ON CONFLICT (id) DO UPDATE SET "endId" = 0, "updatedAt" = CURRENT_TIMESTAMP`);
      }),
    ),
  );
}
