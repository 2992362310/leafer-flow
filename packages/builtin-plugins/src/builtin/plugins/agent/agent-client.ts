import { getApiEndpoint, type AgentConfig } from "./agent-config";

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

interface Completion {
  error?: { message?: string };
  choices?: Array<{
    finish_reason?: string | null;
    message?: { content?: string | null; tool_calls?: ToolCall[] };
    delta?: {
      content?: string;
      tool_calls?: Array<{
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
}

export interface ModelReply {
  content: string;
  toolCalls: ToolCall[];
}

export interface RequestOptions {
  signal: AbortSignal;
  tools?: readonly Record<string, unknown>[];
  toolChoice?: "auto" | "required";
  onToken?: (token: string) => void;
}

/** Accept minor OpenAI-compatible variations (missing type, object arguments). */
function normalizeToolCall(raw: unknown): ToolCall | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const call = raw as { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } };
  if (typeof call.id !== "string" || !call.id || typeof call.function?.name !== "string" || !call.function.name) {
    return undefined;
  }
  const args = call.function.arguments;
  const argumentsText = typeof args === "string"
    ? args
    : args === undefined || args === null
      ? "{}"
      : JSON.stringify(args);
  return { id: call.id, type: "function", function: { name: call.function.name, arguments: argumentsText } };
}

function validateToolCalls(calls: ToolCall[]) {
  const ids = new Set<string>();
  for (const call of calls) {
    if (
      !call?.id ||
      ids.has(call.id) ||
      call.type !== "function" ||
      !call.function?.name ||
      typeof call.function.arguments !== "string"
    ) {
      throw new Error("工具调用响应不完整或 ID 重复");
    }
    ids.add(call.id);
  }
}

const RATE_LIMIT_HEADERS = [
  "retry-after",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "ratelimit-limit",
  "ratelimit-remaining",
  "ratelimit-reset",
];

function formatRateLimitHeaders(headers?: Headers): string {
  if (!headers) return "";
  const parts: string[] = [];
  for (const name of RATE_LIMIT_HEADERS) {
    const value = headers.get(name);
    if (value) parts.push(`${name}: ${value}`);
  }
  return parts.length ? ` [${parts.join("，")}]` : "";
}

export function formatApiError(status: number, body: string, headers?: Headers): string {
  const detail = body.trim().slice(0, 300);
  const hint =
    status === 429
      ? `服务端限流（Too many requests），请稍后重试或检查账号配额与调用频率${formatRateLimitHeaders(headers)}`
      : status === 401 || status === 403
        ? "API Key 无效或无权访问该模型"
        : status === 404
          ? "端点不存在，请检查 API 地址（OpenAI 兼容需 /chat/completions）"
          : "";
  return `API 请求失败 (${status})${hint ? `：${hint}` : ""}${detail ? ` · ${detail}` : ""}`;
}

function checkCompletion(completion: Completion) {
  if (completion.error) throw new Error(completion.error.message || "API 响应错误");
  const reason = completion.choices?.[0]?.finish_reason;
  if (reason === "length" || reason === "content_filter")
    throw new Error("模型响应被截断，未执行不完整的工具调用");
}

export async function requestChat(
  config: AgentConfig,
  messages: ChatMessage[],
  options: RequestOptions,
): Promise<ModelReply> {
  const endpoint = getApiEndpoint(config);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}) },
      body: JSON.stringify({
        model: config.model,
        messages,
        stream: Boolean(options.onToken),
        ...(options.tools?.length
          ? { tools: options.tools, ...(options.toolChoice === "required" ? { tool_choice: "required" } : {}) }
          : {}),
      }),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal.aborted) throw error;
    throw new Error(`无法连接 API 地址 ${endpoint}（请检查地址、网络、CORS 或代理设置）：${error instanceof Error ? error.message : "未知错误"}`, { cause: error });
  }
  if (!response.ok) {
    if (response.status === 429) {
      console.warn("[Agent] API 429 响应头（浏览器仅能看到 CORS 暴露的头）", Object.fromEntries(response.headers.entries()));
    }
    throw new Error(formatApiError(response.status, await response.text(), response.headers));
  }

  if (!options.onToken) {
    const completion: Completion = await response.json();
    checkCompletion(completion);
    const message = completion.choices?.[0]?.message;
    if (!message) throw new Error("API 响应格式错误");
    const toolCalls = (message.tool_calls ?? []).map(normalizeToolCall).filter((call): call is ToolCall => Boolean(call));
    validateToolCalls(toolCalls);
    return { content: message.content ?? "", toolCalls };
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error("无法读取响应流");
  const decoder = new TextDecoder();
  const calls = new Map<number, ToolCall>();
  let content = "";
  let buffer = "";
  let completed = false;
  let ended = false;
  const readLine = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data) return;
    if (data === "[DONE]") {
      completed = ended = true;
      return;
    }
    const completion: Completion = JSON.parse(data);
    checkCompletion(completion);
    const choice = completion.choices?.[0];
    if (choice?.finish_reason) completed = true;
    const delta = choice?.delta;
    if (delta?.content) {
      content += delta.content;
      options.onToken?.(delta.content);
    }
    for (const call of delta?.tool_calls ?? []) {
      const current = calls.get(call.index) ?? {
        id: "",
        type: "function",
        function: { name: "", arguments: "" },
      };
      if (call.id) current.id = call.id;
      current.function.name += call.function?.name ?? "";
      const args = call.function?.arguments;
      current.function.arguments += typeof args === "string" ? args : args == null ? "" : JSON.stringify(args);
      calls.set(call.index, current);
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        readLine(line.trim());
        if (ended) break;
      }
      if (done && buffer.trim()) readLine(buffer.trim());
      if (done || ended) break;
    }
    if (!completed) throw new Error("响应流意外中断，请重试");
    const toolCalls = [...calls.entries()]
      .sort(([first], [second]) => first - second)
      .map(([, call]) => call);
    validateToolCalls(toolCalls);
    return { content, toolCalls };
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function testToolCalling(config: AgentConfig, signal: AbortSignal): Promise<void> {
  const name = "verify_tool_call";
  const messages: ChatMessage[] = [{ role: "user", content: `调用 ${name} 工具，参数为 {}。不要用文字模拟调用。` }];
  const tools = [{
    type: "function",
    function: {
      name,
      description: "验证结构化工具调用；不修改画布，无需参数。",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  }];
  let reply: ModelReply;
  try {
    reply = await requestChat(config, messages, { signal, toolChoice: "required", tools });
  } catch (error) {
    // Some OpenAI-compatible proxies reject tool_choice="required"/"any"; retry with auto.
    if (signal.aborted || !/tool_choice/i.test(error instanceof Error ? error.message : "")) throw error;
    reply = await requestChat(config, messages, { signal, toolChoice: "auto", tools });
  }
  signal.throwIfAborted();
  if (reply.toolCalls.length !== 1 || reply.toolCalls[0]?.function.name !== name) {
    throw new Error("端点未返回要求的工具调用。请确认代理透传 tools/tool_choice，且模型支持 Function Calling；普通文字回复不代表工具可用。");
  }
  let args: unknown;
  try {
    args = JSON.parse(reply.toolCalls[0].function.arguments);
  } catch {
    throw new Error("模型返回的工具参数不是有效 JSON，请更换支持可靠工具调用的模型。");
  }
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length) {
    throw new Error("模型未遵守工具参数 Schema，请更换支持可靠工具调用的模型。");
  }
}
