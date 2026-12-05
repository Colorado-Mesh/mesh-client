export interface UnreadAppBadgeHost {
  platform: NodeJS.Platform;
  initializeNotifications: () => void;
  suppressDockBadge: () => boolean;
  setDockBadge: (text: string) => void;
  setLauncherBadge: (count: number) => void;
  setTaskbarBadge: (count: number) => void;
}

export interface UnreadAppBadgeOptions {
  /** When unread is 0, paint a non-numeric dock hint for connection attention (macOS). */
  connectionAttention?: boolean;
}

/** Apply unread counts through each platform's native app-icon badge API. */
export function updateUnreadAppBadge(
  count: number,
  host: UnreadAppBadgeHost,
  opts?: UnreadAppBadgeOptions,
): void {
  const attention = opts?.connectionAttention === true;
  if (host.platform === 'darwin') {
    if (count > 0 || attention) host.initializeNotifications();
    if (!host.suppressDockBadge()) {
      if (count > 0) host.setDockBadge(String(count));
      else if (attention) host.setDockBadge('!');
      else host.setDockBadge('');
    }
  } else if (host.platform === 'linux') {
    host.setLauncherBadge(count);
  } else if (host.platform === 'win32') {
    // Overlay is a red dot; show for unread or connection attention.
    host.setTaskbarBadge(count > 0 || attention ? Math.max(count, 1) : 0);
  }
}
