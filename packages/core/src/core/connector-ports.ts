export type ConnectorSide = "top" | "right" | "bottom" | "left";

export type ConnectorPort = {
  side: ConnectorSide;
  percent: number;
};

export const DEFAULT_PORT_GRID_STEP = 0.25;
let portGridStep = DEFAULT_PORT_GRID_STEP;

/** Configure how finely explicit connector anchors may be placed along an edge. */
export function setConnectorPortGridStep(step?: number): void {
  if (step === undefined || !Number.isFinite(step) || step <= 0) {
    portGridStep = DEFAULT_PORT_GRID_STEP;
    return;
  }
  portGridStep = clamp(step, 0.05, 0.5);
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
