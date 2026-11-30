import type { IPointData } from "leafer";

export interface RoutingBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MAX_OBSTACLES = 40;
const CLEARANCE = 12;
const TURN_COST = 24;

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

export function routeAroundObstacles(start: IPointData, end: IPointData, obstacles: RoutingBounds[]): IPointData[] | null {
  if (obstacles.length > MAX_OBSTACLES) return null;
  const padded = obstacles.map((bounds) => ({
    x: bounds.x - CLEARANCE,
    y: bounds.y - CLEARANCE,
    width: bounds.width + CLEARANCE * 2,
    height: bounds.height + CLEARANCE * 2,
  }));
  const xs = [...new Set([start.x, end.x, ...padded.flatMap((bounds) => [bounds.x, bounds.x + bounds.width])])].sort((a, b) => a - b);
  const ys = [...new Set([start.y, end.y, ...padded.flatMap((bounds) => [bounds.y, bounds.y + bounds.height])])].sort((a, b) => a - b);
  const width = xs.length;
  const startNode = ys.indexOf(start.y) * width + xs.indexOf(start.x);
  const endNode = ys.indexOf(end.y) * width + xs.indexOf(end.x);
  const distances = new Float64Array(width * ys.length * 3).fill(Infinity);
  const previous = new Int32Array(distances.length).fill(-1);
  const queue: Array<{ state: number; score: number }> = [];
  const push = (state: number, score: number) => {
    queue.push({ state, score });
    let index = queue.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (queue[parent].score <= score) break;
      queue[index] = queue[parent];
      index = parent;
    }
    queue[index] = { state, score };
  };
  const pop = () => {
    const first = queue[0];
    const last = queue.pop()!;
    if (queue.length) {
      let index = 0;
      while (index * 2 + 1 < queue.length) {
        let child = index * 2 + 1;
        if (child + 1 < queue.length && queue[child + 1].score < queue[child].score) child++;
        if (queue[child].score >= last.score) break;
        queue[index] = queue[child];
        index = child;
      }
      queue[index] = last;
    }
    return first;
  };
  const initial = startNode * 3;
  distances[initial] = 0;
  push(initial, 0);
  let final = -1;
  while (queue.length) {
    const current = pop();
    if (current.score !== distances[current.state]) continue;
    const node = Math.floor(current.state / 3);
    if (node === endNode) { final = current.state; break; }
    const column = node % width;
    const row = Math.floor(node / width);
    const point = { x: xs[column], y: ys[row] };
    for (const [nextColumn, nextRow, axis] of [[column - 1, row, 1], [column + 1, row, 1], [column, row - 1, 2], [column, row + 1, 2]]) {
      if (nextColumn < 0 || nextColumn >= width || nextRow < 0 || nextRow >= ys.length) continue;
      const next = { x: xs[nextColumn], y: ys[nextRow] };
      if (padded.some((bounds) => intersectsBounds(point, next, bounds))) continue;
      const nextState = (nextRow * width + nextColumn) * 3 + axis;
      const previousAxis = current.state % 3;
      const score = current.score + Math.abs(point.x - next.x) + Math.abs(point.y - next.y)
        + (previousAxis && previousAxis !== axis ? TURN_COST : 0);
      if (score >= distances[nextState]) continue;
      distances[nextState] = score;
      previous[nextState] = current.state;
      push(nextState, score);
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