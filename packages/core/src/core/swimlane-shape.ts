/**
 * Swimlane (泳道) container: a Group whose generated child visuals divide the
 * area into titled lanes. Visuals are real document children tagged with a
 * `swimlaneRole` attribute so layout can be recomputed on resize and lane
 * titles stay editable document nodes.
 *
 * Persistence: the element's leafer tag is "Swimlane", which resolves the
 * document node type of the same name (fresh-drawn elements take their type
 * from the runtime tag). Render/hydrate/read live in builtin-node-types.
 */
import { Group, Rect, Text, UICreator, type IUI } from "leafer";

export type SwimlaneDirection = "x" | "y";

/** Serialized attributes on the swimlane group (custom attrs serialize via leafer). */
export const SWIMLANE_DIRECTION_ATTR = "swimlaneDirection";
export const SWIMLANE_HEADER_SIZE_ATTR = "swimlaneHeaderSize";
export const SWIMLANE_LANE_COUNT_ATTR = "swimlaneLaneCount";
/** Attribute marking a generated visual child and its role in the layout. */
export const SWIMLANE_ROLE_ATTR = "swimlaneRole";

export type SwimlaneRole = "frame" | "lane-body" | "lane-title" | "lane-label";

export const SWIMLANE_DEFAULT_HEADER_SIZE = 32;
export const SWIMLANE_DEFAULT_LANES = 3;
export const SWIMLANE_MIN_SIZE = 120;

const LANE_FILLS = ["#ffffff", "#f1f5f9"];
const TITLE_FILL = "#e0e7ff";
const TITLE_TEXT_FILL = "#3730a3";
const OUTLINE_STROKE = "#6366f1";

/** Custom leafer tag so fresh-drawn elements persist with type "Swimlane". */
export class Swimlane extends Group { }

// Leafer resolves tags via prototype.__tag, defined as a getter-only accessor
// on ancestor prototypes (assignment throws in strict mode); subclasses
// override it with their own getter, so mirror that pattern here.
Object.defineProperty(Swimlane.prototype, "__tag", {
  get: () => "Swimlane",
  configurable: true,
});
const swimlaneRegistrationKey = "__leaferFlowRegisteredSwimlane";
const registry = globalThis as typeof globalThis & Record<string, unknown>;
if (!registry[swimlaneRegistrationKey]) {
  UICreator.register(Swimlane);
  registry[swimlaneRegistrationKey] = true;
}

interface SwimlaneVisualOptions {
  width: number;
  height: number;
  laneCount: number;
  direction: SwimlaneDirection;
  headerSize: number;
  /** Outline color override (tool palette). */
  stroke?: string;
}

/**
 * Build the swimlane visual children (frame, lane bodies, title bands, labels).
 * Geometry is computed for the given size; lane titles are Text children so
 * they persist (and can be renamed) like any document node.
 */
export function createSwimlaneVisuals(options: SwimlaneVisualOptions): IUI[] {
  const { width, height, laneCount, direction, headerSize } = options;
  const outline = options.stroke ?? OUTLINE_STROKE;
  const laneSpan = direction === "x"
    ? Math.max((width - headerSize) / laneCount, 8)
    : Math.max((height - headerSize) / laneCount, 8);

  const visuals: IUI[] = [
    new Rect({
      [SWIMLANE_ROLE_ATTR]: "frame",
      editable: false,
      width,
      height,
      fill: "#f8fafc",
      stroke: outline,
      strokeWidth: 1.5,
      cornerRadius: 4,
    }),
  ];

  for (let index = 0; index < laneCount; index += 1) {
    const offset = headerSize + index * laneSpan;
    const body = direction === "x"
      ? { x: offset, y: headerSize, width: laneSpan, height: Math.max(height - headerSize, 8) }
      : { x: headerSize, y: offset, width: Math.max(width - headerSize, 8), height: laneSpan };
    const title = direction === "x"
      ? { x: offset, y: 0, width: laneSpan, height: headerSize }
      : { x: 0, y: offset, width: headerSize, height: laneSpan };

    visuals.push(
      new Rect({
        [SWIMLANE_ROLE_ATTR]: "lane-body",
        editable: false,
        ...body,
        fill: LANE_FILLS[index % LANE_FILLS.length],
        stroke: outline,
        strokeWidth: 1,
      }),
      new Rect({
        [SWIMLANE_ROLE_ATTR]: "lane-title",
        editable: false,
        ...title,
        fill: TITLE_FILL,
        stroke: outline,
        strokeWidth: 1,
      }),
      new Text({
        [SWIMLANE_ROLE_ATTR]: "lane-label",
        editable: false,
        x: title.x,
        y: title.y,
        width: title.width,
        height: title.height,
        text: `泳道 ${index + 1}`,
        fontSize: 12,
        fontWeight: "bold",
        fill: TITLE_TEXT_FILL,
        textAlign: "center",
        verticalAlign: "middle",
      }),
    );
  }

  return visuals;
}

/** Read the swimlane layout attributes with fixed defaults. */
export function getSwimlaneLayoutAttrs(group: IUI): {
  direction: SwimlaneDirection;
  headerSize: number;
  laneCount: number;
} {
  const attrs = group as unknown as Record<string, unknown>;
  const direction = attrs[SWIMLANE_DIRECTION_ATTR] === "y" ? "y" : "x";
  const headerSize = typeof attrs[SWIMLANE_HEADER_SIZE_ATTR] === "number"
    ? Math.max(attrs[SWIMLANE_HEADER_SIZE_ATTR] as number, 16)
    : SWIMLANE_DEFAULT_HEADER_SIZE;
  const laneCount = typeof attrs[SWIMLANE_LANE_COUNT_ATTR] === "number"
    ? Math.min(12, Math.max(1, Math.round(attrs[SWIMLANE_LANE_COUNT_ATTR] as number)))
    : SWIMLANE_DEFAULT_LANES;
  return { direction, headerSize, laneCount };
}

function childrenByRole(group: IUI): Record<string, IUI[]> {
  const grouped: Record<string, IUI[]> = { frame: [], "lane-body": [], "lane-title": [], "lane-label": [] };
  const children = (group as unknown as { children?: IUI[] }).children ?? [];
  for (const child of children) {
    const role = (child as unknown as Record<string, unknown>)[SWIMLANE_ROLE_ATTR];
    if (typeof role === "string" && grouped[role]) grouped[role].push(child);
  }
  return grouped;
}

/**
 * Reposition the swimlane visuals for the group's current size. Safe to call
 * repeatedly (draw-time updates, canvas resize via hydrate listener).
 */
export function getSwimlaneZone(group: IUI, point: { x: number; y: number }): number {
  const width = Math.max(Number((group as unknown as { width?: number }).width) || SWIMLANE_MIN_SIZE, 1);
  const height = Math.max(Number((group as unknown as { height?: number }).height) || SWIMLANE_MIN_SIZE, 1);
  const { direction, headerSize, laneCount } = getSwimlaneLayoutAttrs(group);
  const bounds = group.getBounds("box", "world");
  const localX = point.x - bounds.x;
  const localY = point.y - bounds.y;

  if (direction === "x") {
    const laneSpan = Math.max((width - headerSize) / laneCount, 1);
    return Math.min(laneCount - 1, Math.max(0, Math.floor((localX - headerSize) / laneSpan)));
  }

  const laneSpan = Math.max((height - headerSize) / laneCount, 1);
  return Math.min(laneCount - 1, Math.max(0, Math.floor((localY - headerSize) / laneSpan)));
}

export function getSwimlaneZoneBounds(group: IUI, zone: number): { x: number; y: number; width: number; height: number } {
  const width = Math.max(Number((group as unknown as { width?: number }).width) || SWIMLANE_MIN_SIZE, 1);
  const height = Math.max(Number((group as unknown as { height?: number }).height) || SWIMLANE_MIN_SIZE, 1);
  const { direction, headerSize, laneCount } = getSwimlaneLayoutAttrs(group);
  const bounds = group.getBounds("box", "world");

  if (direction === "x") {
    const laneSpan = (width - headerSize) / laneCount;
    return {
      x: bounds.x + headerSize + zone * laneSpan,
      y: bounds.y + headerSize,
      width: laneSpan,
      height: Math.max(height - headerSize, 1),
    };
  }

  const laneSpan = (height - headerSize) / laneCount;
  return {
    x: bounds.x + headerSize,
    y: bounds.y + headerSize + zone * laneSpan,
    width: Math.max(width - headerSize, 1),
    height: laneSpan,
  };
}

export function rebuildSwimlaneVisuals(group: IUI): void {
  const children = (group as unknown as { children?: IUI[] }).children ?? [];
  for (const child of [...children]) {
    if (typeof (child as unknown as Record<string, unknown>)[SWIMLANE_ROLE_ATTR] === "string") {
      child.remove();
    }
  }
  const attrs = group as unknown as Record<string, unknown>;
  const width = Number((group as unknown as { width?: number }).width) || SWIMLANE_MIN_SIZE;
  const height = Number((group as unknown as { height?: number }).height) || SWIMLANE_MIN_SIZE;
  const direction = attrs[SWIMLANE_DIRECTION_ATTR] === "y" ? "y" : "x";
  const headerSize = typeof attrs[SWIMLANE_HEADER_SIZE_ATTR] === "number"
    ? Math.max(attrs[SWIMLANE_HEADER_SIZE_ATTR] as number, 16)
    : SWIMLANE_DEFAULT_HEADER_SIZE;
  const laneCount = typeof attrs[SWIMLANE_LANE_COUNT_ATTR] === "number"
    ? Math.min(12, Math.max(1, Math.round(attrs[SWIMLANE_LANE_COUNT_ATTR] as number)))
    : SWIMLANE_DEFAULT_LANES;
  const stroke = typeof attrs.stroke === "string" ? attrs.stroke : undefined;
  (group as unknown as { add: (items: IUI[]) => void }).add(createSwimlaneVisuals({
    width,
    height,
    laneCount,
    direction,
    headerSize,
    stroke,
  }));
}

export function layoutSwimlane(group: IUI): void {
  const width = Number((group as unknown as { width?: number }).width) || SWIMLANE_MIN_SIZE;
  const height = Number((group as unknown as { height?: number }).height) || SWIMLANE_MIN_SIZE;
  const { direction, headerSize, laneCount: configuredLaneCount } = getSwimlaneLayoutAttrs(group);
  const { frame, "lane-body": bodies, "lane-title": titles, "lane-label": labels } = childrenByRole(group);
  let laneCount = configuredLaneCount;
  const visualsExist = bodies.length + titles.length + labels.length;
  if (visualsExist && laneCount !== bodies.length) {
    laneCount = Math.max(bodies.length, titles.length, labels.length);
  }
  if (!laneCount) return;

  const laneSpan = direction === "x"
    ? Math.max((width - headerSize) / laneCount, 8)
    : Math.max((height - headerSize) / laneCount, 8);

  if (frame[0]) {
    (frame[0] as unknown as { width: number; height: number }).width = width;
    (frame[0] as unknown as { width: number; height: number }).height = height;
  }

  for (let index = 0; index < laneCount; index += 1) {
    const offset = headerSize + index * laneSpan;
    const body = bodies[index] as (IUI & Record<string, number>) | undefined;
    const title = titles[index] as (IUI & Record<string, number>) | undefined;
    const label = labels[index] as (IUI & Record<string, number>) | undefined;
    if (body) {
      if (direction === "x") Object.assign(body, { x: offset, y: headerSize, width: laneSpan, height: Math.max(height - headerSize, 8) });
      else Object.assign(body, { x: headerSize, y: offset, width: Math.max(width - headerSize, 8), height: laneSpan });
    }
    if (title) {
      if (direction === "x") Object.assign(title, { x: offset, y: 0, width: laneSpan, height: headerSize });
      else Object.assign(title, { x: 0, y: offset, width: headerSize, height: laneSpan });
    }
    if (title && label) {
      Object.assign(label, { x: title.x, y: title.y, width: title.width, height: title.height });
    }
  }
}
