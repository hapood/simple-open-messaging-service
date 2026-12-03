import {
  ApplicationConfig,
  provideZonelessChangeDetection,
} from '@angular/core';
import { provideRouter, Routes, withHashLocation } from '@angular/router';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import {
  provideTransloco,
  provideTranslocoTranspiler,
} from '@jsverse/transloco';
import { CspSafeIcuTranspiler } from '../app/i18n/csp-safe-icu.transpiler';
import { InlineTranslocoLoader } from '../app/i18n/transloco.loader';
import { UserService } from '../app/services/user.service';
import { HomePageComponent } from './home/home-page.component';
import { EffectsPageComponent } from './effects/effects-page.component';

const playgroundRoutes: Routes = [
  { path: '', component: HomePageComponent },
  { path: 'effects', component: EffectsPageComponent },
  { path: '**', redirectTo: '' },
];

/** This entry boots presentation only: no application bootstrap, account or transport providers. */
export const playgroundConfig: ApplicationConfig = {
  providers: [
    provideZonelessChangeDetection(),
    provideAnimationsAsync(),
    provideRouter(playgroundRoutes, withHashLocation()),
    { provide: UserService, useValue: { sessionProfile: () => undefined } },
    provideTransloco({
      config: {
        availableLangs: ['en', 'zh-CN'],
        defaultLang: 'en',
        reRenderOnLangChange: true,
        prodMode: true,
      },
      loader: InlineTranslocoLoader,
    }),
    provideTranslocoTranspiler(CspSafeIcuTranspiler),
  ],
};
