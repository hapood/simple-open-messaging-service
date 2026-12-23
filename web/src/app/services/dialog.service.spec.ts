import { TestBed } from '@angular/core/testing';
import { provideDialogComponents } from './dialog-component-registry';
import { PopupType } from './dialog-contracts';
import { GlobalDialogController } from './dialog-controller';
import { presentationOf } from './dialog-presentation';
import { DialogService } from './dialog.service';
import { PanelDialogController } from './panel-dialog.service';
import { SessionLifecycleService } from './session-lifecycle.service';

function setup(local = false) {
  TestBed.configureTestingModule({ providers: [
    provideDialogComponents(), DialogService, GlobalDialogController,
    { provide: SessionLifecycleService, useValue: { capture: () => new AbortController() } },
    ...(local ? [PanelDialogController] : []),
  ] });
  const page = TestBed.inject(GlobalDialogController);
  const owner = local ? TestBed.inject(PanelDialogController) : page;
  if (owner instanceof PanelDialogController) owner.bind(new AbortController().signal);
  return { page, owner, service: TestBed.inject(DialogService) };
}

describe('dialog-owned presentation policies', () => {
  it('opens page singletons, preserving business inputs and raising existing windows', () => {
    const { service, owner } = setup();
    const friends = service.openFriendRequests('add');
    service.openProfile();
    service.popupDlg(PopupType.NEW_GROUP);
    const downloads = service.openDownloads();
    service.openSettings();
    expect(service.openDownloads()).toBe(downloads);
    expect(owner.entries().at(-1)?.ref).toBe(downloads);
    expect(owner.entries()[0]).toMatchObject({ ref: friends, inputs: { initialTab: 'add' } });
    expect(owner.entries().map(entry => presentationOf(entry.component).layout))
      .toEqual(['adaptive', 'adaptive', 'adaptive', 'settings', 'adaptive']);
  });

  it('keeps Chatbox surfaces local, including modal forwarding and transfer inputs', () => {
    const { service, page, owner } = setup(true);
    service.popupDlg(PopupType.GROUP_INFO);
    service.popupDlg(PopupType.PEER_PROFILE);
    service.popupDlg(PopupType.FORWARD);
    service.popupDlg(PopupType.LINK_CARD_GENERATION);
    service.popupDlg(PopupType.CONTACT_IDENTITY);
    service.popupDlg(PopupType.UPLOAD_DETAIL, {
      threadId: 17,
      messageActions: { cancel: async () => {}, retry: async () => {} },
    });
    expect(page.entries()).toHaveLength(0);
    expect(owner.entries().at(-1)?.inputs?.['threadId']).toBe(17);
    expect(owner.entries().map(entry => presentationOf(entry.component).layout))
      .toEqual(['drawer', 'drawer', 'modal', 'modal', 'adaptive', 'adaptive']);
  });
});
