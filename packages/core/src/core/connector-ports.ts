import { inflateBounds, segmentCrossesBounds, type RoutingBounds } from "./connector-routing";

export type ConnectorSide = "top" | "right" | "bottom" | "left";

export type ConnectorPort = {
  side: ConnectorSide;
  percent: number;
};

export const DEFAULT_PORT_GRID_STEP = 0.25;
export const CONNECTOR_PORT_GRID_CHANGED_EVENT = "leafer-flow:connector-port-grid-changed";
let portGridStep = DEFAULT_PORT_GRID_STEP;

/** Configure how finely explicit connector anchors may be placed along an edge. */
export function setConnectorPortGridStep(step?: number): void {
  if (step === undefined || !Number.isFinite(step) || step <= 0) {
    portGridStep = DEFAULT_PORT_GRID_STEP;
  } else {
    portGridStep = clamp(step, 0.05, 0.5);
  }
  if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(CONNECTOR_PORT_GRID_CHANGED_EVENT, { detail: { step: portGridStep } }),
    );
  }
}

export function getConnectorPortGridStep(): number {
  return portGridStep;
}

export type PortBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type PortPoint = {
  x: number;
  y: number;
};

/**
 * Pick the side facing `toward` and an anchor position along that side.
 * The percent follows the target position but stays away from corners, then
 * snaps to a coarse 0.25 grid so connectors with similar directions land on
 * the same shared connection point and parallel routes stay aligned.
 */
export function chooseAutoPort(
  bounds: PortBounds,
  toward: PortPoint,
  gridStep = portGridStep,
): ConnectorPort {
  const side = inferSideFromBounds(bounds, toward);
  const step = clamp(gridStep, 0.05, 0.5);
  const edgeMargin = step;
  const raw = clamp(projectPercentOntoSide(bounds, side, toward), edgeMargin, 1 - edgeMargin);
  return { side, percent: clamp(Math.round(raw / step) * step, edgeMargin, 1 - edgeMargin) };
}

export type BestPortPairOptions = {
  /** Candidate grid; defaults to the configured connector port grid. */
  gridStep?: number;
  /** Distance outside the node before the probe route turns. */
  padding?: number;
  /** Rectangles the route should avoid, in the same coordinate space as bounds. */
  obstacles?: readonly RoutingBounds[];
  /** Existing connector polylines; probe crossings are penalized. */
  avoidRoutes?: readonly (readonly PortPoint[])[];
  /** Previously resolved ports; a small bonus keeps endpoints from jittering. */
  preferred?: { from?: ConnectorPort; to?: ConnectorPort };
  /** Ports already used by other connectors on the same endpoints; soft bonus keeps a shared trunk. */
  sharedPorts?: { from?: readonly ConnectorPort[]; to?: readonly ConnectorPort[] };
  /** Restrict the from endpoint to these percents (e.g. [0.5] for diamonds). */
  fromPercents?: readonly number[];
  /** Restrict the to endpoint to these percents. */
  toPercents?: readonly number[];
  /** Restrict the from endpoint to these sides (e.g. an explicit port). */
  fromSides?: readonly ConnectorSide[];
  /** Restrict the to endpoint to these sides. */
  toSides?: readonly ConnectorSide[];
};

const SIDE_VECTORS: Record<ConnectorSide, PortPoint> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};
const BEST_PORT_SIDES: ConnectorSide[] = ["right", "bottom", "left", "top"];
const MAX_PERCENT_CANDIDATES = 5;
const MAX_DETAILED_CANDIDATES = 18;
const BEST_PORT_HUG_MARGIN = 8;

/**
 * Choose a pair of endpoints for two nodes by scoring all side/percent
 * candidates together. `chooseAutoPort` only looks at the vector to the other
 * centre; this also accounts for route length, turn shape, obstacles and
 * existing connector lanes while keeping anchors on the shared port grid.
 */
export function chooseBestPortPair(
  fromBounds: PortBounds,
  toBounds: PortBounds,
  options: BestPortPairOptions = {},
): { from: ConnectorPort; to: ConnectorPort } {
  const step = clamp(options.gridStep ?? portGridStep, 0.05, 0.5);
  const padding = Math.max(0, options.padding ?? 0);
  const fromPercents = normalizePercentCandidates(options.fromPercents, step);
  const toPercents = normalizePercentCandidates(options.toPercents, step);
  const fromSides = options.fromSides?.length ? options.fromSides : BEST_PORT_SIDES;
  const toSides = options.toSides?.length ? options.toSides : BEST_PORT_SIDES;
  const fromCenter = getBoundsCenter(fromBounds);
  const toCenter = getBoundsCenter(toBounds);
  const preferredFrom = options.preferred?.from ?? {
    side: inferSideFromBounds(fromBounds, toCenter),
    percent: nearestCenterPercent(fromPercents),
  };
  const preferredTo = options.preferred?.to ?? {
    side: inferSideFromBounds(toBounds, fromCenter),
    percent: nearestCenterPercent(toPercents),
  };
  const obstacles = (options.obstacles ?? []).map((bounds) => inflateBounds(bounds, BEST_PORT_HUG_MARGIN));
  const avoidRoutes = options.avoidRoutes ?? [];

  type Candidate = {
    from: ConnectorPort;
    to: ConnectorPort;
    path: PortPoint[];
    score: number;
  };

  const candidates: Candidate[] = [];
  for (const fromSide of fromSides) {
    const fromDir = SIDE_VECTORS[fromSide];
    for (const fromPercent of fromPercents) {
      const fromPort = { side: fromSide, percent: fromPercent };
      const start = getPortPoint(fromBounds, fromPort);
      const fromPad = { x: start.x + fromDir.x * padding, y: start.y + fromDir.y * padding };
      for (const toSide of toSides) {
        const toDir = SIDE_VECTORS[toSide];
        for (const toPercent of toPercents) {
          const toPort = { side: toSide, percent: toPercent };
          const end = getPortPoint(toBounds, toPort);
          const toPad = { x: end.x + toDir.x * padding, y: end.y + toDir.y * padding };
          const path = orthogonalProbe(fromPad, toPad, fromDir.x !== 0);
          const obstaclePenalty = obstacles.length > 0 && probeCrossesObstacles(path, obstacles)
            ? 900
            : 0;
          const score = obstaclePenalty + scorePortPair(
            fromPort, toPort, fromDir, toDir, fromCenter, toCenter,
            fromPad, toPad, preferredFrom, preferredTo,
          );
          candidates.push({ from: fromPort, to: toPort, path, score });
        }
      }
    }
  }

  candidates.sort((a, b) => a.score - b.score);
  let best = candidates[0];
  let bestScore = Infinity;
  const sharedFrom = options.sharedPorts?.from ?? [];
  const sharedTo = options.sharedPorts?.to ?? [];
  for (const candidate of candidates.slice(0, MAX_DETAILED_CANDIDATES)) {
    let score = candidate.score;
    if (avoidRoutes.length > 0) score += countRouteCrossings(candidate.path, avoidRoutes) * 420;
    if (sharedFrom.some((port) => nearPort(port, candidate.from))) score -= 60;
    if (sharedTo.some((port) => nearPort(port, candidate.to))) score -= 60;
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return { from: best.from, to: best.to };
}

function normalizePercentCandidates(input: readonly number[] | undefined, step: number): number[] {
  if (!input || input.length === 0) return buildPercentCandidates(step);
  const unique = [...new Set(input.map((value) => clamp(value, 0, 1)))];
  return unique.length > 0 ? unique : buildPercentCandidates(step);
}

function buildPercentCandidates(step: number): number[] {
  const max = 1 - step;
  const raw: number[] = [];
  for (let value = step; value <= max + 1e-6; value += step) {
    raw.push(clamp(Math.round(value / step) * step, step, max));
  }
  if (raw.length === 0 || raw[raw.length - 1] < max - 1e-6) raw.push(max);
  const unique = [...new Set(raw.map((value) => Number(value.toFixed(4))))];
  if (unique.length <= MAX_PERCENT_CANDIDATES) return unique;
  return Array.from({ length: MAX_PERCENT_CANDIDATES }, (_, index) => {
    const value = step + (max - step) * index / (MAX_PERCENT_CANDIDATES - 1);
    return clamp(Number((Math.round(value / step) * step).toFixed(4)), step, max);
  });
}

function getPortPoint(bounds: PortBounds, port: ConnectorPort): PortPoint {
  if (port.side === "left") return { x: bounds.x, y: bounds.y + bounds.height * port.percent };
  if (port.side === "right") {
    return { x: bounds.x + bounds.width, y: bounds.y + bounds.height * port.percent };
  }
  if (port.side === "top") return { x: bounds.x + bounds.width * port.percent, y: bounds.y };
  return { x: bounds.x + bounds.width * port.percent, y: bounds.y + bounds.height };
}

/** Bounding-box prefilter avoids Liang–Barsky on the far majority of obstacles. */
function probeCrossesObstacles(path: readonly PortPoint[], obstacles: readonly RoutingBounds[]): boolean {
  const minX = Math.min(path[0].x, path[1].x, path[2].x);
  const maxX = Math.max(path[0].x, path[1].x, path[2].x);
  const minY = Math.min(path[0].y, path[1].y, path[2].y);
  const maxY = Math.max(path[0].y, path[1].y, path[2].y);
  for (const bounds of obstacles) {
    if (bounds.x >= maxX || bounds.x + bounds.width <= minX
      || bounds.y >= maxY || bounds.y + bounds.height <= minY) continue;
    if (segmentCrossesBounds(path[0], path[1], bounds)
      || segmentCrossesBounds(path[1], path[2], bounds)) return true;
  }
  return false;
}

function scorePortPair(
  fromPort: ConnectorPort,
  toPort: ConnectorPort,
  fromDir: PortPoint,
  toDir: PortPoint,
  fromCenter: PortPoint,
  toCenter: PortPoint,
  fromPad: PortPoint,
  toPad: PortPoint,
  preferredFrom: ConnectorPort,
  preferredTo: ConnectorPort,
): number {
  const fromFacing = dot(fromDir, unitVector(toCenter.x - fromCenter.x, toCenter.y - fromCenter.y));
  const toFacing = dot(toDir, unitVector(fromCenter.x - toCenter.x, fromCenter.y - toCenter.y));
  const normalDot = dot(fromDir, toDir);
  const turn = normalDot < 0 ? 0 : normalDot > 0 ? 110 : 55;
  const length = Math.abs(toPad.x - fromPad.x) + Math.abs(toPad.y - fromPad.y);
  const stable = (samePort(fromPort, preferredFrom) ? -2 : 0) + (samePort(toPort, preferredTo) ? -2 : 0);
  // Center-aligned anchors are the natural default for facing nodes; keep the
  // bias small so real length, obstacle and route-crossing costs still win.
  const centerBias = (Math.abs(fromPort.percent - 0.5) + Math.abs(toPort.percent - 0.5)) * 12;
  return (1 - fromFacing) * 95 + (1 - toFacing) * 95 + turn + length + stable + centerBias;
}

function nearestCenterPercent(percents: readonly number[]): number {
  return percents.reduce(
    (best, value) => Math.abs(value - 0.5) < Math.abs(best - 0.5) ? value : best,
    percents[0],
  );
}

function orthogonalProbe(from: PortPoint, to: PortPoint, fromHorizontal: boolean): PortPoint[] {
  const corner = fromHorizontal ? { x: to.x, y: from.y } : { x: from.x, y: to.y };
  return [from, corner, to];
}

function countRouteCrossings(path: readonly PortPoint[], routes: readonly (readonly PortPoint[])[]): number {
  let crossings = 0;
  for (let index = 1; index < path.length; index++) {
    for (const route of routes) {
      for (let routeIndex = 1; routeIndex < route.length; routeIndex++) {
        if (segmentsCross(path[index - 1], path[index], route[routeIndex - 1], route[routeIndex])) {
          crossings++;
        }
      }
    }
  }
  return crossings;
}

function segmentsCross(a: PortPoint, b: PortPoint, c: PortPoint, d: PortPoint): boolean {
  const c1 = cross(a, b, c);
  const c2 = cross(a, b, d);
  const c3 = cross(c, d, a);
  const c4 = cross(c, d, b);
  if (Math.abs(c1) < 1e-6 || Math.abs(c2) < 1e-6 || Math.abs(c3) < 1e-6 || Math.abs(c4) < 1e-6) {
    return false;
  }
  return (c1 > 0) !== (c2 > 0) && (c3 > 0) !== (c4 > 0);
}

function cross(a: PortPoint, b: PortPoint, c: PortPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function unitVector(x: number, y: number): PortPoint {
  const length = Math.hypot(x, y);
  return length > 0 ? { x: x / length, y: y / length } : { x: 0, y: 0 };
}

function dot(a: PortPoint, b: PortPoint): number {
  return a.x * b.x + a.y * b.y;
}

function samePort(a: ConnectorPort, b: ConnectorPort): boolean {
  return a.side === b.side && Math.abs(a.percent - b.percent) < 1e-6;
}

function nearPort(a: ConnectorPort, b: ConnectorPort): boolean {
  return a.side === b.side && Math.abs(a.percent - b.percent) < 0.08;
}

/** Kept for compatibility; default grid for shared connection points. */
export const PORT_GRID_STEP = DEFAULT_PORT_GRID_STEP;

export function inferSideFromBounds(bounds: PortBounds, toward: PortPoint): ConnectorSide {
  return inferSideByVector(getBoundsCenter(bounds), toward);
}

export function projectPercentOntoSide(
  bounds: PortBounds,
  side: ConnectorSide,
  toward: PortPoint,
): number {
  if (side === "left" || side === "right") {
    if (bounds.height <= 0) return 0.5;
    return clamp((toward.y - bounds.y) / bounds.height, 0, 1);
  }
  if (bounds.width <= 0) return 0.5;
  return clamp((toward.x - bounds.x) / bounds.width, 0, 1);
}

export function inferSideByVector(from: PortPoint, to: PortPoint): ConnectorSide {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "bottom" : "top";
}

function getBoundsCenter(bounds: PortBounds): PortPoint {
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}
