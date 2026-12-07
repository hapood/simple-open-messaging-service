#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { deployLabImage } from './lifecycle.mjs';

export async function runDeploy(args, options = {}) {
  const [file, image, confirmation] = args;
  if (!file || !image || confirmation !== 'DEPLOY' || args.length !== 3) {
    throw new Error('Usage: node deploy.mjs INPUT.json LOCAL_IMAGE DEPLOY');
  }
  const input = JSON.parse(readFileSync(file, 'utf8'));
  return deployLabImage(input, image, options);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(
      JSON.stringify(await runDeploy(process.argv.slice(2)), null, 2),
    );
  } catch {
    console.error(
      'Image deploy failed. The lab network, DNS, and database files were not deleted.',
    );
    process.exitCode = 1;
  }
}
