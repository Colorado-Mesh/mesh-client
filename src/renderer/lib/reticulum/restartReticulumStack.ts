import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { tryGetReticulumSession } from '@/renderer/lib/sessions/reticulumSession';
import type { Translate } from '@/renderer/lib/translateTypes';

export type RestartReticulumStackResult =
  | { ok: true; restarted: true }
  | { ok: true; restarted: false; unavailable: true }
  | { ok: false; message: string };

function isAddressInUseIndication(lower: string): boolean {
  return (
    lower.includes('10048') ||
    lower.includes('address already in use') ||
    lower.includes('os error 48') ||
    lower.includes('eaddrinuse')
  );
}

/** True when a soft-restart / RNS init error is Auto data-port AddrInUse (Windows 10048). */
export function isReticulumAutoDataBindBusyError(message: string): boolean {
  const lower = message.toLowerCase();
  if (!isAddressInUseIndication(lower)) return false;
  return lower.includes('auto') || lower.includes('interface error');
}

/** User-facing toast/copy for stack restart failures (hides raw WSAEADDRINUSE noise). */
export function humanizeReticulumStackRestartError(message: string, t: Translate): string {
  if (isReticulumAutoDataBindBusyError(message)) {
    return t('connectionPanel.reticulumInterfaces.restartStackAutoBindBusy');
  }
  return t('connectionPanel.reticulumInterfaces.restartStackFailed', { message });
}

/** Restart the Reticulum sidecar stack when a session is available. */
export async function restartReticulumStack(opts: {
  onBeginBleConnectGrace?: () => void;
  onRefresh: () => Promise<unknown>;
  logTag?: string;
  suppressAnnounces?: boolean;
}): Promise<RestartReticulumStackResult> {
  const session = tryGetReticulumSession();
  if (!session?.restartStack) {
    return { ok: true, restarted: false, unavailable: true };
  }
  try {
    await session.restartStack(opts.suppressAnnounces ? { suppressAnnounces: true } : undefined);
    opts.onBeginBleConnectGrace?.();
    await opts.onRefresh();
    return { ok: true, restarted: true };
  } catch (e) {
    const message = errLikeToLogString(e);
    console.error(
      `mcL1026 [${opts.logTag ?? 'restartReticulumStack'}] restart stack failed ${message}`,
    );
    return { ok: false, message };
  }
}
