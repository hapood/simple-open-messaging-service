import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';
import { nativeTauriFixture } from '../platform/internal/native-ipc.test-helper';
import { SessionLifecycleService } from '../session-lifecycle.service';
import { parseLoginSessionId, SessionSupersededError } from '../session/session-identity';
import { NativeConversationCommands } from './native-conversation-commands';

const sessionUuid = parseLoginSessionId('11111111-1111-4111-8111-111111111111');
const position = { threadId: 7, localReadHwm: 43 };

afterEach(() => vi.unstubAllGlobals());

it('admits a read at subscription and returns the server result without a cache command', async () => {
  const response = { code: 0, message: '', data: { status: 'APPLIED', lastReadSeq: 42 } };
  const invoke = vi.fn(async () => response);
  vi.stubGlobal('__TAURI__', nativeTauriFixture({ core: { invoke } }));
  const read = TestBed.inject(NativeConversationCommands).markRead(position);
  await expect(firstValueFrom(read)).rejects.toBeInstanceOf(SessionSupersededError);
  expect(invoke).not.toHaveBeenCalled();
  TestBed.inject(SessionLifecycleService).bindSession(sessionUuid);
  await expect(firstValueFrom(read)).resolves.toEqual(response);
  expect(invoke.mock.calls).toEqual([['native_mark_thread_read', { sessionUuid, ...position }]]);
});

it('retires the pending read when the login ends', async () => {
  const invoke = vi.fn(() => new Promise<never>(() => {}));
  vi.stubGlobal('__TAURI__', nativeTauriFixture({ core: { invoke } }));
  const lifecycle = TestBed.inject(SessionLifecycleService);
  lifecycle.bindSession(sessionUuid);
  const pending = firstValueFrom(TestBed.inject(NativeConversationCommands).markRead(position));
  expect(invoke).toHaveBeenCalledTimes(1);
  lifecycle.invalidateSession();
  await expect(pending).rejects.toBeInstanceOf(SessionSupersededError);
});
