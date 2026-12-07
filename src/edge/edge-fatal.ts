import { writeSync } from 'node:fs';

/** Fail closed. The supervisor stops Caddy and the container restarts both owners.
 * Use synchronous, fixed text: transport errors and Caddy responses may contain
 * rendered DNS credentials, and async log buffers can be lost at process exit.
 */
export function fatalEdgeFailure(): never {
  try {
    writeSync(
      2,
      'ERROR [EdgeService] Edge configuration recovery required; terminating for supervised restart. Recovery records are retained.\n',
    );
  } finally {
    process.exit(1);
  }
}
