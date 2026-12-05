/** Refcount: renderer Log panel subscribed to live `log:line` IPC. */

let logLineListenerRefcount = 0;

export function adjustLogLineInterest(delta: number): number {
  if (delta !== 1 && delta !== -1) {
    throw new Error('log:setLineInterest: delta must be 1 or -1');
  }
  logLineListenerRefcount = Math.max(0, logLineListenerRefcount + delta);
  return logLineListenerRefcount;
}

export function getLogLineInterest(): number {
  return logLineListenerRefcount;
}

/** @internal */
export function resetLogLineInterestForTests(): void {
  logLineListenerRefcount = 0;
}
