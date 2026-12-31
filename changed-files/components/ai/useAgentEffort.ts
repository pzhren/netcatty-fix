/** React hook wrapper over infrastructure/ai/agentEffortPrefs. */
import { useSyncExternalStore } from 'react';
import { readAgentEffort, subscribeAgentEfforts } from '../../infrastructure/ai/agentEffortPrefs';

export function useAgentEffort(agentId: string): string {
  return useSyncExternalStore(
    subscribeAgentEfforts,
    () => readAgentEffort(agentId),
    () => '',
  );
}
