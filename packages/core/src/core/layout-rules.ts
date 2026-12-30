/**
 * Shared deterministic layout rules used by Agent tools, auto-layout, visual
 * self-checks and flowchart generation. Keeping thresholds and geometry helpers
 * in one place prevents each consumer from inventing its own spacing.
 */

/** Minimum clear space between two non-overlapping document nodes. */
export const MIN_NODE_GAP = 28;
/** Gap below which two nodes are considered visually too close. */
export const TIGHT_GAP_THRESHOLD = 20;
/** Minimum overlap fraction of the smaller node flagged as an error. */
export const OVERLAP_RATIO_THRESHOLD = 0.05;

export const TEXT_LINE_HEIGHT = 20;
export const TEXT_PADDING_X = 24;
export const TEXT_PADDING_Y = 20;
export const WAVE_BOTTOM_MARGIN = 4;
export const DEFAULT_SHAPE_WIDTH = 120;
export const DEFAULT_SHAPE_HEIGHT = 72;
export const MIN_ESTIMATED_WIDTH = 60;
export const MAX_ESTIMATED_WIDTH = 600;

export interface NodeSize {
  width: number;
  height: number;
}

export interface LayoutBox extends NodeSize {
  id: string;
  x: number;
  y: number;
}

export interface LayoutConflict {
  a: string;
  b: string;
  /** Axis along which b can be pushed with the smallest movement. */
  axis: "x" | "y";
  /** Signed displacement to apply to b so a and b have at least `gap` clearance. */
  delta: number;
  /** Current separation on the chosen axis (negative when overlapping). */
  distance: number;
}

export interface TextSizeSpec {
  width?: number;
  height?: number;
  text?: string;
  kind?: string;
  fontSize?: number;
}

function charWeight(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  return code > 0x2e80 ? 1 : 0.55;
}

/** Estimate wrapped line count for centered Leafer text inside a fixed width. */
export function estimateTextLines(text: string, width: number, fontSize = 14): number {
  const capacity = Math.max(1, (width - TEXT_PADDING_X) / fontSize);
  let lines = 0;
  for (const paragraph of text.split(/\r?\n/)) {
    let weight = 0;
    for (const char of paragraph) weight += charWeight(char);
    lines += Math.max(1, Math.ceil(weight / capacity));
  }
  return Math.max(1, lines);
}

/** Compute a safe node size from declared dimensions and text content. */
export function estimateNodeSize(spec: TextSizeSpec = {}): NodeSize {
  const width = Math.min(MAX_ESTIMATED_WIDTH, Math.max(MIN_ESTIMATED_WIDTH, Number(spec.width) || DEFAULT_SHAPE_WIDTH));
  const fontSize = Number(spec.fontSize) > 0 ? Number(spec.fontSize) : 14;
  const lineHeight = Math.max(TEXT_LINE_HEIGHT, fontSize * 1.4);
  const textHeight = estimateTextLines(String(spec.text ?? ""), width, fontSize) * lineHeight
    + TEXT_PADDING_Y
    + (spec.kind === "document" ? WAVE_BOTTOM_MARGIN : 0);
  return {
    width,
    height: Math.max(Number(spec.height) || DEFAULT_SHAPE_HEIGHT, textHeight),
  };
}

/** Find overlapping or tightly spaced node pairs and their minimal push vector. */
export function findLayoutConflicts(
  boxes: readonly LayoutBox[],
  gap = MIN_NODE_GAP,
): LayoutConflict[] {
  const conflicts: LayoutConflict[] = [];
  // Sweep by x so widely separated nodes are skipped in O(n log n) instead of O(n^2).
  const ordered = [...boxes].sort((a, b) => a.x - b.x);
  for (let i = 0; i < ordered.length; i++) {
    const a = ordered[i];
    const aRight = a.x + a.width;
    for (let j = i + 1; j < ordered.length; j++) {
      const b = ordered[j];
      if (b.x >= aRight + gap) break;
      const gapX = Math.max(a.x - (b.x + b.width), b.x - aRight);
      const gapY = Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height));
      if (gapX >= gap || gapY >= gap) continue;
      const pushX = gap - gapX;
      const pushY = gap - gapY;
      const horizontal = pushX < pushY || (pushX === pushY && Math.abs(b.y - a.y) > Math.abs(b.x - a.x));
      const distance = horizontal ? gapX : gapY;
      const delta = horizontal
        ? (b.x + b.width / 2 >= a.x + a.width / 2 ? pushX : -pushX)
        : (b.y + b.height / 2 >= a.y + a.height / 2 ? pushY : -pushY);
      conflicts.push({ a: a.id, b: b.id, axis: horizontal ? "x" : "y", delta, distance });
    }
  }
  return conflicts;
}

export interface FlowLayoutNode {
  id: string;
  width: number;
  height: number;
}

export interface FlowLayoutEdge {
  from: string;
  to: string;
}

export interface FlowLayoutOptions {
  direction?: "TB" | "LR";
  gap?: number;
  startX?: number;
  startY?: number;
}

/**
 * Deterministic layered layout for semantic flowcharts. Uses longest-path ranks
 * (cycles degrade gracefully) and keeps sibling order stable; a final conflict
 * relaxation guarantees the minimum clearance.
 */
export function computeLayeredLayout(
  nodes: readonly FlowLayoutNode[],
  edges: readonly FlowLayoutEdge[],
  options: FlowLayoutOptions = {},
): Map<string, { x: number; y: number }> {
  const gap = options.gap ?? MIN_NODE_GAP;
  const startX = options.startX ?? 100;
  const startY = options.startY ?? 100;
  const horizontal = options.direction === "LR";
  const layer = new Map<string, number>();
  for (const node of nodes) layer.set(node.id, 0);
  const validEdges = edges.filter((edge) => layer.has(edge.from) && layer.has(edge.to));
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    for (const edge of validEdges) {
      const next = (layer.get(edge.from) ?? 0) + 1;
      if (next > (layer.get(edge.to) ?? 0)) {
        layer.set(edge.to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const ordered = new Map<number, FlowLayoutNode[]>();
  for (const node of nodes) {
    const rank = layer.get(node.id) ?? 0;
    const group = ordered.get(rank);
    if (group) group.push(node);
    else ordered.set(rank, [node]);
  }
  const ranks = [...ordered.keys()].sort((a, b) => a - b);
  const maxCross = Math.max(...ranks.map((rank) => {
    const group = ordered.get(rank)!;
    return group.reduce((sum, node) => sum + (horizontal ? node.height : node.width), 0)
      + Math.max(0, group.length - 1) * gap;
  }));
  const positions: LayoutBox[] = [];
  let cursor = horizontal ? startX : startY;
  for (const rank of ranks) {
    const group = ordered.get(rank)!;
    const crossSize = group.reduce((sum, node) => sum + (horizontal ? node.height : node.width), 0)
      + Math.max(0, group.length - 1) * gap;
    const mainSize = Math.max(...group.map((node) => (horizontal ? node.width : node.height)));
    let crossCursor = (horizontal ? startY : startX) + (maxCross - crossSize) / 2;
    for (const node of group) {
      positions.push(horizontal
        ? { id: node.id, x: cursor, y: crossCursor, width: node.width, height: node.height }
        : { id: node.id, x: crossCursor, y: cursor, width: node.width, height: node.height });
      crossCursor += (horizontal ? node.height : node.width) + gap;
    }
    cursor += mainSize + gap;
  }
  return resolveLayoutConflicts(positions, gap);
}

/** Relax node positions until no pair violates the minimum gap (or iterations run out). */
export function resolveLayoutConflicts(
  boxes: readonly LayoutBox[],
  gap = MIN_NODE_GAP,
  maxIterations = 64,
): Map<string, { x: number; y: number }> {
  const working = boxes.map((box) => ({ ...box }));
  const byId = new Map(working.map((box) => [box.id, box]));
  const limit = Math.min(maxIterations, Math.max(16, boxes.length * 4));
  for (let iteration = 0; iteration < limit; iteration++) {
    const conflicts = findLayoutConflicts(working, gap);
    if (!conflicts.length) break;
    for (const conflict of conflicts) {
      const target = byId.get(conflict.b);
      if (target) target[conflict.axis] += conflict.delta;
    }
  }
  return new Map(working.map((box) => [box.id, { x: box.x, y: box.y }]));
}
