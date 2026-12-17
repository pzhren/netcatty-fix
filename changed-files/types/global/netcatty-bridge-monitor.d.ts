
declare global {
  interface NetcattyBridge {
    monitorGetStatus?(): Promise<{
      enabled: boolean;
      port: number;
      token: string;
      urls: string[];
      snapshotAt: number | null;
      pendingSends?: number;
    }>;
    monitorSetConfig?(patch: {
      enabled?: boolean;
      port?: number;
    }): Promise<{
      enabled: boolean;
      port: number;
      token: string;
      urls: string[];
      snapshotAt: number | null;
      pendingSends?: number;
    }>;
    monitorPushSnapshot?(payload: {
      savedAt: number;
      sessions: unknown[];
      streamingIds: string[];
    }): void;
    /** Remote command envelope. `id` is present for durable queued commands. */
    monitorOnSend?(cb: (payload: {
      id?: string;
      sessionId: string | null;
      text: string;
      source?: string;
    }) => void): () => void;
    monitorDrainPending?(): Promise<Array<{
      id: string;
      sessionId: string | null;
      text: string;
      source?: string;
      createdAt: number;
    }>>;
    monitorAckPending?(id: string): Promise<boolean>;
    monitorOnEnsureAiPanel?(cb: () => void): () => void;
    monitorOnStop?(cb: (payload: { sessionId: string | null }) => void): () => void;
  }
}

export {};
