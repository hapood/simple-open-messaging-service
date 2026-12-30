import { TestBed } from '@angular/core/testing';
import { ServerConfigDialogService } from './server-config-dialog.service';
import { GlobalDialogController } from './dialog-controller';
import { ServerConfigurationWorkService } from './server-configuration-work.service';
import { ServerConfigDialogComponent } from '../pages/server-config-page/server-config-dialog.component';

describe('ServerConfigDialogService', () => {
  it('reuses the open reconfiguration dialog and releases editing on close', () => {
    const release = vi.fn();
    const begin = vi.fn(() => release);
    TestBed.configureTestingModule({
      providers: [
        ServerConfigDialogService,
        { provide: ServerConfigurationWorkService, useValue: { begin } },
        GlobalDialogController,
      ],
    });
    const service = TestBed.inject(ServerConfigDialogService);
    const controller = TestBed.inject(GlobalDialogController);

    expect(controller.entries()).toHaveLength(0);
    const ref = service.open();
    expect(controller.entries().at(-1)?.component).toBe(
      ServerConfigDialogComponent,
    );
    // The single reconfiguration shell is reused while it is open.
    expect(service.open()).toBe(ref);
    expect(begin).toHaveBeenCalledOnce();

    ref.close();
    expect(controller.entries()).toHaveLength(0);
    // A user-initiated close resumes authentication work.
    expect(release).toHaveBeenCalledWith(true);
  });
});
