import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
test('all playground build modes use the dedicated public HTML entry', () => {
  const config = JSON.parse(
    readFileSync(new URL('../angular.json', import.meta.url), 'utf8'),
  );
  const build = config.projects.web.architect.build;
  for (const mode of [
    'playground',
    'playground-development',
    'playground-output',
  ]) {
    assert.equal(build.configurations[mode].index, 'src/playground/index.html');
  }
  assert.equal(build.options.index, 'src/index.html');
});
