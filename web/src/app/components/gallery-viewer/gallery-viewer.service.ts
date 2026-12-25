import { Injectable, inject } from '@angular/core';
import { GlobalDialogController } from '../../services/dialog-controller';
import { GalleryDialogComponent } from './gallery-dialog.component';
import type { GalleryOpenRequest } from './gallery-open-request';

@Injectable()
export class GalleryViewerService {
  private readonly dialogs = inject(GlobalDialogController);

  open(request: GalleryOpenRequest): void {
    if (!request.seqs.includes(request.selectedSeq)) return;
    this.dialogs.openEntry({ component: GalleryDialogComponent, inputs: { request } });
  }
}
