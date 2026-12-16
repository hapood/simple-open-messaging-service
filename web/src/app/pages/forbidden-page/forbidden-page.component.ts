import { RootPopupComponent } from '../../components/root-popup/root-popup.component';
import { PageDialogScopeDirective } from '../../services/page-dialog-scope.directive';
import {
  Component,
  inject,
  signal,
  ChangeDetectionStrategy,
} from '@angular/core';
import { Router } from '@angular/router';
import { AppNavigationService, RoutePage } from '../../services/app-navigation.service';
import { TranslocoPipe } from '@jsverse/transloco';
import { ErrorPageShellComponent } from '../shared/error-page-shell.component';

/**
 * HTTP 403 destination, mounted at `/forbidden`.
 */
@Component({
  selector: 'app-forbidden',
  hostDirectives: [PageDialogScopeDirective],
  imports: [RootPopupComponent, TranslocoPipe, ErrorPageShellComponent],
  templateUrl: './forbidden-page.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './forbidden-page.component.scss',
})
export class ForbiddenPageComponent {
  private readonly router = inject(Router);
  private readonly navigation = inject(AppNavigationService);

  /** Current attempted route url */
  readonly currentPath = signal<string>(this.router.url);

  goHome(): void {
    void this.navigation.redirect(RoutePage.HOME);
  }

}
