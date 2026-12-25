import { ChangeDetectionStrategy, ChangeDetectorRef, Component, computed, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { formatDuration } from '../file-meta.util';
import { AudioPlaybackCoordinator } from './audio-playback-coordinator.service';
import { DestroyRef, effect } from '@angular/core';
import { MessageEntryDirective } from '../message-entry.directive';

/**
 * Flat progress-bar voice player, rendered inside an AUDIO cell of {@link MediaRowComponent}.
 *
 * Self-contained: owns one `<audio>` element + play/pause state + a progress fill driven by `timeupdate`.
 * Takes `src` (a CAS shard URL) and `duration` (seconds). The component FILLS its
 * cell (100% width/height); the cell's height is locked to an integer px by layoutAlbum's audio branch, and
 * playback only animates a width fill, leaving the integer-pixel DOM layout stable.
 *
 * The `<audio>` has no `controls` attribute (the play button + progress bar ARE the controls). A decode/load
 * failure (unsupported codec, federated localize 4xx) flips to a muted, non-functional button via `failed`.
 * The owning file cell mounts the player only after server readiness. This component owns playback,
 * not download observation or transfer presentation.
 */
@Component({
  selector: 'app-audio-player',
  imports: [],
  templateUrl: './audio-player.component.html',
  styleUrl: './audio-player.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AudioPlayerComponent {
  /** Audio source URL — a /uploads/cas/… CAS URL. */
  readonly src = input.required<string>();
  readonly messageSeq = input.required<number>();
  private readonly messageEntry = inject(MessageEntryDirective, { optional: true });
  /** Clip duration in seconds (client-probed / recorded). Display + the progress denominator. */
  readonly duration = input(0);
  readonly time = input('');
  readonly showUnplayed = input(true);

  private readonly audioRef = viewChild<ElementRef<HTMLAudioElement>>('audio');
  private readonly playback = inject(AudioPlaybackCoordinator).register();
  private readonly cdr = inject(ChangeDetectorRef);
  private playGeneration = 0;

  readonly playing = signal(false);
  /** Current playback time in seconds (driven by timeupdate). */
  readonly currentTime = signal(0);
  /** 0..1 playback progress (driven by timeupdate). */
  readonly progress = signal(0);
  /** Integer 0..100 (the fill width % + the progressbar aria-valuenow). */
  readonly progressPct = computed(() => Math.round(this.progress() * 100));
  /** True when the clip failed to load/decode → the button is muted and non-functional. */
  readonly failed = signal(false);
  readonly durLabel = computed(() => {
    const total = formatDuration(this.duration());
    if (this.playing() || this.progress() > 0) {
      return `${formatDuration(this.currentTime())} / ${total}`;
    }
    return total;
  });
  readonly played = signal(false);
  readonly rate = signal(1);
  readonly showRate = computed(
    () => this.playing() || this.progress() > 0 || this.rate() !== 1,
  );
  readonly bars = [
    4, 8, 13, 7, 15, 11, 6, 14, 17, 9, 5, 12, 16, 10, 7, 13, 15, 8, 6, 11, 14,
    9, 5, 7,
  ] as const;
  private retired = false;

  constructor() {
    effect((onCleanup) => {
      const active = this.playback.active();
      const audio = this.audioRef()?.nativeElement;
      const generation = ++this.playGeneration;
      if (!audio) return;
      if (!active || this.retired) {
        audio.pause();
        return;
      }
      onCleanup(() => {
        ++this.playGeneration;
        audio.pause();
      });
      void audio.play().then(() => {
        if (this.retired || !this.playback.active()) audio.pause();
      }).catch(() => {
        if (this.retired || generation !== this.playGeneration || !this.playback.active()) return;
        this.failed.set(true);
        this.playback.deactivate();
      });
    });
    inject(DestroyRef).onDestroy(() => this.stopPlayback());
    // Reuse the owning message's tomb subscription; never create a global relay.
    const entry = this.messageEntry;
    if (entry) {
      const subscription = entry.tomb.subscribe((tombs) => {
        if (tombs.has(this.messageSeq())) this.stopPlayback();
      });
      inject(DestroyRef).onDestroy(() => subscription.unsubscribe());
      effect((onCleanup) => {
        const binding = entry.bindingSignal();
        const stop = () => this.stopPlayback();
        if (binding.aborted) stop();
        else binding.addEventListener('abort', stop, { once: true });
        onCleanup(() => binding.removeEventListener('abort', stop));
      });
    }
  }

  private stopPlayback(): void {
    if (this.retired) return;
    this.retired = true;
    this.playing.set(false);
    this.currentTime.set(0);
    ++this.playGeneration;
    this.playback.release();
    const audio = this.audioRef()?.nativeElement;
    if (!audio) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }

  toggle(): void {
    if (this.retired) return;
    const el = this.audioRef()?.nativeElement;
    if (!el || this.failed()) return;
    if (this.playback.active()) {
      this.playback.deactivate();
      el.pause();
    } else {
      el.playbackRate = this.rate();
      this.playback.activate();
    }
  }

  onTimeUpdate(): void {
    if (this.retired) return;
    const el = this.audioRef()?.nativeElement;
    if (!el) return;
    // Prefer the element's real duration once known; fall back to the recorded duration input.
    const d = el.duration && Number.isFinite(el.duration) ? el.duration : this.duration();
    this.currentTime.set(Number.isFinite(el.currentTime) ? el.currentTime : 0);
    this.progress.set(d > 0 ? Math.min(1, el.currentTime / d) : 0);
    this.render();
  }

  seek(event: MouseEvent): void {
    if (this.retired) return;
    const el = this.audioRef()?.nativeElement;
    const target = event.currentTarget as HTMLElement | null;
    if (!el || !target || this.failed()) return;
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const duration =
      el.duration && Number.isFinite(el.duration) ? el.duration : this.duration();
    if (duration > 0) {
      el.currentTime = ratio * duration;
      this.currentTime.set(ratio * duration);
    }
    this.progress.set(ratio);
    this.render();
  }

  cycleRate(): void {
    if (this.retired) return;
    const next = this.rate() === 1 ? 1.5 : this.rate() === 1.5 ? 2 : 1;
    this.rate.set(next);
    const el = this.audioRef()?.nativeElement;
    if (el) el.playbackRate = next;
    this.render();
  }

  onPlay(): void {
    if (this.retired || !this.playback.active()) {
      this.audioRef()?.nativeElement.pause();
      return;
    }
    const el = this.audioRef()?.nativeElement;
    if (el) el.playbackRate = this.rate();
    this.played.set(true);
    this.playing.set(true);
    this.render();
  }
  onPause(): void {
    if (this.retired) return;
    this.playing.set(false);
    this.render();
  }
  onEnded(): void {
    if (this.retired) return;
    this.playback.deactivate();
    this.playing.set(false);
    this.currentTime.set(0);
    this.progress.set(0);
    const el = this.audioRef()?.nativeElement;
    if (el) el.currentTime = 0;
    this.render();
  }
  onError(): void {
    if (this.retired) return;
    this.playback.deactivate();
    this.failed.set(true);
    this.playing.set(false);
    this.render();
  }

  private render(): void {
    if (!this.retired) this.cdr.detectChanges();
  }
}
