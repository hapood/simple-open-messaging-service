import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ChatboxPopupComponent } from './chatbox-popup.component';
import { LayoutService } from '../../services/layout.service';
import { PanelDialogController } from '../../services/panel-dialog.service';

@Component({ template: 'More' })
class More {
  static readonly presentation = { layout: 'drawer' };
  requestBack(): void { /* Ignore Back while saving. */ }
}

describe('Chatbox dialog ownership', () => {
  it('mounts queued dialogs, slides on desktop and cancels motion on rebind', () => {
    const layout = { mode: signal('expanded') };
    TestBed.configureTestingModule({ providers: [PanelDialogController, { provide: LayoutService, useValue: layout }] });
    const owner = TestBed.inject(PanelDialogController);
    owner.bind(new AbortController().signal);
    const stale = owner.openEntry({ component: More });
    stale.close();
    const ref = owner.openEntry({ component: More });
    const fixture = TestBed.createComponent(ChatboxPopupComponent);
    fixture.detectChanges();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-surface="drawer"]')).toBeTruthy();
    const drawer = fixture.nativeElement.querySelector('[data-surface="drawer"]');
    expect(drawer.isConnected).toBe(true);
    expect(owner.handleBack()).toBe(true);
    expect(ref.closed).toBe(false);
    expect(owner.dialogs()).toHaveLength(1);
    owner.closeAllDialogs();
    owner.bind(new AbortController().signal);
    expect(ref.closed).toBe(true);
    fixture.detectChanges();
    expect(drawer.isConnected).toBe(false);
    expect(owner.dialogs()).toHaveLength(0);
  });
});
