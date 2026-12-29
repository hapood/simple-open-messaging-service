import { NEVER, of } from 'rxjs';
import { ConversationService } from '../app/services/conversation.service';
import { LayoutService } from '../app/services/layout.service';
import { ComposerDraftService } from '../app/services/composer-draft.service';
import { PreferenceStore } from '../app/services/preference-store.service';
import { ClientStorage } from '../app/services/client-storage';
import { MemberProfileRepository } from '../app/services/member-profile-store.service';
import { ProfileNamespaceRepository } from '../app/services/profile-namespace-store.service';

/**
 * Presentation-only stand-ins shared by every playground scene.
 * Root-scoped services (avatar resolution) must be provided on the playground
 * injector, not re-stubbed per scene — a child provider cannot satisfy a
 * `providedIn: 'root'` consumer, and divergent stubs are how avatars went blank.
 */
export const playgroundSceneProviders = [
  {
    provide: ConversationService,
    useValue: {
      items: () => [],
    },
  },
  {
    provide: LayoutService,
    useValue: { mode: () => 'compact' },
  },
  {
    provide: ComposerDraftService,
    useValue: {
      get: () => undefined,
      displayText: () => '',
      save: async () => true,
      clear: async () => true,
    },
  },
  {
    provide: PreferenceStore,
    useValue: {
      get: async () => null,
      set: async () => {},
    },
  },
  {
    provide: ClientStorage,
    useValue: { downloadRecords: async () => [], tombstoneCommitted$: NEVER },
  },
  {
    provide: MemberProfileRepository,
    useValue: { get: async () => null, changed$: NEVER },
  },
  {
    provide: ProfileNamespaceRepository,
    useValue: { get: async () => null, resolve: () => of({ domain: null }) },
  },
];
