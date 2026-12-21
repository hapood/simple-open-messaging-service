import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../src', import.meta.url));
const adapters = new Set([
  'app/tauri-http.backend.ts',
  'app/services/account-state-ipc.ts',
  'app/services/native-watch.ts',
  'app/services/native-app-state-storage.ts',
  'app/services/native-preference-storage.ts',
  'app/services/native-client-storage.ts',
  'app/services/native-profile-request.ts',
  'app/services/native-upload-transport.service.ts',
  'app/services/rust-channel-sse.transport.ts',
  'app/services/image-download.adapter.ts',
  'app/services/download/native-download.adapter.ts',
  'app/services/media-cache/media-cache-runtime.ts',
  'app/services/platform/history-interval.adapter.ts',
  'app/services/http-stream.ts',
  'app/services/platform/platform.factory.ts',
  'app/services/platform/diagnostics-runtime.ts',
  'app/services/platform/origin-runtime.ts',
  'app/services/platform/desktop-notifications-runtime.ts',
  'app/services/platform/native-session.adapter.ts',
  'app/services/platform/notification-host.adapter.ts',
  'app/services/platform/recent-targets.adapter.ts',
]);
function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (path.endsWith('.ts')) yield path;
  }
}

test('native IPC stays inside reviewed protocol adapters; detection belongs to the factory', () => {
  assert.equal(existsSync(resolve(root, 'app/services/runtime.ts')), false);
  for (const path of files(root)) {
    const name = relative(root, path);
    if (name.endsWith('.spec.ts')) continue;
    const source = readFileSync(path, 'utf8');
    for (const match of source.matchAll(
      /(?:from\s*|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g,
    )) {
      const target = resolve(dirname(path), match[1]);
      assert.notEqual(target, resolve(root, 'app/services/runtime'), name);
      if (target.includes('/platform/internal/')) {
        assert.ok(
          adapters.has(name) ||
            name.startsWith('app/services/platform/internal/'),
          `${name} leaks the internal bridge`,
        );
        if (target.endsWith('/host-detection'))
          assert.equal(name, 'app/services/platform/platform.factory.ts');
      }
    }
    if (!name.startsWith('app/services/platform/internal/')) {
      assert.doesNotMatch(
        source,
        /export\s*(?:\*|\{[^}]*\})\s*from\s*['"][^'"]*internal\//,
        `${name} re-exports the bridge`,
      );
    }
  }
});
