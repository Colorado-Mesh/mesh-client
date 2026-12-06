/**
 * Link watchdogs driven by driver activity (`lastDataAt`), not by RPC replies, so any inbound
 * frame counts as progress. Protocol-agnostic; runtimes supply thresholds and busy guards.
 *
 * - Inbound silence: no inbound bytes for `stallMs` fires once. MeshCore uses it as the configure
 *   stall watchdog (resets on every frame); MeshCom uses a long threshold on its network
 *   transports (UDP/KISS/TCP/NET console) where a dead socket never raises a close event.
 * - Idle-link probe: a configured link that has gone silent gets one round-trip probe. It never
 *   runs while a Room login/sync, repeater RPC/CLI, or contacts dump owns the radio.
 */

export interface InboundSilenceWatchdogOptions {
  stallMs: number;
  checkMs: number;
  /** Latest inbound-byte timestamp for the session, or null when the driver has none yet. */
  getLastDataAt: () => number | null;
  onStall: (silentMs: number) => void;
  now?: () => number;
}

export interface LinkWatchdog {
  start: () => void;
  stop: () => void;
}

export function createInboundSilenceWatchdog(opts: InboundSilenceWatchdogOptions): LinkWatchdog {
  const now = opts.now ?? Date.now;
  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (timer != null) {
      clearInterval(timer);
      timer = null;
    }
  };
  return {
    start() {
      stop();
      const startedAt = now();
      timer = setInterval(() => {
        const lastProgressAt = Math.max(startedAt, opts.getLastDataAt() ?? 0);
        const silentMs = now() - lastProgressAt;
        if (silentMs < opts.stallMs) return;
        // One-shot: the stall handler tears the session down and a new initConn starts its own.
        stop();
        opts.onStall(silentMs);
      }, opts.checkMs);
    },
    stop,
  };
}

export interface IdleLinkProbeOptions {
  idleMs: number;
  checkMs: number;
  getLastDataAt: () => number | null;
  /** True while Room login/sync, repeater RPC/CLI, contacts dump, or stats own the radio. */
  isBusy: () => boolean;
  /** One companion round trip (e.g. `getSelfInfo`). Must reject or time out on a dead link. */
  probe: () => Promise<unknown>;
  probeTimeoutMs: number;
  onDead: (silentMs: number) => void;
  now?: () => number;
}

export function createIdleLinkProbe(opts: IdleLinkProbeOptions): LinkWatchdog {
  const now = opts.now ?? Date.now;
  let timer: ReturnType<typeof setInterval> | null = null;
  let probing = false;
  let startedAt = now();
  let lastProbeOkAt = 0;
  // Object so the post-await re-check is not narrowed away (stop() may run mid-probe).
  const state = { stopped: true };
  const isStopped = (): boolean => state.stopped;

  const stop = () => {
    state.stopped = true;
    if (timer != null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const tick = async () => {
    if (isStopped() || probing || opts.isBusy()) return;
    const lastActivityAt = Math.max(startedAt, lastProbeOkAt, opts.getLastDataAt() ?? 0);
    const silentMs = now() - lastActivityAt;
    if (silentMs < opts.idleMs) return;
    probing = true;
    let alive = false;
    try {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        deadline = setTimeout(() => {
          reject(new Error(`idle link probe timed out after ${opts.probeTimeoutMs}ms`));
        }, opts.probeTimeoutMs);
      });
      try {
        await Promise.race([opts.probe(), timeout]);
        alive = true;
      } finally {
        clearTimeout(deadline);
      }
    } catch (e) {
      console.debug(
        `[linkWatchdogs] idle probe failed ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      probing = false;
    }
    if (isStopped()) return;
    if (alive) {
      lastProbeOkAt = now();
      return;
    }
    // Re-check after the await: a busy owner or a frame that arrived late cancels the verdict.
    if (opts.isBusy()) return;
    if (Math.max(opts.getLastDataAt() ?? 0, lastProbeOkAt) > lastActivityAt) return;
    stop();
    opts.onDead(now() - lastActivityAt);
  };

  return {
    start() {
      stop();
      state.stopped = false;
      startedAt = now();
      lastProbeOkAt = 0;
      timer = setInterval(() => {
        void tick();
      }, opts.checkMs);
    },
    stop,
  };
}
