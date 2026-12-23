import { TestBed } from '@angular/core/testing';
import { GlobalDialogController } from './dialog-controller';
import { PanelDialogController } from './panel-dialog.service';
import { SessionLifecycleService } from './session-lifecycle.service';

describe('dialog registry ownership', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [GlobalDialogController, PanelDialogController,
      { provide: SessionLifecycleService, useValue: { capture: () => new AbortController() } },
    ] });
    TestBed.inject(PanelDialogController).bind(new AbortController().signal);
  });

  for (const scope of ['global', 'panel'] as const) {
    it(`${scope}: unmounted and ignoring dialogs consume Back, stale closes do nothing`, () => {
      const owner = scope === 'global' ? TestBed.inject(GlobalDialogController) : TestBed.inject(PanelDialogController);
      expect(owner.handleBack()).toBe(false);
      const ref = owner.openEntry({ component: class {} });
      expect(owner.handleBack()).toBe(true);
      const ignore = vi.fn();
      ref.register({ requestBack: ignore });
      expect(owner.handleBack()).toBe(true);
      expect(ignore).toHaveBeenCalledOnce();
      ref.close();
      ref.close();
      expect(owner.handleBack()).toBe(false);
    });
  }

  it('clears a snapshot without closing a reentrant open or delivering results', () => {
    const owner = TestBed.inject(PanelDialogController);
    const onResult = vi.fn();
    const old = owner.openEntry({ component: class {}, onResult });
    old.closed$.subscribe(() => owner.openEntry({ component: class {} }));
    owner.closeAllDialogs();
    old.close();
    expect(onResult).not.toHaveBeenCalled();
    expect(owner.entries()).toHaveLength(1);
    expect(owner.entries()[0].ref.closed).toBe(false);
  });
});
