import { inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, map, of } from 'rxjs';
import { namespaceDisplayDomain } from './profile-namespace-domain';
import { ProfileNamespaceRepository } from './profile-namespace-store.service';

/** Scope the watch to the consuming dialog so reopening can recover from a failed lookup. */
@Injectable()
export class LocalDomainService {
  readonly domain = toSignal(
    inject(ProfileNamespaceRepository)
      .resolve({ publisherNamespaceId: 0, profileNamespaceId: 0 })
      .pipe(
        map(namespaceDisplayDomain),
        // A deployment without an identity domain cannot display a full address.
        catchError(() => of(null)),
      ),
    { initialValue: null },
  );
}
