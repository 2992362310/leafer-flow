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

export type PortUsage = {
  side: ConnectorSide;
  percent: number;
};

/**
 * Pick the side facing `toward` and an anchor position along that side.
 * The percent follows the target position but stays away from corners, and
 * backs off from anchors already used by other connectors on the same node.
 */
export function chooseAutoPort(
  bounds: PortBounds,
  toward: PortPoint,
  usedPorts: PortUsage[] = [],
): { side: ConnectorSide; percent: number } {
  const side = inferSideFromBounds(bounds, toward);
  const preferred = clamp(projectPercentOntoSide(bounds, side, toward), 0.25, 0.75);
  const occupied = usedPorts.filter((port) => port.side === side);
  if (!occupied.length) return { side, percent: preferred };

  const candidates = [
    preferred,
    preferred + 0.16,
    preferred - 0.16,
    preferred + 0.32,
    preferred - 0.32,
  ];
  for (const candidate of candidates) {
    const percent = clamp(candidate, 0.16, 0.84);
    if (!occupied.some((port) => Math.abs(port.percent - percent) < 0.1)) {
      return { side, percent };
    }
  }
  return { side, percent: preferred };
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
