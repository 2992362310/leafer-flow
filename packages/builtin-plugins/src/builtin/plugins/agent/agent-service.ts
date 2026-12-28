import type Editor from "@leafer-flow/core/editor";
import { ACTION_NAME } from "@leafer-flow/core/constants";
import { DEFAULT_MAX_TOOL_CALLS, DEFAULT_MAX_TOOL_ROUNDS, type AgentConfig, isConfigValid } from "./agent-config";
import { getAgentTools, validateToolArguments } from "./agent-tools";
import { requestChat, type ChatMessage, type ToolCall } from "./agent-client";
import { validateUserAnswer, waitForUserAnswer, type AgentToolContext, type UserAnswer, type UserQuestion } from "./agent-question";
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

/** Tool categories that mutate the canvas; a turn using them triggers view adjustment. */
const CANVAS_MUTATING_CATEGORIES = new Set<string>([
  "shape",
  "layout",
  "template",
  "text",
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

/** Only the last bounded tool rounds go on the wire; older facts live in the task checkpoint. */
function selectProtocolHistory(history: ChatMessage[], maxToolResults = 8): ChatMessage[] {
  const toolPositions: number[] = [];
  for (let index = 0; index < history.length; index++) {
    if (history[index].role === "tool") toolPositions.push(index);
  }
  if (toolPositions.length <= maxToolResults) return [...history];
  let from = toolPositions[toolPositions.length - maxToolResults];
  while (from > 0 && history[from - 1].role === "tool") from--;
  if (from > 0 && history[from - 1].role === "assistant" && history[from - 1].tool_calls?.length) from--;
  return history.slice(from);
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

const SYSTEM_PROMPT = `你是 Leafer Flow 编辑器的 AI 助手，使用工具完成用户的画布编辑需求，用简洁中文报告实际结果。
工具及参数以提供的 Schema 为准，不要猜测不存在的能力。
- “选中的”“这些”指当前选区。不确定目标时先查询或询问用户。
- 搜索与创建返回稳定文档 ID。按 ID 选择用 select_elements，按 ID 删除用 delete_elements；修改指定目标时传入 ids，省略 ids 才操作当前选区。
- 连接节点必须传入文档 ID，不能使用名称或列表序号。
- 批量创建使用 batch_create_shapes，文字使用 modify_text，样式与几何属性使用 set_style。
- 工具参数中的 x/y/width/height 均为文档逻辑坐标，与当前视图缩放、平移无关；不要根据缩放百分比换算坐标。
- 单个工具失败不代表此前已成功的工具被回滚：画布按每个工具独立事务提交。中断后以最新快照核对已完成部分，只补做未完成步骤。
- 文字和样式工具自动处理节点内部结构，不要修改渲染子元素。文本元素的文字颜色/字号用 modify_text；set_style 作用于文本时仅 fill（文字颜色）和 opacity 生效。
- 工具结果 success=false 代表失败，不要宣称已完成。结果为 No visible change 表示值未变化或属性不适用，不要原样重试，先按目标 ID 核对类型与当前值。中断后以最新快照为准再决定是否重试，避免重复创建。
- delete、delete_elements、cut、clear_canvas、load_file 等工具会显示影响范围并单独要求确认；用户取消时不得重试或换工具绕过确认。
- insert_image、insert_video、insert_audio 会请求用户确认并打开本机文件选择器；媒体只进入当前文档，不会上传给模型或自动分析。
- 只有真实工具调用能修改画布，不得用文字模拟“工具执行”或声称未调用工具的操作成功。
- 参数名必须逐字使用 Schema 中的键，不要翻译或添加参数；校验失败后按错误提示修正，不要原样重复。
- 画布真相只有一份：请求中仅按需附带带 documentId 和 revision 的画布快照，并始终附带紧凑的[任务检查点]（目标、进度、已完成文档 ID、失败记录与锚点）；工具结果也带有执行后的 documentId 和 revision。不要为了“了解画布”或“复查刚做的操作”重复调用 get_canvas_info；检查点锚点与最近工具结果就是最新进度。
- 只在以下情况按需查询：快照标记 truncated 时按关键词或 kind 用 search_elements 定位具体目标，或用 get_canvas_info 的 offset_nodes/offset_edges 逐页遍历、related_node_ids 查关联连线、ids 精确取节点；复杂画布先用快照里的 nodeKinds/groups 判断规模与层级，再分页或过滤查询，不要凭前 24 条推断全貌或重复拉取同一页。需要精确核对未列出的节点、选区或端点时用 get_canvas_info 或 get_selection_info；工具失败、部分成功，或收到“画布状态已变化”提示时再核对。不得把截断摘要未列出当作目标不存在。
- 若出现“画布状态已变化”提示，说明画布曾被本轮对话之外的操作修改；以随请求附带的当前快照为准，只修复差异，不要重复执行整批操作或已成功的工具。
- 关键内容（业务步骤、分支条件或绘制范围）缺失时，先 ask_user 确认；需求已明确时直接执行，不要为了配色等次要细节反复提问。
- 模板不是默认绘制方式。仅在用户明确要求使用模板，或已确认预设模板的节点和关系符合需求时使用 insert_template；不能仅凭主题相近就套用，不要先插入无关模板再解释。
- 定制流程按用户的实际步骤和分支组织节点；重复节点优先 batch_create_shapes，显式设置间距，避免节点重叠。
- 按节点宽高预留间隔，再使用 connect_elements 连接文档 ID；不要用普通箭头覆盖节点。完成后以工具返回和下一轮快照核对文字、关系和布局；绘制、布局或修正收尾时调用 screenshot_check 做渲染态自校验，若报告有 error 级问题就按报告中的文档 ID 修复并复查（最多两轮），不要仅凭文档坐标断言视觉效果无误。
- 多步骤任务先用一两句话说明绘制思路，然后继续调用工具完成创建、连接和检查，不要只给计划，也不要逐步等待用户批准。
- 长任务优先用批量工具减少轮次，按阶段核对[任务检查点]与最近工具结果；若因超时、上限或错误中断，续跑时以检查点中的已完成 ID 与最新画布快照为准，只补做未完成步骤，不重复已成功的工具。
- 复杂任务先 list_skills/get_skill 读取相应工作流；能力及参数通过 list_tools/get_tool_details 查询。
- 关键需求不明确时调用 ask_user，提供简短问题和 2-6 个选项，允许用户补充文字；multiple=true 支持多选。
- ask_user 必须单独调用，等待真实用户回答后再继续，不得代替用户回答或与画布修改放在同一批。
- 不要通过 ask_user 索取 API Key、密码、令牌等秘密信息；密钥仅由用户在设置中配置。`;

const REFINEMENT_PROMPT = `把旧对话精炼成结构化上下文，供后续继续编辑画布时使用。
只输出 JSON，不要输出解释或 Markdown。字段如下：
{
  "goals": ["用户要实现的目标，保留原始需求要点"],
  "decisions": ["已确认的选项、分支条件、用户偏好"],
  "entities": ["已创建/修改的画布对象及文档 ID、关系"],
  "pending": ["尚未完成或需要继续核对的事项"],
  "failures": ["失败、取消或需要避免重试的操作"],
  "notes": ["其他需要保留的结论"]
}
规则：
- 只写有证据的内容，不推测；数组为空时给 []。
- 每条不超过 60 字，全部内容合计不超过 300 字。
- 不要复述工具调用过程，不要包含 API Key 或密钥。`;

const VERIFY_PROMPT = `核对上下文精炼是否忠实于原始对话。只输出 JSON，不要输出解释或 Markdown。
{
  "accurate": true 或 false,
  "issues": ["原文说取消创建，摘要却写成已创建"]
}
规则：
- 只报告明确矛盾，以及被漏掉的关键决策、未完成事项、失败操作或文档 ID。
- 措辞简化、细节省略不算问题；不要要求摘要复述工具调用过程。
- issues 最多 5 条，每条不超过 60 字，合计不超过 300 字；没有问题就给 "issues": []。`;

function getToolCallLimit(config?: { maxToolCalls?: number }): number {
  const value = config?.maxToolCalls;
  return typeof value === "number" && Number.isInteger(value) && value >= 20 && value <= 300
    ? value
    : DEFAULT_MAX_TOOL_CALLS;
}

function getToolRoundLimit(config?: { maxToolRounds?: number }): number {
  const value = config?.maxToolRounds;
  return typeof value === "number" && Number.isInteger(value) && value >= 10 && value <= 120
    ? value
    : DEFAULT_MAX_TOOL_ROUNDS;
}
const SUMMARY_PREFIX = "[上下文精炼]";
const MAX_DIGEST_CHARS = 1800;
const DEFAULT_CONTEXT_TOKEN_BUDGET = 12000;
const LIMIT_PAUSE_MARKER = "达到安全上限";
const MAX_VERBOSE_TOOL_RESULTS = 24;
const MAX_REFINEMENT_INPUT = 16;
const PROTOCOL_TOOL_RESULT_WINDOW = 8;
const MAX_TOOL_RESULT_CHARS = 800;
const MAX_COMPACTED_RESULT_CHARS = 160;
const COMPACTED_RESULT_SUFFIX = "…（结果已压缩）";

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

export function estimateMessagesTokens(messages: ChatMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateTokens(JSON.stringify(message)) + 4, 0);
}

export function getContextTokenBudget(config?: { contextTokenBudget?: number }): number {
  const value = config?.contextTokenBudget;
  return typeof value === "number" && Number.isFinite(value) && value >= 4000 && value <= 60000
    ? value
    : DEFAULT_CONTEXT_TOKEN_BUDGET;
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
    const values = context[key].filter(Boolean).map((value) => shortenText(value, 80));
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
      if (/继续|未完成|暂停|达到上限|中断|待确认|需要核对/.test(message.content)) {
        context.pending.push(shortenText(message.content, 120));
      } else if (/确认|决定|选择|采用|偏好/.test(message.content)) {
        context.decisions.push(shortenText(message.content, 120));
      } else if (message.content.trim()) {
        context.notes.push(shortenText(message.content, 120));
      }
    } else if (message.role === "tool") {
      try {
        const result = parseToolResult(message.content);
        if (!result.success) {
          context.failures.push(`${result.name}: ${shortenText(result.result, 100)}`);
        } else if (/create|connect|modify|insert|delete|style|text/i.test(result.name)) {
          context.entities.push(`${result.name}: ${shortenText(result.result, 100)}`);
        }
      } catch {
        // Malformed tool payloads are rejected by restoreHistory; skip them here.
      }
    }
  }
  return formatStructuredContext(context);
}

/** Kept for the count-based safety trim; structured sections are more useful than raw text. */
export function buildContextDigest(messages: ChatMessage[]): string {
  return buildLocalStructuredDigest(messages);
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
          .map((item) => shortenText(item, 80));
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
const SHORT_ID_PATTERN = /\b(?:node|edge|shape|text|image|video|audio)-\d+\b/gi;

/** Collect document IDs from both tool results and tool-call arguments. */
export function extractDocumentIds(messages: ChatMessage[]): string[] {
  const found = new Set<string>();
  for (const message of messages) {
    const sources = [message.content, ...(message.tool_calls?.map((call) => call.function.arguments) ?? [])];
    for (const source of sources) {
      for (const id of source.match(UUID_PATTERN) ?? []) found.add(id.toLowerCase());
      for (const id of source.match(SHORT_ID_PATTERN) ?? []) found.add(id);
    }
  }
  return [...found].slice(0, 40);
}

function isSummaryMessage(message: ChatMessage): boolean {
  return message.role === "system" && message.content.startsWith(SUMMARY_PREFIX);
}

/** Pick the oldest turn boundary that still fits the token budget. */
function findRefineSplit(history: ChatMessage[], tokenLimit: number): number {
  let lastUser = -1;
  for (let index = history.length - 1; index >= 0; index--) {
    if (history[index].role === "user") { lastUser = index; break; }
  }
  if (lastUser < 0) return 0;
  let used = estimateMessagesTokens(history.slice(lastUser));
  let split = lastUser;
  for (let index = lastUser - 1; index >= 0; index--) {
    if (used + estimateMessagesTokens([history[index]]) > tokenLimit) break;
    used += estimateMessagesTokens([history[index]]);
    if (history[index].role === "user") split = index;
  }
  return split;
}

function mergeContextSummaries(preamble: ChatMessage[], digest: string): ChatMessage[] {
  const combined = [
    ...preamble.filter(isSummaryMessage).map((message) => {
      const content = message.content.slice(SUMMARY_PREFIX.length);
      return content.trim();
    }),
    digest,
  ].filter(Boolean).join("\n").slice(0, MAX_DIGEST_CHARS);
  const rest = preamble.filter((message) => !isSummaryMessage(message));
  const summary: ChatMessage = { role: "system", content: `${SUMMARY_PREFIX} ${combined}` };
  return [
    ...rest.filter((message) => message.role === "system"),
    summary,
    ...rest.filter((message) => message.role !== "system"),
  ];
}

export class AgentService {
  private editor: Editor;
  private config: AgentConfig;
  private history: ChatMessage[] = [];
  private readonly tools = new Map(getAgentTools().map((tool) => [tool.name, tool]));
  private readonly toolsSchema = getAgentTools().map(({ name, description, parameters }) => ({
    type: "function",
    function: { name, description, parameters: { ...parameters, additionalProperties: false } },
  }));
  private operation?: AbortController;
  private lastRefinement?: RefinementReport;
  private requestRounds = 0;
  private acknowledgedAnchor: DocumentAnchor = {};
  private task?: AgentTask;
  private needsSnapshot = true;
  private lastInjectedSnapshot?: string;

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
      // Anthropic 协议会对每个 tool_use 的 arguments 做 JSON.parse；
      // 被污染或跨版本的历史若含非 JSON 参数会让整轮请求崩溃，提前拦截。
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
    this.trimHistory();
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

  private trimHistory() {
    while (this.history.length > this.config.maxHistoryMessages) {
      const firstUser = this.history.findIndex((message) => message.role === "user");
      const preambleEnd = firstUser < 0 ? this.history.length : firstUser;
      const nextTurn = this.history.findIndex(
        (message, index) => index > preambleEnd && message.role === "user",
      );
      if (nextTurn < 0) break;
      const digest = buildContextDigest(this.history.slice(preambleEnd, nextTurn));
      this.history = [
        ...mergeContextSummaries(this.history.slice(0, preambleEnd), digest),
        ...this.history.slice(nextTurn),
      ];
    }
  }

  /**
   * Bound older tool-result payloads inside a long single turn. Message order and
   * tool_call_id stay intact so OpenAI/Anthropic tool-call pairing remains valid,
   * while the model still sees the most recent results verbatim.
   */
  private compactTurnToolResults() {
    let recent = 0;
    for (let index = this.history.length - 1; index >= 0; index--) {
      const message = this.history[index];
      if (message.role !== "tool") continue;
      recent++;
      if (recent <= MAX_VERBOSE_TOOL_RESULTS) continue;
      const parsed = parseToolResult(message.content);
      if (parsed.result.length <= MAX_TOOL_RESULT_CHARS || parsed.result.endsWith(COMPACTED_RESULT_SUFFIX)) continue;
      message.content = JSON.stringify({
        ...parsed,
        result: `${parsed.result.slice(0, MAX_COMPACTED_RESULT_CHARS)}${COMPACTED_RESULT_SUFFIX}`,
      });
    }
  }

  private startOperation() {
    if (this.operation) throw new Error("已有请求正在执行");
    this.operation = new AbortController();
    return this.operation;
  }

  getCanvasContext(): string {
    const anchor = formatAnchor(readDocumentAnchor(this.editor));
    const anchorPart = anchor ? `；${anchor}` : "";
    const canvasInfo = this.tools.get("get_canvas_info");
    if (canvasInfo) {
      try {
        return `\n[文档模型实时画布快照${anchorPart}；截断表示摘要有省略，不表示目标不存在]\n${canvasInfo.execute(this.editor, { max_nodes: 24, max_edges: 32 })}`;
      } catch {
        // Fall back to the basic runtime summary if document projection is unavailable.
      }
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
   * Assemble a bounded request from static system prompt + compact task checkpoint +
   * only the needed snapshot + a small trailing tool-round window. Never replay the
   * entire journal on every round.
   */
  private buildProtocolMessages(options: {
    includeSnapshot?: boolean;
    changeNotice?: string;
    resumeHint?: string;
    maxToolResults?: number;
    omitSnapshot?: boolean;
    trackSnapshot?: boolean;
  } = {}): ChatMessage[] {
    const systemParts = [SYSTEM_PROMPT];
    if (this.task) systemParts.push(`\n${formatTaskContext(this.task)}`);
    if (options.includeSnapshot && !options.omitSnapshot) {
      const snapshot = this.getCanvasContext();
      if (snapshot && (options.trackSnapshot === false || snapshot !== this.lastInjectedSnapshot)) {
        systemParts.push(snapshot);
        if (options.trackSnapshot !== false) this.lastInjectedSnapshot = snapshot;
      }
    }
    if (options.resumeHint) systemParts.push(options.resumeHint);
    if (options.changeNotice) systemParts.push(`\n${options.changeNotice}`);
    const window = selectProtocolHistory(this.history, options.maxToolResults ?? 8);
    const omitted = this.history.length - window.length;
    const preamble: ChatMessage[] = omitted > 0
      ? [{
          role: "system",
          content: `[上下文已折叠] 早前 ${omitted} 条消息已归纳到上方任务检查点；画布状态以任务锚点与最近工具结果为准，不要重复已成功的工具。`,
        }]
      : [];
    return [{ role: "system", content: systemParts.join("\n") }, ...preamble, ...window];
  }

  getHistory(): ChatMessage[] {
    return structuredClone(this.history);
  }

  getLastRefinement(): RefinementReport | undefined {
    return this.lastRefinement
      ? { ...this.lastRefinement, documentIds: [...this.lastRefinement.documentIds], missingIds: [...this.lastRefinement.missingIds] }
      : undefined;
  }

  getContextUsage(): { tokens: number; budget: number; count: number } {
    const messages = this.buildProtocolMessages({ includeSnapshot: this.needsSnapshot, trackSnapshot: false });
    return {
      tokens: this.estimateProtocolTokens(messages),
      budget: getContextTokenBudget(this.config),
      count: this.history.length,
    };
  }

  private estimateProtocolTokens(messages: ChatMessage[]): number {
    return estimateTokens(messages[0]?.content ?? "")
      + estimateMessagesTokens(messages.slice(1))
      + estimateTokens(JSON.stringify(this.toolsSchema));
  }

  private async refineHistory(signal: AbortSignal, force = false, verify = false): Promise<CompressResult> {
    if (this.history.length < 2) return { success: true, message: "上下文较短，无需精炼" };

    let split: number;
    if (force) {
      // Manual refinement always compresses roughly the older half, even under budget.
      const boundary = Math.floor(this.history.length / 2);
      split = this.history.findIndex((message, index) => index >= boundary && message.role === "user");
      if (split < 1) {
        let lastUser = -1;
        for (let index = this.history.length - 1; index >= 0; index--) {
          if (this.history[index].role === "user") { lastUser = index; break; }
        }
        split = lastUser;
      }
    } else {
      const reserve = estimateTokens(SYSTEM_PROMPT)
        + estimateTokens(this.getCanvasContext())
        + estimateTokens(JSON.stringify(this.toolsSchema))
        + 1500;
      const limit = Math.max(1000, getContextTokenBudget(this.config) - reserve);
      split = findRefineSplit(this.history, limit);
    }
    if (split <= 0) return { success: true, message: "上下文已在预算内" };

    const toRefine = this.history.slice(0, split).slice(-MAX_REFINEMENT_INPUT);
    const toKeep = this.history.slice(split);
    const refinementInput = JSON.stringify(toRefine);
    let body: string;
    let pendingCount = 0;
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
      throw new Error(error instanceof Error ? `上下文精炼失败: ${error.message}` : "上下文精炼失败");
    }

    // Structural verification: every document ID seen in the refined messages must survive.
    const documentIds = extractDocumentIds(toRefine);
    const missingIds = documentIds.filter((id) => !body.includes(id));
    if (missingIds.length) body += `\n补充ID：${missingIds.slice(0, 12).join("、")}`;

    // Semantic self-check runs only for manual refinement; automatic refinement must stay cheap.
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

    const refinedAnchor = findLastAnchor(toRefine);
    const anchor = refinedAnchor.documentId || refinedAnchor.revision !== undefined
      ? refinedAnchor
      : readDocumentAnchor(this.editor);
    const anchorText = formatAnchor(anchor);
    const summary = `${SUMMARY_PREFIX} ${body}${anchorText ? `\n同步锚点：${anchorText}` : ""}`;
    this.lastRefinement = {
      refinedCount: toRefine.length,
      keptCount: toKeep.length,
      documentIds,
      missingIds,
      pendingCount,
      verified: missingIds.length === 0,
      verification,
    };
    this.history = [{ role: "system", content: summary }, ...toKeep];
    this.trimHistory();
    return { success: true, summary, message: `已精炼 ${toRefine.length} 条消息`, report: this.getLastRefinement() };
  }

  async refineContext(options: { verify?: boolean } = {}): Promise<CompressResult> {
    if (this.operation) return { success: false, message: "请等待当前请求结束" };
    if (this.history.length === 0) return { success: true, message: "没有历史需要精炼" };
    const operation = this.startOperation();
    try {
      return await this.refineHistory(operation.signal, true, options.verify !== false);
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
      throw new Error("请先在设置中配置厂商、API 地址、模型及所需密钥。");
    }
    const operation = this.startOperation();
    const currentAnchor = readDocumentAnchor(this.editor);
    const continuePattern = /^\s*(从检查点继续|继续|continue|接着|续做|接着做)/i;
    const lastAssistant = [...this.history].reverse().find((message) => message.role === "assistant");
    const paused = this.task?.status === "interrupted"
      || Boolean(lastAssistant?.content.includes(LIMIT_PAUSE_MARKER));
    const isResume = continuePattern.test(userMessage) && paused;
    const resumeHint = isResume
      ? "\n[任务续跑] 上次任务已中断或暂停，已完成修改均已保留；以随附的最新画布快照与任务检查点为准，只补做未完成的步骤，不要重复已成功的工具。"
      : "";
    this.task = isResume && this.task
      ? { ...this.task, status: "running", interruptionReason: undefined, updatedAt: Date.now() }
      : createAgentTask(userMessage, currentAnchor);
    callbacks.onTaskUpdate?.(this.task);
    this.needsSnapshot = true;
    this.lastInjectedSnapshot = undefined;
    this.history.push({ role: "user", content: userMessage });
    this.trimHistory();
    const checkpointHistory = () => callbacks.onHistoryUpdate?.(this.getHistory());
    checkpointHistory();
    const maxToolCalls = getToolCallLimit(this.config);
    const maxToolRounds = getToolRoundLimit(this.config);
    const allToolCalls: ToolCallResult[] = [];
    let toolCallCount = 0;
    let toolRoundCount = 0;
    let mutatedCanvas = false;

    try {
      this.requestRounds = 0;
      while (true) {
        operation.signal.throwIfAborted();
        this.requestRounds++;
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
        const includeSnapshot = this.needsSnapshot || this.requestRounds === 1;
        const messages = this.buildProtocolMessages({
          includeSnapshot,
          changeNotice,
          resumeHint: this.requestRounds === 1 ? resumeHint : "",
          maxToolResults: PROTOCOL_TOOL_RESULT_WINDOW,
        });
        this.needsSnapshot = false;
        let content: string;
        let toolCalls: ToolCall[];
        try {
          ({ content, toolCalls } = await requestChat(this.config, messages, {
            signal: operation.signal,
            tools: this.toolsSchema,
            onToken: callbacks.onToken,
          }));
        } catch (error) {
          if (!isTimeoutError(error) || operation.signal.aborted) throw error;
          // Bounded retry with a strictly smaller request: no snapshot, short tool window.
          const compactMessages = this.buildProtocolMessages({
            includeSnapshot: false,
            omitSnapshot: true,
            maxToolResults: 2,
          });
          compactMessages[0].content += "\n[重试降载] 上一次单次请求超时，已省略画布快照并缩小历史窗口；如需核对画布请用 get_canvas_info 分页查询。";
          ({ content, toolCalls } = await requestChat(this.config, compactMessages, {
            signal: operation.signal,
            tools: this.toolsSchema,
          }));
        }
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

        toolRoundCount++;
        callbacks.onPhase?.("acting");
        const invalidInteractionBatch = toolCalls.length > 1 && toolCalls.some((call) => {
          const tool = this.tools.get(call.function.name);
          return call.function.name === "ask_user" || Boolean(tool?.confirmation);
        });
        for (const toolCall of toolCalls) {
          operation.signal.throwIfAborted();
          const preview = previewToolCall(toolCall);
          callbacks.onToolCall?.(preview);
          let result: ToolCallResult = {
            name: preview.name,
            arguments: preview.arguments,
            success: false,
            result: "操作未执行。",
          };
          if (toolCallCount >= maxToolCalls) {
            result = {
              name: preview.name,
              arguments: preview.arguments,
              success: false,
              result: "已达到工具调用上限，此操作未执行。",
            };
          } else if (invalidInteractionBatch) {
            toolCallCount++;
            result = {
              name: preview.name,
              arguments: preview.arguments,
              success: false,
              result: "需要用户确认或回答的工具必须单独调用。此批次所有操作均未执行，请先逐项询问并等待用户回答。",
            };
          } else {
            toolCallCount++;
            const onQuestion = callbacks.onQuestion;
            const isQuestion = toolCall.function.name === "ask_user";
            const tool = this.tools.get(toolCall.function.name);
            let confirmed = true;
            if (tool?.confirmation) {
              if (!onQuestion) {
                result = {
                  name: preview.name,
                  arguments: preview.arguments,
                  success: false,
                  result: "当前环境无法确认此操作，未执行。",
                };
                confirmed = false;
              } else {
                try {
                  const question = tool.confirmation(this.editor, preview.arguments);
                  if (question) {
                    const answer = validateUserAnswer(
                      question,
                      await waitForUserAnswer(question, onQuestion, operation.signal),
                    );
                    if (!answer.selected.includes(tool.confirmationAction ?? "继续执行")) {
                      result = {
                        name: preview.name,
                        arguments: preview.arguments,
                        success: false,
                        result: "用户取消了操作，未执行。不要重试。",
                      };
                      confirmed = false;
                    }
                  }
                } catch (error) {
                  operation.signal.throwIfAborted();
                  result = {
                    name: preview.name,
                    arguments: preview.arguments,
                    success: false,
                    result: `确认失败，未执行: ${error instanceof Error ? error.message : "未知错误"}`,
                  };
                  confirmed = false;
                }
              }
            }
            if (confirmed) {
              const context: AgentToolContext = {
                askUser: onQuestion ? (question) => waitForUserAnswer(question, onQuestion, operation.signal) : undefined,
                onScreenshot: callbacks.onScreenshot,
              };
              const ownsTransaction = !isQuestion && tool?.transaction !== false;
              if (ownsTransaction) this.editor.beginTransaction();
              try {
                result = await this.executeToolCall(toolCall, context);
                if (result.success && tool && CANVAS_MUTATING_CATEGORIES.has(tool.category)) {
                  mutatedCanvas = true;
                }
              } finally {
                if (ownsTransaction) {
                  if (operation.signal.aborted) {
                    // 中止时回滚当前工具的半成品修改；此前已提交的工具保留。
                    this.editor.rollbackTransaction?.();
                  } else {
                    this.editor.endTransaction();
                    // Agent mutations only debounce via document subscribe; flush so refresh keeps them.
                    void this.editor.autoSave.flush();
                  }
                }
              }
            }
          }
          allToolCalls.push(result);
          this.task = recordToolResult(this.task!, toolCall.id, result);
          if (!result.success) this.needsSnapshot = true;
          callbacks.onTaskUpdate?.(this.task);
          this.history.push({
            role: "tool",
            tool_call_id: toolCall.id,
            content: JSON.stringify(result),
          });
          this.compactTurnToolResults();
          checkpointHistory();
          callbacks.onToolResult?.(result);
        }
        if (toolCallCount >= maxToolCalls || toolRoundCount >= maxToolRounds) {
          const succeeded = allToolCalls.filter((call) => call.success).length;
          const failed = allToolCalls.length - succeeded;
          const limitMessage = `本轮已执行 ${toolCallCount} 次工具调用、${toolRoundCount} 轮工具请求，${LIMIT_PAUSE_MARKER}，已暂停（成功 ${succeeded} 项，失败 ${failed} 项）。已完成的修改予以保留，可发送“继续”从最新画布快照接着完成剩余步骤，不要重复已成功的工具。`;
          this.task = interruptTask(this.task!, "达到安全上限");
          callbacks.onTaskUpdate?.(this.task);
          this.history.push({ role: "assistant", content: limitMessage });
          checkpointHistory();
          return { content: limitMessage, toolCalls: allToolCalls, warning: limitMessage };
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
      this.completePendingCalls();
      this.operation = undefined;
      // After a drawing turn, drop leftover selection and fit the view to the content.
      if (mutatedCanvas) this.schedulePostTurnViewAdjustment();
    }
  }

  /** Best-effort: clear selection, then fit the viewport to the document content. */
  private schedulePostTurnViewAdjustment() {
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
        schedule(() => {
          const snapshot = editor.document?.snapshot?.();
          const nodeCount = Array.isArray(snapshot?.nodes) ? snapshot.nodes.length : 0;
          if (nodeCount > 0) void editor.commands?.execute?.(ACTION_NAME.VIEW_FIT);
        });
      } catch {
        // View adjustment must never break the chat flow.
      }
    });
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
