#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ensureLabEnvironment } from './lifecycle.mjs';

export async function runEnvironment(args, options = {}) {
  const [file, confirmation] = args;
  const getuid = options.getuid ?? (() => process.getuid());
  if (!file || confirmation !== 'ENVIRONMENT' || args.length !== 2) {
    throw new Error('Usage: node environment.mjs INPUT.json ENVIRONMENT');
  }
  if (getuid() !== 0) throw new Error('Lab environment requires root');
  const input = JSON.parse(readFileSync(file, 'utf8'));
  return ensureLabEnvironment(input, options);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(
      JSON.stringify(await runEnvironment(process.argv.slice(2)), null, 2),
    );
  } catch {
    console.error(
      'Environment setup failed. Inspect retained files and Docker resources; do not delete them blindly.',
    );
    process.exitCode = 1;
  }
}
