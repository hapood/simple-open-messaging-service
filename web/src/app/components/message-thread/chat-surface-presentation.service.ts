import { computed, Injectable, signal } from '@angular/core';
import type { ConversationItem } from '../../services/model';
import type { StickyAvatarView } from '../../lib/sticky-avatar';

interface SurfaceValues {
  header: ConversationItem | undefined;
  composerVisible: boolean;
  empty: boolean;
}
interface ComposerGeometry {
  height: number;
  transform: string;
  transition: 'none';
}
interface PresentationOwner {
  stop(): void;
  clear(): void;
}

/** Scoped to one chat surface. Exit freezes paint, never conversation ownership. */
@Injectable()
export class ChatSurfacePresentation {
  private readonly source = signal<() => SurfaceValues>(() => ({
    header: undefined,
    composerVisible: false,
    empty: false,
  }));
  private readonly exit = signal<
    | {
        values: SurfaceValues;
        composer?: ComposerGeometry;
      }
    | undefined
  >(undefined);
  private readonly values = computed(
    () => this.exit()?.values ?? this.source()(),
  );
  readonly header = computed(() => this.values().header);
  readonly composerVisible = computed(() => this.values().composerVisible);
  readonly empty = computed(() => this.values().empty);
  readonly composerGeometry = computed(() => this.exit()?.composer);
  private readonly dateValue = signal<string | null>(null);
  private readonly avatarValue = signal<StickyAvatarView | null>(null);
  readonly date = this.dateValue.asReadonly();
  readonly avatar = this.avatarValue.asReadonly();
  private readonly owners = new Set<PresentationOwner>();

  connect(source: () => SurfaceValues): void {
    this.source.set(source);
  }

  register(owner: PresentationOwner): () => void {
    this.owners.add(owner);
    return () => this.owners.delete(owner);
  }

  /** Geometry producers do not decide whether an outgoing surface can still update. */
  update(calculate: () => void): void {
    if (!this.exit()) calculate();
  }

  setDate(date: string | null): void {
    this.update(() => this.dateValue.set(date));
  }

  setAvatar(avatar: StickyAvatarView | null): void {
    this.update(() => this.avatarValue.set(avatar));
  }

  beginExit(placeholder?: HTMLElement): void {
    if (this.exit()) return;
    const values = this.values();
    this.exit.set({
      values: { ...values },
      composer: placeholder
        ? {
            height: placeholder.offsetHeight,
            transform: getComputedStyle(placeholder).transform,
            transition: 'none',
          }
        : undefined,
    });
    const avatar = this.avatarValue();
    if (avatar) {
      const view = { ...avatar.presentation() };
      this.avatarValue.set({ ...avatar, presentation: () => view });
    }
    this.cleanup((owner) => owner.stop());
  }

  clearSticky(): void {
    this.update(() => this.clearStickyNow());
  }

  /** Idempotent; a late release cannot clear a successor's live presentation. */
  release(): void {
    if (!this.exit()) return;
    this.exit.set(undefined);
    this.clearStickyNow();
  }

  private clearStickyNow(): void {
    this.dateValue.set(null);
    this.avatarValue.set(null);
    this.cleanup((owner) => owner.clear());
  }

  private cleanup(action: (owner: PresentationOwner) => void): void {
    const errors: unknown[] = [];
    for (const owner of this.owners) {
      try {
        action(owner);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(errors, 'Surface presentation cleanup failed');
  }
}
