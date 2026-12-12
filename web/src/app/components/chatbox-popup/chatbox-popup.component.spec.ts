import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTransloco } from '@jsverse/transloco';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { ChatboxPopupComponent } from './chatbox-popup.component';
import { PanelDialogController } from '../../services/panel-dialog.service';
import { DIALOG_REF, DialogLifecycle } from '../../services/dialog-lifecycle';

@Component({ template: 'Dialog' })
class TestDialog implements DialogLifecycle {
  readonly ref = inject(DIALOG_REF);
  requestBack(): void { this.ref.close(); }
}

@Component({ template: 'Requires acknowledgement' })
class BlockingDialog implements DialogLifecycle {
  requestBack(): void { /* Explicitly ignore back. */ }
}

describe('ChatboxPopupComponent owner dispatch', () => {
  it('closes the mounted instance through its lifecycle', async () => {
    await TestBed.configureTestingModule({
      imports: [ChatboxPopupComponent],
      providers: [PanelDialogController, provideTransloco({ config: { availableLangs: ['en'], defaultLang: 'en' }, loader: InlineTranslocoLoader })],
    }).compileComponents();
    const owner = TestBed.inject(PanelDialogController);
    owner.open({ component: TestDialog, presentation: 'chatbox', desktopSize: 'standard', desktopHeight: 'content' });
    const fixture = TestBed.createComponent(ChatboxPopupComponent);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('button').click();
    expect(owner.dialogs()).toHaveLength(0);
  });

  it('consumes back without closing a blocking dialog', async () => {
    await TestBed.configureTestingModule({
      imports: [ChatboxPopupComponent],
      providers: [PanelDialogController, provideTransloco({ config: { availableLangs: ['en'], defaultLang: 'en' }, loader: InlineTranslocoLoader })],
    }).compileComponents();
    const owner = TestBed.inject(PanelDialogController);
    owner.open({ component: BlockingDialog, presentation: 'chatbox', desktopSize: 'standard', desktopHeight: 'content' });
    const fixture = TestBed.createComponent(ChatboxPopupComponent);
    fixture.detectChanges();
    expect(owner.handleBack()).toBe(true);
    expect(owner.dialogs()).toHaveLength(1);
  });
});
