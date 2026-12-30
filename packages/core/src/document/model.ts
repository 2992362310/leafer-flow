import { collectResourceReferencesShared, referencesIn, validateResource } from "./resources";
import { createDocumentId } from "./ids";

export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export interface JsonObject { [key: string]: JsonValue }

export interface DocumentNode {
  id: string;
  type: string;
  version: number;
  data: JsonObject;
  children: DocumentNode[];
  label?: { edgeId: string; offsetX: number; offsetY: number };
}

export type DocumentEndpoint =
  | { nodeId: string; port: JsonObject }
  | { x: number; y: number };

export interface DocumentEdge {
  id: string;
  parentId: string | null;
  from: DocumentEndpoint;
  to: DocumentEndpoint;
  data: JsonObject;
}

export interface DocumentAsset {
  id: string;
  mimeType: string;
  size: number;
}

export type FlowDocumentSettings = {
  connectorRouteType?: "orthogonal" | "bezier" | "straight" | "elbow" | "arc" | "smooth" | "custom";
  connectorPortGridStep?: number;
  connectorFlowAnimation?: {
    enabled?: boolean;
    speed?: number;
    scope?: "all" | "selected";
    direction?: "forward" | "reverse";
  };
};

export interface EditorDocument {
  schema: "leafer-flow.document";
  version: 6;
  id: string;
  nodes: DocumentNode[];
  edges: DocumentEdge[];
  assets: Record<string, DocumentAsset>;
  settings: JsonObject;
}

/**
 * 结构等价判断，语义与 `JSON.stringify(a) === JSON.stringify(b)` 一致，
 * 但会在首个差异处提前返回，且不分配整份文档的字符串。文档经过
 * validateDocument 校验后只含有限数字与纯 JSON 值，因此可逐值比较。
 */
function jsonValueEqual(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!jsonValueEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === "object" && typeof b === "object") {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (let i = 0; i < aKeys.length; i++) {
      // JSON.stringify 按插入顺序序列化，键顺序不同也视为不同。
      if (aKeys[i] !== bKeys[i]) return false;
      if (!jsonValueEqual(a[aKeys[i]], b[bKeys[i]])) return false;
    }
    return true;
  }
  return false;
}

export function documentsEqual(a: EditorDocument, b: EditorDocument): boolean {
  return jsonValueEqual(a as unknown as JsonValue, b as unknown as JsonValue);
}

export function createDocument(): EditorDocument {
  return {
    schema: "leafer-flow.document",
    version: 6,
    id: createDocumentId("d"),
    nodes: [],
    edges: [],
    assets: {},
    settings: {},
  };
}

export function validateDocument(value: unknown): asserts value is EditorDocument {
  assertObject(value);
  if (value.schema !== "leafer-flow.document" || value.version !== 6) {
    throw new Error("Unsupported document schema or version");
  }
  assertId(value.id);
  if (!Array.isArray(value.nodes) || !Array.isArray(value.edges)) {
    throw new Error("Document nodes and edges must be arrays");
  }
  assertObject(value.assets);
  assertJson(value.assets);
  assertObject(value.settings);
  assertJson(value.settings);
  const ids = new Set<string>();
  const nodeIds = new Set<string>();
  const labeledNodes: DocumentNode[] = [];
  function register(id: unknown) {
    assertId(id);
    if (ids.has(id)) throw new Error(`Duplicate document id: ${id}`);
    ids.add(id);
  }
  function visit(nodes: unknown[]) {
    for (const node of nodes) {
      assertObject(node);
      register(node.id);
      nodeIds.add(node.id as string);
      assertId(node.type);
      if (!Number.isInteger(node.version) || Number(node.version) < 1) {
        throw new Error("Node version must be a positive integer");
      }
      assertObject(node.data);
      assertJson(node.data);
      if (!Array.isArray(node.children)) throw new Error("Node children must be an array");
      if (node.label) labeledNodes.push(node as unknown as DocumentNode);
      visit(node.children);
    }
  }
  visit(value.nodes);
  function endpoint(input: unknown) {
    assertObject(input);
    if ("nodeId" in input) {
      assertId(input.nodeId);
      if (!nodeIds.has(input.nodeId)) throw new Error(`Missing endpoint node: ${input.nodeId}`);
      assertObject(input.port);
      assertJson(input.port);
    } else if (typeof input.x !== "number" || !Number.isFinite(input.x)
      || typeof input.y !== "number" || !Number.isFinite(input.y)) {
      throw new Error("Point endpoint must have finite coordinates");
    }
  }
  for (const edge of value.edges) {
    assertObject(edge);
    register(edge.id);
    if (edge.parentId !== null && (typeof edge.parentId !== "string" || !nodeIds.has(edge.parentId))) {
      throw new Error("Missing edge parent");
    }
    endpoint(edge.from);
    endpoint(edge.to);
    assertObject(edge.data);
    assertJson(edge.data);
  }
  const edgeIds = new Set((value.edges as DocumentEdge[]).map((edge) => edge.id));
  const assets = value.assets as Record<string, DocumentAsset>;
  for (const node of labeledNodes) {
    if (!edgeIds.has(node.label!.edgeId)
      || !Number.isFinite(node.label!.offsetX) || !Number.isFinite(node.label!.offsetY)) {
      throw new Error("Invalid connector label");
    }
  }
  for (const [id, asset] of Object.entries(value.assets)) {
    assertObject(asset);
    validateResource(asset as unknown as DocumentAsset);
    if (id !== asset.id) throw new Error(`Asset key does not match id: ${id}`);
  }
  for (const id of collectResourceReferencesShared(value as unknown as EditorDocument)) {
    if (!Object.hasOwn(assets, id)) throw new Error(`Missing document asset: ${id}`);
  }
}

/** Minimal identity lookup provided by DocumentStore's derived index. */
export interface DocumentIdentityIndex {
  getNode(id: string): unknown;
  getEdge(id: string): unknown;
}

function validateNodeEntry(node: unknown): void {
  assertObject(node);
  assertId(node.id);
  assertId(node.type);
  if (!Number.isInteger(node.version) || Number(node.version) < 1) {
    throw new Error("Node version must be a positive integer");
  }
  assertObject(node.data);
  assertJson(node.data);
  if (!Array.isArray(node.children)) throw new Error("Node children must be an array");
}

function validateNode(node: unknown): void {
  validateNodeEntry(node);
  for (const child of (node as DocumentNode).children) validateNode(child);
}

function collectSubtree(node: DocumentNode, output: DocumentNode[]): void {
  output.push(node);
  for (const child of node.children) collectSubtree(child, output);
}

function collectNodeDiff(
  before: DocumentNode[],
  after: DocumentNode[],
  removed: DocumentNode[],
  addedSubtrees: DocumentNode[],
  addedEntries: DocumentNode[],
  replacedIds: Set<string>,
): void {
  if (before === after) return;
  const length = Math.max(before.length, after.length);
  for (let index = 0; index < length; index++) {
    const prev = before[index];
    const next = after[index];
    if (prev === next) continue;
    if (prev && next && prev.id === next.id && prev.children === next.children) {
      // Only this node's own data/label changed; descendants stay shared.
      addedEntries.push(next);
      replacedIds.add(next.id);
      continue;
    }
    if (prev) collectSubtree(prev, removed);
    if (next) collectSubtree(next, addedSubtrees);
  }
}

/**
 * Incremental validation for a structural-sharing commit. Untouched nodes and
 * edges keep their identity and were validated on earlier revisions; only
 * changed entries and global uniqueness/endpoint/label/asset references against
 * the derived index need checking.
 */
export function validateDocumentChange(
  previous: EditorDocument,
  next: EditorDocument,
  index: DocumentIdentityIndex,
): void {
  if (next.schema !== "leafer-flow.document" || next.version !== 6) {
    throw new Error("Unsupported document schema or version");
  }
  assertId(next.id);
  if (next.id !== previous.id) throw new Error("Document id cannot change during a transaction");
  if (!Array.isArray(next.nodes) || !Array.isArray(next.edges)) {
    throw new Error("Document nodes and edges must be arrays");
  }
  assertObject(next.assets);
  assertJson(next.assets);
  assertObject(next.settings);
  assertJson(next.settings);

  const removed: DocumentNode[] = [];
  const addedSubtrees: DocumentNode[] = [];
  const addedEntries: DocumentNode[] = [];
  const replacedIds = new Set<string>();
  collectNodeDiff(previous.nodes, next.nodes, removed, addedSubtrees, addedEntries, replacedIds);
  const added: DocumentNode[] = [...addedSubtrees, ...addedEntries];
  const removedNodeIds = new Set(removed.map((node) => node.id));
  const addedNodeIds = new Set(added.map((node) => node.id));

  const changedEdges: DocumentEdge[] = [];
  const removedEdgeIds = new Set<string>();
  const addedEdgeIds = new Set<string>();
  if (previous.edges !== next.edges) {
    const prevById = new Map(previous.edges.map((edge) => [edge.id, edge]));
    const nextById = new Map(next.edges.map((edge) => [edge.id, edge]));
    for (const [id, edge] of prevById) {
      if (nextById.get(id) !== edge) removedEdgeIds.add(id);
    }
    for (const [id, edge] of nextById) {
      if (prevById.get(id) !== edge) {
        changedEdges.push(edge);
        addedEdgeIds.add(id);
      }
    }
  }

  const hasNode = (id: string) => addedNodeIds.has(id) || (index.getNode(id) !== undefined && !removedNodeIds.has(id));
  const hasEdge = (id: string) => addedEdgeIds.has(id) || (index.getEdge(id) !== undefined && !removedEdgeIds.has(id));

  for (const id of addedNodeIds) {
    if (!replacedIds.has(id) && !removedNodeIds.has(id) && index.getNode(id) !== undefined) {
      throw new Error(`Duplicate document id: ${id}`);
    }
    if (index.getEdge(id) !== undefined && !removedEdgeIds.has(id)) {
      throw new Error(`Duplicate document id: ${id}`);
    }
  }
  for (const id of addedEdgeIds) {
    if (index.getEdge(id) !== undefined && !removedEdgeIds.has(id)) {
      throw new Error(`Duplicate document id: ${id}`);
    }
    if (index.getNode(id) !== undefined && !removedNodeIds.has(id)) {
      throw new Error(`Duplicate document id: ${id}`);
    }
  }

  for (const node of addedSubtrees) validateNode(node);
  for (const node of addedEntries) validateNodeEntry(node);
  for (const edge of changedEdges) {
    assertObject(edge);
    assertId(edge.id);
    if (edge.parentId !== null && (typeof edge.parentId !== "string" || !hasNode(edge.parentId))) {
      throw new Error("Missing edge parent");
    }
    for (const input of [edge.from, edge.to]) {
      assertObject(input);
      if ("nodeId" in input) {
        assertId(input.nodeId);
        if (!hasNode(input.nodeId)) throw new Error(`Missing endpoint node: ${input.nodeId}`);
        assertObject(input.port);
        assertJson(input.port);
      } else if (typeof input.x !== "number" || !Number.isFinite(input.x)
        || typeof input.y !== "number" || !Number.isFinite(input.y)) {
        throw new Error("Point endpoint must have finite coordinates");
      }
    }
    assertObject(edge.data);
    assertJson(edge.data);
  }
  for (const node of added) {
    if (!node.label) continue;
    if (!hasEdge(node.label.edgeId)
      || !Number.isFinite(node.label.offsetX) || !Number.isFinite(node.label.offsetY)) {
      throw new Error("Invalid connector label");
    }
  }

  const assets = next.assets as Record<string, DocumentAsset>;
  const assetsChanged = next.assets !== previous.assets;
  if (assetsChanged) {
    for (const [id, asset] of Object.entries(next.assets)) {
      assertObject(asset);
      validateResource(asset as unknown as DocumentAsset);
      if (id !== asset.id) throw new Error(`Asset key does not match id: ${id}`);
    }
  }
  if (assetsChanged || next.settings !== previous.settings) {
    for (const id of collectResourceReferencesShared(next)) {
      if (!Object.hasOwn(assets, id)) throw new Error(`Missing document asset: ${id}`);
    }
  } else {
    for (const node of added) {
      for (const id of referencesIn(node.data)) {
        if (!Object.hasOwn(assets, id)) throw new Error(`Missing document asset: ${id}`);
      }
    }
    for (const edge of changedEdges) {
      for (const id of referencesIn(edge.data)) {
        if (!Object.hasOwn(assets, id)) throw new Error(`Missing document asset: ${id}`);
      }
    }
  }
}

function assertId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Expected a non-empty id");
}

function assertObject(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a plain object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && Object.getPrototypeOf(prototype) !== null) throw new Error("Expected a plain object");
}

/**
 * Persistent snapshots never mutate in place, so a subtree that passed JSON
 * validation once stays valid. Memoizing by identity turns repeated validation
 * of a mostly-shared document from O(total data) into O(changed data).
 */
const validatedJson = new WeakSet<object>();

function assertJson(value: unknown, ancestors = new Set<object>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value !== "object" || !value) throw new Error("Document data must be JSON serializable");
  if (ancestors.has(value)) throw new Error("Document data must not contain cycles");
  if (validatedJson.has(value)) return;
  ancestors.add(value);
  if (!Array.isArray(value)) assertObject(value);
  for (const child of Object.values(value)) assertJson(child, ancestors);
  ancestors.delete(value);
  validatedJson.add(value);
}
