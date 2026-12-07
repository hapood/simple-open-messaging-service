#!/usr/bin/env node
import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { readStartupConfig } from '../dist/src/common/startup-config.js';

const { listener } = readStartupConfig();
const tls = listener.tlsCert !== null;
const transport = tls ? https : http;
const options = listener.socketPath
  ? { socketPath: listener.socketPath }
  : {
      hostname: '127.0.0.1',
      port: listener.port,
      ...(tls ? { ca: readFileSync(listener.tlsCert) } : {}),
    };
const request = transport.get(
  { ...options, path: '/api/v1/client/compat' },
  (response) => {
    let body = '';
    response.on('data', (chunk) => {
      body += chunk;
      if (body.length > 65536) request.destroy();
    });
    response.on('end', () => {
      try {
        const result = JSON.parse(body);
        process.exit(
          response.statusCode === 200 &&
            result.code === 0 &&
            Number.isInteger(result.data?.apiVersion)
            ? 0
            : 1,
        );
      } catch {
        process.exit(1);
      }
    });
    response.on('error', () => process.exit(1));
  },
);
request.setTimeout(4000, () => request.destroy());
request.on('error', () => process.exit(1));
