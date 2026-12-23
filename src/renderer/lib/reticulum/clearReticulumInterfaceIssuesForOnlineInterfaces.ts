import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';

/**
 * After any interface reports online, clear latched BLE bond/pairing and TCP connect/RST/EOF
 * banners in main so Connection/Device attention updates immediately (without waiting for the
 * 5-minute stale window or a stack restart).
 */
export async function clearReticulumInterfaceIssuesForOnlineInterfaces(
  onlineNames: readonly string[],
  observedAtMs: number,
): Promise<void> {
  const names = [...new Set(onlineNames.map((n) => n.trim()).filter(Boolean))];
  if (names.length === 0) return;
  try {
    await window.electronAPI.reticulum.clearInterfaceIssuesForOnlineInterfaces(names, observedAtMs);
  } catch (e: unknown) {
    console.debug('[reticulum] clearInterfaceIssuesForOnlineInterfaces ' + errLikeToLogString(e));
  }
}
