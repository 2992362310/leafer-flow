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

export interface AgentConfig {
  provider: AgentProvider;
  apiUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxHistoryMessages: number;
  /** Approximate token budget for system prompt + history before auto refinement. */
  contextTokenBudget: number;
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
  rememberApiKey: true,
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
    (config.rememberApiKey === undefined || typeof config.rememberApiKey === "boolean") &&
    (config.lockCanvasDuringRun === undefined || typeof config.lockCanvasDuringRun === "boolean")
  );
}

function normalizeConfig(config: AgentConfig): AgentConfig {
  const budget = config.contextTokenBudget;
  return {
    ...config,
    contextTokenBudget: typeof budget === "number" && Number.isFinite(budget)
      ? Math.min(60000, Math.max(4000, Math.round(budget)))
      : DEFAULT_CONFIG.contextTokenBudget,
    rememberApiKey: config.rememberApiKey !== false,
    lockCanvasDuringRun: config.lockCanvasDuringRun !== false,
  };
}

export function loadAgentConfig(): AgentConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const saved: unknown = raw ? JSON.parse(raw) : null;
    if (!isStoredConfig(saved)) return { ...DEFAULT_CONFIG };

    const normalized = normalizeConfig(saved);
    const sessionApiKey = readSessionApiKey();
    if (normalized.rememberApiKey) {
      return { ...normalized, apiKey: normalized.apiKey || sessionApiKey };
    }

    // Session-only mode: migrate any legacy local key into the tab session once.
    const migratedApiKey = !sessionApiKey && saved.apiKey && writeSessionApiKey(saved.apiKey)
      ? saved.apiKey
      : "";
    if (saved.apiKey) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...normalized, apiKey: "" }));
      } catch {
        // Keep a valid session config even when the legacy key cannot be rewritten.
      }
    }
    return { ...normalized, apiKey: sessionApiKey || migratedApiKey };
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

export function isConfigValid(config: AgentConfig): boolean {
  if (!isStoredConfig(config) || (config.provider !== "ollama" && !config.apiKey.trim()) || !config.model.trim()) return false;
  try {
    return ["https:", "http:"].includes(new URL(config.apiUrl).protocol);
  } catch {
    return false;
  }
}
