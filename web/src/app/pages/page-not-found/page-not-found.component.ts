import {
  Component,
  inject,
  signal,
  ChangeDetectionStrategy,
} from '@angular/core';
import { Location } from '@angular/common';
import { Router } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { ErrorPageShellComponent } from '../shared/error-page-shell.component';

/**
 * Wildcard-route fallback (`path: '**'`).
 */
@Component({
  selector: 'app-page-not-found',
  imports: [TranslocoPipe, ErrorPageShellComponent],
  templateUrl: './page-not-found.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './page-not-found.component.scss',
})
export class PageNotFoundComponent {
  private readonly router = inject(Router);
  private readonly location = inject(Location);

  /** Best-effort check to prevent rendering a dead "Go back" button. */
  readonly canGoBack = signal(
    typeof history !== 'undefined' && history.length > 1,
  );

  /** Current attempted route url */
  readonly currentPath = signal<string>(this.router.url);

  goHome(): void {
    this.router.navigate(['/']);
  }

  goBack(): void {
    this.location.back();
  }
}
