import { Injectable } from '@angular/core';
import type { GalleryOpenRequest } from './gallery-open-request';

/** Global viewer entry point. Its lifetime is independent of the originating chat binding. */
@Injectable({ providedIn: 'root' })
export class GalleryViewerService {
  /**
   * TODO: Query message data by threadId and seqs, then mount the existing viewer
   * as an ordinary global dialog with its own ref. Preserve existing visuals;
   * the viewer owns its backdrop, entrance motion, focus choice and recursive Back.
   * Do not restore kind-based stack lookup or a separate CDK mounting service.
   * The viewer owns tomb subscriptions for every browseable member, not only the
   * selected member. Consume removals against its current filtered list, update
   * selection by identity and close when no browseable member remains.
   * Never use the active chat's threadId or retain the caller's binding signal.
   * Remove old media-array input/query paths when migrating GalleryViewerComponent.
   * Forward snapshots require a separate explicit identity contract, not threadId=0.
   */
  open(request: GalleryOpenRequest): void {
    if (request.seqs.length === 0 || !request.seqs.includes(request.selectedSeq)) return;
    throw new Error('TODO: implement seq-based global gallery opening');
  }
}
