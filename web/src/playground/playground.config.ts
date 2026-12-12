import {
  ApplicationConfig,
  provideZonelessChangeDetection,
} from '@angular/core';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { provideRouter, Routes, withHashLocation } from '@angular/router';
import {
  provideTransloco,
  provideTranslocoTranspiler,
} from '@jsverse/transloco';
import { CspSafeIcuTranspiler } from '../app/i18n/csp-safe-icu.transpiler';
import { InlineTranslocoLoader } from '../app/i18n/transloco.loader';
import { provideDialogComponents } from '../app/services/dialog-component-registry';
import { ProfileRepository } from '../app/services/profile-store.service';
import { UserService } from '../app/services/user.service';
import { DownloadPageComponent } from './download/download-page.component';
import { EffectsPageComponent } from './effects/effects-page.component';
import { HomePageComponent } from './home/home-page.component';
import { InteractionsPageComponent } from './interactions/interactions-page.component';
import { playgroundProfileRepository } from './playground-avatars';
import { playgroundSceneProviders } from './playground-host';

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
    provideDialogComponents(),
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
