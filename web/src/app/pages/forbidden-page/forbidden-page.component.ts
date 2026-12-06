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
 * HTTP 403 destination, mounted at `/forbidden`.
 */
@Component({
  selector: 'app-forbidden',
  imports: [TranslocoPipe, ErrorPageShellComponent],
  templateUrl: './forbidden-page.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './forbidden-page.component.scss',
})
export class ForbiddenPageComponent {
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
