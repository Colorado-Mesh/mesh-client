export const FORCE_GRAPH_DEFAULTS = {
  repulsion: 8000,
  springLenDirect: 140,
  springLenRelay: 220,
  springK: 0.06,
  damping: 0.6,
  maxV: 8,
  renderEvery: 2,
  nodePadding: 18,
  centerPull: 0.003,
} as const;

export interface SimNodeState {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface ForceEdge {
  source: string;
  target: string;
  springLength?: number;
  kind?: 'direct' | 'relay';
}

export function springLengthForEdge(edge: ForceEdge): number {
  if (edge.springLength != null) return edge.springLength;
  return edge.kind === 'relay'
    ? FORCE_GRAPH_DEFAULTS.springLenRelay
    : FORCE_GRAPH_DEFAULTS.springLenDirect;
}

/** Above this count, use a uniform grid neighbor pass instead of all-pairs repulsion. */
export const FORCE_REPULSION_FULL_PAIR_CAP = 400;
const GRID_CELL = 80;

function applyPairRepulsion(
  nodes: SimNodeState[],
  fx: Float64Array,
  fy: Float64Array,
  i: number,
  j: number,
): void {
  const dx = nodes[j].x - nodes[i].x || 0.01;
  const dy = nodes[j].y - nodes[i].y || 0.01;
  const distSq = Math.max(1, dx * dx + dy * dy);
  const dist = Math.sqrt(distSq);
  const force = FORCE_GRAPH_DEFAULTS.repulsion / distSq;
  fx[i] -= (force * dx) / dist;
  fy[i] -= (force * dy) / dist;
  fx[j] += (force * dx) / dist;
  fy[j] += (force * dy) / dist;
}

function applyAllPairsRepulsion(nodes: SimNodeState[], fx: Float64Array, fy: Float64Array): void {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      applyPairRepulsion(nodes, fx, fy, i, j);
    }
  }
}

/** O(n · k) approximate repulsion via neighboring grid cells. */
function applyGridRepulsion(nodes: SimNodeState[], fx: Float64Array, fy: Float64Array): void {
  const cells = new Map<string, number[]>();
  for (let i = 0; i < nodes.length; i++) {
    const cx = Math.floor(nodes[i].x / GRID_CELL);
    const cy = Math.floor(nodes[i].y / GRID_CELL);
    const key = `${cx},${cy}`;
    const bucket = cells.get(key);
    if (bucket) bucket.push(i);
    else cells.set(key, [i]);
  }
  for (let i = 0; i < nodes.length; i++) {
    const cx = Math.floor(nodes[i].x / GRID_CELL);
    const cy = Math.floor(nodes[i].y / GRID_CELL);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const bucket = cells.get(`${cx + ox},${cy + oy}`);
        if (!bucket) continue;
        for (const j of bucket) {
          if (j <= i) continue;
          applyPairRepulsion(nodes, fx, fy, i, j);
        }
      }
    }
  }
}

/** One physics tick: mutates node positions in place and returns max Manhattan displacement. */
export function stepForceSimulation(
  nodes: SimNodeState[],
  edges: ForceEdge[],
  width: number,
  height: number,
  nodePadding: number = FORCE_GRAPH_DEFAULTS.nodePadding,
): number {
  if (nodes.length === 0) return 0;

  const fx = new Float64Array(nodes.length);
  const fy = new Float64Array(nodes.length);
  const idToIndex = new Map(nodes.map((n, i) => [n.id, i]));

  if (nodes.length <= FORCE_REPULSION_FULL_PAIR_CAP) {
    applyAllPairsRepulsion(nodes, fx, fy);
  } else {
    applyGridRepulsion(nodes, fx, fy);
  }

  for (const edge of edges) {
    const si = idToIndex.get(edge.source);
    const ti = idToIndex.get(edge.target);
    if (si == null || ti == null) continue;
    const dx = nodes[ti].x - nodes[si].x;
    const dy = nodes[ti].y - nodes[si].y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const targetLen = springLengthForEdge(edge);
    const force = FORCE_GRAPH_DEFAULTS.springK * (dist - targetLen);
    fx[si] += (force * dx) / dist;
    fy[si] += (force * dy) / dist;
    fx[ti] -= (force * dx) / dist;
    fy[ti] -= (force * dy) / dist;
  }

  const cx = width / 2;
  const cy = height / 2;
  for (let i = 0; i < nodes.length; i++) {
    fx[i] += (cx - nodes[i].x) * FORCE_GRAPH_DEFAULTS.centerPull;
    fy[i] += (cy - nodes[i].y) * FORCE_GRAPH_DEFAULTS.centerPull;
  }

  const { damping, maxV } = FORCE_GRAPH_DEFAULTS;
  let maxDelta = 0;
  for (let i = 0; i < nodes.length; i++) {
    nodes[i].vx = Math.max(-maxV, Math.min(maxV, (nodes[i].vx + fx[i]) * damping));
    nodes[i].vy = Math.max(-maxV, Math.min(maxV, (nodes[i].vy + fy[i]) * damping));
    const nextX = Math.max(nodePadding, Math.min(width - nodePadding, nodes[i].x + nodes[i].vx));
    const nextY = Math.max(nodePadding, Math.min(height - nodePadding, nodes[i].y + nodes[i].vy));
    const delta = Math.abs(nextX - nodes[i].x) + Math.abs(nextY - nodes[i].y);
    if (delta > maxDelta) maxDelta = delta;
    nodes[i].x = nextX;
    nodes[i].y = nextY;
  }
  return maxDelta;
}

export interface ForceSimulationLoopParams {
  getSimNodes: () => SimNodeState[];
  getEdges: () => ForceEdge[];
  getDimensions: () => { width: number; height: number };
  onFrame: (nodes: SimNodeState[], edges: ForceEdge[]) => void;
  nodePadding?: number;
}

const SETTLE_DISPLACEMENT_EPSILON = 0.02;
const SETTLE_CONSECUTIVE_FRAMES = 15;

/** Runs rAF physics loop; pauses while hidden and skips redundant React frames once settled. */
export function startForceSimulationLoop(params: ForceSimulationLoopParams): () => void {
  let running = true;
  let frame = 0;
  let animId: number | null = null;
  let quietFrames = 0;
  let lastNodesRef: SimNodeState[] | null = null;
  let lastEdgesLen = -1;

  const scheduleNext = () => {
    if (!running || animId != null) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    animId = requestAnimationFrame(tick);
  };

  function tick() {
    animId = null;
    if (!running) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const ns = params.getSimNodes();
    const es = params.getEdges();
    const { width, height } = params.getDimensions();
    if (ns !== lastNodesRef || es.length !== lastEdgesLen) {
      lastNodesRef = ns;
      lastEdgesLen = es.length;
      quietFrames = 0;
    }
    let maxDelta = 0;
    if (ns.length > 0) {
      maxDelta = stepForceSimulation(ns, es, width, height, params.nodePadding);
    }
    if (ns.length === 0 || maxDelta < SETTLE_DISPLACEMENT_EPSILON) {
      quietFrames += 1;
    } else {
      quietFrames = 0;
    }
    frame++;
    // Skip redundant React snapshot pushes once node positions have settled.
    if (frame % FORCE_GRAPH_DEFAULTS.renderEvery === 0 && quietFrames < SETTLE_CONSECUTIVE_FRAMES) {
      params.onFrame(ns, es);
    }
    scheduleNext();
  }

  const onVisibilityChange = () => {
    if (!running) return;
    if (typeof document !== 'undefined' && document.hidden) {
      if (animId != null) {
        cancelAnimationFrame(animId);
        animId = null;
      }
    } else {
      scheduleNext();
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  scheduleNext();
  return () => {
    running = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (animId != null) {
      cancelAnimationFrame(animId);
      animId = null;
    }
  };
}
