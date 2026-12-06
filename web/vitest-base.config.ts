import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { searchForWorkspaceRoot } from 'vite';

const screenshotDirectory = fileURLToPath(
  new URL('../test-results/web-unit/', import.meta.url),
);

export default defineConfig({
  server: {
    fs: {
      // Failure screenshots are written outside the web workspace.
      allow: [
        searchForWorkspaceRoot(fileURLToPath(new URL('.', import.meta.url))),
        screenshotDirectory,
      ],
    },
  },
  test: {
    clearMocks: true,
    attachmentsDir: fileURLToPath(
      new URL('../test-results/web-unit/attachments/', import.meta.url),
    ),
    browser: {
      screenshotDirectory,
    },
    // Angular's browser runner owns TestBed and file isolation. Use real browser APIs by default;
    // specs must mock only the boundaries relevant to their scenario, not replace the entire DOM.
    fileParallelism: true,
    restoreMocks: true,
  },
});
