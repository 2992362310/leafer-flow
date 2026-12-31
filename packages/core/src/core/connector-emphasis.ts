import type { App, IUI } from "leafer";
import type { DocumentEdge } from "../document/model";
import { Connector } from "./connector";
import { isInternalEditorElement } from "../utils/selection";
import { WHITEBOARD } from "./whiteboard-palette";

export type ConnectorEmphasisMode = "dynamic" | "all";

/** Opacity levels for the quiet-by-default, lineage-on-focus display model. */
export const EMPHASIS_OPACITY = {
  idleConnector: 0.65,
  idleNode: 1,
  importantConnector: 0.85,
  dimNode: 0.8,
  focusNode: 1,
  focusConnector: 1,
  unfocusedNode: 0.24,
  unfocusedConnector: 0.14,
} as const;

const FOCUS_CONNECTOR_STROKE_WIDTH = 2.25;

export interface EmphasisIndex {
  getEdgeIdsForNode(id: string): readonly string[];
  getEdge(id: string): DocumentEdge | undefined;
  getNode?(id: string): { node?: { label?: { edgeId: string } } } | undefined;
  /** Document ids explicitly marked as primary (selected or flagged in data). */
  getImportantNodeIds?(): readonly string[];
}

export interface EmphasisRenderer {
  getId(element: IUI): string;
  /** Document-node children only; visual sub-elements must never receive emphasis opacity. */
  getDocumentChildren?(element: IUI): IUI[];
  getConnector?(id: string): Connector | undefined;
}

export interface EmphasisOptions {
  mode?: ConnectorEmphasisMode;
  /** Hovered or selected element; enables lineage focus. */
  focusId?: string;
  /** Selected/hovered elements; unions their lineages (takes precedence over focusId). */
  focusIds?: readonly string[];
  /** Explicitly important document ids (usually the current selection). */
  importantIds?: readonly string[];
  maxDepth?: number;
  maxNodes?: number;
}

type Snapshot = { opacity?: unknown; stroke?: unknown; strokeWidth?: unknown };
type EmphasisState = { originals: Map<IUI, Snapshot>; applied: Map<IUI, Snapshot> };
const states = new WeakMap<App, EmphasisState>();

function endpointNodeId(endpoint: DocumentEdge["from"]): string | undefined {
  return "nodeId" in endpoint ? endpoint.nodeId : undefined;
}

/**
 * Bidirectional BFS along document edges: returns every element on the
 * upstream/downstream lineage of `startId` (node OR edge) within bounded depth and size.
 */
export function computeLineage(
  index: EmphasisIndex,
  startId: string | readonly string[],
  maxDepth = 4,
  maxNodes = 64,
): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  const queue: Array<{ id: string; depth: number }> = [];
  for (const id of typeof startId === "string" ? [startId] : startId) {
    if (!id || nodes.size >= maxNodes) continue;
    const directEdge = index.getEdge(id);
    const labelEdgeId = !directEdge ? index.getNode?.(id)?.node?.label?.edgeId : undefined;
    const startEdgeId = directEdge ? id : labelEdgeId;
    const startEdge = directEdge ?? (startEdgeId ? index.getEdge(startEdgeId) : undefined);
    if (startEdge && startEdgeId) {
      if (edges.has(startEdgeId)) continue;
      edges.add(startEdgeId);
      for (const next of [endpointNodeId(startEdge.from), endpointNodeId(startEdge.to)]) {
        if (next && !nodes.has(next) && nodes.size < maxNodes) {
          nodes.add(next);
          queue.push({ id: next, depth: 0 });
        }
      }
    } else if (!nodes.has(id)) {
      nodes.add(id);
      queue.push({ id, depth: 0 });
    }
  }
  for (let head = 0; head < queue.length && nodes.size < maxNodes; head++) {
    const { id, depth } = queue[head];
    if (depth >= maxDepth) continue;
    for (const edgeId of index.getEdgeIdsForNode(id)) {
      const edge = index.getEdge(edgeId);
      if (!edge) continue;
      edges.add(edgeId);
      for (const next of [endpointNodeId(edge.from), endpointNodeId(edge.to)]) {
        if (next && !nodes.has(next) && nodes.size < maxNodes) {
          nodes.add(next);
          queue.push({ id: next, depth: depth + 1 });
        }
      }
    }
  }
  return { nodes, edges };
}

function remember(state: EmphasisState, element: IUI, key: keyof Snapshot): unknown {
  let snap = state.originals.get(element);
  if (!snap) {
    snap = {};
    state.originals.set(element, snap);
  }
  if (snap[key] === undefined) {
    snap[key] = (element as unknown as Record<string, unknown>)[key];
  }
  return snap[key];
}

function setStyle(state: EmphasisState, element: IUI, key: keyof Snapshot, value: unknown) {
  if (value === undefined || element.destroyed) return;
  const base = remember(state, element, key);
  // Emphasis only fades opacity; stroke overrides apply only to focused lineage wires.
  const next = key === "opacity"
    ? Math.min(typeof base === "number" ? base : 1, value as number)
    : value;
  const applied = state.applied.get(element) ?? {};
  if (Object.is(applied[key], next)) return;
  (element as unknown as Record<string, unknown>)[key] = next;
  applied[key] = next;
  state.applied.set(element, applied);
}

/** Restore every runtime opacity/stroke touched by emphasis. Call before interaction readback. */
export function clearConnectorEmphasis(app: App) {
  const state = states.get(app);
  if (!state) return;
  for (const [element, original] of state.originals) {
    if (element.destroyed) continue;
    const target = element as unknown as Record<string, unknown>;
    for (const key of ["opacity", "stroke", "strokeWidth"] as const) {
      if (original[key] !== undefined && !Object.is(target[key], original[key])) {
        target[key] = original[key];
      }
    }
  }
  state.originals.clear();
  state.applied.clear();
}

/**
 * Apply the dynamic display model to document runtimes only:
 * - `all`: authored opacity everywhere (wire inspection / editing mode)
 * - focus: highlight the hovered/selected element's lineage in accent ink, fade everything else
 * - normal: quiet connectors, emphasize marked/selected nodes
 */
export function applyConnectorEmphasis(
  app: App,
  renderer: EmphasisRenderer,
  index: EmphasisIndex,
  options: EmphasisOptions = {},
): void {
  clearConnectorEmphasis(app);
  if (options.mode === "all") return;
  const state: EmphasisState = { originals: new Map(), applied: new Map() };
  states.set(app, state);

  const focusIds = options.focusIds ?? (options.focusId ? [options.focusId] : []);
  const lineage = focusIds.length
    ? computeLineage(index, focusIds, options.maxDepth, options.maxNodes)
    : undefined;
  const primaryIds = new Set<string>([
    ...(options.importantIds ?? []),
    ...(index.getImportantNodeIds?.() ?? []),
  ]);

  const visit = (items: IUI[] | undefined) => {
    for (const element of items ?? []) {
      if (isInternalEditorElement(element)) continue;
      const id = renderer.getId(element);
      const isConnector = element instanceof Connector || (id !== undefined && Boolean(index.getEdge(id)));
      const labelEdgeId = !isConnector && id ? index.getNode?.(id)?.node?.label?.edgeId : undefined;
      const wire = isConnector ? (element as unknown as { wire?: IUI }).wire : undefined;
      if (id) {
        if (lineage) {
          if (isConnector) {
            const focused = lineage.edges.has(id);
            setStyle(state, element, "opacity", focused ? EMPHASIS_OPACITY.focusConnector : EMPHASIS_OPACITY.unfocusedConnector);
            if (focused && wire) {
              setStyle(state, wire, "stroke", WHITEBOARD.accent);
              const baseWidth = typeof wire.strokeWidth === "number" ? wire.strokeWidth : WHITEBOARD.connectorStrokeWidth;
              setStyle(state, wire, "strokeWidth", Math.max(baseWidth, FOCUS_CONNECTOR_STROKE_WIDTH));
            }
          } else {
            const focused = lineage.nodes.has(id) || (labelEdgeId !== undefined && lineage.edges.has(labelEdgeId));
            setStyle(state, element, "opacity", focused ? EMPHASIS_OPACITY.focusNode : EMPHASIS_OPACITY.unfocusedNode);
          }
        } else if (isConnector) {
          setStyle(state, element, "opacity", primaryIds.size > 0
            ? EMPHASIS_OPACITY.importantConnector
            : EMPHASIS_OPACITY.idleConnector);
        } else {
          setStyle(state, element, "opacity", primaryIds.size > 0 && !primaryIds.has(id)
            ? EMPHASIS_OPACITY.dimNode
            : EMPHASIS_OPACITY.idleNode);
        }
      }
      const children = renderer.getDocumentChildren?.(element);
      if (children?.length) visit(children);
    }
  };
  visit(app.tree.children as IUI[] | undefined);
}
