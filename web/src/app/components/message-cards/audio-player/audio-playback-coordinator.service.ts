import { computed, Injectable, signal, type Signal } from '@angular/core';

export interface PlaybackRegistration {
  /** Playback ownership, not the media element's actual playing state. */
  readonly active: Signal<boolean>;
  activate(): void;
  deactivate(): void;
  release(): void;
}

/** Coordinates playback ownership across views without retaining media or components. */
@Injectable({ providedIn: 'root' })
export class AudioPlaybackCoordinator {
  private readonly current = signal<symbol | null>(null);

  register(): PlaybackRegistration {
    const identity = Symbol('audio-player');
    let released = false;
    const deactivate = () => {
      if (this.current() === identity) this.current.set(null);
    };
    return {
      active: computed(() => this.current() === identity),
      activate: () => {
        if (!released) this.current.set(identity);
      },
      deactivate,
      release: () => {
        if (released) return;
        released = true;
        deactivate();
      },
    };
  }
}
