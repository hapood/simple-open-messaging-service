import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LogoutService } from '../../services/logout.service';
import { HomeHistory } from '../../services/home-history.service';
import { NavStateMachineService } from '../../services/nav-state.service';
import { AppBackDispatcherService } from '../../services/app-back-dispatcher.service';
import { ActivatedRoute } from '@angular/router';
import { HomeLifetime } from '../../services/home-lifetime.service';
import { RootPopupComponent } from '../../components/root-popup/root-popup.component';
import { PageDialogScopeDirective } from '../../services/page-dialog-scope.directive';
import { Component, DestroyRef, inject, ChangeDetectionStrategy } from '@angular/core';
import { UserService } from '../../services/user.service';
import { AuthService } from '../../services/auth.service';
import { ThreadRepository } from '../../services/thread-store.service';
import { HomeShellComponent } from '../../components/home-shell/home-shell.component';

/**
 * Home page entry. Renders the responsive HomeShell and this page's global popup
 * layer. Workspace owns Chatbox instances, not nested Router outlets.
 * The application root owns the connection indicator across route transitions.
 * Session restoration and realtime startup belong to application lifecycle
 * orchestration; this route instantiates the authenticated repository consumers.
 */
@Component({
  selector: 'app-home',
  hostDirectives: [PageDialogScopeDirective],
  providers: [LogoutService],
  imports: [
    RootPopupComponent,
    HomeShellComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-home-shell [inert]="logout.pending()" />
    <app-root-popup />
  `,
})
export class HomeComponent {
  protected readonly logout = inject(LogoutService);
  private readonly home = inject(HomeLifetime);

  constructor() {
    const back = inject(AppBackDispatcherService);
    const history = inject(HomeHistory);
    inject(DestroyRef).onDestroy(history.mount(() => back.handleBack()));
    inject(NavStateMachineService).openHomeEntry(inject(ActivatedRoute).snapshot.paramMap.get('threadId'));
    this.home.admit().pipe(takeUntilDestroyed()).subscribe({
      error: error => console.error('[notification] Home admission failed', error),
    });
    inject(DestroyRef).onDestroy(() => {
      void this.home.release().catch(error =>
        console.error('[notification] Home release failed', error));
    });
  }

  private readonly userService = inject(UserService);
  private readonly authService = inject(AuthService);
  // Injected to instantiate the DB-layer root singletons that self-subscribe to the SSE stream in their
  // constructors: ThreadRepository routes State Feed / attention revisions and reconnect refresh.
  // Group roster invalidation is emitted locally only after
  // the corresponding durable state delta has been applied.
  // Injecting them here guarantees their subscriptions are alive for the whole home-route session
  // regardless of which child panes are mounted.
  private readonly threadRepo = inject(ThreadRepository);
}
