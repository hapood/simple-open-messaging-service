import { ComponentRef, inject, Injectable } from '@angular/core';
import { TransientOverlayService } from '../../services/transient-overlay.service';
import { RouteService } from '../../services/route.service';
import { GalleryViewerComponent } from './gallery-viewer.component';
import type { AlbumMedia, ChatMsgData } from '../message-cards/chat-item';
import { fileMedia } from '../message-cards/file-media';

/**
 * Opens the fullscreen image gallery as a transient overlay (CDK Overlay, decoupled from any host template to
 * escape ancestor stacking contexts). Open/close is an entry on the nav pane stack (kind `'gallery'`); the
 * shared {@link TransientOverlayService} base mounts/disposes the CDK overlay from that entry, so back /
 * openChat / going home dismiss it. The base wires the hosted component's `close` output (Esc / margin tap /
 * swipe-down) to its own close.
 *
 * The viewer is a transient overlay (NOT a deep-linkable route): its image payload isn't URL-serializable and
 * isn't shareable, so it lives on the pane stack rather than a route.
 */
@Injectable({ providedIn: 'root' })
export class GalleryViewerService extends TransientOverlayService<{
  images: AlbumMedia[];
  startIndex: number;
  threadId: number;
}> {
  protected readonly kind = 'gallery';
  protected readonly component = GalleryViewerComponent;
  protected readonly presentation = 'viewer';
  private readonly route = inject(RouteService);
  private opened: { images: AlbumMedia[]; threadId: number } | null = null;

  protected override applyInputs(
    cmp: ComponentRef<unknown>,
    inputs: { images: AlbumMedia[]; startIndex: number; threadId: number },
  ): void {
    super.applyInputs(cmp, inputs);
    const viewer = cmp.instance as GalleryViewerComponent;
    const sub = viewer.openDownloads.subscribe(() => {
      this.close();
      this.route.openDownloads();
    });
    cmp.onDestroy(() => sub.unsubscribe());
  }

  /** Open the gallery at `startIndex` within `images`, scoped to `threadId` (so the viewer can call the
   *  backend relocalize retry for the currently-shown image). No-op on an empty album. Replaces any open viewer. */
  open(images: AlbumMedia[], startIndex: number, threadId: number): void {
    if (images.length === 0) return;
    this.opened = { images, threadId };
    this.pushEntry({ images, startIndex, threadId });
  }

  openFile(data: ChatMsgData, threadId: number): void {
    const media = fileMedia(data);
    this.open([media], 0, threadId);
  }

  closeIfDeleted(threadId: number, seq: number): void {
    if (
      this.opened?.threadId === threadId &&
      this.opened.images.some((image) => image.msgId === seq)
    ) {
      this.close();
      this.opened = null;
    }
  }
}
