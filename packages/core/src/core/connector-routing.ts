import type { IPointData } from "leafer";

export interface RoutingBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RoutingOptions {
  /** Padding around node obstacles. */
  clearance?: number;
  /** Hard cap on node obstacles; distant ones are dropped first. */
  maxObstacles?: number;
  /** Guard against an exploding sparse grid (xs * ys). */
  maxGridNodes?: number;
  /** Cost added for every direction change. */
  turnCost?: number;
  /** Other routes to avoid. Treated as a soft cost so a dense canvas stays solvable. */
  avoidRoutes?: IPointData[][];
  /** Cost added when a segment crosses an existing route. */
  crossingCost?: number;
  /** Cost added when a segment runs collinearly on top of an existing route. */
  overlapCost?: number;
  /** Required travel direction leaving the start point (port normal). */
  startDirection?: IPointData;
  /** Required travel direction arriving at the end point (negative of target port normal). */
  endDirection?: IPointData;
}

const DEFAULT_CLEARANCE = 20;
const DEFAULT_MAX_OBSTACLES = 120;
const DEFAULT_MAX_GRID_NODES = 20000;
const DEFAULT_TURN_COST = 48;
const DEFAULT_CROSSING_COST = 900;
const DEFAULT_OVERLAP_COST = 260;
/** Parallel lane offset around existing wires so A* has a channel to shift onto. */
const ROUTE_CHANNEL_OFFSET = 16;
const MAX_CHANNEL_COORDS = 24;
/** Overlap near a port is a shared trunk, not visual clutter; only diverge beyond it. */
const SHARED_TRUNK_LENGTH = 32;

/** Inflate a bounds rect by a margin (used for hug detection and clearance padding). */
export function inflateBounds(bounds: RoutingBounds, margin: number): RoutingBounds {
  return {
    x: bounds.x - margin,
    y: bounds.y - margin,
    width: bounds.width + margin * 2,
    height: bounds.height + margin * 2,
  };
}

/**
 * Progressive detour budget: short links must stay near-direct (a wide swing
 * looks worse than a small crossing), long links may detour up to 5x.
 */
export function detourBudgetFactor(simpleLength: number): number {
  if (simpleLength < 160) return 1.6;
  if (simpleLength < 240) return 2;
  if (simpleLength < 600) return 3;
  return 4.5;
}

export function intersectsBounds(start: IPointData, end: IPointData, bounds: RoutingBounds): boolean {
  const left = bounds.x;
  const right = left + bounds.width;
  const top = bounds.y;
  const bottom = top + bounds.height;
  if (start.x === end.x) {
    return start.x > left && start.x < right && Math.max(start.y, end.y) > top && Math.min(start.y, end.y) < bottom;
  }
  if (start.y === end.y) {
    return start.y > top && start.y < bottom && Math.max(start.x, end.x) > left && Math.min(start.x, end.x) < right;
  }
  return true;
}

/** Distance from a point to the bounding box of the start/end span, inflated by margin. */
function spanDistance(bounds: RoutingBounds, start: IPointData, end: IPointData): number {
  const left = Math.min(start.x, end.x);
  const right = Math.max(start.x, end.x);
  const top = Math.min(start.y, end.y);
  const bottom = Math.max(start.y, end.y);
  const dx = Math.max(left - (bounds.x + bounds.width), bounds.x - right, 0);
  const dy = Math.max(top - (bounds.y + bounds.height), bounds.y - bottom, 0);
  return Math.hypot(dx, dy);
}

/** Distance from a point to an obstacle rectangle (0 when inside). */
function distanceToBounds(point: IPointData, bounds: RoutingBounds): number {
  const dx = Math.max(bounds.x - point.x, point.x - (bounds.x + bounds.width), 0);
  const dy = Math.max(bounds.y - point.y, point.y - (bounds.y + bounds.height), 0);
  return Math.hypot(dx, dy);
}

function axisAlignedSegments(route: IPointData[]): Array<[IPointData, IPointData]> {
  const segments: Array<[IPointData, IPointData]> = [];
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1];
    const b = route[i];
    if (a.x === b.x || a.y === b.y) segments.push([a, b]);
  }
  return segments;
}

/**
 * Whether an arbitrary (including diagonal/curved-sample) segment passes
 * through the bounds rectangle. Uses Liang–Barsky clipping; touching an edge
 * without entering does not count.
 */
export function segmentCrossesBounds(
  start: IPointData,
  end: IPointData,
  bounds: RoutingBounds,
): boolean {
  const left = bounds.x;
  const top = bounds.y;
  const right = left + bounds.width;
  const bottom = top + bounds.height;
  let t0 = 0;
  let t1 = 1;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const edges: Array<[number, number]> = [
    [-dx, start.x - left],
    [dx, right - start.x],
    [-dy, start.y - top],
    [dy, bottom - start.y],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return t0 < t1 || (t0 === t1 && t0 > 0 && t0 < 1);
}

/** Whether any route segment (including diagonal samples) passes through an obstacle. */
export function routeCrossesObstacles(
  points: IPointData[],
  obstacles: RoutingBounds[],
): boolean {
  if (points.length < 2 || obstacles.length === 0) return false;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    for (const bounds of obstacles) {
      if (segmentCrossesBounds(a, b, bounds)) return true;
    }
  }
  return false;
}

function lowerBound(values: number[], value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

function upperBound(values: number[], value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle] <= value) low = middle + 1;
    else high = middle;
  }
  return low;
}

interface RouteScratch {
  width: number;
  height: number;
  blockedH: Uint8Array;
  blockedV: Uint8Array;
  avoidH: Uint16Array;
  avoidV: Uint16Array;
  overlapH: Uint16Array;
  overlapV: Uint16Array;
  distances: Float64Array;
  previous: Int32Array;
  stamp: Int32Array;
  generation: number;
  queue: Array<{ state: number; g: number; f: number }>;
}

let scratch: RouteScratch | undefined;

/** Reuse typed arrays across routing calls; generation stamps avoid fill(Infinity). */
function acquireScratch(width: number, height: number): RouteScratch {
  const hEdges = Math.max(0, width - 1) * height;
  const vEdges = width * Math.max(0, height - 1);
  const stateCount = width * height * 3;
  if (!scratch || scratch.width !== width || scratch.height !== height) {
    scratch = {
      width,
      height,
      blockedH: new Uint8Array(hEdges),
      blockedV: new Uint8Array(vEdges),
      avoidH: new Uint16Array(hEdges),
      avoidV: new Uint16Array(vEdges),
      overlapH: new Uint16Array(hEdges),
      overlapV: new Uint16Array(vEdges),
      distances: new Float64Array(stateCount),
      previous: new Int32Array(stateCount),
      stamp: new Int32Array(stateCount),
      generation: 1,
      queue: [],
    };
  } else {
    scratch.blockedH.fill(0);
    scratch.blockedV.fill(0);
    scratch.avoidH.fill(0);
    scratch.avoidV.fill(0);
    scratch.overlapH.fill(0);
    scratch.overlapV.fill(0);
    if (scratch.generation >= 0x7ffffffe) {
      scratch.stamp.fill(0);
      scratch.generation = 1;
    } else {
      scratch.generation++;
    }
    scratch.queue.length = 0;
  }
  return scratch;
}

/** Keep a bounded, evenly sampled set of extra grid coordinates. */
function limitCoordinates(values: number[], max: number): number[] {
  const unique = [...new Set(values)].sort((a, b) => a - b);
  if (unique.length <= max) return unique;
  return Array.from({ length: max }, (_, index) => unique[Math.round(index * (unique.length - 1) / (max - 1))]);
}

function portAxis(direction: IPointData | undefined): { x: number; y: number } | undefined {
  if (!direction) return undefined;
  if (Math.abs(direction.x) >= Math.abs(direction.y)) {
    return direction.x === 0 ? undefined : { x: Math.sign(direction.x), y: 0 };
  }
  return direction.y === 0 ? undefined : { x: 0, y: Math.sign(direction.y) };
}

interface RouteGrid {
  xs: number[];
  ys: number[];
  startColumn: number;
  startRow: number;
  endColumn: number;
  endRow: number;
}

type AvoidSegment = [IPointData, IPointData];

/** Build a sparse orthogonal grid from obstacle edges and parallel wire lanes. */
function buildRouteGrid(
  start: IPointData,
  end: IPointData,
  padded: RoutingBounds[],
  avoidSegments: AvoidSegment[],
  clearance: number,
  maxGridNodes: number,
): RouteGrid | null {
  // Include coordinates just outside the endpoints so the route can leave a
  // tightly packed cluster instead of being trapped on the start/end axis.
  const escape = clearance * 2;
  const allX = [start.x, end.x, start.x - escape, start.x + escape, end.x - escape, end.x + escape];
  const allY = [start.y, end.y, start.y - escape, start.y + escape, end.y - escape, end.y + escape];
  for (const bounds of padded) {
    allX.push(bounds.x, bounds.x + bounds.width);
    allY.push(bounds.y, bounds.y + bounds.height);
  }
  // Existing wires create parallel channels next to them; without these lanes
  // A* can only cross or overlap an earlier route when no obstacle edge aligns.
  const channelX: number[] = [];
  const channelY: number[] = [];
  for (const [a, b] of avoidSegments) {
    if (a.y === b.y) channelY.push(a.y - ROUTE_CHANNEL_OFFSET, a.y + ROUTE_CHANNEL_OFFSET);
    else channelX.push(a.x - ROUTE_CHANNEL_OFFSET, a.x + ROUTE_CHANNEL_OFFSET);
  }
  const extraX = limitCoordinates(channelX, MAX_CHANNEL_COORDS);
  const extraY = limitCoordinates(channelY, MAX_CHANNEL_COORDS);
  allX.push(...extraX);
  allY.push(...extraY);
  const startX = start.x;
  const startY = start.y;
  const endX = end.x;
  const endY = end.y;
  let xs = [...new Set(allX)].sort((a, b) => a - b);
  let ys = [...new Set(allY)].sort((a, b) => a - b);

  const step = Math.ceil(Math.sqrt((xs.length * ys.length) / maxGridNodes));
  if (step > 1) {
    // Obstacle edges are the only viable turn lanes; dropping one during
    // thinning can make every valid route disappear. Keep them explicitly.
    const criticalX = new Set<number>([startX, endX, ...extraX]);
    const criticalY = new Set<number>([startY, endY, ...extraY]);
    for (const bounds of padded) {
      criticalX.add(bounds.x);
      criticalX.add(bounds.x + bounds.width);
      criticalY.add(bounds.y);
      criticalY.add(bounds.y + bounds.height);
    }
    const keep = (values: number[], critical: Set<number>) => values.filter(
      (value, index) => critical.has(value) || index % step === 0,
    );
    xs = keep(xs, criticalX);
    ys = keep(ys, criticalY);
    if (!xs.includes(endX)) xs.push(endX);
    if (!ys.includes(endY)) ys.push(endY);
    xs.sort((a, b) => a - b);
    ys.sort((a, b) => a - b);
  }

  const startColumn = xs.indexOf(startX);
  const startRow = ys.indexOf(startY);
  const endColumn = xs.indexOf(endX);
  const endRow = ys.indexOf(endY);
  if (startColumn < 0 || startRow < 0 || endColumn < 0 || endRow < 0) return null;
  return { xs, ys, startColumn, startRow, endColumn, endRow };
}

/**
 * Orthogonal obstacle avoidance on a sparse grid built from obstacle edges.
 * Returns world-space polyline points including start and end, or null when
 * no path exists within the configured limits.
 */
export function routeAroundObstacles(
  start: IPointData,
  end: IPointData,
  obstacles: RoutingBounds[],
  options: RoutingOptions = {},
): IPointData[] | null {
  const clearance = options.clearance ?? DEFAULT_CLEARANCE;
  const maxObstacles = options.maxObstacles ?? DEFAULT_MAX_OBSTACLES;
  const maxGridNodes = options.maxGridNodes ?? DEFAULT_MAX_GRID_NODES;
  const avoidSegments = (options.avoidRoutes ?? []).flatMap(axisAlignedSegments);

  // Only nearby obstacles matter. Keep the closest ones so a crowded canvas
  // cannot blow up the grid or silently disable routing.
  const relevant = [...obstacles]
    .sort((a, b) => spanDistance(a, start, end) - spanDistance(b, start, end))
    .slice(0, maxObstacles);
  // Only an obstacle that really contains an endpoint blocks escape. Catching
  // padded endpoints would erase closely spaced neighbors and let wires pass
  // straight through them whenever the gap is smaller than padding + clearance.
  const padded = relevant
    .filter((bounds) => {
      const contains = (point: IPointData) =>
        point.x > bounds.x + 1e-6
        && point.x < bounds.x + bounds.width - 1e-6
        && point.y > bounds.y + 1e-6
        && point.y < bounds.y + bounds.height - 1e-6;
      return !contains(start) && !contains(end);
    })
    .map((bounds) => {
      // Cap clearance at the endpoint distance so start/end stay outside the
      // inflated rect while the raw obstacle remains a hard block for A*.
      const gap = Math.min(distanceToBounds(start, bounds), distanceToBounds(end, bounds));
      return inflateBounds(bounds, Math.min(clearance, Math.max(0, gap - 0.01)));
    });

  const grid = buildRouteGrid(start, end, padded, avoidSegments, clearance, maxGridNodes);
  if (!grid) return null;
  const state = acquireScratch(grid.xs.length, grid.ys.length);
  markRouteCosts(grid, padded, avoidSegments, state);
  return searchRoute(grid, state, {
    turnCost: options.turnCost ?? DEFAULT_TURN_COST,
    crossingCost: options.crossingCost ?? DEFAULT_CROSSING_COST,
    overlapCost: options.overlapCost ?? DEFAULT_OVERLAP_COST,
    startDir: portAxis(options.startDirection),
    endDir: portAxis(options.endDirection),
  });
}

/** Precompute blocked/crossing edge costs once so A* only reads typed arrays. */
function markRouteCosts(
  grid: RouteGrid,
  padded: RoutingBounds[],
  avoidSegments: AvoidSegment[],
  state: RouteScratch,
): void {
  const { xs, ys } = grid;
  const width = xs.length;
  const height = ys.length;
  const { blockedH, blockedV, avoidH, avoidV, overlapH, overlapV } = state;
  for (const bounds of padded) {
    const left = bounds.x;
    const right = left + bounds.width;
    const top = bounds.y;
    const bottom = top + bounds.height;
    const rowStart = upperBound(ys, top);
    const rowEnd = lowerBound(ys, bottom) - 1;
    const firstColumn = Math.max(0, upperBound(xs, left) - 1);
    const lastColumn = Math.min(width - 2, lowerBound(xs, right) - 1);
    for (let row = rowStart; row <= rowEnd; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) {
        blockedH[column + row * (width - 1)] = 1;
      }
    }
    const columnStart = upperBound(xs, left);
    const columnEnd = lowerBound(xs, right) - 1;
    const firstRow = Math.max(0, upperBound(ys, top) - 1);
    const lastRow = Math.min(height - 2, lowerBound(ys, bottom) - 1);
    for (let column = columnStart; column <= columnEnd; column++) {
      for (let row = firstRow; row <= lastRow; row++) {
        blockedV[column + row * width] = 1;
      }
    }
  }

  // A horizontal avoid segment is crossed by vertical grid edges; a vertical
  // avoid segment is crossed by horizontal grid edges. Only strict crossings
  // count (touching a shared endpoint does not).
  for (const [a, b] of avoidSegments) {
    if (a.y === b.y) {
      const y = a.y;
      const columnStart = upperBound(xs, Math.min(a.x, b.x));
      const columnEnd = lowerBound(xs, Math.max(a.x, b.x)) - 1;
      const rowStart = upperBound(ys, y) - 1;
      const rowEnd = lowerBound(ys, y) - 1;
      for (let column = columnStart; column <= columnEnd; column++) {
        for (let row = rowStart; row <= rowEnd; row++) {
          if (column >= 0 && column < width && row >= 0 && row < height - 1) {
            avoidV[column + row * width]++;
          }
        }
      }
      const row = ys.indexOf(y);
      if (row >= 0 && row < height) {
        const xMin = Math.min(a.x, b.x) + SHARED_TRUNK_LENGTH;
        const xMax = Math.max(a.x, b.x) - SHARED_TRUNK_LENGTH;
        const firstColumn = Math.max(0, upperBound(xs, xMin) - 1);
        const lastColumn = Math.min(width - 2, lowerBound(xs, xMax) - 1);
        for (let column = firstColumn; column <= lastColumn; column++) {
          const mid = (xs[column] + xs[column + 1]) / 2;
          if (mid > xMin && mid < xMax) overlapH[column + row * (width - 1)]++;
        }
      }
    } else {
      const x = a.x;
      const rowStart = upperBound(ys, Math.min(a.y, b.y));
      const rowEnd = lowerBound(ys, Math.max(a.y, b.y)) - 1;
      const columnStart = upperBound(xs, x) - 1;
      const columnEnd = lowerBound(xs, x) - 1;
      for (let column = columnStart; column <= columnEnd; column++) {
        for (let row = rowStart; row <= rowEnd; row++) {
          if (column >= 0 && column < width - 1 && row >= 0 && row < height) {
            avoidH[column + row * (width - 1)]++;
          }
        }
      }
      const column = xs.indexOf(x);
      if (column >= 0 && column < width) {
        const yMin = Math.min(a.y, b.y) + SHARED_TRUNK_LENGTH;
        const yMax = Math.max(a.y, b.y) - SHARED_TRUNK_LENGTH;
        const firstRow = Math.max(0, upperBound(ys, yMin) - 1);
        const lastRow = Math.min(height - 2, lowerBound(ys, yMax) - 1);
        for (let row = firstRow; row <= lastRow; row++) {
          const mid = (ys[row] + ys[row + 1]) / 2;
          if (mid > yMin && mid < yMax) overlapV[column + row * width]++;
        }
      }
    }
  }
}

/** A* over the precomputed grid, constrained by the port normals at both ends. */
function searchRoute(
  grid: RouteGrid,
  state: RouteScratch,
  costs: {
    turnCost: number;
    crossingCost: number;
    overlapCost: number;
    startDir?: { x: number; y: number };
    endDir?: { x: number; y: number };
  },
): IPointData[] | null {
  const { xs, ys, startColumn, startRow, endColumn, endRow } = grid;
  const width = xs.length;
  const height = ys.length;
  const endX = xs[endColumn];
  const endY = ys[endRow];
  const { blockedH, blockedV, avoidH, avoidV, overlapH, overlapV, distances, previous, stamp, generation, queue } = state;
  const { turnCost, crossingCost, overlapCost, startDir, endDir } = costs;
  const startNode = startRow * width + startColumn;
  const endNode = endRow * width + endColumn;
  const push = (s: number, g: number, f: number) => {
    queue.push({ state: s, g, f });
    let index = queue.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (queue[parent].f <= f) break;
      queue[index] = queue[parent];
      index = parent;
    }
    queue[index] = { state: s, g, f };
  };
  const pop = () => {
    const first = queue[0];
    const last = queue.pop()!;
    if (queue.length) {
      let index = 0;
      while (index * 2 + 1 < queue.length) {
        let child = index * 2 + 1;
        if (child + 1 < queue.length && queue[child + 1].f < queue[child].f) child++;
        if (queue[child].f >= last.f) break;
        queue[index] = queue[child];
        index = child;
      }
      queue[index] = last;
    }
    return first;
  };
  const heuristic = (column: number, row: number) =>
    Math.abs(xs[column] - endX) + Math.abs(ys[row] - endY);
  const costOf = (s: number) => stamp[s] === generation ? distances[s] : Infinity;
  const initial = startNode * 3;
  const relax = (
    fromState: number,
    fromG: number,
    previousAxis: number,
    nextColumn: number,
    nextRow: number,
    axis: number,
    crossings: number,
    overlaps: number,
    distance: number,
  ) => {
    if (startDir && fromState === initial && fromStartDirection(nextColumn, nextRow, startColumn, startRow, startDir)) return;
    const nextState = (nextRow * width + nextColumn) * 3 + axis;
    const score = fromG
      + distance
      + (previousAxis && previousAxis !== axis ? turnCost : 0)
      + crossings * crossingCost
      + overlaps * overlapCost;
    if (score >= costOf(nextState)) return;
    stamp[nextState] = generation;
    distances[nextState] = score;
    previous[nextState] = fromState;
    push(nextState, score, score + heuristic(nextColumn, nextRow));
  };

  stamp[initial] = generation;
  distances[initial] = 0;
  previous[initial] = -1;
  push(initial, 0, heuristic(startColumn, startRow));
  let final = -1;
  while (queue.length) {
    const current = pop();
    if (current.g !== costOf(current.state)) continue;
    const node = Math.floor(current.state / 3);
    if (node === endNode) {
      const fromState = previous[current.state];
      if (endDir && fromState >= 0) {
        const fromNode = Math.floor(fromState / 3);
        const dx = (endColumn - (fromNode % width)) * endDir.x;
        const dy = (endRow - Math.floor(fromNode / width)) * endDir.y;
        if (dx + dy <= 0) continue;
      }
      final = current.state;
      break;
    }
    const column = node % width;
    const row = Math.floor(node / width);
    const previousAxis = current.state % 3;
    const hBase = row * (width - 1);
    const vBase = row * width;
    if (column > 0) {
      const edge = (column - 1) + hBase;
      if (!blockedH[edge]) {
        relax(current.state, current.g, previousAxis, column - 1, row, 1, avoidH[edge], overlapH[edge], Math.abs(xs[column] - xs[column - 1]));
      }
    }
    if (column < width - 1) {
      const edge = column + hBase;
      if (!blockedH[edge]) {
        relax(current.state, current.g, previousAxis, column + 1, row, 1, avoidH[edge], overlapH[edge], Math.abs(xs[column] - xs[column + 1]));
      }
    }
    if (row > 0) {
      const edge = column + (row - 1) * width;
      if (!blockedV[edge]) {
        relax(current.state, current.g, previousAxis, column, row - 1, 2, avoidV[edge], overlapV[edge], Math.abs(ys[row] - ys[row - 1]));
      }
    }
    if (row < height - 1) {
      const edge = column + vBase;
      if (!blockedV[edge]) {
        relax(current.state, current.g, previousAxis, column, row + 1, 2, avoidV[edge], overlapV[edge], Math.abs(ys[row] - ys[row + 1]));
      }
    }
  }
  if (final < 0) return null;
  const points: IPointData[] = [];
  for (let s = final; s >= 0; s = previous[s]) {
    const node = Math.floor(s / 3);
    points.push({ x: xs[node % width], y: ys[Math.floor(node / width)] });
  }
  points.reverse();
  return points.filter((point, index) => {
    if (index === 0 || index === points.length - 1) return true;
    const before = points[index - 1];
    const after = points[index + 1];
    return !((before.x === point.x && point.x === after.x) || (before.y === point.y && point.y === after.y));
  });
}

function fromStartDirection(
  column: number,
  row: number,
  startColumn: number,
  startRow: number,
  startDir: { x: number; y: number },
): boolean {
  const dx = column - startColumn;
  const dy = row - startRow;
  return dx * startDir.x + dy * startDir.y <= 0;
}

/** Whether two segments cross strictly (shared endpoints and touching do not count). */
export function strictlyCross(a: IPointData, b: IPointData, c: IPointData, d: IPointData): boolean {
  const c1 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const c2 = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
  const c3 = (d.x - c.x) * (a.y - c.y) - (d.y - c.y) * (a.x - c.x);
  const c4 = (d.x - c.x) * (b.y - c.y) - (d.y - c.y) * (b.x - c.x);
  if (Math.abs(c1) < 1e-6 || Math.abs(c2) < 1e-6 || Math.abs(c3) < 1e-6 || Math.abs(c4) < 1e-6) return false;
  return (c1 > 0) !== (c2 > 0) && (c3 > 0) !== (c4 > 0);
}

function isWithinTrunk(lo: number, hi: number, start: number, end: number): boolean {
  const min = Math.min(start, end);
  const max = Math.max(start, end);
  return (lo >= min - 1e-6 && hi <= min + SHARED_TRUNK_LENGTH + 1e-6)
    || (lo >= max - SHARED_TRUNK_LENGTH - 1e-6 && hi <= max + 1e-6);
}

/** Weighted cost of a collinear overlap: fixed penalty plus length, so shorter shared trunks win. */
function collinearOverlapCost(
  axis: "x" | "y",
  a: IPointData,
  b: IPointData,
  c: IPointData,
  d: IPointData,
  route: readonly IPointData[],
  other: readonly IPointData[],
): number {
  const lo = Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis]));
  const hi = Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis]));
  const length = hi - lo;
  if (length <= 1e-6) return 0;
  // Shared stems leaving/entering the same port are intentional, not clutter.
  const sharedTrunk = isWithinTrunk(lo, hi, route[0][axis], route[route.length - 1][axis])
    && isWithinTrunk(lo, hi, other[0][axis], other[other.length - 1][axis]);
  return sharedTrunk ? 0 : 3 + length / SHARED_TRUNK_LENGTH;
}

function overlapCost(
  a: IPointData,
  b: IPointData,
  c: IPointData,
  d: IPointData,
  route: readonly IPointData[],
  other: readonly IPointData[],
): number {
  if (a.y === b.y && c.y === d.y && a.y === c.y) return collinearOverlapCost("x", a, b, c, d, route, other);
  if (a.x === b.x && c.x === d.x && a.x === c.x) return collinearOverlapCost("y", a, b, c, d, route, other);
  return 0;
}

function routeBox(points: readonly IPointData[]): RoutingBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Weighted conflicts (crossings + collinear overlaps) between one route and a slice of others. */
function conflictsFrom(
  route: readonly IPointData[],
  routes: readonly (readonly IPointData[])[],
  start: number,
): number {
  let conflicts = 0;
  const boxA = routeBox(route);
  for (let j = start; j < routes.length; j++) {
    const b = routes[j];
    const boxB = routeBox(b);
    if (boxA.x + boxA.width < boxB.x || boxB.x + boxB.width < boxA.x
      || boxA.y + boxA.height < boxB.y || boxB.y + boxB.height < boxA.y) continue;
    for (let ai = 1; ai < route.length; ai++) {
      for (let bi = 1; bi < b.length; bi++) {
        if (strictlyCross(route[ai - 1], route[ai], b[bi - 1], b[bi])) conflicts += 2;
        else conflicts += overlapCost(route[ai - 1], route[ai], b[bi - 1], b[bi], route, b);
      }
    }
  }
  return conflicts;
}

/** Weighted conflicts between one candidate route and existing routes. */
export function routeConflictsWith(
  route: readonly IPointData[],
  others: readonly (readonly IPointData[])[],
): number {
  return conflictsFrom(route, others, 0);
}

/** Total weighted conflict count used to compare batch refinements. */
export function countRouteConflicts(routes: readonly (readonly IPointData[])[]): number {
  let conflicts = 0;
  for (let i = 0; i < routes.length; i++) conflicts += conflictsFrom(routes[i], routes, i + 1);
  return conflicts;
}
