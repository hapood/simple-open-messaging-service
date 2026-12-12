import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AppNavigationService, RoutePage } from './app-navigation.service';

describe('AppNavigationService', () => {
  it.each([
    [RoutePage.HOME, '/'],
    [RoutePage.AUTH_LOGIN, '/auth/login'],
    [RoutePage.AUTH_REGISTER, '/auth/register'],
    [RoutePage.AUTH_SET_PASSWORD, '/auth/set-password'],
    [RoutePage.CONFIG, '/config'],
  ] as const)('replaces the top-level route for %s', async (page, path) => {
    const navigate = vi.fn().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [{ provide: Router, useValue: { navigate } }],
    });
    await expect(
      TestBed.inject(AppNavigationService).redirect(page),
    ).resolves.toBe(true);
    expect(navigate).toHaveBeenCalledExactlyOnceWith([path], {
      replaceUrl: true,
    });
  });
});
