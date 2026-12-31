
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
    monitorEnsureLocalArtifact?(url: string): Promise<{
      sourceUrl?: string;
      kind?: 'image' | 'html';
      mimeType?: string;
      dataUrl?: string;
      html?: string;
      summary?: { htmlRel: string | null; imageRel: string | null; contentType: string };
      error?: string;
    }>;
    /** Remote command envelope. `id` is present for durable queued commands. */
    monitorOnSend?(cb: (payload: {
      id?: string;
      sessionId: string | null;
      text: string;
      source?: string;
    }) => void): () => void;
    monitorOnSteer?(cb: (payload: {
      id: string;
      sessionId: string;
      text: string;
      clientId?: string | null;
    }) => void): () => void;
    monitorSteerResult?(payload: {
      id: string;
      result: { status: string; message?: string };
    }): void;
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
