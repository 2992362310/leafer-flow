import type { App, IUI } from "leafer";
import type { DocumentEdge } from "../document/model";
import { Connector } from "./connector";
import { isInternalEditorElement } from "../utils/selection";

export type ConnectorEmphasisMode = "dynamic" | "all";

/** Opacity levels for the quiet-by-default, lineage-on-focus display model. */
export const EMPHASIS_OPACITY = {
  idleConnector: 0.32,
  idleNode: 1,
  importantConnector: 0.55,
  dimNode: 0.72,
  focusNode: 1,
  focusConnector: 0.95,
  unfocusedNode: 0.24,
  unfocusedConnector: 0.08,
} as const;

export interface EmphasisIndex {
  getEdgeIdsForNode(id: string): readonly string[];
  getEdge(id: string): DocumentEdge | undefined;
  /** Document ids explicitly marked as primary (selected or flagged in data). */
  getImportantNodeIds?(): readonly string[];
}

export interface EmphasisRenderer {
  getId(element: IUI): string;
  getNode?(id: string): IUI | undefined;
  getConnector?(id: string): Connector | undefined;
}

export interface EmphasisOptions {
  mode?: ConnectorEmphasisMode;
  /** Hovered or single-selected element; enables lineage focus. */
  focusId?: string;
  /** Explicitly important document ids (usually the current selection). */
  importantIds?: readonly string[];
  maxDepth?: number;
  maxNodes?: number;
}

type EmphasisState = {
  originals: Map<IUI, number>;
  applied: Map<IUI, number>;
};
const states = new WeakMap<App, EmphasisState>();

function endpointNodeId(endpoint: DocumentEdge["from"]): string | undefined {
  return "nodeId" in endpoint ? endpoint.nodeId : undefined;
}

/**
 * Bidirectional BFS along document edges: returns every element on the
 * upstream/downstream lineage of `startId` within bounded depth and size.
 */
export function computeLineage(
  index: EmphasisIndex,
  startId: string,
  maxDepth = 4,
  maxNodes = 64,
): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set<string>([startId]);
  const edges = new Set<string>();
  const queue: Array<{ id: string; depth: number }> = [{ id: startId, depth: 0 }];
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

function setOpacity(state: EmphasisState, element: IUI, target: number) {
  if (!state.originals.has(element)) {
    state.originals.set(element, typeof element.opacity === "number" ? element.opacity : 1);
  }
  const base = state.originals.get(element)!;
  // Emphasis only fades; it never brightens an element past its authored opacity.
  const next = Math.min(base, target);
  if (state.applied.get(element) === next) return;
  element.opacity = next;
  state.applied.set(element, next);
}

/** Restore every runtime opacity touched by emphasis. Call before interaction readback. */
export function clearConnectorEmphasis(app: App) {
  const state = states.get(app);
  if (!state) return;
  for (const [element, original] of state.originals) {
    if (!element.destroyed && element.opacity !== original) element.opacity = original;
  }
  state.originals.clear();
  state.applied.clear();
}

/**
 * Apply the dynamic display model to the runtime tree:
 * - `all`: authored opacity everywhere (wire inspection / editing mode)
 * - focus: highlight the hovered/selected element's lineage, fade everything else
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

  const focusId = options.focusId;
  const lineage = focusId ? computeLineage(index, focusId, options.maxDepth, options.maxNodes) : undefined;
  const primaryIds = new Set<string>([
    ...(options.importantIds ?? []),
    ...(index.getImportantNodeIds?.() ?? []),
  ]);

  const visit = (items: IUI[] | undefined) => {
    for (const element of items ?? []) {
      if (isInternalEditorElement(element)) continue;
      const id = renderer.getId(element);
      const isConnector = element instanceof Connector || (id !== undefined && Boolean(index.getEdge(id)));
      if (id) {
        if (lineage) {
          setOpacity(state, element, isConnector
            ? (lineage.edges.has(id) ? EMPHASIS_OPACITY.focusConnector : EMPHASIS_OPACITY.unfocusedConnector)
            : (lineage.nodes.has(id) ? EMPHASIS_OPACITY.focusNode : EMPHASIS_OPACITY.unfocusedNode));
        } else if (isConnector) {
          setOpacity(state, element, primaryIds.size > 0
            ? EMPHASIS_OPACITY.importantConnector
            : EMPHASIS_OPACITY.idleConnector);
        } else {
          setOpacity(state, element, primaryIds.size > 0 && !primaryIds.has(id)
            ? EMPHASIS_OPACITY.dimNode
            : EMPHASIS_OPACITY.idleNode);
        }
      }
      const children = (element as IUI & { children?: IUI[] }).children;
      if (children) visit(children);
    }
  };
  visit(app.tree.children as IUI[] | undefined);
}
