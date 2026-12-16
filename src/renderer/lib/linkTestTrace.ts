import type { MeshcoreTraceResultEntry } from './meshcore/meshcoreHookTypes';

export type LinkTestTraceOutcome = 'ok' | 'lost' | 'not-sent' | 'cancelled';

export interface LinkTestTraceResult {
  outcome: LinkTestTraceOutcome;
  result?: MeshcoreTraceResultEntry;
}

export type MeshcoreTraceRouteOutcome = 'ok' | 'lost' | 'not-sent' | 'cancelled';

export interface MeshcoreTraceRouteOptions {
  signal?: AbortSignal;
  coalesceKey?: string;
  outcomeRef?: { value: MeshcoreTraceRouteOutcome; result?: MeshcoreTraceResultEntry };
}
