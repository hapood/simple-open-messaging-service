import { TestBed } from '@angular/core/testing';
import { DialogRef } from '../../services/dialog-lifecycle';
import { LogoutService } from '../../services/logout.service';
import { EditProfileComponent } from './edit-profile.component';

describe('EditProfileComponent logout confirmation', () => {
  function setup() {
    const controller = new AbortController();
    const close = vi.fn();
    const dialogRef = new DialogRef(close, controller.signal);
    const promptLogout = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        { provide: DialogRef, useValue: dialogRef },
        { provide: LogoutService, useValue: { promptLogout } },
      ],
    });
    TestBed.overrideComponent(EditProfileComponent, {
      set: { template: '', imports: [] },
    });

    const component = TestBed.createComponent(EditProfileComponent).componentInstance;
    return { component, controller, close, promptLogout };
  }

  it('delegates to the unified logout modal and closes the profile pane only on confirmation', () => {
    const { component, close, promptLogout } = setup();
    component.onLogout();

    expect(promptLogout).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
    expect(close).not.toHaveBeenCalled();

    const onConfirmed = promptLogout.mock.calls[0][0] as () => void;
    onConfirmed();

    expect(close).toHaveBeenCalledOnce();
  });

  it('does not close an already aborted profile dialog when confirmation arrives', () => {
    const { component, controller, close, promptLogout } = setup();
    component.onLogout();
    controller.abort();

    const onConfirmed = promptLogout.mock.calls[0][0] as () => void;
    onConfirmed();

    expect(close).not.toHaveBeenCalled();
  });
});
