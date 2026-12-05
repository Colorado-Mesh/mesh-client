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

/** Clear interest after renderer reload so stale +1 from a previous session cannot stick. */
export function resetLogLineInterest(): void {
  logLineListenerRefcount = 0;
}

/** @internal */
export function resetLogLineInterestForTests(): void {
  resetLogLineInterest();
}
