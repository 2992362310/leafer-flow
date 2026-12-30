import type { IPointData } from "leafer";

/** Midpoint along a polyline by arc length; used to park connector labels. */
export function polylineMidpoint(points: readonly IPointData[]): IPointData | null {
  if (points.length < 2) return null;

  let totalLength = 0;
  const segmentLengths: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const length = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    segmentLengths.push(length);
    totalLength += length;
  }

  if (totalLength === 0) return { ...points[Math.floor(points.length / 2)] };

  const halfLength = totalLength / 2;
  let accumulated = 0;
  for (let i = 0; i < segmentLengths.length; i++) {
    const segmentLength = segmentLengths[i];
    if (accumulated + segmentLength >= halfLength) {
      const t = segmentLength > 0 ? (halfLength - accumulated) / segmentLength : 0;
      return {
        x: points[i].x + t * (points[i + 1].x - points[i].x),
        y: points[i].y + t * (points[i + 1].y - points[i].y),
      };
    }
    accumulated += segmentLength;
  }

  return { ...points[points.length - 1] };
}

export function sampleQuadratic(
  from: IPointData,
  control: IPointData,
  to: IPointData,
  segments = 24,
): IPointData[] {
  const points: IPointData[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const u = 1 - t;
    points.push({
      x: u * u * from.x + 2 * u * t * control.x + t * t * to.x,
      y: u * u * from.y + 2 * u * t * control.y + t * t * to.y,
    });
  }
  return points;
}

/** Catmull-Rom spline through the supplied points, sampled into a dense polyline. */
export function sampleCatmullRom(points: IPointData[], segmentsPerSpan = 10): IPointData[] {
  if (points.length < 3) return points.map((point) => ({ ...point }));
  const result: IPointData[] = [{ ...points[0] }];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    for (let step = 1; step <= segmentsPerSpan; step++) {
      const t = step / segmentsPerSpan;
      const t2 = t * t;
      const t3 = t2 * t;
      result.push({
        x: 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t
          + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2
          + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y: 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t
          + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2
          + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      });
    }
  }
  return result;
}

/**
 * Round every corner of a polyline into a quadratic bezier and sample it.
 * Used for the "smooth" route type where a plain polyline would look harsh.
 */
export function sampleRoundedPolyline(points: IPointData[], radius: number): IPointData[] {
  if (points.length < 3 || radius <= 0) return points.map((point) => ({ ...point }));
  const result: IPointData[] = [{ ...points[0] }];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const cur = points[i];
    const next = points[i + 1];
    const v1 = { x: cur.x - prev.x, y: cur.y - prev.y };
    const v2 = { x: next.x - cur.x, y: next.y - cur.y };
    const len1 = Math.hypot(v1.x, v1.y);
    const len2 = Math.hypot(v2.x, v2.y);
    if (!len1 || !len2) continue;
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const enter = { x: cur.x - (v1.x / len1) * r, y: cur.y - (v1.y / len1) * r };
    const exit = { x: cur.x + (v2.x / len2) * r, y: cur.y + (v2.y / len2) * r };
    result.push(enter, ...sampleQuadratic(enter, cur, exit, 6).slice(1));
  }
  result.push({ ...points[points.length - 1] });
  return result;
}

/**
 * Build a circular-looking arc through two endpoints. The arc bulges
 * perpendicular to the chord, on the side that matches the outgoing port.
 */
export function arcControlPoint(
  from: IPointData,
  to: IPointData,
  portNormal: IPointData,
  bulgeRatio = 0.28,
  maxBulge = 180,
): IPointData {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy) || 1;
  const perpendicular = { x: -dy / distance, y: dx / distance };
  const bulge = Math.min(Math.max(distance * bulgeRatio, 20), maxBulge);
  const sign = perpendicular.x * portNormal.x + perpendicular.y * portNormal.y >= 0 ? 1 : -1;
  return {
    x: (from.x + to.x) / 2 + perpendicular.x * bulge * sign,
    y: (from.y + to.y) / 2 + perpendicular.y * bulge * sign,
  };
}
