import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComposerDraftService } from '../composer-draft.service';
import { PLATFORM } from '../platform-bridge';
import { nativeTauriFixture } from '../platform/internal/native-ipc.test-helper';
import { NativeComposerAdapter } from './native-composer.adapter';

const original = window.__TAURI__;
afterEach(() => {
  TestBed.resetTestingModule();
  window.__TAURI__ = original;
});

describe('native composer pane ownership', () => {
  it('hands the Android surface to the next pane only after saving the outgoing context', async () => {
    let finish!: () => void;
    const saving = new Promise<void>(resolve => { finish = resolve; });
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'native_composer_detach') await saving;
      return false;
    });
    window.__TAURI__ = nativeTauriFixture({ core: { invoke }, event: { listen: async () => () => {} } });
    TestBed.configureTestingModule({ providers: [
      { provide: PLATFORM, useValue: { kind: 'android' } },
      { provide: ComposerDraftService, useValue: {} },
    ] });
    const a = TestBed.runInInjectionContext(() => new NativeComposerAdapter());
    const b = TestBed.runInInjectionContext(() => new NativeComposerAdapter());
    await a.attach('first', 11);
    const savingDraft = a.detach('first');
    const opening = b.attach('second', 12);
    await Promise.resolve();
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['native_composer_attach', 'native_composer_detach']);
    finish();
    await Promise.all([savingDraft, opening]);
    expect(invoke.mock.calls.at(-1)?.[0]).toBe('native_composer_attach');
    a.destroy();
    await b.detach('second');
    b.destroy();
  });

  it('keeps independent UUIDs and saves the outgoing draft before reuse and destruction', async () => {
    let finish!: () => void;
    const saving = new Promise<void>(resolve => { finish = resolve; });
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'native_composer_detach' && args?.['contextId'] === 'first') await saving;
      return command === 'native_composer_detach';
    });
    window.__TAURI__ = nativeTauriFixture({ core: { invoke }, event: { listen: async () => () => {} } });
    const refreshFromStorage = vi.fn(async () => {});
    TestBed.configureTestingModule({ providers: [
      { provide: PLATFORM, useValue: { kind: 'desktop' } },
      { provide: ComposerDraftService, useValue: { refreshFromStorage } },
    ] });
    const pane = () => TestBed.runInInjectionContext(() => new NativeComposerAdapter());
    const a = pane();
    const b = pane();
    expect(a.composerId).not.toBe(b.composerId);
    await a.attach('first', 11);
    const draft = [{ kind: 'text' as const, text: 'unfinished' }];
    const saved = a.detach('first', draft);
    const second = a.attach('second', 12);
    const detached = a.detach('second', []);
    a.destroy();
    a.destroy();
    await b.attach('other', 13);
    const calls = () => invoke.mock.calls.filter(([, args]) => args?.['composerId'] === a.composerId);
    expect(calls().map(([cmd]) => cmd)).toEqual(['native_composer_attach', 'native_composer_detach']);
    expect(calls()[1][1]?.['segments']).toEqual(draft);
    finish();
    await Promise.all([saved, second, detached]);
    expect(calls().map(([cmd, args]) => [cmd, args?.['contextId']])).toEqual([
      ['native_composer_attach', 'first'], ['native_composer_detach', 'first'],
      ['native_composer_attach', 'second'], ['native_composer_detach', 'second'],
      ['native_composer_destroy', undefined],
    ]);
    expect(refreshFromStorage).toHaveBeenCalledTimes(2);
    await expect(a.attach('late', 14)).rejects.toThrow('destroyed');
    await b.detach('other');
    b.destroy();
  });
});
