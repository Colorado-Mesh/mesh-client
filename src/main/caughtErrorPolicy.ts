/**
 * Catch-block logging helpers: soft catches use debug (gated by verbose logging);
 * unexpected integrity failures use warn/error + optional crash-report dialog.
 * Never rethrow — the app must keep running.
 */
import {
  formatLogId,
  LOG_ID_CAUGHT_SERIOUS,
  LOG_ID_CAUGHT_WARN,
  type LogMessageId,
} from '../shared/logMessageIds';
import { formatCaughtErrorDetail, logCaughtDebug } from './caughtDebugLog';
import { showCrashReportDialog } from './crash-report-dialog';
import { flushLogBeforeQuit } from './log-service';
import { sanitizeLogMessage } from './sanitize-log-message';

export { logCaughtDebug };

/** Unexpected but non-fatal — warn with required log ID. */
export function logCaughtWarn(id: LogMessageId, tag: string, err: unknown, detail?: string): void {
  const message = detail
    ? `[${sanitizeLogMessage(tag)}] caught warn ${sanitizeLogMessage(detail)}: ${formatCaughtErrorDetail(err)}`
    : `[${sanitizeLogMessage(tag)}] caught warn: ${formatCaughtErrorDetail(err)}`;
  console.warn(formatLogId(id, message));
}

/**
 * Serious unexpected failure: error log + consent-gated crash-report dialog.
 * Does not rethrow or exit.
 */
export function reportCaughtSeriousError(id: LogMessageId, source: string, err: unknown): void {
  const error = err instanceof Error ? err : new Error(formatCaughtErrorDetail(err));
  console.error(
    formatLogId(
      id,
      `[main] Caught serious error (${sanitizeLogMessage(source)}): ${formatCaughtErrorDetail(err)}`,
    ),
  );
  void flushLogBeforeQuit();
  showCrashReportDialog({ source: `caught:${source}`, error });
}

/** Prefix a warn message with a registered log ID. */
export function warnWithLogId(id: LogMessageId, ...args: unknown[]): void {
  if (args.length === 0) {
    console.warn(id);
    return;
  }
  const [first, ...rest] = args;
  if (typeof first === 'string') {
    console.warn(formatLogId(id, first), ...rest);
  } else {
    console.warn(id, first, ...rest);
  }
}

/** Prefix an error message with a registered log ID. */
export function errorWithLogId(id: LogMessageId, ...args: unknown[]): void {
  if (args.length === 0) {
    console.error(id);
    return;
  }
  const [first, ...rest] = args;
  if (typeof first === 'string') {
    console.error(formatLogId(id, first), ...rest);
  } else {
    console.error(id, first, ...rest);
  }
}

/** Re-export reserved IDs so main call sites can import from one module. */
export { LOG_ID_CAUGHT_SERIOUS, LOG_ID_CAUGHT_WARN };
