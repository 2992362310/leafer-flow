import type { DocumentEdge, DocumentNode, EditorDocument } from "./model";

/**
 * Derived, non-persistent index over the shared immutable document tree.
 * DocumentStore patches it along changed paths on every commit, so lookups by
 * ID, keyword, kind and node/edge adjacency avoid full-tree scans.
 */
export interface IndexedNode {
  node: DocumentNode;
  parentId: string | null;
  depth: number;
  path: number[];
  kind: string;
  dataKind: string;
  name: string;
  text: string;
  haystack: string;
  childCount: number;
}

export interface DocumentOverview {
  nodeCount: number;
  edgeCount: number;
  kinds: Record<string, number>;
  groupCount: number;
  groups: Array<{ id: string; name?: string; childCount: number }>;
  labels: Map<string, string>;
}

export interface DocumentNodeQuery {
  query?: string;
  kind?: string;
  ids?: readonly string[];
  offset?: number;
  limit?: number;
}

interface NodeDiffRemoval {
  subtree: boolean;
  node: DocumentNode;
}

interface NodeDiffAddition extends NodeDiffRemoval {
  parentId: string | null;
  depth: number;
  path: number[];
}

const MAX_INDEXED_TEXT = 400;
const MAX_GROUPS = 20;
const MAX_QUERY_LIMIT = 500;
const MAX_OFFSET = 2000;

function directText(node: DocumentNode): string {
  if (typeof node.data.text === "string") return node.data.text;
  return String(node.children.find((child) => child.type === "Text")?.data.text ?? "");
}

function endpointNodeId(endpoint: DocumentEdge["from"] | DocumentEdge["to"]): string | undefined {
  return endpoint && typeof endpoint === "object" && "nodeId" in endpoint && typeof endpoint.nodeId === "string"
    ? endpoint.nodeId
    : undefined;
}

function compareOrder(a: IndexedNode, b: IndexedNode): number {
  if (a.depth !== b.depth) return a.depth - b.depth;
  const length = Math.min(a.path.length, b.path.length);
  for (let index = 0; index < length; index++) {
    if (a.path[index] !== b.path[index]) return a.path[index] - b.path[index];
  }
  return a.path.length - b.path.length;
}

/** CJK-friendly bigrams: substring queries are exact after posting intersection. */
function textGrams(text: string): string[] {
  const result = new Set<string>();
  for (let index = 0; index + 1 < text.length; index++) {
    const pair = text.slice(index, index + 2);
    if (!/[\s\p{P}\p{S}]/u.test(pair)) result.add(pair);
  }
  return [...result];
}

function normalizeOffset(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_OFFSET, Math.max(0, Math.floor(value)))
    : 0;
}

export class DocumentIndex {
  private nodes = new Map<string, IndexedNode>();
  private edges = new Map<string, DocumentEdge>();
  private edgeOrder = new Map<string, number>();
  private edgesByNode = new Map<string, Set<string>>();
  private byKind = new Map<string, Set<string>>();
  private tokens = new Map<string, Set<string>>();
  private labels = new Map<string, string>();
  private root?: EditorDocument;
  private overview?: DocumentOverview;
  private nodeMap?: Map<string, DocumentNode>;
  private parentMap?: Map<string, string | null>;
  private depthMap?: Map<string, number>;
  private edgeMap?: Map<string, DocumentEdge>;

  constructor(document: EditorDocument) {
    this.rebuild(document);
  }

  /** Root this index currently describes; used to detect reentrant commits. */
  get documentRoot(): EditorDocument | undefined {
    return this.root;
  }

  getNode(id: string): IndexedNode | undefined {
    return this.nodes.get(id);
  }

  getEdge(id: string): DocumentEdge | undefined {
    return this.edges.get(id);
  }

  getEdgeIdsForNode(id: string): readonly string[] {
    return [...(this.edgesByNode.get(id) ?? [])];
  }

  getEdgesForNodes(ids: readonly string[]): DocumentEdge[] {
    const found = new Set<string>();
    for (const id of ids) {
      for (const edgeId of this.edgesByNode.get(id) ?? []) found.add(edgeId);
    }
    return [...found]
      .sort((a, b) => (this.edgeOrder.get(a) ?? 0) - (this.edgeOrder.get(b) ?? 0))
      .map((id) => this.edges.get(id)!)
      .filter(Boolean);
  }

  /** Union of nodes containing any intent gram; avoids scanning the whole tree. */
  getNodesByGrams(grams: readonly string[]): IndexedNode[] {
    const ids = new Set<string>();
    for (const gram of grams) {
      const posting = this.tokens.get(gram);
      if (posting) for (const id of posting) ids.add(id);
    }
    return [...ids].map((id) => this.nodes.get(id)!).filter(Boolean);
  }

  getNodeMap(): Map<string, DocumentNode> {
    return this.nodeMap ??= new Map([...this.nodes.values()].map((entry) => [entry.node.id, entry.node]));
  }

  getParentMap(): Map<string, string | null> {
    return this.parentMap ??= new Map([...this.nodes.values()].map((entry) => [entry.node.id, entry.parentId]));
  }

  getDepthMap(): Map<string, number> {
    return this.depthMap ??= new Map([...this.nodes.values()].map((entry) => [entry.node.id, entry.depth]));
  }

  getEdgeMap(): Map<string, DocumentEdge> {
    return this.edgeMap ??= new Map(this.edges);
  }

  getOverview(): DocumentOverview {
    if (this.overview) return this.overview;
    const kinds: Record<string, number> = {};
    const groups: DocumentOverview["groups"] = [];
    let groupCount = 0;
    for (const entry of this.nodes.values()) {
      kinds[entry.kind] = (kinds[entry.kind] ?? 0) + 1;
      if (entry.childCount) {
        groupCount++;
        if (groups.length < MAX_GROUPS) {
          groups.push({ id: entry.node.id, ...(entry.name ? { name: entry.name } : {}), childCount: entry.childCount });
        }
      }
    }
    this.overview = {
      nodeCount: this.nodes.size,
      edgeCount: this.edges.size,
      kinds,
      groupCount,
      groups,
      labels: this.labels,
    };
    return this.overview;
  }

  queryNodes(options: DocumentNodeQuery = {}): { nodes: IndexedNode[]; total: number } {
    const keyword = String(options.query ?? "").trim().toLowerCase();
    const kind = options.kind ? String(options.kind).trim().toLowerCase() : "";
    let candidates: Iterable<string>;
    if (options.ids?.length) {
      candidates = options.ids;
    } else if (keyword.length >= 2) {
      const parts = textGrams(keyword);
      if (!parts.length) {
        candidates = this.nodes.keys();
      } else {
        let smallest: Set<string> | undefined;
        for (const part of parts) {
          const posting = this.tokens.get(part);
          if (!posting) return { nodes: [], total: 0 };
          if (!smallest || posting.size < smallest.size) smallest = posting;
        }
        candidates = smallest!;
      }
    } else if (keyword.length === 1) {
      candidates = this.tokens.get(keyword) ?? [];
    } else if (kind) {
      candidates = this.byKind.get(kind) ?? [];
    } else {
      candidates = this.nodes.keys();
    }

    const matched: IndexedNode[] = [];
    for (const id of candidates) {
      const entry = this.nodes.get(id);
      if (!entry) continue;
      if (kind && entry.dataKind !== kind) continue;
      if (keyword && !entry.haystack.includes(keyword)) continue;
      matched.push(entry);
    }
    matched.sort(compareOrder);
    const offset = normalizeOffset(options.offset);
    const limit = Math.min(MAX_QUERY_LIMIT, Math.max(1, Math.floor(options.limit ?? MAX_QUERY_LIMIT)));
    return { nodes: matched.slice(offset, offset + limit), total: matched.length };
  }

  private invalidateMaps(): void {
    this.nodeMap = undefined;
    this.parentMap = undefined;
    this.depthMap = undefined;
    this.edgeMap = undefined;
    this.overview = undefined;
  }

  rebuild(document: EditorDocument): void {
    this.invalidateMaps();
    this.nodes.clear();
    this.edges.clear();
    this.edgeOrder.clear();
    this.edgesByNode.clear();
    this.byKind.clear();
    this.tokens.clear();
    this.labels.clear();
    this.overview = undefined;
    const removals: NodeDiffRemoval[] = [];
    const additions: NodeDiffAddition[] = [];
    this.collectNodeDiff([], document.nodes, null, 0, [], removals, additions);
    this.applyNodeDiff(removals, additions);
    this.diffEdges([], document.edges);
    this.root = document;
  }

  /** Patch only changed paths; unchanged subtrees keep their reference and are skipped. */
  patch(previous: EditorDocument, next: EditorDocument, trusted = false): void {
    if (trusted || previous.id !== next.id) {
      this.rebuild(next);
      return;
    }
    const removals: NodeDiffRemoval[] = [];
    const additions: NodeDiffAddition[] = [];
    this.collectNodeDiff(previous.nodes, next.nodes, null, 0, [], removals, additions);
    this.applyNodeDiff(removals, additions);
    this.diffEdges(previous.edges, next.edges);
    this.invalidateMaps();
    this.root = next;
  }

  private collectNodeDiff(
    before: DocumentNode[],
    after: DocumentNode[],
    parentId: string | null,
    depth: number,
    path: number[],
    removals: NodeDiffRemoval[],
    additions: NodeDiffAddition[],
  ): void {
    if (before === after) return;
    const length = Math.max(before.length, after.length);
    for (let index = 0; index < length; index++) {
      const prev = before[index];
      const next = after[index];
      if (prev === next) continue;
      const childPath = [...path, index];
      if (prev && next && prev.id === next.id && prev.children === next.children) {
        removals.push({ subtree: false, node: prev });
        additions.push({ subtree: false, node: next, parentId, depth, path: childPath });
        continue;
      }
      // Removals are applied before additions so reparented nodes survive.
      if (prev) removals.push({ subtree: true, node: prev });
      if (next) additions.push({ subtree: true, node: next, parentId, depth, path: childPath });
    }
  }

  private applyNodeDiff(removals: NodeDiffRemoval[], additions: NodeDiffAddition[]): void {
    for (const item of removals) {
      if (item.subtree) {
        this.removeNodeSubtree(item.node);
      } else {
        const old = this.nodes.get(item.node.id);
        if (old) this.removeNodeEntry(old);
      }
    }
    for (const item of additions) {
      if (item.subtree) {
        this.addNodeSubtree(item.node, item.parentId, item.depth, item.path);
      } else {
        this.addNodeEntry(item.node, item.parentId, item.depth, item.path);
      }
    }
  }

  private addNodeSubtree(
    node: DocumentNode,
    parentId: string | null,
    depth: number,
    path: number[],
  ): void {
    this.addNodeEntry(node, parentId, depth, path);
    for (let index = 0; index < node.children.length; index++) {
      this.addNodeSubtree(node.children[index], node.id, depth + 1, [...path, index]);
    }
  }

  private addNodeEntry(
    node: DocumentNode,
    parentId: string | null,
    depth: number,
    path: number[],
  ): void {
    const text = directText(node);
    const kind = String(node.data.kind ?? node.type);
    const entry: IndexedNode = {
      node,
      parentId,
      depth,
      path,
      kind,
      dataKind: String(node.data.kind ?? "").toLowerCase(),
      name: typeof node.data.name === "string" ? node.data.name : "",
      text,
      haystack: [node.type, kind, typeof node.data.name === "string" ? node.data.name : "", text]
        .join(" ")
        .toLowerCase()
        .slice(0, MAX_INDEXED_TEXT),
      childCount: node.children.length,
    };
    this.nodes.set(node.id, entry);
    let kindSet = this.byKind.get(kind);
    if (!kindSet) {
      kindSet = new Set();
      this.byKind.set(kind, kindSet);
    }
    kindSet.add(node.id);
    for (const gram of textGrams(entry.haystack)) {
      let posting = this.tokens.get(gram);
      if (!posting) {
        posting = new Set();
        this.tokens.set(gram, posting);
      }
      posting.add(node.id);
    }
    if (node.label && text) this.labels.set(node.label.edgeId, text.slice(0, 100));
  }

  private removeNodeSubtree(node: DocumentNode): void {
    const entry = this.nodes.get(node.id);
    if (entry) this.removeNodeEntry(entry);
    for (const child of node.children) this.removeNodeSubtree(child);
  }

  private removeNodeEntry(entry: IndexedNode): void {
    this.nodes.delete(entry.node.id);
    const kindSet = this.byKind.get(entry.kind);
    if (kindSet) {
      kindSet.delete(entry.node.id);
      if (!kindSet.size) this.byKind.delete(entry.kind);
    }
    for (const gram of textGrams(entry.haystack)) {
      const posting = this.tokens.get(gram);
      if (posting) {
        posting.delete(entry.node.id);
        if (!posting.size) this.tokens.delete(gram);
      }
    }
    if (entry.node.label) this.labels.delete(entry.node.label.edgeId);
  }

  private diffEdges(before: DocumentEdge[], after: DocumentEdge[]): void {
    if (before === after) return;
    const prevById = new Map(before.map((edge) => [edge.id, edge]));
    const nextById = new Map(after.map((edge) => [edge.id, edge]));
    for (const [id, edge] of prevById) {
      if (nextById.get(id) !== edge) this.removeEdge(edge);
    }
    let index = 0;
    for (const [id, edge] of nextById) {
      this.edgeOrder.set(id, index++);
      if (prevById.get(id) !== edge) this.addEdge(edge);
    }
  }

  private addEdge(edge: DocumentEdge): void {
    this.edges.set(edge.id, edge);
    for (const endpoint of [edge.from, edge.to]) {
      const nodeId = endpointNodeId(endpoint);
      if (!nodeId) continue;
      let set = this.edgesByNode.get(nodeId);
      if (!set) {
        set = new Set();
        this.edgesByNode.set(nodeId, set);
      }
      set.add(edge.id);
    }
  }

  private removeEdge(edge: DocumentEdge): void {
    this.edges.delete(edge.id);
    this.edgeOrder.delete(edge.id);
    for (const endpoint of [edge.from, edge.to]) {
      const nodeId = endpointNodeId(endpoint);
      if (!nodeId) continue;
      const set = this.edgesByNode.get(nodeId);
      if (set) {
        set.delete(edge.id);
        if (!set.size) this.edgesByNode.delete(nodeId);
      }
    }
  }
}
