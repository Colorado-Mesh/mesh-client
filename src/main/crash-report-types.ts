import type { MeshClientBuildInfo } from '../shared/buildInfo';
import type { ConnectionDebugCaptureStatus } from '../shared/connectionDebugCapture';
import type { LogEntry } from '../shared/electron-api.types';
import type { OsReleaseObservation } from './osReleaseTag';
import type { RendererMemorySampleExport } from './renderer-memory-samples';

export interface CrashMainLivenessSnapshot {
  mainUptimeSec: number;
  lastRendererHeartbeatAgeMs: number | null;
  rendererUnresponsiveSeen: boolean;
}

export interface CrashContext {
  /** 'uncaughtException' | 'unhandledRejection' | 'render-process-gone' | 'caught:...' */
  source: string;
  error: Error | string;
  /** Optional structured crash details (e.g. render-process-gone reason / exitCode). */
  details?: Record<string, string | number | boolean | null | undefined>;
  /**
   * When true, `error.stack` was synthesized at the handler site (for example `render-process-gone`)
   * and carries no fault-site signal — omit it from the pre-filled GitHub issue body so the URL
   * budget goes to recent redacted log lines instead.
   */
  omitSyntheticStack?: boolean;
}

export interface CrashDiagnosticsProvider {
  getMainLiveness?: () => CrashMainLivenessSnapshot | null;
  getRendererMemoryDurable?: () => RendererMemorySampleExport | null;
}

export interface CrashErrorCauseInfo {
  name: string;
  message: string;
  code?: string | number;
  stack?: string;
}

export interface CrashErrorInfo {
  name: string;
  message: string;
  code?: string | number;
  errno?: number;
  syscall?: string;
  stack: string | null;
  syntheticStack: boolean;
  causes: CrashErrorCauseInfo[];
}

export interface CrashDumpMetadata {
  name: string;
  bytes: number;
  mtimeIso: string;
}

export interface CrashRuntimeSnapshot {
  appVersion: string;
  buildInfo: MeshClientBuildInfo;
  packaged: boolean;
  platform: NodeJS.Platform;
  arch: string;
  osObservation: OsReleaseObservation;
  flatpakId: string | null;
  versions: {
    electron?: string;
    chrome?: string;
    node?: string;
    v8?: string;
  };
  uptimeSec: number;
  /** Null when the operating system refused the read (for example, no free file descriptors). */
  processMemory: {
    rss: number;
    heapTotal: number;
    heapUsed: number;
    external: number;
    arrayBuffers: number;
  } | null;
  systemMemory: {
    totalBytes: number;
    freeBytes: number;
  };
  cpuCount: number;
  mainLiveness: CrashMainLivenessSnapshot | null;
  rendererMemoryDurable: RendererMemorySampleExport | null;
}

/** The part of the snapshot only the Electron main bundle can supply. */
export type CrashRuntimeFacts = Pick<
  CrashRuntimeSnapshot,
  | 'appVersion'
  | 'buildInfo'
  | 'packaged'
  | 'osObservation'
  | 'mainLiveness'
  | 'rendererMemoryDurable'
>;

export interface CrashReportBundleInputs {
  ctx: CrashContext;
  runtime: CrashRuntimeSnapshot;
  userDataDir: string;
  logPath: string;
  crashDumpsDir: string | null;
  unflushedLogLines: string[];
  /** Lines whose disk write failed; they can be older than what is on disk. */
  failedLogLines?: string[];
  recentLogEntries: LogEntry[];
  verboseLogging: boolean;
  connectionDebugCapture: ConnectionDebugCaptureStatus;
  capturedAt?: Date;
}

export interface CrashReportBundleResult {
  zipPath: string;
  fileName: string;
  recentLogLines: string[];
  currentLogBytes: number;
  backupLogBytes: number;
  hasBackupLog: boolean;
}

export interface CrashReportUrlOptions {
  ctx: CrashContext;
  runtime: CrashRuntimeSnapshot;
  recentLogLines?: readonly string[];
  bundleFileName?: string | null;
}
