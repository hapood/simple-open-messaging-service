import { ChangeDetectionStrategy, Component, DestroyRef, inject } from '@angular/core';
import { RootPopupComponent } from '../../components/root-popup/root-popup.component';
import { PageDialogScopeDirective } from '../../services/page-dialog-scope.directive';
import { ServerConfigurationWorkService } from '../../services/server-configuration-work.service';
import { ServerConfigPageComponent } from './server-config-page.component';

/** Page ownership is separate from the reusable configuration form. Embedded
 * configuration dialogs must retain their opening page's owner, not replace it.
 * TODO: The application-owned page renderer must mount this entry after Router
 * removal, preserving the login predecessor for direct configuration entry. */
@Component({
  selector: 'app-server-config-route',
  hostDirectives: [PageDialogScopeDirective],
  imports: [ServerConfigPageComponent, RootPopupComponent],
  template: `<app-server-config-page /><app-root-popup />`,
  styles: [':host { display: contents; }'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServerConfigRouteComponent {
  constructor() {
    // Acquire before the child form is constructed. Embedded forms instead use
    // their opener's admission; the reusable form must not acquire a second one.
    const releaseEditing = inject(ServerConfigurationWorkService).begin();
    // Page teardown releases editing only. Destination-page startup owns auth
    // resumption; teardown must not restart a departing QR view or imply that a
    // native commit has finished.
    inject(DestroyRef).onDestroy(() => releaseEditing(false));
  }
}
