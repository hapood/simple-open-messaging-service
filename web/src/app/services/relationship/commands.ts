import type { Observable } from 'rxjs';
import type { RequestDecisionResult } from '../../../../../shared/relationship-request';
import type { InviteSubject, StandardResponse } from '../model';

export type RevokeParams = { threadId: number };
export type RequestDecisionParams = { requestId: string };
export type CreateGroupParams = { name: string; avatar?: string; description?: string };
export type RelationshipRequestParams = {
  /** Fixed invitation target; the platform resolves its send-time snapshot. */
  target: InviteSubject;
  note?: string;
};
export type RelationshipCommandResult =
  | { status: 'OK'; threadId?: number }
  | { status: 'REJECTED'; reason: string; threadId?: never };
export type RequestRelationshipResponse = StandardResponse<
  RelationshipCommandResult | { status: 'APPLIED' } | { status: 'NO_OP'; reason: string }
>;
export type CreateGroupResponse = StandardResponse<{ threadId: number; groupId: number }>;
export type DecisionResponse = StandardResponse<RequestDecisionResult>;

/** Platform implementations own work admission and execution. Command responses
 * are not a substitute for committed relationship facts. */
export interface RelationshipCommands {
  revokeRelationship(params: RevokeParams): Observable<StandardResponse<RelationshipCommandResult>>;
  createGroup(params: CreateGroupParams): Observable<CreateGroupResponse>;
  requestRelationship(params: RelationshipRequestParams): Observable<RequestRelationshipResponse>;
  acceptRelationship(params: RequestDecisionParams): Observable<DecisionResponse>;
  rejectRelationshipRequest(params: RequestDecisionParams): Observable<DecisionResponse>;
  withdrawRelationshipRequest(params: RequestDecisionParams): Observable<DecisionResponse>;
}
