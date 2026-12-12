let closeHandler: (() => void) | null = null;

/** ConnectionTroubleshooterCard registers while its modal is open. */
export function registerConnectionTroubleshooterModalClose(handler: () => void): () => void {
  closeHandler = handler;
  return () => {
    if (closeHandler === handler) closeHandler = null;
  };
}

/** Close the connection troubleshooter modal if it is open (e.g. before navigating to settings). */
export function requestCloseConnectionTroubleshooterModal(): void {
  closeHandler?.();
}
