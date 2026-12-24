export interface NativeVoiceReady {
  sessionId: string;
  contextId: string;
  threadId: number;
  clientMessageId: string;
  path: string;
  partId: string;
  mimeType: string;
  name: string;
  durationMs: number;
  size: number;
}

export interface NativeRecording {
  listen(
    handler: (event: NativeVoiceReady) => void,
  ): Promise<() => void>;
}
