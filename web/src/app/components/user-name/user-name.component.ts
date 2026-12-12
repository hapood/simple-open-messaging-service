import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import type { ProfileRequest } from '../../../../../shared/profile-demand';
import { ProfileRepository, type ResolvedProfile } from '../../services/profile-store.service';
import { ProfileNamespaceRepository } from '../../services/profile-namespace-store.service';
import { namespaceDisplayDomain } from '../../services/profile-namespace-domain';
import { displayUserAccount } from '../../services/model';

/** One inline name owns its profile/domain consumers; visibility never controls them. */
@Component({
  selector: 'app-user-name',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '{{ displayName() }}',
  styles: `
    :host {
      display: inline;
      line-height: inherit;
    }
  `,
})
export class UserNameComponent {
  readonly request = input.required<ProfileRequest>();
  // TODO: Direct-message callers supply the conversation-owned alias only after
  // matching the author account and identity namespace. Do not apply the current
  // conversation alias to group members, system participants or forward snapshots.
  // Profile/domain subscriptions remain owned here, not in a message-row service.
  readonly alias = input('');
  /** Authoritative snapshots may be persisted by the domain owning the evidence. */
  readonly resolved = output<ResolvedProfile>();
  private readonly profiles = inject(ProfileRepository);
  private readonly namespaces = inject(ProfileNamespaceRepository);
  private readonly profileName = signal('');
  private readonly domain = signal<string | null>(null);
  private readonly demand = computed(() => {
    const request = this.request();
    return 'demand' in request ? request.demand : request;
  });

  readonly displayName = computed(() => {
    const demand = this.demand();
    return this.alias().trim() || this.profileName() || displayUserAccount({
      account: demand.target.account,
      namespaceId: demand.target.profileNamespaceId || demand.publisherNamespaceId,
      domain: this.domain(),
    });
  });

  constructor() {
    effect((onCleanup) => {
      const demand = this.demand();
      this.domain.set(null);
      const subscription = this.namespaces.resolve({
        publisherNamespaceId: demand.publisherNamespaceId,
        profileNamespaceId: demand.target.profileNamespaceId,
      }).subscribe({
        next: (binding) => this.domain.set(namespaceDisplayDomain(binding)),
        error: () => this.domain.set(null),
      });
      onCleanup(() => subscription.unsubscribe());
    });
    effect((onCleanup) => {
      const request = this.request();
      const demand = this.demand();
      this.profileName.set('');
      if (demand.target.rev <= 0) return;
      const subscription = this.profiles.watch(request).subscribe({
        next: (profile) => {
          if (!profile || profile.namespaceId !== demand.target.profileNamespaceId ||
              profile.account !== demand.target.account) return;
          this.profileName.set(profile.name.trim());
          this.resolved.emit(profile);
        },
        // Keep an already resolved snapshot or the address fallback on failure.
        error: () => {},
      });
      onCleanup(() => subscription.unsubscribe());
    });
  }
}
