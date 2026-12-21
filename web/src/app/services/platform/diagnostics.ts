export type NativeLogSource = 'rust' | 'kotlin';

export interface NativeLogTail {
  readonly path: string;
  readonly content: string;
}

export interface DiagnosticsManifest {
  readonly app: string;
  readonly server: string;
  readonly platform: 'android' | 'desktop' | 'web';
  readonly origin: string;
  readonly at: number;
}

/** Rust owns durable log files, bundle construction, and report delivery. */
export interface PlatformDiagnostics {
  readonly sources: readonly NativeLogSource[];
  setLogging(enabled: boolean): Promise<void>;
  readLog(source: NativeLogSource, tailLines: number): Promise<NativeLogTail>;
  upload(manifest: DiagnosticsManifest): Promise<number>;
}
