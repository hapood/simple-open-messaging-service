import type { StartupConfig } from './startup-config.js';

export interface DirectTlsPaths {
  cert: string;
  key: string;
}

/** Resolve validated TLS file settings for deployments where Fastify is the public edge. */
export function resolveDirectTlsPaths(
  listener: Pick<StartupConfig['listener'], 'tlsCert' | 'tlsKey'>,
): DirectTlsPaths | undefined {
  const { tlsCert: cert, tlsKey: key } = listener;
  if (cert === null && key === null) return undefined;
  if (!cert || !key) {
    throw new Error(
      'listener.tlsCert and listener.tlsKey must be configured together',
    );
  }
  return { cert, key };
}
