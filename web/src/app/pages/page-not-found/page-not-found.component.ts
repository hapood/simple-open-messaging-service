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
 * Wildcard-route fallback (`path: '**'`).
 */
@Component({
  selector: 'app-page-not-found',
  hostDirectives: [PageDialogScopeDirective],
  imports: [RootPopupComponent, TranslocoPipe, ErrorPageShellComponent],
  templateUrl: './page-not-found.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './page-not-found.component.scss',
})
export class PageNotFoundComponent {
  private readonly router = inject(Router);
  private readonly navigation = inject(AppNavigationService);

  /** Current attempted route url */
  readonly currentPath = signal<string>(this.router.url);

  goHome(): void {
    void this.navigation.redirect(RoutePage.HOME);
  }

}
