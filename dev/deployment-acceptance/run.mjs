#!/usr/bin/env node
import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { planThreeNodeDeployment } from './plan.mjs';
import { materializeThreeNodePlan } from './materialize.mjs';
import { preflightDeployment } from './preflight.mjs';
import { startDeployment } from './start.mjs';

export async function runAcceptance(
  args,
  {
    getuid = () => process.getuid(),
    preflight = preflightDeployment,
    materialize = materializeThreeNodePlan,
    start = startDeployment,
  } = {},
) {
  const [operation, file, confirmation] = args;
  if (
    !['plan', 'check', 'prepare', 'start'].includes(operation) ||
    !file ||
    args.length > 3
  ) {
    throw new Error(
      'Usage: node run.mjs plan|check|prepare|start INPUT.json [PREPARE|START]',
    );
  }
  const mutating = ['prepare', 'start'].includes(operation);
  if (
    mutating &&
    (getuid() !== 0 || confirmation !== operation.toUpperCase())
  ) {
    throw new Error(
      'Mutation requires root and the exact operation confirmation',
    );
  }
  if (!mutating && confirmation !== undefined)
    throw new Error('Unexpected confirmation');
  const input = JSON.parse(readFileSync(file, 'utf8'));
  const template = readFileSync(
    new URL('../../deploy/compose.yaml', import.meta.url),
    'utf8',
  );
  const plan = planThreeNodeDeployment(input, template);
  if (!plan.dns)
    throw new Error('Container acceptance requires an explicit DNS topology');
  const parent = dirname(plan.nodes[0].root);
  if (plan.nodes.some((node) => dirname(node.root) !== parent))
    throw new Error('All instances must share one lab parent');
  if (operation === 'plan') return plan;
  if (mutating) {
    if (realpathSync(parent) !== parent)
      throw new Error('Lab parent must be canonical');
    for (let path = parent; ; path = dirname(path)) {
      const stat = lstatSync(path);
      if (
        !stat.isDirectory() ||
        stat.uid !== 0 ||
        (stat.mode & 0o022 && !(stat.mode & 0o1000))
      ) {
        throw new Error('Lab parent and ancestors must be root-controlled');
      }
      if (path === '/') break;
    }
  }
  if (operation === 'check') return preflight(plan);
  if (operation === 'prepare') {
    await preflight(plan);
    return materialize(plan, { allowedParent: parent });
  }
  return start(input);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(
      JSON.stringify(await runAcceptance(process.argv.slice(2)), null, 2),
    );
  } catch (error) {
    // Avoid dumping nested command errors, environment, or response bodies.
    console.error(
      error.progress
        ? 'Startup failed. Retained resources require inspection; do not blindly retry.'
        : 'Acceptance operation failed. Check input, permissions, and resource conflicts.',
    );
    if (error.progress) console.error(JSON.stringify(error.progress, null, 2));
    process.exitCode = 1;
  }
}
