import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

it('exits nonzero with a synchronous sanitized error in a real child process', () => {
  const tsx = createRequire(import.meta.url).resolve('tsx/cli');
  const moduleUrl = new URL('./edge-fatal.ts', import.meta.url).href;
  const child = spawnSync(
    process.execPath,
    [
      tsx,
      '--eval',
      `import { fatalEdgeFailure } from ${JSON.stringify(moduleUrl)}; setInterval(() => {}, 1000); fatalEdgeFailure();`,
    ],
    { encoding: 'utf8', timeout: 10000 },
  );
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(1);
  expect(child.stderr).toContain('ERROR [EdgeService]');
  expect(child.stderr).toContain('supervised restart');
  expect(child.stdout).toBe('');
});
