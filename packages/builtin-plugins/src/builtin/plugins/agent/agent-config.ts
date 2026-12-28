export const AGENT_PROVIDERS = [
  { id: "openai", name: "OpenAI", protocol: "openai", apiUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "deepseek", name: "DeepSeek", protocol: "openai", apiUrl: "https://api.deepseek.com", model: "deepseek-chat" },
  { id: "qwen", name: "通义千问", protocol: "openai", apiUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { id: "doubao", name: "火山引擎 / 豆包", protocol: "openai", apiUrl: "https://ark.cn-beijing.volces.com/api/v3", model: "" },
  { id: "zhipu", name: "智谱 GLM", protocol: "openai", apiUrl: "https://open.bigmodel.cn/api/paas/v4", model: "" },
  { id: "moonshot", name: "Kimi / Moonshot", protocol: "openai", apiUrl: "https://api.moonshot.cn/v1", model: "" },
  { id: "gemini", name: "Google Gemini", protocol: "openai", apiUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "" },
  { id: "anthropic", name: "Anthropic Claude", protocol: "anthropic", apiUrl: "https://api.anthropic.com/v1", model: "" },
  { id: "ollama", name: "Ollama", protocol: "openai", apiUrl: "http://localhost:11434/v1", model: "" },
  { id: "custom", name: "自定义 OpenAI 兼容", protocol: "openai", apiUrl: "", model: "" },
] as const;

export type AgentProvider = (typeof AGENT_PROVIDERS)[number]["id"];

export const DEFAULT_MAX_TOOL_CALLS = 100;
export const DEFAULT_MAX_TOOL_ROUNDS = 40;

export interface AgentConfig {
  provider: AgentProvider;
  apiUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxHistoryMessages: number;
  /** Approximate token budget for system prompt + history before auto refinement. */
  contextTokenBudget: number;
  /** Maximum tool calls in one model turn; raise for long tasks. */
  maxToolCalls?: number;
  /** Maximum tool-request rounds in one model turn; raise for long tasks. */
  maxToolRounds?: number;
  /** Total per-request timeout in ms (30s–600s); stream idle timeout stays at 60s. */
  requestTimeoutMs?: number;
  /** Persist API Key in localStorage across tabs/reloads. */
  rememberApiKey: boolean;
  /** Block canvas pointer/keyboard edits while the agent is running. */
  lockCanvasDuringRun: boolean;
}

const DEFAULT_CONFIG: AgentConfig = {
  provider: "openai",
  apiUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  temperature: 0.7,
  maxHistoryMessages: 40,
  contextTokenBudget: 12000,
  maxToolCalls: DEFAULT_MAX_TOOL_CALLS,
  maxToolRounds: DEFAULT_MAX_TOOL_ROUNDS,
  requestTimeoutMs: 180_000,
  rememberApiKey: false,
  lockCanvasDuringRun: true,
};

const STORAGE_KEY = "leafer-flow.plugin.agent.config";
const API_KEY_STORAGE_KEY = `${STORAGE_KEY}.api-key`;

function readSessionApiKey() {
  try {
    return sessionStorage.getItem(API_KEY_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeSessionApiKey(apiKey: string) {
  try {
    if (apiKey) sessionStorage.setItem(API_KEY_STORAGE_KEY, apiKey);
    else sessionStorage.removeItem(API_KEY_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

function isStoredConfig(value: unknown): value is AgentConfig {
  if (!value || typeof value !== "object") return false;
  const config = value as Partial<AgentConfig>;
  return (
    AGENT_PROVIDERS.some((provider) => provider.id === config.provider) &&
    typeof config.apiUrl === "string" &&
    typeof config.apiKey === "string" &&
    typeof config.model === "string" &&
    typeof config.temperature === "number" &&
    Number.isFinite(config.temperature) &&
    config.temperature >= 0 &&
    config.temperature <= 2 &&
    typeof config.maxHistoryMessages === "number" &&
    Number.isInteger(config.maxHistoryMessages) &&
    config.maxHistoryMessages >= 10 &&
    config.maxHistoryMessages <= 50 &&
    (config.contextTokenBudget === undefined ||
      (typeof config.contextTokenBudget === "number" &&
        Number.isFinite(config.contextTokenBudget) &&
        config.contextTokenBudget >= 4000 &&
        config.contextTokenBudget <= 60000)) &&
    (config.maxToolCalls === undefined ||
      (typeof config.maxToolCalls === "number" &&
        Number.isInteger(config.maxToolCalls) &&
        config.maxToolCalls >= 20 &&
        config.maxToolCalls <= 300)) &&
    (config.maxToolRounds === undefined ||
      (typeof config.maxToolRounds === "number" &&
        Number.isInteger(config.maxToolRounds) &&
        config.maxToolRounds >= 10 &&
        config.maxToolRounds <= 120)) &&
    (config.requestTimeoutMs === undefined ||
      (typeof config.requestTimeoutMs === "number" &&
        Number.isInteger(config.requestTimeoutMs) &&
        config.requestTimeoutMs >= 30_000 &&
        config.requestTimeoutMs <= 600_000)) &&
    (config.rememberApiKey === undefined || typeof config.rememberApiKey === "boolean") &&
    (config.lockCanvasDuringRun === undefined || typeof config.lockCanvasDuringRun === "boolean")
  );
}

function normalizeConfig(config: AgentConfig): AgentConfig {
  const budget = config.contextTokenBudget;
  const maxToolCalls = config.maxToolCalls;
  const maxToolRounds = config.maxToolRounds;
  const requestTimeoutMs = config.requestTimeoutMs;
  return {
    ...config,
    contextTokenBudget: typeof budget === "number" && Number.isFinite(budget)
      ? Math.min(60000, Math.max(4000, Math.round(budget)))
      : DEFAULT_CONFIG.contextTokenBudget,
    maxToolCalls: typeof maxToolCalls === "number" && Number.isFinite(maxToolCalls)
      ? Math.min(300, Math.max(20, Math.round(maxToolCalls)))
      : DEFAULT_MAX_TOOL_CALLS,
    maxToolRounds: typeof maxToolRounds === "number" && Number.isFinite(maxToolRounds)
      ? Math.min(120, Math.max(10, Math.round(maxToolRounds)))
      : DEFAULT_MAX_TOOL_ROUNDS,
    requestTimeoutMs: typeof requestTimeoutMs === "number" && Number.isFinite(requestTimeoutMs)
      ? Math.min(600_000, Math.max(30_000, Math.round(requestTimeoutMs)))
      : DEFAULT_CONFIG.requestTimeoutMs,
    rememberApiKey: config.rememberApiKey === true,
    lockCanvasDuringRun: config.lockCanvasDuringRun !== false,
  };
}

export function loadAgentConfig(): AgentConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const saved: unknown = raw ? JSON.parse(raw) : null;
    if (!isStoredConfig(saved)) return { ...DEFAULT_CONFIG };

    const normalized = normalizeConfig(saved);
    if (normalized.rememberApiKey) {
      return { ...normalized, apiKey: normalized.apiKey || readSessionApiKey() };
    }
    return { ...normalized, apiKey: readSessionApiKey() };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveAgentConfig(config: AgentConfig): void {
  const normalized = normalizeConfig(config);
  if (!isStoredConfig(normalized)) throw new Error("无效的 AI 助手配置");

  if (normalized.rememberApiKey) {
    writeSessionApiKey("");
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
    } catch (error) {
      throw new Error(
        error instanceof Error
          ? `无法保存 API Key：${error.message}`
          : "无法保存 API Key，请检查浏览器存储设置",
      );
    }
    return;
  }

  if (normalized.apiKey && !writeSessionApiKey(normalized.apiKey)) {
    throw new Error("无法安全保存 API Key 到当前标签页会话，请检查浏览器存储设置");
  }
  if (!normalized.apiKey) writeSessionApiKey("");
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...normalized, apiKey: "" }));
  } catch (error) {
    console.warn("保存 Agent 配置失败", error);
  }
}

export function getApiEndpoint(config: AgentConfig): string {
  const base = config.apiUrl.replace(/\/+$/, "");
  const path = config.provider === "anthropic" ? "/messages" : "/chat/completions";
  if (base.endsWith(path)) return base;
  return `${base}${path}`;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export function isConfigValid(config: AgentConfig): boolean {
  if (!isStoredConfig(config) || (config.provider !== "ollama" && !config.apiKey.trim()) || !config.model.trim()) return false;
  try {
    const url = new URL(config.apiUrl);
    if (!["https:", "http:"].includes(url.protocol)) return false;
    // 明文 http 仅在本机回环地址允许携带密钥，避免非本机端点泄露 Bearer Token。
    // ollama 默认 http://localhost 不受影响。
    if (url.protocol === "http:" && config.apiKey.trim() && !isLoopbackHost(url.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}
