import { mkdir, lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { readStartupConfig, type StartupConfig } from './startup-config.js';

/** The private Unix listener is an explicit instance setting. */
export function backendSocketPath(
  listener: StartupConfig['listener'] = readStartupConfig().listener,
): string | undefined {
  return listener.socketPath ?? undefined;
}

export async function prepareBackendSocket(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // Never unlink another listener. The supervisor removes a stale socket only before starting Node.
  const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (existing) throw new Error(`Backend socket already exists: ${path}`);
}

/** Unix connections have no IP peer. Trust only the immediate hop, never forwarded chain entries. */
export function listenerProxyTrust(
  socketPath: string | undefined,
  trustedTcp: (address: string) => boolean,
) {
  return (address: string | undefined, hop: number): boolean =>
    socketPath
      ? hop === 0 && address === undefined
      : Boolean(address && trustedTcp(address));
}
