import { TestBed } from '@angular/core/testing';
import { GlobalDialogController } from './dialog-controller';
import { PanelDialogController } from './panel-dialog.service';

describe('isomorphic dialog back ownership', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [PanelDialogController] }));

  for (const scope of ['global', 'panel'] as const) {
    it(`${scope}: empty returns false, ignoring and unmounted dialogs consume, stale closes are harmless`, () => {
      const owner = scope === 'global' ? TestBed.inject(GlobalDialogController) : TestBed.inject(PanelDialogController);
      expect(owner.handleBack()).toBe(false);
      const id = scope === 'global'
        ? TestBed.inject(GlobalDialogController).openEntry({ kind: 'dialog' })
        : TestBed.inject(PanelDialogController).open({ component: class {}, presentation: 'right', desktopSize: 'standard', desktopHeight: 'content' });
      expect(owner.handleBack()).toBe(true);
      const ref = owner.ref(id);
      const ignore = vi.fn();
      ref.register({ requestBack: ignore });
      expect(owner.handleBack()).toBe(true);
      expect(ignore).toHaveBeenCalledOnce();
      ref.close();
      ref.close();
      expect(owner.handleBack()).toBe(false);
    });
  }
});
