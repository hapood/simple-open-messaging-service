import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';

export enum RoutePage {
  HOME,
  AUTH_LOGIN,
  AUTH_REGISTER,
  AUTH_SET_PASSWORD,
  CONFIG,
}

/** Transitional Router adapter, not the target application navigation owner.
 * TODO: Replace with application-owned URL parsing/admission and page mounting.
 * Initialize the stub at app startup; register/config need a login predecessor,
 * so the current replace-only implementation does not satisfy the target model.
 * Page destruction releases its popup contribution automatically; navigation
 * must coordinate history without separately clearing or decrementing that stack.
 * Preserve forced-password gates, notifications and terminal environment recreation. */
@Injectable({ providedIn: 'root' })
export class AppNavigationService {
  private readonly router = inject(Router);
  redirect(page: RoutePage): Promise<boolean> {
    const paths: Record<RoutePage, string> = {
      [RoutePage.HOME]: '/',
      [RoutePage.AUTH_LOGIN]: '/auth/login',
      [RoutePage.AUTH_REGISTER]: '/auth/register',
      [RoutePage.AUTH_SET_PASSWORD]: '/auth/set-password',
      [RoutePage.CONFIG]: '/config',
    };
    return this.router.navigate([paths[page]], { replaceUrl: true });
  }
}
