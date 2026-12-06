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
import { ProfileRepository } from '../app/services/profile-store.service';
import { playgroundProfileRepository } from './playground-avatars';
import { playgroundSceneProviders } from './playground-host';
import { HomePageComponent } from './home/home-page.component';
import { InteractionsPageComponent } from './interactions/interactions-page.component';
import { DownloadPageComponent } from './download/download-page.component';
import { EffectsPageComponent } from './effects/effects-page.component';

const playgroundRoutes: Routes = [
  { path: '', component: HomePageComponent },
  { path: 'interactions', component: InteractionsPageComponent },
  { path: 'download', component: DownloadPageComponent },
  { path: 'effects', component: EffectsPageComponent },
  { path: '**', redirectTo: '' },
];

/** This entry boots presentation only: no application bootstrap, account or transport providers. */
export const playgroundConfig: ApplicationConfig = {
  providers: [
    provideZonelessChangeDetection(),
    ...playgroundSceneProviders,
    provideAnimationsAsync(),
    provideRouter(playgroundRoutes, withHashLocation()),
    {
      provide: UserService,
      useValue: {
        sessionProfile: () => ({
          name: 'Alice',
          account: 'Alice',
          bio: '',
          avatarDigest: 'playground:alice',
          profileRev: 1,
        }),
        sessionUserId: () => 'you',
        friendReqBadge: () => 0,
      },
    },
    {
      provide: ProfileRepository,
      useValue: playgroundProfileRepository,
    },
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
