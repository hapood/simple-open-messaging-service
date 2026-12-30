import { Provider } from '@angular/core';
import {
  PROFILE_WATCH_ENGINE,
  ProfileWatchEngine,
  type NamespaceWatchSink,
  type ProfileWatchSink,
} from './profile-watch.service';
import type { ProfileRequest } from '../../../../shared/profile-demand';
import type { ProfileNamespacePairKey } from './client-storage.types';

/** No-op watch engine for specs that must not issue profile demands or touch storage. */
export class StubProfileWatchEngine extends ProfileWatchEngine {
  readonly subscribedProfiles: ProfileRequest[] = [];
  readonly subscribedNamespaces: ProfileNamespacePairKey[] = [];

  override subscribeProfile(request: ProfileRequest, _sink: ProfileWatchSink) {
    this.subscribedProfiles.push(request);
    return () => {};
  }

  override subscribeNamespace(pair: ProfileNamespacePairKey, _sink: NamespaceWatchSink) {
    this.subscribedNamespaces.push(pair);
    return () => {};
  }
}

/** TestBed provider wiring a StubProfileWatchEngine into PROFILE_WATCH_ENGINE,
 *  so specs can resolve the profile chain without a ClientStorage instance. */
export function stubProfileWatchEngine(): { providers: Provider[]; engine: StubProfileWatchEngine } {
  const engine = new StubProfileWatchEngine();
  return { providers: [{ provide: PROFILE_WATCH_ENGINE, useValue: engine }], engine };
}
