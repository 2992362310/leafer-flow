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

/** Legacy configs stored a base URL plus a provider; migrate to the full endpoint. */
function migrateStoredConfig(saved: unknown): unknown {
  if (!saved || typeof saved !== "object") return saved;
  const config = saved as Record<string, unknown>;
  if (typeof config.provider !== "string" || typeof config.apiUrl !== "string") return saved;
  const base = config.apiUrl.trim().replace(/\/+$/, "");
  if (!base) return saved;
  const hasEndpoint = base.endsWith("/chat/completions") || base.endsWith("/messages");
  if (hasEndpoint) return { ...config, apiUrl: base };
  const suffix = config.provider === "anthropic" ? "/messages" : "/chat/completions";
  return { ...config, apiUrl: `${base}${suffix}` };
}

export function loadAgentConfig(): AgentConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const saved = migrateStoredConfig(raw ? JSON.parse(raw) : null);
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
  const url = config.apiUrl.trim().replace(/\/+$/, "");
  if (!url || url.endsWith("/messages") || url.endsWith("/chat/completions")) return url;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, "");
    // Accept common base URLs (host root or /v1, /v2, ...) and complete the
    // standard OpenAI-compatible Chat Completions path.
    if (!path || /(?:^|\/)v\d+$/.test(path)) {
      parsed.pathname = `${path}/chat/completions`;
      return parsed.toString().replace(/\/+$/, "");
    }
  } catch {
    // Invalid URLs are reported by getConfigError; leave untouched here.
  }
  return url;
}

/** Anthropic Messages endpoints end with /messages; everything else uses OpenAI-compatible Chat Completions. */
export function isAnthropicEndpoint(config: AgentConfig): boolean {
  return getApiEndpoint(config).endsWith("/messages");
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/** Plain HTTP to a non-loopback host exposes the API Key; the UI warns about it. */
export function isInsecureEndpoint(config: AgentConfig): boolean {
  try {
    const url = new URL(config.apiUrl);
    return url.protocol === "http:" && !isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}

export function getConfigError(config: AgentConfig): string | undefined {
  if (!isStoredConfig(config)) return "请填写有效的 API 地址与模型 ID";
  if (!config.model.trim()) return "请填写模型 ID";
  let url: URL;
  try {
    url = new URL(config.apiUrl);
  } catch {
    return "API 地址不是有效的 URL，请填写完整端点（如 /chat/completions 或 /messages）";
  }
  if (!["https:", "http:"].includes(url.protocol)) return "API 地址必须使用 http 或 https 协议";
  if (url.protocol === "https:" && !config.apiKey.trim()) return "HTTPS 端点需要填写 API Key";
  return undefined;
}

export function isConfigValid(config: AgentConfig): boolean {
  return getConfigError(config) === undefined;
}
