import { injectPlatform } from '../../services/platform-bridge';
import { RootPopupComponent } from '../../components/root-popup/root-popup.component';
import { PageDialogScopeDirective } from '../../services/page-dialog-scope.directive';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoPipe } from '@jsverse/transloco';
import { AuthBrandComponent } from '../../components/auth-brand/auth-brand.component';
import { AuthToolbarComponent } from '../../components/auth-toolbar/auth-toolbar.component';
import { BrandLogoComponent } from '../../components/brand-logo/brand-logo.component';
import {
  AppIconType,
  IconComponent,
} from '../../components/icon/icon.component';
import { RegisterComponent } from '../../components/register/register.component';
import {
  AppNavigationService,
  RoutePage,
} from '../../services/app-navigation.service';
import { AuthService } from '../../services/auth.service';

import { ServerConfigDialogService } from '../../services/server-config-dialog.service';

@Component({
  selector: 'app-register-page',
  hostDirectives: [PageDialogScopeDirective],
  imports: [
    RootPopupComponent,
    RegisterComponent,
    AuthBrandComponent,
    AuthToolbarComponent,
    TranslocoPipe,
    MatButtonModule,
    IconComponent,
    BrandLogoComponent,
  ],
  templateUrl: './register-page.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './register-page.component.scss',
})
export class RegisterPageComponent {
  private readonly platform = injectPlatform();
  // Exposed for the template so the "Server settings" entry renders only inside the Tauri shell —
  // same gate + link as the login page (an unconfigured user who reaches register needs an escape to
  // /config, since guestGuard no longer hard-redirects after the first-run nudge).
  protected readonly isTauri = () => this.platform.kind !== 'browser';
  protected readonly AppIcon = AppIconType;

  constructor(
    private routeService: AppNavigationService,
    private authService: AuthService,
    private serverConfigDialog: ServerConfigDialogService,
  ) {}

  openServerConfig(): void {
    this.serverConfigDialog.open();
  }
  onSuccess({ account, password }: { account: string; password: string }) {
    this.authService.login({ account, password }).subscribe(() => {
      this.routeService.redirect(RoutePage.HOME);
    });
  }
}
