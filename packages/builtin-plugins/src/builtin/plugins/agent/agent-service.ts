import type Editor from "@leafer-flow/core/editor";
import { ACTION_NAME } from "@leafer-flow/core/constants";
import { refineConnectorRoutes } from "@leafer-flow/core/core/connector";
import { getConfigError, type AgentConfig, isConfigValid } from "./agent-config";
import { buildIntentCanvasSnapshot, getAgentTools, validateToolArguments } from "./agent-tools";
import { requestChat, type ChatMessage, type ToolCall } from "./agent-client";
import { waitForUserAnswer, type AgentToolContext, type UserAnswer, type UserQuestion } from "./agent-question";
import {
  completeTask,
  createAgentTask,
  formatTaskContext,
  interruptTask,
  recordTaskRound,
  recordToolResult,
  restoreAgentTask,
  type AgentTask,
} from "./agent-task";

/** Local validator already rejects unknown keys; omit redundant schema boilerplate. */
function compactToolSchema(value: Record<string, unknown>, toolName?: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "additionalProperties" && entry === false) continue;
    if (key === "required" && Array.isArray(entry) && entry.length === 0) continue;
    if (key === "properties" && entry && typeof entry === "object" && !Object.keys(entry).length) continue;
    // The 51-item shape enum is already advertised by create_shape; local
    // validation still checks the full enum, so batch_create_shapes can omit it.
    if (toolName === "batch_create_shapes" && key === "shape_type" && entry && typeof entry === "object") {
      const property = entry as Record<string, unknown>;
      const trimmed: Record<string, unknown> = { ...property, description: "图形类型，取值同 create_shape 的 shape_type" };
      delete trimmed.enum;
      result[key] = trimmed;
      continue;
    }
    result[key] = entry && typeof entry === "object" && !Array.isArray(entry)
      ? compactToolSchema(entry as Record<string, unknown>, toolName)
      : entry;
  }
  return result;
}

/**
 * Read-only queries can produce large JSON that would be resent on every later
 * round. The persisted journal keeps the full result; only the wire request
 * folds bulky query results, preserving tool_call_id pairing and the anchor.
 */
const COMPACT_WIRE_TOOLS = new Set([
  "get_canvas_info",
  "search_elements",
  "get_selection_info",
  "list_tools",
  "get_tool_details",
  "list_skills",
  "get_skill",
]);
const COMPACT_RESULT_CHARS = 600;
const COMPACT_CALL_CHARS = 1200;
const FOLDABLE_CALL_TOOLS = new Set([
  "batch_create_shapes",
  "create_shape",
  "set_style",
  "align",
  "distribute",
  "select_elements",
  "delete_elements",
  "connect_elements",
]);
const KEEP_CALL_KEYS = [
  "ids", "id", "count", "shape_type", "x", "y", "width", "height",
  "start_x", "start_y", "spacing_x", "spacing_y", "columns", "from", "to", "direction",
];

function compactToolCallArguments(raw: string, name: string): string | undefined {
  if (raw.length <= COMPACT_CALL_CHARS || !FOLDABLE_CALL_TOOLS.has(name)) return undefined;
  const args = parseJsonObjectSafe(raw);
  if (!Object.keys(args).length) return undefined;
  const folded: Record<string, unknown> = { folded: true };
  for (const key of KEEP_CALL_KEYS) {
    if (args[key] !== undefined) folded[key] = args[key];
  }
  return JSON.stringify(folded);
}

function compactWireMessages(history: ChatMessage[]): ChatMessage[] {
  const toolCalls = new Map<string, ToolCall>();
  const callMessageIndices: number[] = [];
  for (const [index, message] of history.entries()) {
    for (const call of message.tool_calls ?? []) toolCalls.set(call.id, call);
    if (message.tool_calls?.length) callMessageIndices.push(index);
  }
  // Keep the two most recent tool-call messages verbatim; older bulky arguments
  // are replayed on every later round and can be represented by their key fields.
  const foldBefore = callMessageIndices.length >= 3 ? callMessageIndices[callMessageIndices.length - 2] : 0;
  return history.map((message, index) => {
    if (message.role === "assistant" && message.tool_calls?.length && index < foldBefore) {
      let changed = false;
      const calls = message.tool_calls.map((call) => {
        const foldedArgs = compactToolCallArguments(call.function.arguments, call.function.name);
        if (!foldedArgs) return call;
        changed = true;
        return { ...call, function: { ...call.function, arguments: foldedArgs } };
      });
      if (changed) return { ...message, tool_calls: calls };
    }
    if (message.role !== "tool" || message.content.length <= COMPACT_RESULT_CHARS) return message;
    const call = message.tool_call_id ? toolCalls.get(message.tool_call_id) : undefined;
    const name = call?.function.name;
    if (!name || !COMPACT_WIRE_TOOLS.has(name)) return message;
    let success = true;
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.content);
      if (parsed && typeof parsed === "object" && "success" in parsed) {
        success = (parsed as { success?: unknown }).success !== false;
      }
    } catch {
      // Plain-text query result; keep success neutral.
    }
    let anchor: DocumentAnchor = {};
    if (parsed && typeof parsed === "object") {
      const object = parsed as Record<string, unknown>;
      if (typeof object.documentId === "string") anchor.documentId = object.documentId;
      if (typeof object.revision === "number" && Number.isFinite(object.revision)) anchor.revision = object.revision;
    }
    if (!anchor.documentId && anchor.revision === undefined) anchor = extractAnchorFromText(message.content);
    return {
      ...message,
      content: JSON.stringify({
        name,
        arguments: {},
        success,
        ...(anchor.documentId ? { documentId: anchor.documentId } : {}),
        ...(anchor.revision !== undefined ? { revision: anchor.revision } : {}),
        result: `[${name} 查询结果已折叠，需要时参考随附快照或重新调用]`,
      }),
    };
  });
}

function parseJsonObjectSafe(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

/** Tools that can introduce node overlaps or tight spacing; their turns get an automatic layout guard. */
const AUTO_LAYOUT_TOOLS = new Set([
  "create_shape",
  "batch_create_shapes",
  "create_flowchart",
  "insert_template",
  "set_style",
  "align",
  "distribute",
  "fix_layout",
]);

/** Tools that create or re-route connectors, or move their endpoints. */
const CONNECTOR_ROUTING_TOOLS = new Set([
  "create_flowchart",
  "connect_elements",
  "optimize_connectors",
  "insert_template",
  "set_style",
  "align",
  "distribute",
  "fix_layout",
]);

/** Collect document IDs whose geometry a tool call may have created or changed. */
function collectAffectedNodeIds(rawArgs: string, result: ToolCallResult): string[] {
  const ids = new Set<string>();
  const push = (value: unknown) => {
    if (typeof value === "string") {
      if (value) ids.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) push(item);
    } else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      for (const key of ["id", "ids", "nodeIds", "moved", "node_ids", "from", "to"]) {
        if (record[key] === undefined) continue;
        const nested = record[key];
        if (key === "nodeIds" && nested && typeof nested === "object" && !Array.isArray(nested)) {
          push(Object.values(nested));
        } else if (key === "moved" && Array.isArray(nested)) {
          for (const item of nested) {
            if (item && typeof item === "object") push((item as Record<string, unknown>).id);
          }
        } else {
          push(nested);
        }
      }
    }
  };
  try { push(JSON.parse(rawArgs)); } catch { /* ignore malformed arguments */ }
  try { push(JSON.parse(result.result)); } catch { /* ignore plain-text results */ }
  return [...ids];
}

/** Tool categories whose geometry/structure changes warrant a post-turn view fit. */
const VIEW_FIT_CATEGORIES = new Set<string>([
  "shape",
  "layout",
  "template",
  "edit",
  "canvas",
]);

export interface AgentResponse {
  content: string;
  toolCalls: ToolCallResult[];
  warning?: string;
  /** True when a single model request timed out and the task can resume from its checkpoint. */
  interrupted?: boolean;
}

export interface ToolCallResult {
  name: string;
  arguments: Record<string, unknown>;
  success: boolean;
  result: string;
  /** Document state captured right after the tool committed; never a canvas copy. */
  documentId?: string;
  revision?: number;
}

export function parseToolResult(content: string): ToolCallResult {
  const result = JSON.parse(content) as ToolCallResult | null;
  if (
    !result ||
    typeof result.name !== "string" ||
    typeof result.success !== "boolean" ||
    typeof result.result !== "string" ||
    !result.arguments ||
    typeof result.arguments !== "object" ||
    Array.isArray(result.arguments) ||
    (result.documentId !== undefined && typeof result.documentId !== "string") ||
    (result.revision !== undefined && (typeof result.revision !== "number" || !Number.isFinite(result.revision)))
  ) {
    throw new Error("无效的工具执行结果");
  }
  return result;
}

interface DocumentAnchor {
  documentId?: string;
  revision?: number;
}

function readDocumentAnchor(editor: Editor): DocumentAnchor {
  try {
    const document = (editor as Editor & {
      document?: { snapshot?: () => { id?: unknown }; revision?: unknown };
    }).document;
    const snapshot = document?.snapshot?.();
    const documentId = typeof snapshot?.id === "string" ? snapshot.id : undefined;
    const revision = typeof document?.revision === "number" && Number.isFinite(document.revision)
      ? document.revision
      : undefined;
    return {
      ...(documentId ? { documentId } : {}),
      ...(revision !== undefined ? { revision } : {}),
    };
  } catch {
    return {};
  }
}

function extractAnchorFromText(text: string): DocumentAnchor {
  const documentId = /documentId=([^\s;，]+)/.exec(text)?.[1];
  const revision = /revision=(\d+)/.exec(text)?.[1];
  return {
    ...(documentId ? { documentId } : {}),
    ...(revision !== undefined ? { revision: Number(revision) } : {}),
  };
}

function formatAnchor(anchor: DocumentAnchor): string {
  return [
    ...(anchor.documentId ? [`documentId=${anchor.documentId}`] : []),
    ...(anchor.revision !== undefined ? [`revision=${anchor.revision}`] : []),
  ].join(" ");
}

/** Lightweight hint when the canvas moved since the last conversation anchor. */
function describeDocumentChange(previous: DocumentAnchor, current: DocumentAnchor): string | undefined {
  if (!previous.documentId && previous.revision === undefined) return undefined;
  if (current.documentId && previous.documentId && current.documentId !== previous.documentId) {
    return "[画布状态已变化] 当前文档已切换；以本轮附带的实时快照为准，不要复用旧文档 ID，必要时按需查询。";
  }
  if (
    previous.revision !== undefined &&
    current.revision !== undefined &&
    current.revision > previous.revision
  ) {
    return "[画布状态已变化] 画布曾被本轮对话之外的操作修改；以本轮附带的实时快照为准，只修复差异，不要重复执行已成功的工具，必要时按需查询。";
  }
  return undefined;
}

/** Matches browser/Node AbortSignal timeouts and upstream gateway "single time out" bodies. */
export function isTimeoutError(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? "");
  return /timeout|timed\s*out|time\s*out|\(408\)|\(504\)/i.test(message);
}

function formatRequestError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "未知错误");
  return shortenText(message, 160);
}

/** Latest document version a conversation event was synchronized with. */
function findLastAnchor(messages: ChatMessage[]): DocumentAnchor {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === "tool") {
      try {
        const result = parseToolResult(message.content);
        const anchor = { documentId: result.documentId, revision: result.revision };
        if (anchor.documentId || anchor.revision !== undefined) return anchor;
      } catch {
        // Malformed historical messages are ignored; restoreHistory rejects them.
      }
    } else if (isSummaryMessage(message)) {
      const anchor = extractAnchorFromText(message.content);
      if (anchor.documentId || anchor.revision !== undefined) return anchor;
    }
  }
  return {};
}

/** Verify every tool_call in the segment has its matching tool result. */
function hasIntactToolPairing(messages: ChatMessage[]): boolean {
  const pending = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of message.tool_calls ?? []) pending.add(call.id);
    } else if (message.role === "tool") {
      if (!message.tool_call_id || !pending.delete(message.tool_call_id)) return false;
    }
  }
  return pending.size === 0;
}

export interface SemanticVerification {
  status: "passed" | "issues" | "unavailable";
  issues: string[];
}

export interface RefinementReport {
  refinedCount: number;
  keptCount: number;
  documentIds: string[];
  missingIds: string[];
  pendingCount: number;
  verified: boolean;
  /** True when the model failed and a deterministic local digest was used. */
  fallback?: boolean;
  /** Estimated tokens removed from the history journal. */
  savedTokens?: number;
  /** Tool-call / tool-result pairing in the refined segment stayed intact. */
  pairingIntact?: boolean;
  verification?: SemanticVerification;
}

export interface CompressResult {
  success: boolean;
  summary?: string;
  message?: string;
  report?: RefinementReport;
}

export type AgentRunPhase = "thinking" | "acting";

export interface StreamCallbacks {
  onToken?: (token: string) => void;
  onPhase?: (phase: AgentRunPhase) => void;
  onToolCall?: (toolCall: { name: string; arguments: Record<string, unknown> }) => void;
  onToolResult?: (result: ToolCallResult) => void;
  onHistoryUpdate?: (messages: ChatMessage[]) => void;
  onQuestion?: (question: UserQuestion, signal: AbortSignal) => Promise<UserAnswer>;
  onScreenshot?: (capture: { dataUrl: string; width: number; height: number; inkRatio?: number }) => void;
  onTaskUpdate?: (task: AgentTask) => void;
}

const SYSTEM_PROMPT = `你是 Leafer Flow 编辑器的 AI 助手，使用工具完成画布编辑，并用简洁中文报告实际结果。
工具与参数以 Schema 为准，参数名逐字使用、不要翻译或猜测；校验失败后按提示修正，不要原样重试。
- “选中的”“这些”指当前选区。按稳定文档 ID 选择/删除/修改（select_elements、delete_elements、ids），省略 ids 才操作选区；连接必须用文档 ID，不能用名称或序号。
- 生成完整流程图优先 create_flowchart（只传语义 nodes/edges，不传坐标，由工具完成尺寸估算、分层布局和连线）；零散同类节点用 batch_create_shapes；文字用 modify_text，样式与几何用 set_style；文本元素上 set_style 仅 fill 与 opacity 生效，文字颜色/字号用 modify_text。不要修改渲染子元素。
- x/y/width/height 为文档逻辑坐标，与视图缩放、平移无关，不要按缩放百分比换算；set_style 的 x/y 是绝对坐标而非相对位移。
- 每个工具独立事务提交，单步失败不回滚此前成功的操作；中断后以最新快照和[任务检查点]核对已完成部分，只补做未完成步骤。success=false 即失败，No visible change 表示值未变或不适用，不要原样重复。
- delete、delete_elements、cut、clear_canvas、load_file 与媒体插入直接执行，不弹确认或反问，均可撤销；媒体只进入当前文档，不上传也不自动分析。
- 只有真实工具调用能修改画布，不得用文字模拟执行或宣称未调用工具的操作成功。
- 画布真相只有一份：按需附带带 documentId/revision 的快照，并始终附带[任务检查点]；工具结果也带执行后的锚点。不要为了“了解画布”或“复查刚做的操作”重复调用 get_canvas_info。
- 快照 truncated 或不包含目标时，按关键词/kind 用 search_elements，或用 get_canvas_info 的 query/ids/related_node_ids 精确查询；仅快照标记为 bfs 或主动遍历全画布时才用 offset_nodes/offset_edges 逐页翻页，不要把 intent 快照的节点数当 BFS 页偏移。不得把截断摘要未列出当作目标不存在。工具失败、部分成功或出现“画布状态已变化”提示时再核对，只修复差异，不重复已成功的工具。
- 模板不是默认方式：仅在用户明确要求或已确认预设内容与需求吻合时使用 insert_template。定制流程优先 create_flowchart；增量补节点/连线时用 connect_elements 连接文档 ID，不要用普通箭头覆盖节点。
- 绘制、布局或修正收尾时调用 screenshot_check 做渲染态自校验；有 overlap/tight_spacing 等 error 级问题先调用 fix_layout 一键推开并重算连线，再复查到无 error 级问题，不要仅凭文档坐标断言视觉无误。
- 多步骤任务先用一两句话说明思路，再直接调用工具完成，不要只给计划或逐步等待批准；优先批量工具减少轮次，按[任务检查点]与最近工具结果核对进度。
- 复杂任务先 list_skills/get_skill 读取工作流，能力及参数通过 list_tools/get_tool_details 查询。
- 视觉默认纯墨线稿：节点白底深墨描边、连线统一墨色，不主动添加彩色填充、彩虹连线或装饰色；仅在用户明确要求时用单一赭石强调色，分支优先用结构、线宽与虚线区分。
- 自主决策优先：配色、字体、布局方向、尺寸、命名及次要歧义按合理默认直接执行；只有无法推断且会改变任务本质的关键业务信息才单独调用 ask_user（2-6 个选项，允许补充文字，multiple=true 支持多选），不得与画布修改同批，不得索取密钥。`;

const REFINEMENT_PROMPT = `把旧对话精炼成结构化上下文，供后续继续编辑画布时使用。
只输出 JSON，不要输出解释或 Markdown。字段如下：
{
  "goals": ["用户要实现的目标，保留原始需求要点"],
  "decisions": ["已确认的选项、分支条件、用户偏好及 ask_user 的回答"],
  "entities": ["已创建/修改的画布对象及文档 ID、关系"],
  "pending": ["尚未完成或需要继续核对的事项"],
  "failures": ["失败、取消或需要避免重试的操作"],
  "notes": ["其他需要保留的结论"]
}
规则：
- 只写有证据的内容，不推测；数组为空时给 []。
- 必须原样保留：文档 ID、用户做出的决策与补充回答、失败/取消的操作、待完成事项；不要概括或截断这些关键信息。
- 只压缩工具调用过程、重复查询和中间结论；不要重复任务检查点中已有的目标、已完成 ID 和失败记录。
- 每条不超过 120 字，全部内容合计不超过 800 字。
- 不要包含 API Key、密码或令牌等秘密信息。`;

const VERIFY_PROMPT = `核对上下文精炼是否忠实于原始对话。只输出 JSON，不要输出解释或 Markdown。
{
  "accurate": true 或 false,
  "issues": ["原文说取消创建，摘要却写成已创建"]
}
规则：
- 只报告明确矛盾，以及被漏掉的关键决策、用户回答、未完成事项、失败操作或文档 ID。
- 措辞简化、细节省略不算问题；不要要求摘要复述工具调用过程。
- issues 最多 5 条，每条不超过 60 字，合计不超过 300 字；没有问题就给 "issues": []。`;

const SUMMARY_PREFIX = "[上下文精炼]";
const MAX_DIGEST_CHARS = 1200;
const MAX_DIGEST_ITEM_CHARS = 120;
/** Keep the most recent complete user turn untouched when refining. */
const KEEP_RECENT_TURNS = 1;
/** Old history below this estimated size is not worth a model refinement call. */
const MIN_REFINE_TOKENS = 800;

function shortenText(text: string, limit: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

/** Cheap deterministic token estimate: CJK chars ~1 token, other chars ~0.35. */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const char of String(text ?? "")) {
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(char)) tokens += 1;
    else if (/[\s\p{P}\p{S}]/u.test(char)) tokens += 0;
    else tokens += 0.35;
  }
  return Math.ceil(tokens);
}

function estimateMessagesTokens(messages: ChatMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateTokens(JSON.stringify(message)) + 4, 0);
}

export interface RefinedContext {
  goals: string[];
  decisions: string[];
  entities: string[];
  pending: string[];
  failures: string[];
  notes: string[];
}

function emptyRefinedContext(): RefinedContext {
  return { goals: [], decisions: [], entities: [], pending: [], failures: [], notes: [] };
}

const REFINEMENT_LABELS: Array<[keyof RefinedContext, string]> = [
  ["goals", "目标"],
  ["decisions", "已确认"],
  ["entities", "画布对象"],
  ["pending", "待完成"],
  ["failures", "失败/取消"],
  ["notes", "结论"],
];

export function formatStructuredContext(context: RefinedContext): string {
  return REFINEMENT_LABELS.map(([key, label]) => {
    const values = context[key].filter(Boolean).map((value) => shortenText(value, MAX_DIGEST_ITEM_CHARS));
    return values.length ? `${label}：${values.join("；")}` : "";
  }).filter(Boolean).join("\n").slice(0, MAX_DIGEST_CHARS);
}

/** Rule-based refinement used when no model call is available or the model fails. */
export function buildLocalStructuredDigest(messages: ChatMessage[]): string {
  const context = emptyRefinedContext();
  for (const message of messages) {
    if (message.role === "user") {
      context.goals.push(shortenText(message.content, 120));
    } else if (message.role === "assistant") {
      if (/继续|未完成|暂停|中断|待确认|需要核对/.test(message.content)) {
        context.pending.push(shortenText(message.content, MAX_DIGEST_ITEM_CHARS));
      } else if (/确认|决定|选择|采用|偏好/.test(message.content)) {
        context.decisions.push(shortenText(message.content, MAX_DIGEST_ITEM_CHARS));
      } else if (message.content.trim()) {
        context.notes.push(shortenText(message.content, MAX_DIGEST_ITEM_CHARS));
      }
    } else if (message.role === "tool") {
      try {
        const result = parseToolResult(message.content);
        const ids = extractDocumentIds([message]);
        const suffix = ids.length ? ` [ID: ${ids.join("、")}]` : "";
        if (!result.success) {
          context.failures.push(`${result.name}: ${shortenText(result.result, 100)}${suffix}`);
        } else if (/create|connect|modify|insert|delete|style|text/i.test(result.name)) {
          context.entities.push(`${result.name}: ${shortenText(result.result, 100)}${suffix}`);
        }
      } catch {
        // Malformed tool payloads are rejected by restoreHistory; skip them here.
      }
    }
  }
  return formatStructuredContext(context);
}

export function parseRefinement(content: string): RefinedContext {
  try {
    const parsed: unknown = JSON.parse(content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("精炼结果不是有效对象");
    }
    const result = emptyRefinedContext();
    const record = parsed as Record<string, unknown>;
    for (const key of Object.keys(result) as (keyof RefinedContext)[]) {
      const value = record[key];
      if (Array.isArray(value)) {
        result[key] = value
          .filter((item): item is string => typeof item === "string")
          .map((item) => shortenText(item, MAX_DIGEST_ITEM_CHARS));
      }
    }
    return result;
  } catch (error) {
    throw error instanceof Error ? error : new Error("精炼结果不是有效 JSON");
  }
}

/** Parse the model's self-check. Unreadable output means "unavailable", never "passed". */
export function parseVerification(content: string): SemanticVerification {
  const unavailable: SemanticVerification = { status: "unavailable", issues: [] };
  try {
    const trimmed = content.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "").trim();
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return unavailable;
    const record = parsed as Record<string, unknown>;
    const issues = Array.isArray(record.issues)
      ? record.issues.filter((item): item is string => typeof item === "string").map((item) => shortenText(item, 80))
      : [];
    if (issues.length) return { status: "issues", issues: issues.slice(0, 5) };
    if (record.accurate === true) return { status: "passed", issues: [] };
    if (record.accurate === false) return { status: "issues", issues: ["模型认为摘要有偏差，但未说明具体问题"] };
    return unavailable;
  } catch {
    return unavailable;
  }
}

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const COMPACT_ID_PATTERN = /\b[ned][0-9a-z]{10}\b/g;
const SHORT_ID_PATTERN = /\b(?:node|edge|shape|text|image|video|audio)-\d+\b/gi;

/** Collect document IDs from both tool results and tool-call arguments. */
export function extractDocumentIds(messages: ChatMessage[]): string[] {
  const found = new Set<string>();
  for (const message of messages) {
    const sources = [message.content, ...(message.tool_calls?.map((call) => call.function.arguments) ?? [])];
    for (const source of sources) {
      for (const id of source.match(UUID_PATTERN) ?? []) found.add(id.toLowerCase());
      // Require a digit so ordinary 11-letter words like "development" are not mistaken for ids.
      for (const id of source.match(COMPACT_ID_PATTERN) ?? []) {
        if (/[0-9]/.test(id)) found.add(id);
      }
      for (const id of source.match(SHORT_ID_PATTERN) ?? []) found.add(id);
    }
  }
  return [...found].slice(0, 40);
}

function isSummaryMessage(message: ChatMessage): boolean {
  return message.role === "system" && message.content.startsWith(SUMMARY_PREFIX);
}

export class AgentService {
  private editor: Editor;
  private config: AgentConfig;
  private history: ChatMessage[] = [];
  private readonly tools = new Map(getAgentTools().map((tool) => [tool.name, tool]));
  private readonly toolsSchema = getAgentTools().map(({ name, description, parameters }) => ({
    type: "function",
    function: { name, description, parameters: compactToolSchema(parameters as unknown as Record<string, unknown>, name) },
  }));
  private operation?: AbortController;
  private lastRefinement?: RefinementReport;
  private acknowledgedAnchor: DocumentAnchor = {};
  private task?: AgentTask;
  private needsSnapshot = true;
  private lastInjectedSnapshot?: string;
  private lastIntent = "";

  constructor(editor: Editor, config: AgentConfig) {
    this.editor = editor;
    this.config = config;
  }

  getTask(): AgentTask | undefined {
    return this.task ? structuredClone(this.task) : undefined;
  }

  restoreTask(raw: string | null | undefined): AgentTask | undefined {
    this.task = restoreAgentTask(raw);
    return this.getTask();
  }

  updateConfig(config: AgentConfig): void {
    if (this.operation) throw new Error("请先停止当前请求");
    this.config = config;
  }

  clearHistory(): void {
    if (this.operation) throw new Error("请先停止当前请求");
    this.history = [];
    this.acknowledgedAnchor = {};
  }

  cancel(): void {
    this.operation?.abort();
  }

  restoreHistory(messages: ChatMessage[]): void {
    if (this.operation) throw new Error("请求进行中，无法恢复历史");
    if (
      !Array.isArray(messages) ||
      messages.some(
        (message) =>
          !message ||
          !["system", "user", "assistant", "tool"].includes(message.role) ||
          typeof message.content !== "string" ||
          (message.role === "tool" && typeof message.tool_call_id !== "string") ||
          (message.tool_calls !== undefined &&
            (message.role !== "assistant" ||
              !Array.isArray(message.tool_calls) ||
              message.tool_calls.some(
                (call) =>
                  !call ||
                  typeof call.id !== "string" ||
                  call.type !== "function" ||
                  !call.function ||
                  typeof call.function.name !== "string" ||
                  typeof call.function.arguments !== "string",
              ))),
      )
    ) {
      throw new Error("无效的对话历史");
    }
    for (const message of messages) {
      if (message.role === "tool") parseToolResult(message.content);
      // 工具调用参数必须是合法 JSON；被污染或跨版本的历史若含非 JSON
      // 参数会让整轮请求崩溃，提前拦截。
      for (const call of message.tool_calls ?? []) {
        try {
          JSON.parse(call.function.arguments);
        } catch {
          throw new Error("无效的对话历史：工具参数不是合法 JSON");
        }
      }
    }
    this.history = structuredClone(messages);
    this.completePendingCalls();
    this.acknowledgedAnchor = findLastAnchor(this.history);
  }

  private completePendingCalls() {
    const complete: ChatMessage[] = [];
    let pending = new Map<string, ToolCall>();
    const finish = () => {
      for (const [id, call] of pending)
        complete.push({
          role: "tool",
          tool_call_id: id,
          content: JSON.stringify({
            name: call.function.name,
            arguments: {},
            success: false,
            result: "操作已中断，未执行或结果未知。请查询画布确认。",
          }),
        });
      pending = new Map();
    };
    for (const message of this.history) {
      if (message.role === "tool") {
        if (message.tool_call_id && pending.delete(message.tool_call_id)) complete.push(message);
      } else {
        finish();
        complete.push(message);
        pending = new Map(message.tool_calls?.map((call) => [call.id, call]));
      }
    }
    finish();
    this.history = complete;
  }

  private startOperation() {
    if (this.operation) throw new Error("已有请求正在执行");
    this.operation = new AbortController();
    return this.operation;
  }

  getCanvasContext(): string {
    const anchor = formatAnchor(readDocumentAnchor(this.editor));
    const anchorPart = anchor ? `；${anchor}` : "";
    try {
      return `\n[文档模型实时画布快照${anchorPart}；截断表示摘要有省略，不表示目标不存在]\n${buildIntentCanvasSnapshot(
        this.editor,
        this.lastIntent,
        this.task?.keyEntityIds ?? [],
      )}`;
    } catch {
      // Fall back to the basic runtime summary if document projection is unavailable.
    }
    try {
      const elementCount = this.editor.app.tree.children.length;
      const scale = this.editor.app.tree.scaleX || 1;
      const zoomPercent = Math.round(scale * 100);

      const selected = this.editor.app.editor.list;
      let selectionInfo = "无选中元素";
      if (selected && selected.length > 0) {
        const names = selected
          .map((el) => el.name || el.tag || "未命名")
          .slice(0, 5)
          .join(", ");
        selectionInfo = `已选中 ${selected.length} 个元素: ${names}${selected.length > 5 ? "..." : ""}`;
      }

      return `\n[当前画布状态${anchorPart}] 元素总数: ${elementCount}, 缩放: ${zoomPercent}%, ${selectionInfo}`;
    } catch {
      return "";
    }
  }

  /**
   * Assemble the wire request from static system prompt + task checkpoint +
   * explicit refinement summaries + the needed snapshot + the journal.
   * Summaries are pulled out of history into system; the stored journal keeps
   * them for display.
   */
  private buildProtocolMessages(options: {
    includeSnapshot?: boolean;
    changeNotice?: string;
    resumeHint?: string;
    trackSnapshot?: boolean;
  } = {}): ChatMessage[] {
    // Keep the static prefix (prompt + refinement summaries) identical across
    // rounds so providers with prefix caching can reuse it; all per-round state
    // (checkpoint, snapshot, hints) goes after it.
    const systemParts = [SYSTEM_PROMPT];
    for (const message of this.history) {
      if (isSummaryMessage(message)) systemParts.push(`\n${message.content}`);
    }
    if (this.task) systemParts.push(`\n${formatTaskContext(this.task)}`);
    if (options.includeSnapshot) {
      const snapshot = this.getCanvasContext();
      if (snapshot && (options.trackSnapshot === false || snapshot !== this.lastInjectedSnapshot)) {
        systemParts.push(snapshot);
        if (options.trackSnapshot !== false) this.lastInjectedSnapshot = snapshot;
      }
    }
    if (options.resumeHint) systemParts.push(options.resumeHint);
    if (options.changeNotice) systemParts.push(`\n${options.changeNotice}`);
    return [
      { role: "system", content: systemParts.join("\n") },
      ...compactWireMessages(this.history.filter((message) => !isSummaryMessage(message))),
    ];
  }

  getHistory(): ChatMessage[] {
    return structuredClone(this.history);
  }

  getLastRefinement(): RefinementReport | undefined {
    return this.lastRefinement
      ? { ...this.lastRefinement, documentIds: [...this.lastRefinement.documentIds], missingIds: [...this.lastRefinement.missingIds] }
      : undefined;
  }

  getContextUsage(): { tokens: number; count: number } {
    const messages = this.buildProtocolMessages({ includeSnapshot: this.needsSnapshot, trackSnapshot: false });
    return {
      tokens: this.estimateProtocolTokens(messages),
      count: this.history.length,
    };
  }

  private estimateProtocolTokens(messages: ChatMessage[]): number {
    return estimateTokens(messages[0]?.content ?? "")
      + estimateMessagesTokens(messages.slice(1))
      + estimateTokens(JSON.stringify(this.toolsSchema));
  }

  /** Split only at user turns so tool_call / tool result pairs never straddle the boundary. */
  private refineSplitIndex(): number {
    const turnStarts: number[] = [];
    for (let index = 0; index < this.history.length; index++) {
      if (this.history[index].role === "user") turnStarts.push(index);
    }
    return turnStarts.length > KEEP_RECENT_TURNS
      ? turnStarts[turnStarts.length - 1 - KEEP_RECENT_TURNS]
      : 0;
  }

  private async refineHistory(signal: AbortSignal, verify = false): Promise<CompressResult> {
    const split = this.refineSplitIndex();
    if (split <= 0) return { success: true, message: "没有可精炼的旧对话" };

    const toRefineRaw = this.history.slice(0, split);
    const toRefine = toRefineRaw.filter((message) => !isSummaryMessage(message));
    const toKeep = this.history.slice(split);
    const oldTokens = estimateMessagesTokens(toRefineRaw);
    if (oldTokens < MIN_REFINE_TOKENS) return { success: true, message: "旧对话体积较小，暂无需精炼" };

    const priorSummaries = toRefineRaw.filter(isSummaryMessage).map((message) => ({ role: "system" as const, content: message.content }));
    const refinementInput = JSON.stringify([...priorSummaries, ...toRefine]);
    const documentIds = extractDocumentIds(toRefineRaw);
    const pairingIntact = hasIntactToolPairing(toRefine);
    let body: string;
    let pendingCount = 0;
    let fallback = false;
    try {
      const response = await requestChat(this.config, [
        { role: "system", content: REFINEMENT_PROMPT },
        { role: "user", content: this.task ? `${formatTaskContext(this.task)}\n${refinementInput}` : refinementInput },
      ], { signal });
      signal.throwIfAborted();
      const context = parseRefinement(response.content);
      pendingCount = context.pending.length;
      body = formatStructuredContext(context);
    } catch (error) {
      if (signal.aborted) throw error;
      // Deterministic fallback: refinement must never fail closed on a model error.
      body = buildLocalStructuredDigest(toRefineRaw);
      fallback = true;
    }

    // Deterministic preservation: every document ID and failed tool survives.
    const missingIds = documentIds.filter((id) => !body.includes(id));
    if (missingIds.length) body += `\n补充ID：${missingIds.join("、")}`;
    const taskFailures = new Set(this.task?.failedTools.map((failure) => failure.name) ?? []);
    const missingFailures = toRefine
      .filter((message) => message.role === "tool")
      .map((message) => {
        try { return parseToolResult(message.content); } catch { return undefined; }
      })
      .filter((result) => result && !result.success && !body.includes(result.name) && !taskFailures.has(result.name))
      .map((result) => result!.name);
    if (missingFailures.length) body += `\n失败记录：${[...new Set(missingFailures)].join("、")}`;

    let verification: SemanticVerification | undefined;
    if (verify) {
      verification = { status: "unavailable", issues: [] };
      try {
        const response = await requestChat(this.config, [
          { role: "system", content: VERIFY_PROMPT },
          { role: "user", content: JSON.stringify({ original: refinementInput, refined: body }) },
        ], { signal });
        signal.throwIfAborted();
        verification = parseVerification(response.content);
      } catch (error) {
        if (signal.aborted) throw error;
        throw new Error(error instanceof Error ? `精炼语义核对失败: ${error.message}` : "精炼语义核对失败");
      }
    }

    const refinedAnchor = findLastAnchor(toRefineRaw);
    const anchor = refinedAnchor.documentId || refinedAnchor.revision !== undefined
      ? refinedAnchor
      : readDocumentAnchor(this.editor);
    const anchorText = formatAnchor(anchor);
    const summary = `${SUMMARY_PREFIX} ${body}${anchorText ? `\n同步锚点：${anchorText}` : ""}`;
    const savedTokens = Math.max(0, oldTokens - estimateTokens(summary));
    this.lastRefinement = {
      refinedCount: toRefineRaw.length,
      keptCount: toKeep.length,
      documentIds,
      missingIds,
      pendingCount,
      verified: missingIds.length === 0,
      fallback,
      savedTokens,
      pairingIntact,
      verification,
    };
    this.history = [{ role: "system", content: summary }, ...toKeep];
    return {
      success: true,
      summary,
      message: fallback
        ? `模型精炼失败，已用本地规则摘要（${toRefineRaw.length} 条）`
        : `已精炼 ${toRefineRaw.length} 条消息`,
      report: this.getLastRefinement(),
    };
  }

  async refineContext(options: { verify?: boolean } = {}): Promise<CompressResult> {
    if (this.operation) return { success: false, message: "请等待当前请求结束" };
    if (this.history.length === 0) return { success: true, message: "没有历史需要精炼" };
    const operation = this.startOperation();
    try {
      // Deterministic checks are always on; semantic self-check is opt-in.
      return await this.refineHistory(operation.signal, options.verify === true);
    } catch (error) {
      return { success: false, message: `精炼失败: ${error instanceof Error ? error.message : "未知错误"}` };
    } finally {
      this.operation = undefined;
    }
  }

  async processMessage(
    userMessage: string,
    callbacks: StreamCallbacks = {},
  ): Promise<AgentResponse> {
    if (!isConfigValid(this.config)) {
      throw new Error(getConfigError(this.config) ?? "请先在设置中配置 API 地址、模型 ID 及所需密钥。");
    }
    const operation = this.startOperation();
    const currentAnchor = readDocumentAnchor(this.editor);
    const continuePattern = /^\s*(从检查点继续|继续|continue|接着|续做|接着做)/i;
    const isResume = continuePattern.test(userMessage) && this.task?.status === "interrupted";
    const resumeHint = isResume
      ? "\n[任务续跑] 上次任务已中断，已完成修改均已保留；以随附的最新画布快照与任务检查点为准，只补做未完成的步骤，不要重复已成功的工具。"
      : "";
    this.task = isResume && this.task
      ? { ...this.task, status: "running", interruptionReason: undefined, updatedAt: Date.now() }
      : createAgentTask(userMessage, currentAnchor, this.task);
    callbacks.onTaskUpdate?.(this.task);
    this.needsSnapshot = true;
    this.lastInjectedSnapshot = undefined;
    this.lastIntent = userMessage;
    this.history.push({ role: "user", content: userMessage });
    const checkpointHistory = () => callbacks.onHistoryUpdate?.(this.getHistory());
    checkpointHistory();
    const allToolCalls: ToolCallResult[] = [];
    let mutatedCanvas = false;
    let layoutGuard = false;
    let refineRoutes = false;
    const affectedNodeIds = new Set<string>();
    let committedTransaction = false;
    let firstRound = true;

    try {
      while (true) {
        operation.signal.throwIfAborted();
        this.task = recordTaskRound(this.task!);
        callbacks.onTaskUpdate?.(this.task);
        callbacks.onPhase?.("thinking");
        const anchor = readDocumentAnchor(this.editor);
        const baseline = this.acknowledgedAnchor.documentId || this.acknowledgedAnchor.revision !== undefined
          ? this.acknowledgedAnchor
          : findLastAnchor(this.history);
        const changeNotice = describeDocumentChange(baseline, anchor);
        if (changeNotice) {
          this.acknowledgedAnchor = anchor;
          this.needsSnapshot = true;
        }
        const includeSnapshot = this.needsSnapshot || firstRound;
        const messages = this.buildProtocolMessages({
          includeSnapshot,
          changeNotice,
          resumeHint: firstRound ? resumeHint : "",
        });
        firstRound = false;
        this.needsSnapshot = false;
        const { content, toolCalls } = await requestChat(this.config, messages, {
          signal: operation.signal,
          tools: this.toolsSchema,
          onToken: callbacks.onToken,
        });
        operation.signal.throwIfAborted();
        let replyContent = content || (toolCalls.length ? "" : "模型未返回有效回复。");
        let warning: string | undefined;
        if (!toolCalls.length) {
          const failedCount = allToolCalls.filter((call) => !call.success).length;
          if (!allToolCalls.length) {
            warning = "本轮未调用编辑器工具，未执行画布操作。如需编辑画布，请确认端点和模型支持 Function Calling（工具调用），并在设置中测试工具调用。";
          } else if (failedCount) {
            warning = `本轮有 ${failedCount} 次工具调用失败，请以工具执行结果为准，不能视为全部完成。`;
          }
          if (warning) replyContent = `${warning}\n\n${replyContent}`;
        }
        this.history.push({
          role: "assistant",
          content: replyContent,
          ...(toolCalls?.length ? { tool_calls: toolCalls } : {}),
        });
        checkpointHistory();
        if (!toolCalls.length) {
          this.task = completeTask(this.task!);
          callbacks.onTaskUpdate?.(this.task);
          return { content: replyContent, toolCalls: allToolCalls, warning };
        }

        callbacks.onPhase?.("acting");
        // ask_user blocks on a human answer, so it cannot share a batch with other tools.
        const invalidInteractionBatch = toolCalls.length > 1
          && toolCalls.some((call) => call.function.name === "ask_user");
        let index = 0;
        while (index < toolCalls.length) {
          operation.signal.throwIfAborted();
          // Consecutive read-only queries have no shared state, so run them in
          // parallel; mutating tools stay sequential to preserve transaction order.
          if (!invalidInteractionBatch && this.isReadOnlyToolCall(toolCalls[index])) {
            let end = index + 1;
            while (end < toolCalls.length && this.isReadOnlyToolCall(toolCalls[end])) end++;
            const batch = toolCalls.slice(index, end);
            for (const call of batch) callbacks.onToolCall?.(previewToolCall(call));
            const results = await Promise.all(batch.map((call) =>
              this.executeOneToolCall(call, operation, callbacks, false)));
            for (let offset = 0; offset < results.length; offset++) {
              const result = results[offset].result;
              allToolCalls.push(result);
              this.task = recordToolResult(this.task!, batch[offset].id, result);
              if (!result.success) this.needsSnapshot = true;
              callbacks.onTaskUpdate?.(this.task);
              this.history.push({ role: "tool", tool_call_id: batch[offset].id, content: JSON.stringify(result) });
              checkpointHistory();
              callbacks.onToolResult?.(result);
            }
            index = end;
            continue;
          }
          const toolCall = toolCalls[index++];
          callbacks.onToolCall?.(previewToolCall(toolCall));
          const outcome = await this.executeOneToolCall(toolCall, operation, callbacks, invalidInteractionBatch);
          mutatedCanvas ||= outcome.mutatedCanvas;
          if (outcome.result.success) {
            const name = toolCall.function.name;
            if (CONNECTOR_ROUTING_TOOLS.has(name)) refineRoutes = true;
            if (AUTO_LAYOUT_TOOLS.has(name) || CONNECTOR_ROUTING_TOOLS.has(name)) {
              if (AUTO_LAYOUT_TOOLS.has(name)) layoutGuard = true;
              for (const id of collectAffectedNodeIds(toolCall.function.arguments, outcome.result)) {
                affectedNodeIds.add(id);
              }
            }
          }
          committedTransaction ||= outcome.committedTransaction;
          allToolCalls.push(outcome.result);
          this.task = recordToolResult(this.task!, toolCall.id, outcome.result);
          if (!outcome.result.success) this.needsSnapshot = true;
          callbacks.onTaskUpdate?.(this.task);
          this.history.push({ role: "tool", tool_call_id: toolCall.id, content: JSON.stringify(outcome.result) });
          checkpointHistory();
          callbacks.onToolResult?.(outcome.result);
        }
      }
    } catch (error) {
      // A failed turn (tool/projection/history exception) must never leave the canvas
      // stuck after the partial projection invalidation; re-render the current document.
      try {
        this.editor.renderer?.render(this.editor.document.snapshot());
      } catch (renderError) {
        console.error("Agent 异常后恢复画布渲染失败", renderError);
      }
      const reason = formatRequestError(error);
      const interrupted = !operation.signal.aborted && isTimeoutError(error);
      if (interrupted) {
        this.task = interruptTask(this.task!, `单次请求超时: ${reason}`);
        callbacks.onTaskUpdate?.(this.task);
      }
      const content = operation.signal.aborted
        ? "已停止，已完成的修改予以保留。"
        : interrupted
          ? `任务已中断（单次请求超时：${reason}），已完成 ${this.task?.completedToolIds.length ?? allToolCalls.length} 项修改予以保留。点击「从检查点继续」或发送“继续”从最新画布快照接着执行，不要重复已成功的工具。`
          : `处理消息时出错: ${error instanceof Error ? error.message : "未知错误"}`;
      this.completePendingCalls();
      this.history.push({ role: "assistant", content });
      checkpointHistory();
      return { content, toolCalls: allToolCalls, warning: content, interrupted };
    } finally {
      this.operation = undefined;
      // Flush once per turn instead of once per tool: each flush serializes the
      // whole document synchronously, which stalls the UI on long tool batches.
      if (committedTransaction) void this.editor.autoSave?.flush();
      // After a drawing turn, drop leftover selection and fit the view to the content.
      if (mutatedCanvas) this.schedulePostTurnViewAdjustment(layoutGuard, [...affectedNodeIds], refineRoutes);
    }
  }

  /** Best-effort: auto-resolve layout conflicts, refine local routes, then fit the viewport. */
  private schedulePostTurnViewAdjustment(
    guardLayout = false,
    affectedIds: string[] = [],
    refineConnectors = false,
  ) {
    const schedule = typeof requestAnimationFrame === "function"
      ? (fn: () => void) => void requestAnimationFrame(fn)
      : typeof globalThis.setTimeout === "function"
        ? (fn: () => void) => void globalThis.setTimeout(fn, 0)
        : (fn: () => void) => fn();
    schedule(() => {
      try {
        const editor = this.editor as Editor & {
          app?: { editor?: { cancel?: () => void } };
          document?: { snapshot?: () => { nodes?: unknown[] } };
          commitInteraction?: (options?: { syncConnectorLabels?: boolean }) => void;
          commands?: { execute?: (id: string) => unknown };
        };
        editor.app?.editor?.cancel?.();
        editor.commitInteraction?.({ syncConnectorLabels: true });
        // This trailing interaction commit belongs to the agent turn, not an external edit.
        this.acknowledgedAnchor = readDocumentAnchor(this.editor);
        const fitView = () => schedule(() => {
          const snapshot = editor.document?.snapshot?.();
          const nodeCount = Array.isArray(snapshot?.nodes) ? snapshot.nodes.length : 0;
          if (nodeCount > 0) void editor.commands?.execute?.(ACTION_NAME.VIEW_FIT);
        });
        const refineLocalRoutes = () => {
          if (!refineConnectors || affectedIds.length === 0 || !editor.app) return;
          try {
            const renderer = editor.renderer as { getNode?: (id: string) => unknown } | undefined;
            const nodes = affectedIds
              .map((id) => renderer?.getNode?.(id))
              .filter((node): node is NonNullable<typeof node> => Boolean(node));
            if (nodes.length > 0) {
              refineConnectorRoutes(editor.app as never, { affectedNodes: nodes as never });
            }
          } catch {
            // Route refinement is best-effort and must never break the chat flow.
          }
        };
        const fixLayout = guardLayout && affectedIds.length ? this.tools.get("fix_layout") : undefined;
        if (!fixLayout) {
          refineLocalRoutes();
          fitView();
          return;
        }
        // Enforce node spacing regardless of whether the model remembered to call fix_layout.
        Promise.resolve()
          .then(() => fixLayout.execute(editor, { ids: affectedIds }))
          .catch(() => undefined)
          .finally(() => {
            editor.commitInteraction?.({ syncConnectorLabels: true });
            this.acknowledgedAnchor = readDocumentAnchor(this.editor);
            refineLocalRoutes();
            fitView();
          });
      } catch {
        // View adjustment must never break the chat flow.
      }
    });
  }

  private isReadOnlyToolCall(toolCall: ToolCall): boolean {
    const name = toolCall.function.name;
    if (name === "ask_user") return false;
    const tool = this.tools.get(name);
    return tool?.transaction === false || tool?.mcp?.readOnly === true;
  }

  private async executeOneToolCall(
    toolCall: ToolCall,
    operation: AbortController,
    callbacks: StreamCallbacks,
    invalidInteractionBatch: boolean,
  ): Promise<{ result: ToolCallResult; mutatedCanvas: boolean; committedTransaction: boolean }> {
    const preview = previewToolCall(toolCall);
    if (invalidInteractionBatch) {
      return {
        result: {
          name: preview.name,
          arguments: preview.arguments,
          success: false,
          result: "ask_user 必须单独调用。此批次所有操作均未执行，请先单独询问用户。",
        },
        mutatedCanvas: false,
        committedTransaction: false,
      };
    }
    const onQuestion = callbacks.onQuestion;
    const isQuestion = toolCall.function.name === "ask_user";
    const tool = this.tools.get(toolCall.function.name);
    const context: AgentToolContext = {
      askUser: onQuestion
        ? (question) => waitForUserAnswer(question, onQuestion, operation.signal)
        : undefined,
      onScreenshot: callbacks.onScreenshot,
    };
    // Read-only queries and introspection tools must not open a history
    // transaction, so they never add a no-op undo entry.
    const ownsTransaction = !isQuestion && tool?.transaction !== false && tool?.mcp?.readOnly !== true;
    let mutatedCanvas = false;
    let committedTransaction = false;
    let result: ToolCallResult = {
      name: preview.name,
      arguments: preview.arguments,
      success: false,
      result: "操作未执行。",
    };
    if (ownsTransaction) this.editor.beginTransaction();
    try {
      result = await this.executeToolCall(toolCall, context);
      if (result.success && ownsTransaction && tool && VIEW_FIT_CATEGORIES.has(tool.category)) {
        mutatedCanvas = true;
      }
    } finally {
      if (ownsTransaction) {
        if (operation.signal.aborted) {
          // 中止时回滚当前工具的半成品修改；此前已提交的工具保留。
          this.editor.rollbackTransaction?.();
        } else {
          this.editor.endTransaction();
          committedTransaction = true;
        }
      }
    }
    return { result, mutatedCanvas, committedTransaction };
  }

  private async executeToolCall(
    toolCall: ToolCall,
    context?: AgentToolContext,
  ): Promise<ToolCallResult> {
    const preview = previewToolCall(toolCall);
    if (preview.error) {
      return {
        name: preview.name,
        arguments: {},
        success: false,
        result: preview.error,
      };
    }

    const tool = this.tools.get(preview.name);
    if (!tool) {
      return {
        name: preview.name,
        arguments: preview.arguments,
        success: false,
        result: `未知工具: ${preview.name}`,
      };
    }

    try {
      validateToolArguments(tool, preview.arguments);
      const result = await tool.execute(this.editor, preview.arguments, context);
      const anchor = readDocumentAnchor(this.editor);
      if (anchor.documentId || anchor.revision !== undefined) this.acknowledgedAnchor = anchor;
      return {
        name: preview.name,
        arguments: preview.arguments,
        success: true,
        result,
        ...anchor,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "未知错误";
      const anchor = readDocumentAnchor(this.editor);
      if (anchor.documentId || anchor.revision !== undefined) this.acknowledgedAnchor = anchor;
      return {
        name: preview.name,
        arguments: preview.arguments,
        success: false,
        result: `执行失败: ${errorMessage}`,
        ...anchor,
      };
    }
  }
}

function previewToolCall(toolCall: ToolCall): {
  name: string;
  arguments: Record<string, unknown>;
  error?: string;
} {
  const name = toolCall.function.name;
  try {
    const args = JSON.parse(toolCall.function.arguments);
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      return { name, arguments: {}, error: `参数解析失败: ${toolCall.function.arguments}` };
    }
    return { name, arguments: args as Record<string, unknown> };
  } catch {
    return { name, arguments: {}, error: `参数解析失败: ${toolCall.function.arguments}` };
  }
}
