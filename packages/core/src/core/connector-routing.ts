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
}

const DEFAULT_CLEARANCE = 20;
const DEFAULT_MAX_OBSTACLES = 120;
const DEFAULT_MAX_GRID_NODES = 20000;
const DEFAULT_TURN_COST = 48;
const DEFAULT_CROSSING_COST = 900;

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
  if (simpleLength < 240) return 2;
  if (simpleLength < 600) return 3.5;
  return 5;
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

function segmentsCross(a: IPointData, b: IPointData, c: IPointData, d: IPointData): boolean {
  const horizontal = a.y === b.y;
  if (horizontal === (c.y === d.y)) return false;
  const hStart = horizontal ? a : c;
  const hEnd = horizontal ? b : d;
  const vStart = horizontal ? c : a;
  const vEnd = horizontal ? d : b;
  const hx1 = Math.min(hStart.x, hEnd.x);
  const hx2 = Math.max(hStart.x, hEnd.x);
  const vy1 = Math.min(vStart.y, vEnd.y);
  const vy2 = Math.max(vStart.y, vEnd.y);
  return vStart.x > hx1 && vStart.x < hx2 && hStart.y > vy1 && hStart.y < vy2;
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

/** Columns whose x-interval strictly contains value. */
function spanningColumns(xs: number[], value: number): [number, number] {
  const last = xs.length - 2;
  let first = 0;
  let end = last;
  while (first <= last && !(xs[first] < value && xs[first + 1] > value)) first++;
  while (end >= 0 && !(xs[end] < value && xs[end + 1] > value)) end--;
  return [first, end];
}

/** Rows whose y-interval strictly contains value. */
function spanningRows(ys: number[], value: number): [number, number] {
  const last = ys.length - 2;
  let first = 0;
  let end = last;
  while (first <= last && !(ys[first] < value && ys[first + 1] > value)) first++;
  while (end >= 0 && !(ys[end] < value && ys[end + 1] > value)) end--;
  return [first, end];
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
  const turnCost = options.turnCost ?? DEFAULT_TURN_COST;
  const crossingCost = options.crossingCost ?? DEFAULT_CROSSING_COST;
  const avoidSegments = (options.avoidRoutes ?? []).flatMap(axisAlignedSegments);

  // Only nearby obstacles matter. Keep the closest ones so a crowded canvas
  // cannot blow up the grid or silently disable routing.
  const relevant = [...obstacles]
    .sort((a, b) => spanDistance(a, start, end) - spanDistance(b, start, end))
    .slice(0, maxObstacles);
  // An obstacle covering an endpoint makes every outgoing segment illegal.
  // Drop it so a connector can escape nodes that overlap its endpoints.
  const padded = relevant
    .filter((bounds) => {
      const covers = (point: IPointData) =>
        point.x > bounds.x - clearance
        && point.x < bounds.x + bounds.width + clearance
        && point.y > bounds.y - clearance
        && point.y < bounds.y + bounds.height + clearance;
      return !covers(start) && !covers(end);
    })
    .map((bounds) => inflateBounds(bounds, clearance));

  // Include coordinates just outside the endpoints so the route can leave a
  // tightly packed cluster instead of being trapped on the start/end axis.
  const escape = clearance * 2;
  const allX = [start.x, end.x, start.x - escape, start.x + escape, end.x - escape, end.x + escape];
  const allY = [start.y, end.y, start.y - escape, start.y + escape, end.y - escape, end.y + escape];
  for (const bounds of padded) {
    allX.push(bounds.x, bounds.x + bounds.width);
    allY.push(bounds.y, bounds.y + bounds.height);
  }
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
    const criticalX = new Set<number>([startX, endX]);
    const criticalY = new Set<number>([startY, endY]);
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

  const width = xs.length;
  const height = ys.length;
  const startColumn = xs.indexOf(startX);
  const startRow = ys.indexOf(startY);
  const endColumn = xs.indexOf(endX);
  const endRow = ys.indexOf(endY);
  if (startColumn < 0 || startRow < 0 || endColumn < 0 || endRow < 0) return null;

  // Precompute blocked/crossing edge costs once. The search then only reads
  // typed arrays instead of scanning every obstacle and avoid route per edge.
  const blockedH = new Uint8Array(Math.max(0, width - 1) * height);
  const blockedV = new Uint8Array(width * Math.max(0, height - 1));
  const avoidH = new Uint16Array(blockedH.length);
  const avoidV = new Uint16Array(blockedV.length);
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

  for (const [a, b] of avoidSegments) {
    if (a.y === b.y) {
      const [firstColumn, lastColumn] = spanningColumns(xs, a.x);
      const low = Math.min(a.y, b.y);
      const high = Math.max(a.y, b.y);
      const rowStart = upperBound(ys, low);
      const rowEnd = lowerBound(ys, high) - 1;
      for (let row = rowStart; row <= rowEnd; row++) {
        for (let column = firstColumn; column <= lastColumn; column++) {
          if (column >= 0 && column < width - 1) avoidH[column + row * (width - 1)]++;
        }
      }
    } else {
      const [firstRow, lastRow] = spanningRows(ys, a.y);
      const low = Math.min(a.x, b.x);
      const high = Math.max(a.x, b.x);
      const columnStart = upperBound(xs, low);
      const columnEnd = lowerBound(xs, high) - 1;
      for (let column = columnStart; column <= columnEnd; column++) {
        for (let row = firstRow; row <= lastRow; row++) {
          if (row >= 0 && row < height - 1) avoidV[column + row * width]++;
        }
      }
    }
  }

  const startNode = startRow * width + startColumn;
  const endNode = endRow * width + endColumn;
  const stateCount = width * height * 3;
  const distances = new Float64Array(stateCount).fill(Infinity);
  const previous = new Int32Array(stateCount).fill(-1);
  const queue: Array<{ state: number; g: number; f: number }> = [];
  const push = (state: number, g: number, f: number) => {
    queue.push({ state, g, f });
    let index = queue.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (queue[parent].f <= f) break;
      queue[index] = queue[parent];
      index = parent;
    }
    queue[index] = { state, g, f };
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

  const initial = startNode * 3;
  distances[initial] = 0;
  push(initial, 0, heuristic(startColumn, startRow));
  let final = -1;
  while (queue.length) {
    const current = pop();
    if (current.g !== distances[current.state]) continue;
    const node = Math.floor(current.state / 3);
    if (node === endNode) { final = current.state; break; }
    const column = node % width;
    const row = Math.floor(node / width);
    const previousAxis = current.state % 3;
    const neighbors = [
      [column - 1, row, 1, column > 0 ? blockedH[(column - 1) + row * (width - 1)] : 1, column > 0 ? avoidH[(column - 1) + row * (width - 1)] : 0, Math.abs(xs[column] - xs[column - 1])],
      [column + 1, row, 1, column < width - 1 ? blockedH[column + row * (width - 1)] : 1, column < width - 1 ? avoidH[column + row * (width - 1)] : 0, Math.abs(xs[column] - xs[column + 1])],
      [column, row - 1, 2, row > 0 ? blockedV[column + (row - 1) * width] : 1, row > 0 ? avoidV[column + (row - 1) * width] : 0, Math.abs(ys[row] - ys[row - 1])],
      [column, row + 1, 2, row < height - 1 ? blockedV[column + row * width] : 1, row < height - 1 ? avoidV[column + row * width] : 0, Math.abs(ys[row] - ys[row + 1])],
    ] as const;
    for (const [nextColumn, nextRow, axis, blocked, crossings, distance] of neighbors) {
      if (blocked) continue;
      const nextState = (nextRow * width + nextColumn) * 3 + axis;
      const score = current.g
        + distance
        + (previousAxis && previousAxis !== axis ? turnCost : 0)
        + crossings * crossingCost;
      if (score >= distances[nextState]) continue;
      distances[nextState] = score;
      previous[nextState] = current.state;
      push(nextState, score, score + heuristic(nextColumn, nextRow));
    }
  }
  if (final < 0) return null;
  const points: IPointData[] = [];
  for (let state = final; state >= 0; state = previous[state]) {
    const node = Math.floor(state / 3);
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
