#!/usr/bin/env node
import { readStartupConfig } from '../dist/src/common/startup-config.js';
import { createDefaultEdgeConfig } from '../dist/src/edge/edge-config.types.js';
import { renderEdgeCaddyfile } from '../dist/src/edge/edge-caddyfile.renderer.js';

const { listener } = readStartupConfig();
if (listener.tlsCert !== null) {
  throw new Error(
    'The all-in-one container requires a plaintext backend listener; Caddy terminates TLS',
  );
}
switch (process.argv[2]) {
  case 'socket':
    process.stdout.write(listener.socketPath || '');
    break;
  case 'render':
    process.stdout.write(
      renderEdgeCaddyfile({
        config: createDefaultEdgeConfig(),
        identityDomain: null,
        dnsCredentials: null,
        adminSocketPath: '/tmp/soms/caddy-admin.sock',
        backendUpstream: listener.socketPath
          ? `unix/${listener.socketPath}`
          : `127.0.0.1:${listener.port}`,
      }),
    );
    break;
  default:
    throw new Error('Expected socket or render');
}
