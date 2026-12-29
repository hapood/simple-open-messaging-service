import { computed, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import {
  COMPOSER_POLICY,
  isComposerVoiceTooShort,
  voiceHoldThresholdMs,
} from '../../../../../shared/composer-codec';
import { microphoneStream } from './microphone-stream';

export interface VoiceRecordedClip {
  readonly blob: Blob;
  readonly duration: number;
  readonly mimeType: string;
}

export interface VoiceRecorderCallbacks {
  readonly hasDraft: () => boolean;
  readonly onSendTap: () => void;
  readonly onPrepareRecord: () => void;
  readonly onRecorded: (clip: VoiceRecordedClip) => void;
}

function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c)) return c;
    } catch {
      /* isTypeSupported can throw on an unknown MIME in some engines — skip it */
    }
  }
  return '';
}

function triggerHaptic(): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(18);
    }
  } catch {
    // Best-effort browser haptic feedback.
  }
}

/** Headless voice-recording gesture & capture state machine using shared COMPOSER_POLICY constants. */
export class VoiceRecorderController {
  readonly recording = signal(false);
  /** True as soon as hold threshold is crossed (even before getUserMedia resolves), switching the send glyph to mic. */
  readonly micArmed = signal(false);
  readonly recordSecs = signal(0);
  readonly recordCancelled = signal(false);
  readonly recordWave = signal<number[]>(Array(28).fill(0.08));
  readonly recordError = signal('');
  readonly recordTimeLabel = computed(() => {
    const s = Math.min(COMPOSER_POLICY.maxVoiceRecordSecs, this.recordSecs());
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  });

  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private microphone?: Subscription;
  private mimeForRecording = '';
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private waveFrame?: number;
  private recordStartedAt = 0;
  private captureStoppedAtCap = false;
  private recorderStopSettled = false;
  private finishRequested = false;
  private tickTimer?: ReturnType<typeof setInterval>;
  private capTimer?: ReturnType<typeof setTimeout>;
  private errorTimer?: ReturnType<typeof setTimeout>;
  private recordHoldTimer?: ReturnType<typeof setTimeout>;
  private suppressSendResetTimer?: ReturnType<typeof setTimeout>;
  private recordHoldPending = false;
  private recordPressStartedWithDraft = false;
  private suppressNextSendClick = false;

  constructor(private readonly callbacks: VoiceRecorderCallbacks) {}

  consumeSendClick(): boolean {
    if (this.suppressNextSendClick) {
      this.suppressNextSendClick = false;
      return false;
    }
    return true;
  }

  onPointerDown(event: PointerEvent): void {
    if (this.recording()) return;
    event.preventDefault();
    const el = event.currentTarget as HTMLElement;
    try {
      el.setPointerCapture(event.pointerId);
    } catch {
      /* capture is best-effort */
    }
    const startedWithDraft = this.callbacks.hasDraft();
    this.recordPressStartedWithDraft = startedWithDraft;
    this.recordHoldPending = true;
    clearTimeout(this.recordHoldTimer);
    const delayMs = voiceHoldThresholdMs(startedWithDraft);
    this.recordHoldTimer = setTimeout(() => {
      this.recordHoldPending = false;
      this.micArmed.set(true);
      if (startedWithDraft) triggerHaptic();
      this.callbacks.onPrepareRecord();
      el.blur();
      this.startRecording();
    }, delayMs);
  }

  onPointerMove(event: PointerEvent, cancelTarget: HTMLElement | undefined): void {
    if (!this.recording()) return;
    this.recordCancelled.set(this.isInsideCancelTarget(event, cancelTarget));
  }

  onPointerUp(event: PointerEvent, cancelTarget: HTMLElement | undefined): void {
    event.preventDefault();
    if (this.recordHoldPending) {
      clearTimeout(this.recordHoldTimer);
      this.recordHoldPending = false;
      this.recordPressStartedWithDraft = false;
      this.micArmed.set(false);
      if (this.callbacks.hasDraft()) this.callbacks.onSendTap();
      return;
    }
    if (this.recordPressStartedWithDraft) this.suppressNextPointerClick();
    this.recordPressStartedWithDraft = false;
    if (!this.recording()) {
      this.stop(true);
      return;
    }
    const cancel = this.isInsideCancelTarget(event, cancelTarget);
    this.recordCancelled.set(cancel);
    this.stop(cancel);
  }

  onPointerCancel(): void {
    clearTimeout(this.recordHoldTimer);
    this.recordHoldPending = false;
    if (this.recordPressStartedWithDraft) this.suppressNextPointerClick();
    this.recordPressStartedWithDraft = false;
    this.stop(true);
  }

  reset(): void {
    this.stop(true);
    clearTimeout(this.errorTimer);
    clearTimeout(this.recordHoldTimer);
    clearTimeout(this.suppressSendResetTimer);
    this.recordError.set('');
  }

  private suppressNextPointerClick(): void {
    this.suppressNextSendClick = true;
    clearTimeout(this.suppressSendResetTimer);
    this.suppressSendResetTimer = setTimeout(() => {
      this.suppressNextSendClick = false;
    }, 0);
  }

  private isInsideCancelTarget(
    event: PointerEvent,
    target: HTMLElement | undefined,
  ): boolean {
    if (!target) return false;
    const rect = target.getBoundingClientRect();
    const tolerance = 14;
    return (
      event.clientX >= rect.left - tolerance &&
      event.clientX <= rect.right + tolerance &&
      event.clientY >= rect.top - tolerance &&
      event.clientY <= rect.bottom + tolerance
    );
  }

  private startRecording(): void {
    this.stop(true);
    this.micArmed.set(true);
    this.recordCancelled.set(false);
    this.recordError.set('');
    const mime = pickRecorderMime();
    if (
      !mime ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      this.micArmed.set(false);
      this.flashError('chat.recordMicUnsupported');
      return;
    }
    this.microphone = microphoneStream().subscribe({
      next: (stream) => this.beginCapture(stream, mime),
      error: () => {
        this.micArmed.set(false);
        this.flashError('chat.recordMicDenied');
      },
    });
  }

  private beginCapture(stream: MediaStream, mime: string): void {
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(stream, { mimeType: mime });
    } catch {
      this.stop(true);
      this.flashError('chat.recordMicUnsupported');
      return;
    }
    this.mimeForRecording = mime;
    this.chunks = [];
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) this.chunks.push(ev.data);
    };
    rec.onstop = () => {
      this.recorderStopSettled = true;
      if (this.finishRequested) this.finalizeRecording();
    };
    this.recorder = rec;
    this.recordStartedAt = Date.now();
    this.captureStoppedAtCap = false;
    this.recorderStopSettled = false;
    this.finishRequested = false;
    this.recordSecs.set(0);
    this.recording.set(true);
    try {
      rec.start();
    } catch {
      this.stop(true);
      return;
    }
    this.startWaveform(stream);
    const maxSecs = COMPOSER_POLICY.maxVoiceRecordSecs;
    this.tickTimer = setInterval(() => {
      this.recordSecs.set(
        Math.min(maxSecs, Math.floor((Date.now() - this.recordStartedAt) / 1000)),
      );
    }, 250);
    this.capTimer = setTimeout(
      () => this.stopCaptureAtCap(),
      maxSecs * 1000,
    );
  }

  private stopCaptureAtCap(): void {
    const rec = this.recorder;
    if (!rec || !this.recording()) return;
    clearInterval(this.tickTimer);
    this.recordSecs.set(COMPOSER_POLICY.maxVoiceRecordSecs);
    this.captureStoppedAtCap = true;
    this.microphone?.unsubscribe();
    this.microphone = undefined;
    if (rec.state !== 'inactive') rec.stop();
  }

  stop(cancel: boolean): void {
    clearTimeout(this.recordHoldTimer);
    this.recordHoldPending = false;
    this.recordPressStartedWithDraft = false;
    clearTimeout(this.capTimer);
    clearInterval(this.tickTimer);
    this.recording.set(false);
    this.micArmed.set(false);
    this.stopWaveform();
    const rec = this.recorder;
    if (cancel) {
      this.recorder = null;
      if (rec) {
        rec.ondataavailable = null;
        rec.onstop = null;
      }
      this.chunks = [];
      this.finishRequested = false;
      this.captureStoppedAtCap = false;
      this.recorderStopSettled = false;
    }
    this.microphone?.unsubscribe();
    this.microphone = undefined;
    if (!rec) return;
    if (cancel) {
      if (rec.state !== 'inactive') rec.stop();
      return;
    }
    this.finishRequested = true;
    if (rec.state !== 'inactive') {
      rec.stop();
    } else if (this.recorderStopSettled) {
      this.finalizeRecording();
    }
  }

  private finalizeRecording(): void {
    if (!this.recorder) return;
    this.recorder.ondataavailable = null;
    this.recorder.onstop = null;
    this.recorder = null;
    this.finishRequested = false;
    const durationMs = this.captureStoppedAtCap
      ? COMPOSER_POLICY.maxVoiceRecordSecs * 1000
      : Date.now() - this.recordStartedAt;
    this.captureStoppedAtCap = false;
    const chunks = this.chunks;
    this.chunks = [];
    const mime = this.mimeForRecording;
    if (isComposerVoiceTooShort(durationMs)) {
      this.flashError('chat.recordTooShort');
      return;
    }
    if (chunks.length === 0) return;
    const blob = new Blob(chunks, {
      type: mime || chunks[0]!.type || 'audio/webm',
    });
    const duration = Math.max(1, Math.round(durationMs / 1000));
    this.callbacks.onRecorded({ blob, duration, mimeType: blob.type });
  }

  private flashError(key: string): void {
    this.recordError.set(key);
    clearTimeout(this.errorTimer);
    clearTimeout(this.recordHoldTimer);
    clearTimeout(this.suppressSendResetTimer);
    this.errorTimer = setTimeout(() => this.recordError.set(''), 3000);
  }

  private startWaveform(stream: MediaStream): void {
    try {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(stream).connect(analyser);
      this.audioContext = context;
      this.analyser = analyser;
      const samples = new Uint8Array(analyser.fftSize);
      const draw = () => {
        if (!this.analyser || !this.recording()) return;
        analyser.getByteTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) {
          const normalized = (sample - 128) / 128;
          energy += normalized * normalized;
        }
        const level = Math.min(
          1,
          Math.max(0.08, Math.sqrt(energy / samples.length) * 4),
        );
        this.recordWave.update((wave) => [...wave.slice(1), level]);
        this.waveFrame = requestAnimationFrame(draw);
      };
      draw();
    } catch {
      // Recording remains functional without Web Audio analyser.
    }
  }

  private stopWaveform(): void {
    if (this.waveFrame !== undefined) cancelAnimationFrame(this.waveFrame);
    this.waveFrame = undefined;
    this.analyser = null;
    const context = this.audioContext;
    this.audioContext = null;
    if (context) void context.close().catch(() => {});
    this.recordWave.set(Array(28).fill(0.08));
  }
}
