
import type {
  SupervisorSessionState,
  SupervisorStartPayload,
  SupervisorDispatchPayload,
  SupervisorReplyPayload,
  SupervisorDispatchResult,
  SupervisorBudget,
  SupervisorTaskModel,
  SupervisorRunHistoryResult,
  SupervisorRunDetailResult,
  SupervisorVerdictPayload,
} from '../../infrastructure/ai/supervisorTypes';

declare global {
  interface NetcattyBridge {
    supervisorGetState?(): Promise<SupervisorSessionState>;
    supervisorStart?(payload: SupervisorStartPayload): Promise<SupervisorSessionState>;
    supervisorStop?(payload?: { reason?: string }): Promise<SupervisorSessionState>;
    supervisorUpdateBudget?(payload: Partial<SupervisorBudget>): Promise<SupervisorSessionState>;
    supervisorUpdateTaskModel?(payload: { taskModel: SupervisorTaskModel | null }): Promise<SupervisorSessionState>;
    supervisorClear?(): Promise<SupervisorSessionState>;
    supervisorHistory?(): Promise<SupervisorRunHistoryResult>;
    supervisorHistoryRun?(id: string | null): Promise<SupervisorRunDetailResult>;
    supervisorNote?(payload: { text: string; actor?: string; kind?: string; round?: number }): Promise<SupervisorSessionState>;
    supervisorDispatch?(payload: SupervisorDispatchPayload): Promise<SupervisorDispatchResult>;
    supervisorReply?(payload: SupervisorReplyPayload): Promise<SupervisorSessionState>;
    supervisorVerdict?(payload: SupervisorVerdictPayload): Promise<SupervisorSessionState>;
    supervisorComplete?(payload?: { reason?: string }): Promise<SupervisorSessionState>;
    supervisorClaimLeadership?(ownerId: string): Promise<boolean>;
    supervisorReleaseLeadership?(ownerId: string): Promise<boolean>;
    supervisorOnState?(cb: (state: SupervisorSessionState) => void): () => void;
  }
}

export {};
