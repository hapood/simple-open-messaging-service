import type {
  LogoutDecision,
  UnconfirmedLogout,
} from './session/logout-operation';

/** Auth requires an explicit decision; the application binds its UI implementation. */
export abstract class LogoutDecisionService {
  abstract decide(outcome: UnconfirmedLogout): Promise<LogoutDecision>;
}
