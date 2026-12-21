import { defineConfig } from 'vitest/config';

// Pure-TS unit tests that do not need the Angular builder (components with
// templates/scss stay under `ng test`, which owns the application build).
// Runs directly with Vitest from web/ via `npm run test:unit`.
export default defineConfig({
  test: {
    environment: 'node',
    clearMocks: true,
    restoreMocks: true,
    include: [
      'src/app/lib/uuid.spec.ts',
      'src/playground/upload-task-fixture.spec.ts',
      'src/playground/sha256-fallback.spec.ts',
      'src/playground/finite-message-source.spec.ts',
      'src/app/components/message-thread/chatbox-relative-player.spec.ts',
      'src/app/lib/chat-box/message-subscription.spec.ts',
      'src/app/lib/keyed-projection-scheduler.spec.ts',
      'src/app/lib/database-operation-gate.spec.ts',
      'src/app/lib/bounded-request-scheduler.spec.ts',
      'src/app/lib/short-fetch.spec.ts',
      'src/app/services/worker-short-json-transport.spec.ts',
      'src/app/services/thread-list-order.spec.ts',
      'src/app/services/workspace-pool.spec.ts',
      'src/app/services/dialog-lifecycle.spec.ts',
      'src/app/services/thread-resource-scheduler.spec.ts',
      'src/app/services/thread-resource-sync.spec.ts',
      'src/app/components/message-thread/chatbox-transform.spec.ts',
    'src/app/components/message-cards/entry-result.spec.ts',
    'src/app/components/message-cards/gap-request.spec.ts',
    'src/app/components/message-cards/gap-interval.spec.ts',
    'src/app/components/message-cards/message-entry-lifetime.spec.ts',
    'src/app/components/message-thread/chatbox-binding-events.spec.ts',
      'src/app/components/message-thread/chatbox-padding.spec.ts',
      'src/app/components/message-thread/chatbox-check-schedule.spec.ts',
      'src/app/components/thread-list/thread-list-window.spec.ts',
    ],
  },
});
