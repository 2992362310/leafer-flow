import type Editor from "@leafer-flow/core/editor";
import type { DocumentEdge, DocumentNode, JsonObject } from "@leafer-flow/core";
import { ACTION_NAME } from "@leafer-flow/core/constants";
import { toolDefinitions } from "@leafer-flow/core/tool-definitions";
import { getConnectorRouteType } from "@leafer-flow/core/core/drawing-settings";
import {
  MIN_NODE_GAP,
  computeLayeredLayout,
  estimateNodeSize,
  findLayoutConflicts,
  resolveLayoutConflicts,
  type LayoutBox,
} from "@leafer-flow/core/core/layout-rules";
import { getTemplateStyle, templateMap } from "../../../templates/defs";
import { insertTemplateFlow } from "../../../templates/insert";
import { TemplateRegistry } from "../../templates/registry";
import { getAgentSkills } from "./agent-skills";
import { validateUserAnswer, type AgentToolContext } from "./agent-question";
import { runScreenshotCheck } from "./screenshot-check";

/** Structural view of DocumentStore's derived index (falls back when absent). */
interface IndexedNodeView {
  node: DocumentNode;
  parentId: string | null;
  kind: string;
  dataKind: string;
  name: string;
  text: string;
  childCount: number;
}

interface CanvasIndex {
  getNode(id: string): IndexedNodeView | undefined;
  getEdge(id: string): DocumentEdge | undefined;
  getEdgesForNodes(ids: readonly string[]): DocumentEdge[];
  getNodesByGrams(grams: readonly string[]): IndexedNodeView[];
  getOverview(): {
    nodeCount: number;
    edgeCount: number;
    kinds: Record<string, number>;
    groupCount: number;
    groups: Array<{ id: string; name?: string; childCount: number }>;
    labels: Map<string, string>;
  };
  queryNodes(options: {
    query?: string;
    kind?: string;
    ids?: readonly string[];
    offset?: number;
    limit?: number;
  }): { nodes: IndexedNodeView[]; total: number };
}

function getCanvasIndex(editor: Editor): CanvasIndex | undefined {
  return (editor.document as unknown as { index?: CanvasIndex }).index;
}

function shapeAlias(tool: string): string {
  if (tool.startsWith("draw_") || tool.startsWith("flow_") || tool.startsWith("bpmn_") || tool.startsWith("arch_")) {
    return tool.startsWith("draw_") ? tool.slice("draw_".length) : tool;
  }
  return tool;
}

const SHAPE_TOOLS: Record<string, string> = Object.fromEntries(
  toolDefinitions.map((definition) => [shapeAlias(definition.tool), definition.tool]),
);

/** Per-shape library defaults (e.g. flow_document is 132x82, not 120x72). */
const SHAPE_SIZES: Record<string, { width: number; height: number }> = Object.fromEntries(
  toolDefinitions
    .filter((definition) => definition.library
      && typeof definition.library.width === "number"
      && typeof definition.library.height === "number")
    .map((definition) => [definition.tool, {
      width: definition.library!.width!,
      height: definition.library!.height!,
    }]),
);

function shapeDefaultSize(tool: string): { width: number; height: number } {
  return SHAPE_SIZES[tool] ?? { width: 120, height: 72 };
}

/** Shapes allowed in semantic flowchart generation (no freehand/arrow tools). */
const FLOWCHART_TOOLS: Set<string> = new Set<string>(
  toolDefinitions
    .filter((definition) => definition.registration.type === "flow-node"
      || (["draw_rect", "draw_circle", "draw_diamond", "draw_text", "draw_container"] as readonly string[]).includes(definition.tool))
    .map((definition) => definition.tool),
);

/** Distinct calm strokes so overlapping wires from different sources stay traceable. */
const CONNECTOR_STROKE_PALETTE = [
  "#6f6558", "#b4643f", "#6b8264", "#5f7b8c", "#b5853e", "#8a6d86",
] as const;

/** Prefer the rendered geometry (e.g. document wavy bottom) over declared node size. */
function renderedNodeSize(editor: Editor, node: DocumentNode): { width: number; height: number } {
  const fallback = {
    width: Number(node.data.width) || 120,
    height: Number(node.data.height) || 72,
  };
  const runtime = editor.renderer?.getNode?.(node.id);
  try {
    const bounds = runtime?.getBounds?.("box", "page");
    if (bounds && Number.isFinite(bounds.width) && Number.isFinite(bounds.height)
      && bounds.width > 0 && bounds.height > 0) {
      return { width: bounds.width, height: bounds.height };
    }
  } catch {
    // Runtime may not have laid out yet; fall back to declared dimensions.
  }
  return fallback;
}

const TARGET_IDS_PARAMETER: ToolParameter = {
  type: "array",
  items: { type: "string" },
  minItems: 1,
  description: "目标文档 ID 列表，来自搜索或创建结果；省略时使用当前选区",
};

const REQUIRED_TARGET_IDS_PARAMETER: ToolParameter = {
  ...TARGET_IDS_PARAMETER,
  description: "目标文档 ID 列表，来自 get_canvas_info、search_elements 或创建结果",
};

const MAX_CANVAS_INFO_NODES = 80;
const MAX_CANVAS_INFO_EDGES = 100;
const MAX_OFFSET = 2000;
const MAX_SEARCH_LIMIT = 200;

function findNodeText(node: DocumentNode): string {
  if (typeof node.data.text === "string") return node.data.text;
  for (const child of node.children) {
    const text = findNodeText(child);
    if (text) return text;
  }
  return "";
}

function getDirectNodeText(node: DocumentNode): string {
  if (typeof node.data.text === "string") return node.data.text;
  return String(node.children.find((child) => child.type === "Text")?.data.text ?? "");
}

function matchesNodeQuery(node: DocumentNode, query: string): boolean {
  if (!query) return true;
  const name = String(node.data.name ?? "");
  return [node.type, String(node.data.kind ?? ""), name, getDirectNodeText(node)].some((value) =>
    String(value ?? "").toLowerCase().includes(query),
  );
}

interface CanvasNodeQuery {
  limit?: number;
  offset?: number;
  query?: string;
  ids?: string[];
}

function normalizeOffset(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_OFFSET, Math.max(0, Math.floor(value)))
    : 0;
}

/** Soft page-size limit: models often ask for a round number above the cap; clamp instead of failing. */
function clampLimit(value: unknown, fallback: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(1, Math.floor(value)))
    : fallback;
}

/**
 * Breadth-first summary so a bounded snapshot reveals root structure before
 * deeply nested children; all matching nodes are counted for overview/pagination.
 */
interface CachedNodeSummary {
  text: string;
  label: string;
  fields: Record<string, unknown>;
}

// Document nodes are immutable while their snapshot root is alive: cache the
// recursive text lookup and summary fields per node reference so pagination,
// keyword queries and intent snapshots share the work.
const nodeSummaryCache = new WeakMap<DocumentNode, CachedNodeSummary>();
function cachedNodeSummary(node: DocumentNode): CachedNodeSummary {
  const cached = nodeSummaryCache.get(node);
  if (cached) return cached;
  const text = findNodeText(node);
  const { x, y, width, height, kind, name } = node.data;
  const value: CachedNodeSummary = {
    text,
    label: node.label && text ? text.slice(0, 100) : "",
    fields: {
      id: node.id,
      type: node.type,
      ...(typeof kind === "string" ? { kind } : {}),
      ...(typeof name === "string" ? { name } : {}),
      ...(text ? { text: text.slice(0, 160) } : {}),
      ...(typeof x === "number" ? { x } : {}),
      ...(typeof y === "number" ? { y } : {}),
      ...(typeof width === "number" ? { width } : {}),
      ...(typeof height === "number" ? { height } : {}),
    },
  };
  nodeSummaryCache.set(node, value);
  return value;
}

function summaryFromIndexedNode(entry: IndexedNodeView): Record<string, unknown> {
  const { node } = entry;
  const { x, y, width, height } = node.data;
  return {
    id: node.id,
    parentId: entry.parentId,
    type: node.type,
    ...(typeof node.data.kind === "string" ? { kind: node.data.kind } : {}),
    ...(typeof node.data.name === "string" ? { name: node.data.name } : {}),
    ...(entry.text ? { text: entry.text.slice(0, 160) } : {}),
    ...(typeof x === "number" ? { x } : {}),
    ...(typeof y === "number" ? { y } : {}),
    ...(typeof width === "number" ? { width } : {}),
    ...(typeof height === "number" ? { height } : {}),
  };
}

function summarizeCanvasNodes(editor: Editor, options: CanvasNodeQuery | number = {}) {
  const query = typeof options === "number" ? {} : options;
  const limit = query.limit ?? (typeof options === "number" ? options : MAX_CANVAS_INFO_NODES);
  const offset = normalizeOffset(query.offset);
  const keyword = String(query.query ?? "").trim().toLowerCase();
  const wantedIds = query.ids ? new Set(query.ids) : undefined;
  const summaries: Array<Record<string, unknown>> = [];
  let total = 0;
  let matched = 0;
  const labels = new Map<string, string>();
  const kinds: Record<string, number> = {};
  const groups: Array<{ id: string; name?: string; childCount: number }> = [];
  let groupCount = 0;
  const canvasIndex = getCanvasIndex(editor);
  if (canvasIndex) {
    const overview = canvasIndex.getOverview();
    for (const [id, label] of overview.labels) labels.set(id, label);
    Object.assign(kinds, overview.kinds);
    groups.push(...overview.groups);
    groupCount = overview.groupCount;
    const found = canvasIndex.queryNodes({ limit, offset, query: keyword || undefined, ids: query.ids });
    total = found.total;
    for (const entry of found.nodes) summaries.push(summaryFromIndexedNode(entry));
    return { summaries, total, labels, kinds, groups, groupCount };
  }
  const queue: Array<{ node: DocumentNode; parentId: string | null }> = editor.document.snapshot().nodes.map((node) => ({ node, parentId: null }));
  for (let index = 0; index < queue.length; index++) {
    const { node, parentId } = queue[index];
    const info = cachedNodeSummary(node);
    if (info.label) labels.set(node.label!.edgeId, info.label);
    if ((!wantedIds || wantedIds.has(node.id)) && matchesNodeQuery(node, keyword)) {
      total++;
      const key = String(node.data.kind ?? node.type);
      kinds[key] = (kinds[key] ?? 0) + 1;
      if (node.children.length) {
        groupCount++;
        const name = String(node.data.name ?? "");
        if (groups.length < 20) groups.push({ id: node.id, ...(name ? { name } : {}), childCount: node.children.length });
      }
      if (matched >= offset && summaries.length < limit) {
        summaries.push({ id: node.id, parentId, ...info.fields });
      }
      matched++;
    }
    for (const child of node.children) queue.push({ node: child, parentId: node.id });
  }
  return { summaries, total, labels, kinds, groups, groupCount };
}

const TEXT_ONLY_INTENT = /文字|文本|标题|内容|改名|色|样式|字体|填充|边框|透明度/;

function compactEndpoint(endpoint: DocumentEdge["from"] | DocumentEdge["to"]): unknown {
  if (endpoint && typeof endpoint === "object" && "nodeId" in endpoint) {
    const port = endpoint.port && typeof endpoint.port === "object" ? endpoint.port as Record<string, unknown> : {};
    return {
      nodeId: endpoint.nodeId,
      ...(typeof port.side === "string" ? { side: port.side } : {}),
      ...(typeof port.percent === "number" ? { percent: port.percent } : {}),
    };
  }
  return endpoint;
}

/**
 * Build a compact, intent-focused canvas snapshot: score candidates from the
 * document index (or BFS fallback), include their ancestor chain and related
 * edges, and project only the fields relevant to the instruction.
 */
export function buildIntentCanvasSnapshot(
  editor: Editor,
  intent: string,
  hintIds: readonly string[] = [],
  maxNodes = 24,
  maxEdges = 32,
): string {
  const document = editor.document.snapshot();
  const index = getCanvasIndex(editor);
  const text = String(intent ?? "").slice(0, 160).toLowerCase();
  const bigrams: string[] = [];
  const bigramSet = new Set<string>();
  for (let position = 0; position + 1 < text.length; position++) {
    const pair = text.slice(position, position + 2);
    if (!/[\s\p{P}\p{S}]/u.test(pair) && !bigramSet.has(pair)) {
      bigramSet.add(pair);
      bigrams.push(pair);
    }
  }
  const selectedIds = new Set(
    (editor.app.editor.list ?? []).map((element) => editor.renderer.getId(element)).filter(Boolean),
  );
  const hintSet = new Set(hintIds);
  const overview = index ? index.getOverview() : undefined;
  const fallback = overview ? undefined : cachedCanvasSummary(editor, {
    limit: MAX_CANVAS_INFO_NODES,
    offset: 0,
  });
  const summaries = fallback?.summaries ?? [];
  const total = overview ? overview.nodeCount : fallback!.total;
  const labels = overview ? overview.labels : fallback!.labels;
  const kinds = overview ? overview.kinds : fallback!.kinds;
  const groups = overview ? overview.groups : fallback!.groups;
  const groupCount = overview ? overview.groupCount : fallback!.groupCount;
  const byId = new Map(summaries.map((node) => [String(node.id), node]));
  const parentOf = (id: string): Record<string, unknown> | undefined => {
    if (index) {
      const entry = index.getNode(id);
      return entry ? summaryFromIndexedNode(entry) : undefined;
    }
    return byId.get(id);
  };
  const scoreCandidate = (node: Record<string, unknown>): number => {
    const id = String(node.id);
    let score = 0;
    if (hintSet.has(id)) score += 10;
    if (selectedIds.has(id)) score += 6;
    const haystack = [id, node.type, node.kind, node.name, node.text]
      .filter((value): value is string => typeof value === "string")
      .join(" ")
      .toLowerCase();
    let matches = 0;
    for (const gram of bigrams) if (haystack.includes(gram)) matches++;
    return score + Math.min(matches, 5);
  };
  const candidateMap = new Map<string, Record<string, unknown>>();
  if (index) {
    for (const entry of index.getNodesByGrams(bigrams)) {
      candidateMap.set(entry.node.id, summaryFromIndexedNode(entry));
    }
    for (const id of [...hintSet, ...selectedIds]) {
      const entry = index.getNode(id);
      if (entry) candidateMap.set(id, summaryFromIndexedNode(entry));
    }
  } else {
    for (const node of summaries) candidateMap.set(String(node.id), node);
  }
  const scored = [...candidateMap.values()]
    .map((node, order) => ({ node, order, score: scoreCandidate(node) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order);
  const intentRanked = scored.length > 0;
  const bfsFallback = index
    ? index.queryNodes({ limit: maxNodes, offset: 0 }).nodes.map(summaryFromIndexedNode)
    : summaries.slice(0, maxNodes);
  const chosen = intentRanked ? scored.slice(0, maxNodes).map((entry) => entry.node) : bfsFallback;
  const chosenIds = new Set(chosen.map((node) => String(node.id)));
  for (const node of [...chosen]) {
    let parentId = typeof node.parentId === "string" ? node.parentId : "";
    while (parentId && chosenIds.size < maxNodes && !chosenIds.has(parentId)) {
      const parent = parentOf(parentId);
      if (!parent) break;
      chosen.push(parent);
      chosenIds.add(parentId);
      parentId = typeof parent.parentId === "string" ? parent.parentId : "";
    }
  }
  const endpointId = (endpoint: unknown): string =>
    endpoint && typeof endpoint === "object" && "nodeId" in endpoint && typeof endpoint.nodeId === "string"
      ? endpoint.nodeId
      : "";
  const relevantEdges = index
    ? index.getEdgesForNodes([...chosenIds])
    : document.edges.filter((edge) => chosenIds.has(endpointId(edge.from)) || chosenIds.has(endpointId(edge.to)));
  const compactNodes = TEXT_ONLY_INTENT.test(text)
    ? chosen.map((node) => {
      const copy: Record<string, unknown> = { ...node };
      delete copy.width;
      delete copy.height;
      return copy;
    })
    : chosen;
  const edges = relevantEdges.slice(0, maxEdges).map((edge) => ({
    id: edge.id,
    parentId: edge.parentId,
    from: compactEndpoint(edge.from),
    to: compactEndpoint(edge.to),
    routeType: edge.data.routeType ?? document.settings.connectorRouteType ?? "orthogonal",
    ...(labels.has(edge.id) ? { label: labels.get(edge.id) } : {}),
  }));
  const truncatedNodes = total > chosen.length;
  const truncatedEdges = relevantEdges.length > edges.length;
  return JSON.stringify({
    documentId: document.id,
    rootNodeCount: document.nodes.length,
    nodeCount: total,
    edgeCount: document.edges.length,
    zoomPercent: Math.round((editor.app.tree.scaleX || 1) * 100),
    selectedIds: [...selectedIds],
    nodeKinds: kinds,
    groupCount,
    groups,
    ...(index ? { snapshotMode: intentRanked ? "intent" : "bfs" } : {}),
    nodes: compactNodes,
    edges,
    ...(truncatedNodes && !intentRanked ? { nextOffsetNodes: chosen.length } : {}),
    ...(truncatedEdges ? { relatedNodeIds: [...chosenIds], relatedEdgeCount: relevantEdges.length } : {}),
    ...(truncatedNodes || truncatedEdges
      ? { lookupHint: "按关键词/文档 ID 用 search_elements 或 get_canvas_info 精确定位，不要用本快照节点数做 BFS 页偏移" }
      : {}),
    truncated: truncatedNodes || truncatedEdges,
  });
}

// Document snapshots are shared immutable roots: reuse BFS summaries and node
// lookups while the canvas has not changed, avoiding repeated full-tree scans.
const canvasSummaryCache = new WeakMap<DocumentNode[], Map<string, ReturnType<typeof summarizeCanvasNodes>>>();
const CANVAS_SUMMARY_CACHE_LIMIT = 32;
function cachedCanvasSummary(editor: Editor, options: CanvasNodeQuery | number) {
  if (getCanvasIndex(editor)) return summarizeCanvasNodes(editor, options);
  const nodes = editor.document.snapshot().nodes;
  const key = JSON.stringify(options);
  let byKey = canvasSummaryCache.get(nodes);
  if (!byKey) {
    byKey = new Map();
    canvasSummaryCache.set(nodes, byKey);
  }
  const cached = byKey.get(key);
  if (cached) return cached;
  const result = summarizeCanvasNodes(editor, options);
  if (byKey.size >= CANVAS_SUMMARY_CACHE_LIMIT) byKey.clear();
  byKey.set(key, result);
  return result;
}

// DocumentStore uses structural sharing: unchanged child arrays keep their
// reference across revisions, so caching the index per subtree array avoids
// rebuilding the whole node index after every edit.
const nodeIndexCache = new WeakMap<DocumentNode[], Map<string, DocumentNode>>();
function getNodeIndex(nodes: DocumentNode[]): Map<string, DocumentNode> {
  const cached = nodeIndexCache.get(nodes);
  if (cached) return cached;
  const index = new Map<string, DocumentNode>();
  for (const node of nodes) {
    index.set(node.id, node);
    if (node.children.length) {
      for (const [id, child] of getNodeIndex(node.children)) index.set(id, child);
    }
  }
  nodeIndexCache.set(nodes, index);
  return index;
}

function findDocumentNode(editor: Editor, id: string): DocumentNode | undefined {
  return getCanvasIndex(editor)?.getNode(id)?.node ?? editor.document.getNode(id);
}

function getTargetIds(editor: Editor, args: Record<string, unknown>): string[] {
  if (args.ids === undefined) {
    return (editor.app.editor.list ?? []).map((element) => editor.renderer.getId(element));
  }
  if (
    !Array.isArray(args.ids) ||
    !args.ids.length ||
    args.ids.some((id) => typeof id !== "string" || !id)
  ) {
    throw new Error("ids 必须是非空文档 ID 数组");
  }
  const ids = [...new Set(args.ids as string[])];
  const index = getCanvasIndex(editor);
  const edges = index ? undefined : new Set(editor.document.snapshot().edges.map((edge) => edge.id));
  for (const id of ids) {
    if (!findDocumentNode(editor, id) && !(index ? index.getEdge(id) : edges!.has(id))) {
      throw new Error(`目标不存在: ${id}`);
    }
  }
  return ids;
}

type ToolCategory =
  "file" | "edit" | "shape" | "layout" | "template" | "text" | "view" | "canvas" | "system" | "interaction";

interface ToolParameter {
  type: "string" | "number" | "integer" | "array" | "boolean" | "object";
  description?: string;
  enum?: string[];
  items?: ToolParameter;
  properties?: Record<string, ToolParameter>;
  required?: string[];
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minLength?: number;
  maxLength?: number;
}

export interface AgentTool {
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, ToolParameter>; required?: string[] };
  execute: (editor: Editor, args: Record<string, unknown>, context?: AgentToolContext) => Promise<string> | string;
  category: ToolCategory;
  mcp?: { readOnly?: boolean; requiresIds?: boolean };
  transaction?: boolean;
}

export function validateToolArguments(tool: AgentTool, args: Record<string, unknown>) {
  const validate = (name: string, value: unknown, rule: ToolParameter) => {
    if (rule.type === "array") {
      if (!Array.isArray(value) || value.length < (rule.minItems ?? 0) || value.length > (rule.maxItems ?? Infinity) || (rule.uniqueItems && new Set(value).size !== value.length))
        throw new Error(`无效的数组参数: ${name}`);
      const itemRule = rule.items;
      if (itemRule) value.forEach((item) => validate(name, item, itemRule));
    } else if (rule.type === "number" || rule.type === "integer") {
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        (rule.type === "integer" && !Number.isInteger(value)) ||
        value < (rule.minimum ?? -Infinity) ||
        value > (rule.maximum ?? Infinity)
      )
        throw new Error(`无效的数值参数: ${name}`);
    } else if (rule.type === "boolean") {
      if (typeof value !== "boolean") throw new Error(`无效的布尔参数: ${name}`);
    } else if (rule.type === "object") {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`无效的对象参数: ${name}`);
      const record = value as Record<string, unknown>;
      for (const key of rule.required ?? []) {
        if (record[key] === undefined) throw new Error(`缺少参数: ${name}.${key}`);
      }
      for (const [key, item] of Object.entries(record)) {
        if (!Object.hasOwn(rule.properties ?? {}, key))
          throw new Error(`未知参数: ${name}.${key}。允许参数: ${Object.keys(rule.properties ?? {}).join(", ") || "无"}`);
        validate(`${name}.${key}`, item, rule.properties![key]!);
      }
    } else if (typeof value !== "string" || value.trim().length < (rule.minLength ?? 0) || value.length > (rule.maxLength ?? Infinity)) throw new Error(`无效的字符串参数: ${name}`);
    if (rule.enum && !rule.enum.includes(String(value))) throw new Error(`不支持的参数值: ${name}`);
  };
  for (const name of tool.parameters.required ?? []) {
    if (args[name] === undefined) throw new Error(`缺少参数: ${name}`);
  }
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(tool.parameters.properties, name))
      throw new Error(`未知参数: ${name}。允许参数: ${Object.keys(tool.parameters.properties).join(", ") || "无"}。请使用原始参数名，不要翻译。`);
    const rule = tool.parameters.properties[name]!;
    validate(name, value, rule);
  }
}

async function executeCommand(editor: Editor, id: string) {
  const result = await editor.commands.execute(id);
  if (!result.success) throw new Error(result.message);
  return result.message;
}

function commandTool(
  name: string,
  description: string,
  category: ToolCategory,
  id: string,
): AgentTool {
  return {
    name,
    description,
    category,
    parameters: { type: "object", properties: {} },
    execute: (editor) => executeCommand(editor, id),
  };
}

function mediaCommandTool(name: string, label: string, action: string): AgentTool {
  return {
    ...commandTool(name, `通过文件选择器插入${label}；仅在用户明确要求插入媒体时使用。`, "file", action),
    transaction: false,
  };
}

const AGENT_TOOLS: AgentTool[] = [
  // 文件操作
  commandTool("save_file", "保存当前流程图文件", "file", ACTION_NAME.SAVE),
  {
    ...commandTool("load_file", "加载流程图文件（会替换当前画布）", "file", ACTION_NAME.LOAD),
    transaction: false,
  },
  mediaCommandTool("insert_image", "图片", ACTION_NAME.INSERT_IMAGE),
  mediaCommandTool("insert_video", "视频", ACTION_NAME.INSERT_VIDEO),
  mediaCommandTool("insert_audio", "音频", ACTION_NAME.INSERT_AUDIO),
  commandTool("export_png", "导出为 PNG 图片", "file", ACTION_NAME.EXPORT_PNG),
  commandTool("export_svg", "导出为 SVG 矢量图", "file", ACTION_NAME.EXPORT_SVG),

  // 编辑操作
  commandTool("undo", "撤销上一步操作", "edit", ACTION_NAME.UNDO),
  commandTool("redo", "重做上一步操作", "edit", ACTION_NAME.REDO),
  commandTool("delete", "删除选中的元素（可通过撤销恢复）", "edit", ACTION_NAME.DELETE),
  {
    name: "delete_elements",
    category: "edit",
    mcp: { requiresIds: true },
    description: "按稳定文档 ID 删除指定元素，包括单条连接线（可通过撤销恢复）",
    parameters: {
      type: "object",
      properties: { ids: REQUIRED_TARGET_IDS_PARAMETER },
      required: ["ids"],
    },
    execute: async (editor, args) => {
      const ids = getTargetIds(editor, args);
      const result = await editor.commands.execute("document.elements.delete", { ids });
      if (!result.success) throw new Error(result.message);
      return result.message;
    },
  },
  {
    name: "optimize_connectors",
    category: "edit",
    mcp: {},
    description: "将选中的连线（或指定文档 ID）恢复为自动端点，让运行时按真实布局、障碍物和已有连线重新选择最佳连接点与路径",
    parameters: {
      type: "object",
      properties: { ids: TARGET_IDS_PARAMETER },
      required: [],
    },
    execute: async (editor, args) => {
      const edges = new Set(editor.document.snapshot().edges.map((edge) => edge.id));
      let ids: string[];
      if (args.ids === undefined) {
        ids = [...new Set((editor.app.editor.list ?? []).map((element) => editor.renderer.getId(element)))]
          .filter((id) => edges.has(id));
      } else {
        const requested = getTargetIds(editor, args);
        ids = requested.filter((id) => edges.has(id));
        if (ids.length !== requested.length) throw new Error("目标中包含非连接线元素");
      }
      if (!ids.length) throw new Error("请先选中要重算的连线");
      const result = await editor.commands.execute("document.connectors.resetPorts", { ids });
      if (!result.success) throw new Error(result.message);
      return result.message;
    },
  },
  commandTool("copy", "复制选中的元素", "edit", ACTION_NAME.COPY),
  commandTool("cut", "剪切选中的元素（可通过撤销恢复）", "edit", ACTION_NAME.CUT),
  commandTool("paste", "粘贴复制的元素", "edit", ACTION_NAME.PASTE),
  commandTool("duplicate", "复制选中元素到偏移位置", "edit", ACTION_NAME.DUPLICATE),
  commandTool("select_all", "选中画布上所有元素", "edit", ACTION_NAME.SELECT_ALL),
  {
    name: "select_elements",
    category: "interaction",
    mcp: { readOnly: true, requiresIds: true },
    transaction: false,
    description: "按稳定文档 ID 选中节点或连接线；只改变选区，不修改文档",
    parameters: {
      type: "object",
      properties: { ids: REQUIRED_TARGET_IDS_PARAMETER },
      required: ["ids"],
    },
    execute: (editor, args) => {
      const ids = getTargetIds(editor, args);
      const elements = ids
        .map((id) => editor.renderer.getNode(id))
        .filter((element): element is NonNullable<typeof element> => Boolean(element));
      if (elements.length !== ids.length) throw new Error("无法定位部分目标元素，请先刷新画布状态");
      editor.app.editor.select(elements);
      return JSON.stringify({ selectedIds: ids, count: elements.length });
    },
  },

  // 布局操作
  {
    name: "align",
    category: "layout",
    description: "对齐选中的元素",
    parameters: {
      type: "object",
      properties: {
        direction: {
          type: "string",
          enum: ["left", "center", "right", "top", "middle", "bottom"],
          description: "对齐方向",
        },
      },
      required: ["direction"],
    },
    execute: async (editor, args) => {
      const direction = args.direction as string;
      const actionMap: Record<string, string> = {
        left: ACTION_NAME.ALIGN_LEFT,
        center: ACTION_NAME.ALIGN_CENTER,
        right: ACTION_NAME.ALIGN_RIGHT,
        top: ACTION_NAME.ALIGN_TOP,
        middle: ACTION_NAME.ALIGN_MIDDLE,
        bottom: ACTION_NAME.ALIGN_BOTTOM,
      };
      const action = actionMap[direction];
      if (!action) throw new Error(`不支持的对齐方向: ${direction}`);
      return executeCommand(editor, action);
    },
  },
  {
    name: "distribute",
    category: "layout",
    description: "均匀分布选中的元素",
    parameters: {
      type: "object",
      properties: {
        direction: {
          type: "string",
          enum: ["horizontal", "vertical"],
          description: "分布方向",
        },
      },
      required: ["direction"],
    },
    execute: async (editor, args) => {
      const direction = args.direction as string;
      const action =
        direction === "horizontal"
          ? ACTION_NAME.DISTRIBUTE_HORIZONTAL
          : ACTION_NAME.DISTRIBUTE_VERTICAL;
      return executeCommand(editor, action);
    },
  },
  commandTool("group", "将选中的元素编组", "layout", ACTION_NAME.GROUP),
  commandTool("ungroup", "取消选中的编组", "layout", ACTION_NAME.UNGROUP),

  // 图层操作
  {
    name: "fix_layout",
    category: "layout",
    mcp: {},
    description: "一键修复节点重叠和间距过近：按真实渲染尺寸推开目标节点（默认全部顶层节点）到至少 gap 像素，并重算相关连线端口；无需逐个 set_style。",
    parameters: {
      type: "object",
      properties: {
        ids: TARGET_IDS_PARAMETER,
        gap: {
          type: "number",
          minimum: MIN_NODE_GAP,
          maximum: 200,
          description: `最小间距，默认 ${MIN_NODE_GAP}px`,
        },
      },
      required: [],
    },
    execute: (editor, args) => {
      const gap = typeof args.gap === "number" ? args.gap : MIN_NODE_GAP;
      const roots = editor.document.snapshot().nodes ?? [];
      const rootOf = new Map<string, string>();
      const visit = (nodes: readonly DocumentNode[], rootId: string) => {
        for (const node of nodes) {
          rootOf.set(node.id, rootId);
          visit(node.children, rootId);
        }
      };
      for (const node of roots) visit([node], node.id);
      const requested = Array.isArray(args.ids) ? (args.ids as string[]) : undefined;
      const targetIds = requested
        ? [...new Set(requested.map((id) => rootOf.get(id)).filter((id): id is string => Boolean(id)))]
        : roots.map((node) => node.id);
      if (!targetIds.length) return JSON.stringify({ message: "画布上没有需要修复的节点", movedCount: 0, gap });

      const rootById = new Map(roots.map((node) => [node.id, node]));
      const targetSet = new Set(targetIds);
      // Only measure rendered bounds for nodes near the targets: on a large
      // canvas, getBounds() for every root on every drawing turn is wasteful.
      const shortlist = new Set(targetIds);
      if (requested) {
        const margin = gap + 48;
        const targetDataBoxes = targetIds.map((id) => {
          const node = rootById.get(id);
          return node ? {
            x: Number(node.data.x ?? 0),
            y: Number(node.data.y ?? 0),
            width: Number(node.data.width) || 120,
            height: Number(node.data.height) || 72,
          } : undefined;
        }).filter((box): box is { x: number; y: number; width: number; height: number } => Boolean(box));
        const maxShortlist = Math.max(targetIds.length, 240);
        for (const node of roots) {
          if (shortlist.size >= maxShortlist) break;
          if (targetSet.has(node.id) || node.data.visible === false) continue;
          const x = Number(node.data.x ?? 0);
          const y = Number(node.data.y ?? 0);
          const width = Number(node.data.width) || 120;
          const height = Number(node.data.height) || 72;
          const near = targetDataBoxes.some((box) =>
            x < box.x + box.width + margin && x + width > box.x - margin
            && y < box.y + box.height + margin && y + height > box.y - margin);
          if (near) shortlist.add(node.id);
        }
      } else {
        for (const node of roots) shortlist.add(node.id);
      }

      const boxes: LayoutBox[] = [];
      for (const id of shortlist) {
        const node = rootById.get(id);
        if (!node || node.data.visible === false) continue;
        const size = renderedNodeSize(editor, node);
        boxes.push({
          id,
          x: Number(node.data.x ?? 0),
          y: Number(node.data.y ?? 0),
          width: size.width,
          height: size.height,
        });
      }
      if (boxes.length < 2) return JSON.stringify({ message: "节点不足 2 个，无需调整", movedCount: 0, gap });
      if (!findLayoutConflicts(boxes, gap).length) {
        return JSON.stringify({ message: `布局检查通过，最小间距 ${gap}px 内无冲突`, movedCount: 0, gap });
      }

      const positions = resolveLayoutConflicts(boxes, gap);
      const patches: Record<string, JsonObject> = {};
      const moved: Array<{ id: string; x: number; y: number }> = [];
      for (const box of boxes) {
        if (!targetSet.has(box.id)) continue;
        const next = positions.get(box.id);
        if (!next) continue;
        const x = Math.round(next.x);
        const y = Math.round(next.y);
        if (Math.abs(x - box.x) < 0.5 && Math.abs(y - box.y) < 0.5) continue;
        patches[box.id] = { x, y };
        moved.push({ id: box.id, x, y });
      }
      if (!moved.length) return JSON.stringify({ message: `布局检查通过，最小间距 ${gap}px 内无冲突`, movedCount: 0, gap });
      editor.documentCommands.updateNodes(patches);
      const movedSet = new Set(moved.map((item) => item.id));
      const edgeIds = (editor.document.snapshot?.().edges ?? [])
        .filter((edge) => ("nodeId" in edge.from && movedSet.has(edge.from.nodeId))
          || ("nodeId" in edge.to && movedSet.has(edge.to.nodeId)))
        .map((edge) => edge.id);
      const resetPorts = edgeIds.length ? editor.documentCommands.resetConnectorPorts?.(edgeIds) ?? 0 : 0;
      return JSON.stringify({
        message: `已修复 ${moved.length} 个节点的位置，最小间距 ${gap}px${resetPorts ? `，重算 ${resetPorts} 条连线端口` : ""}`,
        movedCount: moved.length,
        gap,
        moved: moved.slice(0, 50),
      });
    },
  },
  commandTool("bring_forward", "将选中的元素上移一层", "layout", ACTION_NAME.BRING_FORWARD),
  commandTool("send_backward", "将选中的元素下移一层", "layout", ACTION_NAME.SEND_BACKWARD),
  commandTool("bring_to_front", "将选中的元素置于顶层", "layout", ACTION_NAME.BRING_TO_FRONT),
  commandTool("send_to_back", "将选中的元素置于底层", "layout", ACTION_NAME.SEND_TO_BACK),

  // 图形创建
  {
    name: "create_shape",
    category: "shape",
    mcp: {},
    description: "在画布上创建图形",
    parameters: {
      type: "object",
      properties: {
        shape_type: {
          type: "string",
          enum: Object.keys(SHAPE_TOOLS),
          description: "图形类型",
        },
        x: {
          type: "number",
          description: "X 坐标（可选，默认画布中心）",
        },
        y: {
          type: "number",
          description: "Y 坐标（可选，默认画布中心）",
        },
        width: {
          type: "number",
          description: "宽度（可选）",
        },
        height: {
          type: "number",
          description: "高度（可选）",
        },
        text: {
          type: "string",
          description: "图形内的文本（可选）",
        },
      },
      required: ["shape_type"],
    },
    execute: (editor, args) => {
      const shapeType = args.shape_type as string;
      const tool = SHAPE_TOOLS[shapeType];
      if (!Object.hasOwn(SHAPE_TOOLS, shapeType)) throw new Error(`不支持的图形类型: ${shapeType}`);
      const defaults = shapeDefaultSize(tool);

      const x = typeof args.x === "number" ? args.x : 200;
      const y = typeof args.y === "number" ? args.y : 200;
      const width = typeof args.width === "number" ? args.width : defaults.width;
      const height = typeof args.height === "number" ? args.height : defaults.height;

      const element = editor.createShape({
        tool,
        x,
        y,
        width,
        height,
        text: typeof args.text === "string" ? args.text : undefined,
      }, { select: false });
      if (element) {
        const id = editor.renderer.getId(element);
        return JSON.stringify({ message: `已创建 ${shapeType} 图形`, id });
      }
      throw new Error(`创建 ${shapeType} 图形失败`);
    },
  },

  // 批量创建图形
  {
    name: "batch_create_shapes",
    category: "shape",
    mcp: {},
    description: "按网格批量创建同类型图形，支持文本数组，自动按图形尺寸计算无重叠的排列步长。",
    parameters: {
      type: "object",
      properties: {
        shape_type: {
          type: "string",
          enum: Object.keys(SHAPE_TOOLS),
          description: "所有图形的类型",
        },
        count: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: "创建数量（1-20）",
        },
        texts: {
          type: "array",
          description: "可选的文本数组，对应每个图形。如果少于 count，剩余图形无文本",
          items: { type: "string" },
        },
        start_x: {
          type: "number",
          description: "起始 X 坐标（可选，默认 100）",
        },
        start_y: {
          type: "number",
          description: "起始 Y 坐标（可选，默认 100）",
        },
        width: {
          type: "number",
          minimum: 1,
          description: "每个图形的宽度（可选，默认 120）",
        },
        height: {
          type: "number",
          minimum: 1,
          description: "每个图形的高度（可选，默认 72）",
        },
        spacing_x: {
          type: "number",
          minimum: 0,
          description: "水平坐标步长，至少为宽度 + 30（可选，默认宽度 + 30）",
        },
        spacing_y: {
          type: "number",
          minimum: 0,
          description: "垂直坐标步长，至少为高度 + 28（可选，默认高度 + 28）",
        },
        columns: {
          type: "integer",
          minimum: 0,
          description: "网格列数。0 表示水平排列（可选，默认 5）",
        },
      },
      required: ["shape_type", "count"],
    },
    execute: (editor, args) => {
      const shapeType = args.shape_type as string;
      const count = args.count as number;
      const texts = Array.isArray(args.texts) ? (args.texts as string[]) : [];
      const startX = typeof args.start_x === "number" ? args.start_x : 100;
      const startY = typeof args.start_y === "number" ? args.start_y : 100;
      const requestedSpacingX = typeof args.spacing_x === "number" ? args.spacing_x : 0;
      const requestedSpacingY = typeof args.spacing_y === "number" ? args.spacing_y : 0;
      const columns =
        args.columns === 0 ? count : typeof args.columns === "number" ? args.columns : 5;

      const tool = SHAPE_TOOLS[shapeType];
      if (!Object.hasOwn(SHAPE_TOOLS, shapeType)) throw new Error(`不支持的图形类型: ${shapeType}`);
      const defaults = shapeDefaultSize(tool);
      const shapeWidth = typeof args.width === "number" ? args.width : defaults.width;
      const shapeHeight = typeof args.height === "number" ? args.height : defaults.height;
      const stepX = Math.max(shapeWidth + 30, requestedSpacingX);
      const stepY = Math.max(shapeHeight + 28, requestedSpacingY);

      let created = 0;
      const ids: string[] = [];
      const elements = editor.createShapes(Array.from({ length: count }, (_, i) => {
        const col = i % columns;
        const row = Math.floor(i / columns);
        return {
          tool,
          x: startX + col * stepX,
          y: startY + row * stepY,
          width: shapeWidth,
          height: shapeHeight,
          text: texts[i],
        };
      }), { select: false });
      for (const element of elements) {
        ids.push(editor.renderer.getId(element));
      }
      created = elements.length;
      return JSON.stringify({
        message: `已批量创建 ${created}/${count} 个 ${shapeType} 图形`,
        ids,
        layout: { columns, spacing_x: stepX, spacing_y: stepY },
      });
    },
  },

  // 语义建图：一次生成节点与连线，不需要 Agent 计算坐标
  {
    name: "create_flowchart",
    category: "shape",
    mcp: {},
    description: "按语义节点和连线一次生成流程图，无需计算坐标：内部按图形尺寸估算文本换行、自动分层布局并消解重叠，同来源连线共用端点并按来源配色区分，返回每个语义 key 对应的文档 ID。",
    parameters: {
      type: "object",
      properties: {
        nodes: {
          type: "array",
          minItems: 1,
          maxItems: 40,
          description: "语义节点列表",
          items: {
            type: "object",
            properties: {
              key: { type: "string", minLength: 1, maxLength: 60, description: "语义键名，供 edges 引用（如 start、check）" },
              text: { type: "string", maxLength: 200, description: "节点显示文本" },
              shape: { type: "string", description: "图形类型，取值同 create_shape 的 shape_type（默认 flow_process）" },
            },
            required: ["key"],
          },
        },
        edges: {
          type: "array",
          maxItems: 100,
          description: "连线列表，from/to 引用 nodes 的 key",
          items: {
            type: "object",
            properties: {
              from: { type: "string", minLength: 1, description: "起始节点 key" },
              to: { type: "string", minLength: 1, description: "目标节点 key" },
            },
            required: ["from", "to"],
          },
        },
        direction: { type: "string", enum: ["TB", "LR"], description: "布局方向，默认 TB（自上而下）" },
        gap: {
          type: "number",
          minimum: MIN_NODE_GAP,
          maximum: 200,
          description: `节点最小间距，默认 ${MIN_NODE_GAP * 2}px`,
        },
      },
      required: ["nodes"],
    },
    execute: (editor, args) => {
      const rawNodes = args.nodes as Array<{ key: string; text?: string; shape?: string }>;
      const keys = rawNodes.map((node) => node.key);
      if (new Set(keys).size !== keys.length) throw new Error("节点 key 不能重复");
      const layoutNodes = rawNodes.map((node) => {
        const shapeType = node.shape ?? "flow_process";
        if (!FLOWCHART_TOOLS.has(shapeType)) throw new Error(`不支持的流程图图形类型: ${shapeType}`);
        const defaults = shapeDefaultSize(SHAPE_TOOLS[shapeType]);
        const size = estimateNodeSize({
          width: defaults.width,
          height: defaults.height,
          text: node.text,
          kind: shapeType.startsWith("flow_") ? shapeType : undefined,
        });
        return { key: node.key, tool: SHAPE_TOOLS[shapeType], text: node.text, ...size };
      });
      const rawEdges = Array.isArray(args.edges) ? (args.edges as Array<{ from: string; to: string }>) : [];
      const keySet = new Set(keys);
      const edges = rawEdges.map((edge) => {
        if (!keySet.has(edge.from)) throw new Error(`连线起始 key 不存在: ${edge.from}`);
        if (!keySet.has(edge.to)) throw new Error(`连线目标 key 不存在: ${edge.to}`);
        if (edge.from === edge.to) throw new Error("不能连接节点自身");
        return { from: edge.from, to: edge.to };
      });
      const gap = typeof args.gap === "number" ? args.gap : MIN_NODE_GAP * 2;
      const direction = args.direction === "LR" ? "LR" : "TB";
      const positions = computeLayeredLayout(
        layoutNodes.map((node) => ({ id: node.key, width: node.width, height: node.height })),
        edges,
        { direction, gap },
      );
      const elements = editor.createShapes(layoutNodes.map((node) => {
        const pos = positions.get(node.key) ?? { x: 100, y: 100 };
        return {
          tool: node.tool,
          x: Math.round(pos.x),
          y: Math.round(pos.y),
          width: node.width,
          height: node.height,
          text: node.text,
        };
      }), { select: false });
      const idsByKey: Record<string, string> = {};
      layoutNodes.forEach((node, index) => {
        const element = elements[index];
        if (element) idsByKey[node.key] = editor.renderer.getId(element);
      });
      if (Object.keys(idsByKey).length !== layoutNodes.length) throw new Error("创建流程图节点失败");

      const documentRouteType = editor.document.snapshot?.()?.settings?.connectorRouteType;
      const routeType = typeof documentRouteType === "string" ? documentRouteType : getConnectorRouteType();
      const strokeBySource = new Map<string, string>();
      let paletteIndex = 0;
      for (const edge of edges) {
        if (!strokeBySource.has(edge.from)) {
          strokeBySource.set(edge.from, CONNECTOR_STROKE_PALETTE[paletteIndex++ % CONNECTOR_STROKE_PALETTE.length]);
        }
      }
      const edgeIds: string[] = [];
      for (const edge of edges) {
        edgeIds.push(editor.documentCommands.connectNodes(idsByKey[edge.from], idsByKey[edge.to], {
          routeType,
          stroke: strokeBySource.get(edge.from),
        }));
      }
      return JSON.stringify({
        message: `已生成 ${layoutNodes.length} 个节点、${edgeIds.length} 条连线的流程图`,
        nodeIds: idsByKey,
        edgeIds,
        direction,
        gap,
      });
    },
  },

  // 模板插入
  {
    name: "insert_template",
    category: "template",
    description: "插入固定内容的预设模板，支持位置和缩放；仅在用户明确要求模板或已确认模板内容符合需求时使用，不能代替定制绘制",
    parameters: {
      type: "object",
      properties: {
        template_type: {
          type: "string",
          enum: Object.keys(templateMap),
          description: "模板类型",
        },
        offset_x: {
          type: "number",
          description: "水平位置偏移（可选，默认为 100）",
        },
        offset_y: {
          type: "number",
          description: "垂直位置偏移（可选，默认为 80）",
        },
        scale: {
          type: "number",
          description: "缩放因子（可选，默认为 1，范围 0.5-2）",
        },
      },
      required: ["template_type"],
    },
    execute: async (editor, args) => {
      const templateType = args.template_type as string;
      const offsetX = typeof args.offset_x === "number" ? args.offset_x : 100;
      const offsetY = typeof args.offset_y === "number" ? args.offset_y : 80;
      const scale = Math.max(0.5, Math.min(2, typeof args.scale === "number" ? args.scale : 1));

      if (!TemplateRegistry.isValidKind(templateType)) {
        throw new Error(`不支持的模板类型: ${templateType}`);
      }

      const data = templateMap[templateType]();

      // 应用位置偏移和缩放
      const transformedGraph = {
        nodes: data.graph.nodes.map((node) => ({
          ...node,
          x: node.x * scale + offsetX,
          y: node.y * scale + offsetY,
          width: node.width * scale,
          height: node.height * scale,
        })),
        edges: data.graph.edges.map((edge) => ({ ...edge })),
      };

      const inserted = insertTemplateFlow(editor, transformedGraph, getTemplateStyle, data.settings);
      return JSON.stringify({
        message: `已插入 ${templateType} 模板${scale !== 1 ? ` (缩放 ${Math.round(scale * 100)}%)` : ""}`,
        nodeIds: inserted?.nodeIds ?? [],
        edgeCount: inserted?.edgeCount ?? 0,
        labelCount: inserted?.labelCount ?? 0,
      });
    },
  },

  // 属性修改
  {
    name: "set_style",
    category: "shape",
    mcp: { requiresIds: true },
    description:
      "按文档 ids 修改元素的样式、位置、尺寸和圆角；省略 ids 时修改当前选区。组合的样式自动应用到形状子元素。",
    parameters: {
      type: "object",
      properties: {
        ids: TARGET_IDS_PARAMETER,
        fill: {
          type: "string",
          description: "填充颜色（如 #ff0000 或 red）",
        },
        stroke: {
          type: "string",
          description: "边框颜色",
        },
        stroke_width: {
          type: "number",
          description: "边框宽度",
        },
        dash_pattern: {
          type: "array",
          items: { type: "number" },
          description: "连线虚线样式（如 [8, 6]；空数组为实线），用于区分不同分支连线",
        },
        opacity: {
          type: "number",
          description: "透明度（0-1）",
        },
        x: {
          type: "number",
          description: "X 坐标位置（文档逻辑坐标，与缩放无关）",
        },
        y: {
          type: "number",
          description: "Y 坐标位置（文档逻辑坐标，与缩放无关）",
        },
        width: {
          type: "number",
          description: "宽度（最小值为 1）",
        },
        height: {
          type: "number",
          description: "高度（最小值为 1）",
        },
        rotation: {
          type: "number",
          description: "旋转角度（度数）",
        },
        corner_radius: {
          type: "number",
          description: "圆角半径",
        },
      },
      required: [],
    },
    execute: (editor, args) => {
      const ids = getTargetIds(editor, args);
      if (ids.length === 0) {
        throw new Error("请先选中要修改的元素");
      }
      const keys = [
        "x",
        "y",
        "width",
        "height",
        "rotation",
        "fill",
        "stroke",
        "stroke_width",
        "dash_pattern",
        "opacity",
        "corner_radius",
      ];
      const patch = Object.fromEntries(
        keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]),
      );
      if (!Object.keys(patch).length) throw new Error("未提供要修改的属性");
      return editor.commands
        .execute("document.presentation.update", {
          ids,
          patch,
        })
        .then((result) => {
          if (!result.success)
            throw new Error(
              `${result.message}。请核对当前快照或 search_elements 中的稳定文档 ID，属性适用于目标类型；文字颜色、字号请改用 modify_text。`,
            );
          return result.message;
        });
    },
  },

  // 文字修改
  {
    name: "modify_text",
    category: "text",
    mcp: { requiresIds: true },
    description:
      "按文档 ids 修改文字内容、字号和颜色；省略 ids 时使用当前选区。自动处理节点和组合内的文字。",
    parameters: {
      type: "object",
      properties: {
        ids: TARGET_IDS_PARAMETER,
        text: {
          type: "string",
          description: "文字内容",
        },
        font_size: {
          type: "number",
          description: "字号（如 14）",
        },
        text_color: {
          type: "string",
          description: "文字颜色（如 #000000）",
        },
      },
      required: [],
    },
    execute: (editor, args) => {
      const ids = getTargetIds(editor, args);
      if (ids.length === 0) {
        throw new Error("请先选中要修改文字的元素");
      }

      const keys = ["text", "font_size", "text_color"];
      const patch = Object.fromEntries(
        keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]),
      );
      if (!Object.keys(patch).length) throw new Error("未提供要修改的文字属性");
      return editor.commands
        .execute("document.presentation.update", {
          ids,
          patch,
        })
        .then((result) => {
          if (!result.success)
            throw new Error(
              `${result.message}。请核对当前快照或 search_elements 中的稳定文档 ID，目标是包含文字的元素。`,
            );
          return result.message;
        });
    },
  },

  // 视图控制
  { ...commandTool("zoom_fit", "适应画布内容", "view", ACTION_NAME.VIEW_FIT), transaction: false },
  { ...commandTool("zoom_in", "放大画布", "view", ACTION_NAME.ZOOM_IN), transaction: false },
  { ...commandTool("zoom_out", "缩小画布", "view", ACTION_NAME.ZOOM_OUT), transaction: false },
  { ...commandTool("zoom_reset", "重置缩放为 100%", "view", ACTION_NAME.ZOOM_RESET), transaction: false },

  // 画布操作
  commandTool("clear_canvas", "清空画布上的所有元素（可通过撤销恢复）", "canvas", ACTION_NAME.CLEAR_CANVAS),
  {
    name: "get_canvas_info",
    category: "canvas",
    mcp: { readOnly: true },
    transaction: false,
    description: "获取画布逻辑节点、文字、文档坐标、连线端点及当前选区，绘制或验证前使用。坐标不受视图缩放影响；支持按关键词/文档 ID/分页查询节点与连线，大画布用 offset_nodes/offset_edges 逐页遍历，用 related_node_ids 查指定节点的关联连线。",
    parameters: {
      type: "object",
      properties: {
        max_nodes: { type: "integer", description: `最多返回多少节点，默认 ${MAX_CANVAS_INFO_NODES}，上限 ${MAX_CANVAS_INFO_NODES}（超出自动截断）` },
        max_edges: { type: "integer", description: `最多返回多少连线，默认 ${MAX_CANVAS_INFO_EDGES}，上限 ${MAX_CANVAS_INFO_EDGES}（超出自动截断）` },
        offset_nodes: { type: "integer", minimum: 0, maximum: MAX_OFFSET, description: "节点分页起点，默认 0" },
        offset_edges: { type: "integer", minimum: 0, maximum: MAX_OFFSET, description: "连线分页起点，默认 0" },
        query: { type: "string", description: "按文字、name、kind 或类型过滤节点" },
        ids: { type: "array", items: { type: "string" }, description: "只返回指定稳定文档 ID 的节点" },
        related_node_ids: { type: "array", items: { type: "string" }, description: "只返回端点连到这些节点 ID 的连接线" },
      },
      required: [],
    },
    execute: (editor, args) => {
      const document = editor.document.snapshot();
      const maxNodes = clampLimit(args.max_nodes, MAX_CANVAS_INFO_NODES, MAX_CANVAS_INFO_NODES);
      const maxEdges = clampLimit(args.max_edges, MAX_CANVAS_INFO_EDGES, MAX_CANVAS_INFO_EDGES);
      const offsetNodes = normalizeOffset(args.offset_nodes);
      const offsetEdges = normalizeOffset(args.offset_edges);
      const { summaries: nodes, total: nodeCount, labels, kinds, groups, groupCount } = cachedCanvasSummary(editor, {
        limit: maxNodes,
        offset: offsetNodes,
        query: typeof args.query === "string" ? args.query : undefined,
        ids: Array.isArray(args.ids) ? args.ids.filter((id): id is string => typeof id === "string") : undefined,
      });
      const scale = editor.app.tree.scaleX || 1;
      const zoomPercent = Math.round(scale * 100);
      const selectedIds = [...new Set((editor.app.editor.list ?? []).map((element) => editor.renderer.getId(element)))];
      const relatedIds = Array.isArray(args.related_node_ids)
        ? new Set(args.related_node_ids.filter((id): id is string => typeof id === "string"))
        : undefined;
      const endpointId = (endpoint: unknown): string =>
        endpoint && typeof endpoint === "object" && "nodeId" in endpoint && typeof endpoint.nodeId === "string"
          ? endpoint.nodeId
          : "";
      const index = getCanvasIndex(editor);
      const matchingEdges = relatedIds
        ? (index ? index.getEdgesForNodes([...relatedIds]) : document.edges.filter((edge) => relatedIds.has(endpointId(edge.from)) || relatedIds.has(endpointId(edge.to))))
        : document.edges;
      const edges = matchingEdges.slice(offsetEdges, offsetEdges + maxEdges).map((edge) => ({
        id: edge.id,
        parentId: edge.parentId,
        from: edge.from,
        to: edge.to,
        routeType: edge.data.routeType ?? document.settings.connectorRouteType ?? "orthogonal",
        ...(labels.has(edge.id) ? { label: labels.get(edge.id) } : {}),
      }));
      const truncatedNodes = nodeCount > offsetNodes + nodes.length;
      const truncatedEdges = matchingEdges.length > offsetEdges + edges.length;
      return JSON.stringify({
        documentId: document.id,
        rootNodeCount: document.nodes.length,
        nodeCount,
        edgeCount: document.edges.length,
        matchedEdgeCount: matchingEdges.length,
        zoomPercent,
        selectedIds,
        nodeKinds: kinds,
        groupCount,
        groups,
        nodes,
        edges,
        ...(truncatedNodes ? { nextOffsetNodes: offsetNodes + nodes.length } : {}),
        ...(truncatedEdges ? { nextOffsetEdges: offsetEdges + edges.length } : {}),
        truncated: truncatedNodes || truncatedEdges,
      });
    },
  },
  {
    name: "get_selection_info",
    category: "canvas",
    mcp: { readOnly: true },
    transaction: false,
    description: "获取当前选区的文档节点和连接线信息，不包含内部渲染子元素。最多返回 50 个目标。",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
    execute: (editor) => {
      const ids = [
        ...new Set((editor.app.editor.list ?? []).map((element) => editor.renderer.getId(element))),
      ];
      const index = getCanvasIndex(editor);
      const document = editor.document.snapshot();
      const edges = index ? undefined : new Map(document.edges.map((edge) => [edge.id, edge]));
      const nodes = index ? undefined : (Array.isArray(document.nodes) ? getNodeIndex(document.nodes) : undefined);
      // 投影到摘要字段，避免返回递归渲染子树和完整 data 撑爆工具结果与 context。
      const elements = ids.slice(0, 50).map((id) => {
        const edge = index ? index.getEdge(id) : edges!.get(id);
        if (edge) {
          return {
            id: edge.id,
            type: "connector",
            from: edge.from,
            to: edge.to,
            ...(edge.data.routeType ? { routeType: edge.data.routeType } : {}),
          };
        }
        const node = index ? index.getNode(id)?.node : nodes?.get(id) ?? editor.document.getNode(id);
        if (!node) return undefined;
        const { x, y, width, height, kind, name } = node.data;
        const text = findNodeText(node);
        return {
          id: node.id,
          type: node.type,
          ...(typeof kind === "string" ? { kind } : {}),
          ...(typeof name === "string" ? { name } : {}),
          ...(text ? { text: text.slice(0, 160) } : {}),
          ...(typeof x === "number" ? { x } : {}),
          ...(typeof y === "number" ? { y } : {}),
          ...(typeof width === "number" ? { width } : {}),
          ...(typeof height === "number" ? { height } : {}),
        };
      }).filter(Boolean);
      return JSON.stringify({
        elements,
        total: ids.length,
        truncated: ids.length > 50,
      });
    },
  },

  {
    name: "screenshot_check",
    category: "canvas",
    mcp: { readOnly: true },
    transaction: false,
    description: "截取当前画布可见区域并做渲染态自校验：检查空白截图、节点重叠、间距过近与异常坐标，返回结构化问题报告；有冲突时调用 fix_layout 一键修复；截图在 AI 助手面板中展示，不修改画布。",
    parameters: { type: "object", properties: {}, required: [] },
    execute: async (editor, _args, context) => {
      const { report, capture } = await runScreenshotCheck(editor);
      if (capture) context?.onScreenshot?.(capture);
      return JSON.stringify(report);
    },
  },

  // 搜索与连接
  {
    name: "search_elements",
    category: "canvas",
    mcp: { readOnly: true },
    transaction: false,
    description:
      "按文字、节点类型、kind 或名称搜索文档逻辑节点，返回可用于修改和连接的稳定文档 ID；省略 query 时可按 offset/limit 分页遍历，支持 kind 过滤。",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "搜索关键词，匹配元素的文字内容、name、kind 或类型；省略时匹配全部节点",
        },
        kind: { type: "string", description: "按节点 kind 精确过滤" },
        offset: { type: "integer", minimum: 0, maximum: MAX_OFFSET, description: "分页起点，默认 0" },
        limit: { type: "integer", minimum: 1, maximum: MAX_SEARCH_LIMIT, description: "最多返回多少结果，默认 100" },
      },
      required: [],
    },
    execute: (editor, args) => {
      const query = String(args.query ?? "").trim().toLowerCase();
      const kind = String(args.kind ?? "").trim().toLowerCase();
      const offset = normalizeOffset(args.offset);
      const limit = typeof args.limit === "number" && Number.isFinite(args.limit)
        ? Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.floor(args.limit)))
        : 100;
      const matches: Array<Record<string, unknown>> = [];
      let total = 0;
      let seen = 0;
      const canvasIndex = getCanvasIndex(editor);
      if (canvasIndex) {
        const found = canvasIndex.queryNodes({ query, kind, offset, limit });
        total = found.total;
        for (const entry of found.nodes) {
          const { node } = entry;
          matches.push({
            id: node.id,
            parentId: entry.parentId,
            type: node.type,
            name: entry.name,
            text: entry.text.slice(0, 100),
            x: node.data.x ?? 0,
            y: node.data.y ?? 0,
            width: node.data.width,
            height: node.data.height,
          });
        }
        const truncated = total > offset + matches.length;
        return JSON.stringify({
          matches,
          total,
          truncated,
          ...(truncated ? { nextOffset: offset + matches.length } : {}),
        });
      }
      const queue: Array<{ node: DocumentNode; parentId: string | null }> =
        editor.document.snapshot().nodes.map((node) => ({ node, parentId: null }));
      for (let index = 0; index < queue.length; index++) {
        const { node, parentId } = queue[index];
        if (
          (!kind || String(node.data.kind ?? "").toLowerCase() === kind) &&
          matchesNodeQuery(node, query)
        ) {
          const text = getDirectNodeText(node);
          const name = String(node.data.name ?? "");
          if (seen >= offset && matches.length < limit) {
            matches.push({
              id: node.id,
              parentId,
              type: node.type,
              name,
              text: text.slice(0, 100),
              x: node.data.x ?? 0,
              y: node.data.y ?? 0,
              width: node.data.width,
              height: node.data.height,
            });
          }
          seen++;
          total++;
        }
        for (const child of node.children) queue.push({ node: child, parentId: node.id });
      }
      const truncated = total > offset + matches.length;
      return JSON.stringify({
        matches,
        total,
        truncated,
        ...(truncated ? { nextOffset: offset + matches.length } : {}),
      });
    },
  },
  {
    name: "connect_elements",
    category: "canvas",
    mcp: {},
    description: "使用文档 ID 连接两个节点，按相对位置自动选择端口；节点重叠时需先调整布局。",
    parameters: {
      type: "object",
      properties: {
        from: {
          type: "string",
          description: "起始节点的文档 ID",
        },
        to: {
          type: "string",
          description: "目标节点的文档 ID",
        },
        stroke: {
          type: "string",
          description: "连线颜色（可选，用于区分不同分支）",
        },
        dash_pattern: {
          type: "array",
          items: { type: "number" },
          description: "连线虚线样式（可选，如 [8, 6]）",
        },
      },
      required: ["from", "to"],
    },
    execute: (editor, args) => {
      const fromId = String(args.from || "");
      const toId = String(args.to || "");
      if (!findDocumentNode(editor, fromId)) throw new Error(`起始节点不存在: ${fromId}`);
      if (!findDocumentNode(editor, toId)) throw new Error(`目标节点不存在: ${toId}`);
      if (fromId === toId) throw new Error("不能连接节点自身");

      const fromNode = editor.renderer.getNode(fromId);
      const toNode = editor.renderer.getNode(toId);
      if (!fromNode || !toNode) throw new Error("无法获取节点布局，请先查询画布确认节点状态。");
      const fromBounds = fromNode.getBounds("box", "page");
      const toBounds = toNode.getBounds("box", "page");
      if (
        fromBounds.x < toBounds.x + toBounds.width &&
        fromBounds.x + fromBounds.width > toBounds.x &&
        fromBounds.y < toBounds.y + toBounds.height &&
        fromBounds.y + fromBounds.height > toBounds.y
      ) throw new Error("两个节点的边界重叠，请先使用 set_style 调整位置后再连接。");
      const documentRouteType = editor.document.snapshot?.()?.settings?.connectorRouteType;
      const routeType = typeof documentRouteType === "string" ? documentRouteType : getConnectorRouteType();
      const edgeId = editor.documentCommands.connectNodes(fromId, toId, {
        routeType,
        ...(typeof args.stroke === "string" ? { stroke: args.stroke } : {}),
        ...(Array.isArray(args.dash_pattern) ? { dashPattern: args.dash_pattern } : {}),
      });
      return JSON.stringify({ id: edgeId, from: fromId, to: toId, routeType });
    },
  },

  // 工具查询与自省
  {
    name: "ask_user",
    category: "interaction",
    transaction: false,
    description: "仅在缺失无法从画布或上下文推断的关键业务信息时使用，提供单选/多选和补充回答；配色、布局方向、样式与命名等次要歧义请按合理默认自主决定，不要反复提问。必须单独调用，禁止索取密钥等秘密信息。",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", minLength: 1, maxLength: 500, description: "需要用户确认的问题" },
        options: { type: "array", minItems: 2, maxItems: 6, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 120 }, description: "2-6 个不同的可选回答" },
        multiple: { type: "boolean", description: "是否允许多选，默认 false" },
      },
      required: ["question", "options"],
    },
    execute: async (_editor, args, context) => {
      if (!context?.askUser) throw new Error("当前环境不支持交互式提问");
      const question = { question: args.question as string, options: args.options as string[], multiple: args.multiple === true };
      const answer = validateUserAnswer(question, await context.askUser(question));
      return JSON.stringify(answer);
    },
  },
  {
    name: "list_skills",
    category: "system",
    transaction: false,
    description: "查询内置工作流 skill 目录，复杂任务先选择相关 skill。",
    parameters: { type: "object", properties: {} },
    execute: () => JSON.stringify(getAgentSkills().map(({ name, description }) => ({ name, description }))),
  },
  {
    name: "get_skill",
    category: "system",
    transaction: false,
    description: "读取指定工作流 skill 的推荐工具和执行步骤；读取本身不执行画布修改。",
    parameters: {
      type: "object",
      properties: { name: { type: "string", enum: getAgentSkills().map((skill) => skill.name) } },
      required: ["name"],
    },
    execute: (_editor, args) => {
      const skill = getAgentSkills().find((item) => item.name === args.name);
      if (!skill) throw new Error(`未知 skill: ${String(args.name)}`);
      return JSON.stringify(skill);
    },
  },
  {
    name: "list_tools",
    description: "列出所有可用的 Agent 工具及其简要描述。用于了解 Agent 的能力。",
    parameters: {
      type: "object",
      properties: {
        category: {
          type: "string",
          description:
            "可选：按分类筛选工具。可选值: file(文件), edit(编辑), shape(图形), layout(布局), template(模板), text(文字), view(视图), canvas(画布), system(系统), interaction(用户交互)",
        },
      },
      required: [],
    },
    category: "system",
    transaction: false,
    execute: (_editor, args) => {
      return JSON.stringify(
        AGENT_TOOLS.filter((tool) => !args.category || tool.category === args.category).map(
          ({ name, description, category }) => ({ name, description, category }),
        ),
      );
    },
  },
  {
    name: "get_tool_details",
    description: "获取指定工具的详细信息，包括参数说明和可选值。用于了解如何使用某个工具。",
    parameters: {
      type: "object",
      properties: {
        tool_name: {
          type: "string",
          description: "工具名称（如 'create_shape', 'insert_template'）",
        },
      },
      required: ["tool_name"],
    },
    category: "system",
    transaction: false,
    execute: (_editor, args) => {
      const tool = AGENT_TOOLS.find((item) => item.name === args.tool_name);
      if (!tool) throw new Error(`工具不存在: ${String(args.tool_name)}`);
      const { name, description, category, parameters } = tool;
      return JSON.stringify({ name, description, category, parameters });
    },
  },
];

export function getAgentTools(): readonly AgentTool[] {
  return AGENT_TOOLS;
}
