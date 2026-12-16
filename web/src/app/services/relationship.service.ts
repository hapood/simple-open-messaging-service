import { Injectable, inject } from '@angular/core';
import { RELATIONSHIP_COMMANDS } from './relationship/relationship-commands.provider';
import type {
  CreateGroupParams, RelationshipRequestParams, RequestDecisionParams, RevokeParams,
} from './relationship/commands';

/** Single UI business entry, independent of platform and transport. */
@Injectable({ providedIn: 'root' })
export class RelationshipService {
  private readonly commands = inject(RELATIONSHIP_COMMANDS);

  revokeRelationship(params: RevokeParams) {
    return this.commands.revokeRelationship(params);
  }
  createGroup(params: CreateGroupParams) {
    return this.commands.createGroup(params);
  }
  requestRelationship(params: RelationshipRequestParams) {
    return this.commands.requestRelationship(params);
  }
  acceptRelationship(params: RequestDecisionParams) {
    return this.commands.acceptRelationship(params);
  }
  rejectRelationshipRequest(params: RequestDecisionParams) {
    return this.commands.rejectRelationshipRequest(params);
  }
  withdrawRelationshipRequest(params: RequestDecisionParams) {
    return this.commands.withdrawRelationshipRequest(params);
  }

  // TODO: Expose committed relationship facts to ConversationService using the
  // existing synchronization path, not command-success notifications. Account,
  // session, profile and feed initialization stay outside this capability.
}
