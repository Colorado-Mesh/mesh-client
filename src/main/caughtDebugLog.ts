/**
 * Lightweight soft-catch debug logger with zero Electron/SQLite/crash-report imports.
 * Safe for sibling esbuild bundles so they never pull in main's `database.ts` singleton.
 */
import { sanitizeLogMessage } from './sanitize-log-message';

export function formatCaughtErrorDetail(err: unknown): string {
  if (err instanceof Error) {
    return sanitizeLogMessage(err.stack ?? err.message);
  }
  if (typeof err === 'string') return sanitizeLogMessage(err);
  if (typeof err === 'number' || typeof err === 'boolean' || typeof err === 'bigint') {
    return sanitizeLogMessage(String(err));
  }
  if (err == null) return 'null';
  try {
    return sanitizeLogMessage(JSON.stringify(err));
  } catch (e: unknown) {
    console.debug(
      '[caughtErrorPolicy] errDetail stringify failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return sanitizeLogMessage('[unserializable]');
  }
}

/** Soft / expected catch — debug only (no mcL####). Satisfies check:silent-catches. */
export function logCaughtDebug(tag: string, err: unknown, detail?: string): void {
  if (detail) {
    console.debug(
      '[caughtErrorPolicy] soft catch: %s %s %s',
      sanitizeLogMessage(tag),
      sanitizeLogMessage(detail),
      formatCaughtErrorDetail(err),
    );
    return;
  }
  console.debug(
    '[caughtErrorPolicy] soft catch: %s %s',
    sanitizeLogMessage(tag),
    formatCaughtErrorDetail(err),
  );
}
