import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('Angular tests explicitly run in headless Chromium rather than an implicit DOM emulator', () => {
  const angular = JSON.parse(read('../angular.json'));
  const options = angular.projects.web.architect.test.options;
  assert.equal(options.runner, 'vitest');
  assert.deepEqual(options.browsers, ['chromium']);
  assert.equal(options.headless, true);
  assert.equal(options.isolate, true);
  assert.equal(options.runnerConfig, true);
});

test('test dependencies use the browser provider for Angular tests', () => {
  const { devDependencies, scripts } = JSON.parse(read('../package.json'));
  for (const dependency of ['jsdom', 'happy-dom', 'undici', 'fake-indexeddb']) {
    assert.equal(devDependencies[dependency], undefined);
  }
  for (const dependency of [
    '@vitest/browser-playwright',
    'playwright',
  ]) {
    assert.ok(
      devDependencies[dependency],
      `${dependency} must be an explicit dependency`,
    );
  }
  assert.equal(
    devDependencies.vitest,
    devDependencies['@vitest/browser-playwright'],
  );
  assert.equal(scripts['test:browser:install'], 'playwright install chromium');
  assert.match(scripts.test, /--watch=false/);
});
