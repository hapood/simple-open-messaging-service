import { ElementRef, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { vi } from 'vitest';
import { ChatSurfaceLifecycle } from '../../components/message-thread/chat-surface-lifecycle';
import { IDLE_COMPOSER_LINK_VIEW } from '../../services/composer/composer-session.contract';
import { DialogService } from '../../services/dialog.service';
import { NativeUploadService } from '../../services/native-upload.service';
import { PreferenceStore } from '../../services/preference-store.service';
import { ToastService } from '../../services/toast.service';
import { ChatInputComponent } from './chat-input.component';
import { VoiceRecorderController } from './voice-recorder.controller';

describe('ChatInputComponent pure presenter & binding isolation', () => {
  it('tracks lifecycle binding synchronously without issuing direct storage writes', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ElementRef, useValue: { nativeElement: {} } },
        { provide: NativeUploadService, useValue: { supported: () => false } },
        {
          provide: TranslocoService,
          useValue: { translate: (key: string) => key },
        },
        {
          provide: PreferenceStore,
          useValue: { get: async () => undefined, set: async () => undefined },
        },
        { provide: DialogService, useValue: {} },
        { provide: ToastService, useValue: { warn: vi.fn() } },
      ],
    });
    try {
      const component = TestBed.runInInjectionContext(
        () => new ChatInputComponent(),
      );
      const owner = new ChatSurfaceLifecycle();
      const binding = owner.bind({ kind: 'chat', threadId: 42, readSeq: null });
      const clear = vi.fn();
      const setSegments = vi.fn();
      const enabled = signal(true);
      const active = signal(false);
      const editor = signal({
        clear,
        setSegments,
        getSegments: () => [{ kind: 'text' as const, text: 'draft' }],
        isEmpty: () => false,
        editRevision: () => 1,
      });
      Object.assign(component, {
        lifecycle: signal(owner),
        active: () => active,
        enabled,
        editor,
      });
      await TestBed.inject((await import('@angular/core')).ApplicationRef).whenStable();
      expect(component['boundContext']).toBe(binding);
      expect(component.interactive()).toBe(false);
      const before = clear.mock.calls.length;

      active.set(true);
      await TestBed.inject((await import('@angular/core')).ApplicationRef).whenStable();
      expect(component.interactive()).toBe(true);

      component.applySnapshot({
        contextId: 'ctx-1',
        threadId: 42,
        segments: [{ kind: 'text', text: 'restored' }],
        quote: null,
        link: IDLE_COMPOSER_LINK_VIEW,
      });
      expect(setSegments).toHaveBeenCalledWith([
        { kind: 'text', text: 'restored' },
      ]);
      expect(clear).toHaveBeenCalledTimes(before);

      owner.unbind();
      expect(component['boundContext']).toBeUndefined();
      expect(component.interactive()).toBe(false);
      expect(clear).toHaveBeenCalledTimes(before + 1);
      component.ngOnDestroy();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  it('does not forward late native picker results into a successor binding', async () => {
    const owner = new ChatSurfaceLifecycle();
    const old = owner.bind({ kind: 'chat', threadId: 42, readSeq: null });
    let finish!: (files: unknown[]) => void;
    const component = Object.create(ChatInputComponent.prototype);
    const emit = vi.fn();
    Object.assign(component, {
      boundContext: old,
      contextId: () => 'test-context',
      mediaIntent: { emit },
      nativeUploads: {
        supported: () => true,
        pick: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      },
    });
    component.onAttachClick();
    owner.unbind();
    component.boundContext = owner.bind({
      kind: 'chat',
      threadId: 42,
      readSeq: null,
    });
    finish([{ path: 'old-file' }]);
    await Promise.resolve();
    expect(emit).not.toHaveBeenCalled();
  });

  it('debounces URL detection by 500ms and emits detectedLinkChange only when URL changes', async () => {
    vi.useFakeTimers();
    try {
      TestBed.configureTestingModule({
        providers: [
          provideZonelessChangeDetection(),
          { provide: ElementRef, useValue: { nativeElement: {} } },
          { provide: NativeUploadService, useValue: { supported: () => false } },
          {
            provide: TranslocoService,
            useValue: { translate: (key: string) => key },
          },
          {
            provide: PreferenceStore,
            useValue: { get: async () => undefined, set: async () => undefined },
          },
          { provide: DialogService, useValue: {} },
          { provide: ToastService, useValue: { warn: vi.fn() } },
        ],
      });
      const component = TestBed.runInInjectionContext(
        () => new ChatInputComponent(),
      );
      Object.assign(component, {
        active: () => () => true,
        contextId: () => 'ctx-link',
      });
      const linkChanges = vi.fn();
      component.detectedLinkChange.subscribe(linkChanges);

      component.onLinkMarkers([
        { href: 'https://example.com', start: 0, end: 19 },
      ]);
      await vi.advanceTimersByTimeAsync(499);
      expect(linkChanges).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(linkChanges).toHaveBeenCalledExactlyOnceWith({
        contextId: 'ctx-link',
        url: 'https://example.com',
      });

      // Repeating identical URL does not re-emit.
      component.onLinkMarkers([
        { href: 'https://example.com', start: 0, end: 19 },
      ]);
      await vi.advanceTimersByTimeAsync(500);
      expect(linkChanges).toHaveBeenCalledTimes(1);

      // Clearing URL emits null.
      component.onLinkMarkers([]);
      await vi.advanceTimersByTimeAsync(500);
      expect(linkChanges).toHaveBeenLastCalledWith({
        contextId: 'ctx-link',
        url: null,
      });
    } finally {
      vi.useRealTimers();
      TestBed.resetTestingModule();
    }
  });
});

describe('VoiceRecorderController policy & disposal', () => {
  it('uses 320ms hold when empty and 500ms hold + micArmed when draft is non-empty', () => {
    vi.useFakeTimers();
    try {
      let hasDraft = false;
      const onSendTap = vi.fn();
      const onPrepareRecord = vi.fn();
      const controller = new VoiceRecorderController({
        hasDraft: () => hasDraft,
        onSendTap,
        onPrepareRecord,
        onRecorded: vi.fn(),
      });
      const el = document.createElement('button');
      const down = () =>
        controller.onPointerDown({
          pointerId: 1,
          currentTarget: el,
          preventDefault: vi.fn(),
        } as unknown as PointerEvent);
      const up = () =>
        controller.onPointerUp(
          { preventDefault: vi.fn() } as unknown as PointerEvent,
          undefined,
        );

      // Empty draft: 320ms arms voice recording.
      down();
      vi.advanceTimersByTime(319);
      expect(onPrepareRecord).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onPrepareRecord).toHaveBeenCalledTimes(1);
      controller.reset();

      // Non-empty draft: short tap (< 500ms) sends text instead of recording.
      hasDraft = true;
      onPrepareRecord.mockClear();
      down();
      vi.advanceTimersByTime(420);
      expect(controller.micArmed()).toBe(false);
      up();
      expect(onSendTap).toHaveBeenCalledTimes(1);
      expect(onPrepareRecord).not.toHaveBeenCalled();

      // Non-empty draft: holding 500ms switches to micArmed and prepares recording.
      down();
      vi.advanceTimersByTime(499);
      expect(controller.micArmed()).toBe(false);
      vi.advanceTimersByTime(1);
      expect(onPrepareRecord).toHaveBeenCalledTimes(1);
      controller.reset();
    } finally {
      vi.useRealTimers();
    }
  });

  it('discards synchronously and clears recorder callbacks before stopping', () => {
    const onRecorded = vi.fn();
    const controller = new VoiceRecorderController({
      hasDraft: () => false,
      onSendTap: vi.fn(),
      onPrepareRecord: vi.fn(),
      onRecorded,
    });
    const unsubscribe = vi.fn();
    const recorder = {
      state: 'recording',
      ondataavailable: vi.fn(),
      onstop: vi.fn(),
      stop: vi.fn(() => {
        expect(recorder.ondataavailable).toBeNull();
        expect(recorder.onstop).toBeNull();
      }),
    };
    Object.assign(controller, {
      microphone: { unsubscribe },
      recorder,
      chunks: [new Blob(['old audio'])],
    });
    controller.recording.set(true);

    controller.stop(true);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(controller.recording()).toBe(false);
    expect(onRecorded).not.toHaveBeenCalled();
  });
});
