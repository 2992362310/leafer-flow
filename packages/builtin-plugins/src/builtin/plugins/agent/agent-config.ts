export interface AgentConfig {
  /** Full chat endpoint; URLs ending with /messages use the Anthropic Messages protocol. */
  apiUrl: string;
  apiKey: string;
  model: string;
  /** Persist API Key in localStorage across tabs/reloads. */
  rememberApiKey: boolean;
  /** Block canvas pointer/keyboard edits while the agent is running. */
  lockCanvasDuringRun: boolean;
}

const DEFAULT_CONFIG: AgentConfig = {
  apiUrl: "",
  apiKey: "",
  model: "",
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
    typeof config.apiUrl === "string" &&
    typeof config.apiKey === "string" &&
    typeof config.model === "string" &&
    (config.rememberApiKey === undefined || typeof config.rememberApiKey === "boolean") &&
    (config.lockCanvasDuringRun === undefined || typeof config.lockCanvasDuringRun === "boolean")
  );
}

function normalizeConfig(config: AgentConfig): AgentConfig {
  return {
    apiUrl: config.apiUrl.trim(),
    apiKey: config.apiKey,
    model: config.model.trim(),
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
  return config.apiUrl.trim().replace(/\/+$/, "");
}

/** Anthropic Messages endpoints end with /messages; everything else uses OpenAI-compatible Chat Completions. */
export function isAnthropicEndpoint(config: AgentConfig): boolean {
  return getApiEndpoint(config).endsWith("/messages");
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export function isConfigValid(config: AgentConfig): boolean {
  if (!isStoredConfig(config) || !config.model.trim()) return false;
  try {
    const url = new URL(config.apiUrl);
    if (!["https:", "http:"].includes(url.protocol)) return false;
    // 明文 http 仅允许本机回环地址，避免非本机端点泄露 Bearer Token；本机服务可免密钥。
    if (url.protocol === "http:") {
      if (!isLoopbackHost(url.hostname)) return false;
      return true;
    }
    return Boolean(config.apiKey.trim());
  } catch {
    return false;
  }
}
