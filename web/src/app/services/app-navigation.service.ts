import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';

export enum RoutePage {
  HOME,
  AUTH_LOGIN,
  AUTH_REGISTER,
  AUTH_SET_PASSWORD,
  CONFIG,
}

/** Router owns page admission and mounting, never Home's internal navigation.
 * Page destruction releases the page's popup stack and Back listener. */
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
