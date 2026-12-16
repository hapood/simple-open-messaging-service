import { Observable, throwError } from 'rxjs';
import { Injectable } from '@angular/core';
import type { StandardResponse } from '../model';
import type {
  CreateGroupParams, CreateGroupResponse, DecisionResponse, RelationshipCommands,
  RelationshipCommandResult, RelationshipRequestParams, RequestDecisionParams,
  RequestRelationshipResponse, RevokeParams,
} from './commands';

/** TODO: Connect typed Rust business RPC references. Rust captures work at
 * admission and owns HTTP/DB execution; never fall back to generic HTTP RPC. */
@Injectable({ providedIn: 'root' })
export class NativeRelationshipCommands implements RelationshipCommands {
  revokeRelationship(_params: RevokeParams): Observable<StandardResponse<RelationshipCommandResult>> {
    return throwError(() => new Error('TODO: connect Rust relationship revokeRelationship'));
  }
  createGroup(_params: CreateGroupParams): Observable<CreateGroupResponse> {
    return throwError(() => new Error('TODO: connect Rust relationship createGroup'));
  }
  requestRelationship(_params: RelationshipRequestParams): Observable<RequestRelationshipResponse> {
    // Rust must resolve the target's send-time profile/avatar and submit under
    // one captured work lifetime. The renderer must not prepare the snapshot.
    return throwError(() => new Error('TODO: connect Rust relationship requestRelationship'));
  }
  acceptRelationship(_params: RequestDecisionParams): Observable<DecisionResponse> {
    return throwError(() => new Error('TODO: connect Rust relationship acceptRelationship'));
  }
  rejectRelationshipRequest(_params: RequestDecisionParams): Observable<DecisionResponse> {
    return throwError(() => new Error('TODO: connect Rust relationship rejectRelationshipRequest'));
  }
  withdrawRelationshipRequest(_params: RequestDecisionParams): Observable<DecisionResponse> {
    return throwError(() => new Error('TODO: connect Rust relationship withdrawRelationshipRequest'));
  }
}
