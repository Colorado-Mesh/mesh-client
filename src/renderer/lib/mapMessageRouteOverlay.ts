import type { ChatMessageRouteMapStep } from './chatMessageRouteView';

export interface MapMessageRoutePosition {
  lat: number;
  lon: number;
}

export interface MapMessageRouteCandidate {
  nodeId: number;
  name: string;
  lat: number;
  lon: number;
  preferred: boolean;
  ambiguous: boolean;
  selected: boolean;
}

export interface MapMessageRouteStepOverlay {
  key: string;
  kind: ChatMessageRouteMapStep['kind'];
  label: string;
  hash?: string;
  totalCandidates: number;
  positioned: MapMessageRouteCandidate[];
  missingPositionCount: number;
  selected: boolean;
}

export interface MapMessageRouteEdge {
  from: [number, number];
  to: [number, number];
  kind: 'confirmed' | 'possible';
  selected: boolean;
}

export interface MapMessageRouteOverlay {
  steps: MapMessageRouteStepOverlay[];
  edges: MapMessageRouteEdge[];
  hasKnownPositions: boolean;
}

export interface BuildMapMessageRouteOverlayInput {
  steps: readonly ChatMessageRouteMapStep[];
  positions: ReadonlyMap<number, MapMessageRoutePosition | null | undefined>;
  selectedStepKey?: string | null;
}

function usablePosition(
  pos: MapMessageRoutePosition | null | undefined,
): pos is MapMessageRoutePosition {
  if (pos == null || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) return false;
  if (pos.lat < -90 || pos.lat > 90 || pos.lon < -180 || pos.lon > 180) return false;
  return !(pos.lat === 0 && pos.lon === 0);
}

/**
 * Build map markers and edges for a message route. Missing positions break the line.
 * Ambiguous hops connect with dashed "possible" edges; when both adjacent steps are
 * ambiguous no edge is invented because no pairing is proven.
 */
export function buildMapMessageRouteOverlay(
  input: BuildMapMessageRouteOverlayInput,
): MapMessageRouteOverlay {
  const fallbackKey = input.steps.length > 0 ? input.steps[0].key : null;
  const selectedKey = input.selectedStepKey ?? fallbackKey;
  const steps: MapMessageRouteStepOverlay[] = input.steps.map((step) => {
    const ambiguous = step.candidates.length > 1;
    const selected = step.key === selectedKey;
    const positioned: MapMessageRouteCandidate[] = [];
    for (const candidate of step.candidates) {
      const pos = input.positions.get(candidate.nodeId);
      if (!usablePosition(pos)) continue;
      positioned.push({
        nodeId: candidate.nodeId,
        name: candidate.name,
        lat: pos.lat,
        lon: pos.lon,
        preferred: candidate.nodeId === step.preferredNodeId,
        ambiguous,
        selected,
      });
    }
    return {
      key: step.key,
      kind: step.kind,
      label: step.label,
      ...(step.hash != null ? { hash: step.hash } : {}),
      totalCandidates: step.candidates.length,
      positioned,
      missingPositionCount: step.candidates.length - positioned.length,
      selected,
    };
  });

  const edges: MapMessageRouteEdge[] = [];
  for (let i = 0; i < steps.length - 1; i += 1) {
    const current = steps[i];
    const next = steps[i + 1];
    const a = current.positioned;
    const b = next.positioned;
    if (a.length === 0 || b.length === 0) continue;
    const aAmbiguous = current.totalCandidates > 1;
    const bAmbiguous = next.totalCandidates > 1;
    const selected = current.selected || next.selected;
    const add = (
      from: MapMessageRouteCandidate,
      to: MapMessageRouteCandidate,
      kind: MapMessageRouteEdge['kind'],
    ) => {
      edges.push({
        from: [from.lat, from.lon],
        to: [to.lat, to.lon],
        kind,
        selected,
      });
    };
    if (!aAmbiguous && !bAmbiguous) {
      add(a[0], b[0], 'confirmed');
    } else if (!aAmbiguous && bAmbiguous) {
      for (const candidate of b) add(a[0], candidate, 'possible');
    } else if (aAmbiguous && !bAmbiguous) {
      for (const candidate of a) add(candidate, b[0], 'possible');
    }
    // Both stops ambiguous: no edge, even if only one candidate on each side has coordinates.
  }

  return {
    steps,
    edges,
    hasKnownPositions: steps.some((step) => step.positioned.length > 0),
  };
}
