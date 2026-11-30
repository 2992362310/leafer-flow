export type ConnectorSide = "top" | "right" | "bottom" | "left";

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
 * Pick the side facing `toward`.
 * Keep percent centered so orthogonal routes stay clean (edge percents cause corner hits and mid-segment jogs).
 */
export function chooseAutoPort(bounds: PortBounds, toward: PortPoint): {
  side: ConnectorSide;
  percent: number;
} {
  const side = inferSideFromBounds(bounds, toward);
  return { side, percent: 0.5 };
}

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
