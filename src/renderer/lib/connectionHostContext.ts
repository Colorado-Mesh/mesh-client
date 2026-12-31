import type { BackupLogSummary, LogEntry } from '@/shared/electron-api.types';
import { resolveLogProtocol } from '@/shared/logProtocolScope';
import type { MeshProtocol } from '@/shared/meshProtocol';
import type { ReticulumSidecarStatus } from '@/shared/reticulum-types';

import { buildDebugSnapshot } from './debugSnapshot';
import { analyzeLogs } from './logAnalyzer';
import { listAnyInAppSerialHolders } from './serialPortClaim';
import { getWindowsBlePairState } from './windowsBlePairing';

/**
 * Renderer-side host facts for the troubleshooter that the main-process preflight cannot see:
 * in-app serial claims, the BLE scan owner, Windows pair state, an external `rnsd`, dual-port USB
 * adapters, and the log/snapshot analyzers. Every field is read-only and optional; a probe that
 * fails leaves its field at the "unknown" value so one bad IPC never hides the other causes.
 */
export interface ConnectionHostContext {
  /** The protocol that was checked. Facts of another one must not be used after a tab switch. */
  protocol: MeshProtocol;
  /** Other protocols in this app that hold (or are claiming) the USB serial port. */
  serialHolders: MeshProtocol[];
  /** Current BLE scan owner (null when the adapter is free or the target is not BLE). */
  bleScanOwner: string | null;
  /** Windows WinRT pair state of the target peripheral; null when not applicable/unknown. */
  windowsPairState: 'paired' | 'unpaired' | 'blocked' | null;
  /** The peripheral that `windowsPairState` was read for. Not for the exported summary. */
  windowsPairStatePeripheralId: string | null;
  /** Reticulum only: a system `rnsd` that may own the shared instance or the serial port. */
  externalRnsd: { running: boolean; serialPorts: string[] } | null;
  /** Reticulum only: live sidecar status sampled for the summary (no raw error text). */
  reticulumSidecar: {
    running: boolean;
    healthy: boolean | null;
    hasError: boolean;
  } | null;
  /** Two or more granted serial ports share one USB vendor/product id (dual-CDC adapters). */
  dualSerialPorts: boolean;
  /** Recent-log analyzer counts for this protocol. */
  logErrors: number;
  logWarnings: number;
  /** Top Analyze category ids (severity then count), capped for UI / Discord. */
  logCategoryIds: string[];
  /** Unique `mcL####` tokens from recent warn/error lines (no message bodies). */
  mcLSamples: string[];
  /** Aggregate summary from the rotated/backup log (`mesh-client.log.1`). */
  previousLogErrors: number;
  previousLogWarnings: number;
  previousMcLSamples: string[];
  /** Debug-snapshot warning codes that apply to this protocol (or are not protocol-scoped). */
  snapshotWarningCodes: string[];
}

/** Max Analyze categories / mcL codes surfaced in host context and Discord summary. */
const HOST_LOG_CATEGORY_CAP = 6;
const HOST_MCL_SAMPLE_CAP = 8;

const MCL_TOKEN_RE = /\bmcL\d{4,}\b/g;

function emptyConnectionHostContext(protocol: MeshProtocol): ConnectionHostContext {
  return {
    protocol,
    serialHolders: [],
    bleScanOwner: null,
    windowsPairState: null,
    windowsPairStatePeripheralId: null,
    externalRnsd: null,
    reticulumSidecar: null,
    dualSerialPorts: false,
    logErrors: 0,
    logWarnings: 0,
    logCategoryIds: [],
    mcLSamples: [],
    previousLogErrors: 0,
    previousLogWarnings: 0,
    previousMcLSamples: [],
    snapshotWarningCodes: [],
  };
}

/** Collect unique mcL tokens from warn/error messages only (privacy: no free text exported). */
export function collectMcLSamplesFromEntries(
  entries: readonly { level: string; message: string }[],
  cap = HOST_MCL_SAMPLE_CAP,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of entries) {
    if (entry.level !== 'warn' && entry.level !== 'error') continue;
    MCL_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = MCL_TOKEN_RE.exec(entry.message)) !== null) {
      const id = match[0];
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

export interface CollectHostContextInput {
  protocol: MeshProtocol;
  transport: 'serial' | 'ble' | 'tcp' | 'http' | 'udp' | null;
  platform: string;
  /** Saved BLE peripheral id for the Windows pair-state probe. */
  peripheralId?: string | null;
}

/** True when at least two ports report the same non-zero vendor/product pair. */
export function hasDualSerialPorts(
  infos: readonly { usbVendorId?: number; usbProductId?: number }[],
): boolean {
  const seen = new Set<string>();
  for (const info of infos) {
    if (info.usbVendorId === undefined || info.usbProductId === undefined) continue;
    const key = `${info.usbVendorId}:${info.usbProductId}`;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

async function probe<T>(label: string, run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (err) {
    console.debug(
      `[connectionHostContext] ${label} failed:`,
      err instanceof Error ? err.message : '',
    );
    return fallback;
  }
}

export async function collectConnectionHostContext(
  input: CollectHostContextInput,
): Promise<ConnectionHostContext> {
  const { protocol, transport } = input;
  const ctx = emptyConnectionHostContext(protocol);

  if (transport === 'serial') {
    ctx.serialHolders = listAnyInAppSerialHolders(protocol);
    ctx.dualSerialPorts = await probe(
      'serial ports',
      async () => {
        const serial = (
          navigator as Navigator & { serial?: { getPorts: () => Promise<SerialPort[]> } }
        ).serial;
        if (!serial) return false;
        const ports = await serial.getPorts();
        return hasDualSerialPorts(ports.map((p) => p.getInfo()));
      },
      false,
    );
  }

  if (transport === 'ble') {
    ctx.bleScanOwner = await probe(
      'ble coexistence',
      async () => (await window.electronAPI.bleCoexistence.getState()).scanOwner,
      null,
    );
    if (input.platform === 'win32' && input.peripheralId) {
      const peripheralId = input.peripheralId;
      ctx.windowsPairStatePeripheralId = peripheralId;
      ctx.windowsPairState = await probe(
        'windows pair state',
        async () => {
          const state = await getWindowsBlePairState(peripheralId);
          return state === 'paired' || state === 'unpaired' || state === 'blocked' ? state : null;
        },
        null,
      );
    }
  }

  let reticulumSidecarStatus: ReticulumSidecarStatus | undefined;
  if (protocol === 'reticulum') {
    ctx.externalRnsd = await probe(
      'system rnsd',
      async () => {
        const instance = await window.electronAPI.reticulum.detectSystemInstance();
        return { running: instance.running, serialPorts: instance.serialPorts };
      },
      null,
    );
    reticulumSidecarStatus = await probe<ReticulumSidecarStatus | undefined>(
      'reticulum sidecar status',
      () => window.electronAPI.reticulum.getStatus(),
      undefined,
    );
    if (reticulumSidecarStatus) {
      ctx.reticulumSidecar = {
        running: reticulumSidecarStatus.running,
        healthy:
          typeof reticulumSidecarStatus.healthy === 'boolean'
            ? reticulumSidecarStatus.healthy
            : null,
        hasError: Boolean(reticulumSidecarStatus.lastError?.trim()),
      };
    }
  }

  const entries = await probe<LogEntry[]>(
    'recent log lines',
    () => window.electronAPI.log.getRecentLines(),
    [],
  );
  if (entries.length > 0) {
    const analysis = analyzeLogs(entries, protocol);
    ctx.logErrors = analysis.errorCount;
    ctx.logWarnings = analysis.warningCount;
    ctx.logCategoryIds = analysis.categories
      .filter((c) => c.id !== 'unclassified')
      .slice(0, HOST_LOG_CATEGORY_CAP)
      .map((c) => c.id);
    const ownedEntries = entries.filter((e) => {
      const owner = e.protocol ?? resolveLogProtocol(e);
      return owner == null || owner === protocol;
    });
    ctx.mcLSamples = collectMcLSamplesFromEntries(ownedEntries);
  }

  const previousSummary = await probe<BackupLogSummary | null>(
    'backup log summary',
    () => window.electronAPI.log.getBackupLogSummary?.(protocol) ?? Promise.resolve(null),
    null,
  );
  if (previousSummary) {
    ctx.previousLogErrors = previousSummary.errors;
    ctx.previousLogWarnings = previousSummary.warnings;
    ctx.previousMcLSamples = previousSummary.mcLSamples;
  }

  try {
    ctx.snapshotWarningCodes = buildDebugSnapshot({
      reticulumSidecarStatus,
    })
      .warnings.filter((w) => w.protocol === undefined || w.protocol === protocol)
      .map((w) => w.code);
  } catch (err) {
    console.debug(
      '[connectionHostContext] snapshot analysis failed:',
      err instanceof Error ? err.message : '',
    );
  }

  return ctx;
}
