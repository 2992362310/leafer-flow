import { computed, onUnmounted, reactive, ref, shallowRef } from "vue";
import type Editor from "@leafer-flow/core/editor";
import {
  AgentService,
  parseToolResult,
  type AgentRunPhase,
  type RefinementReport,
  type ToolCallResult,
} from "./agent-service";
import { isConfigValid, loadAgentConfig, saveAgentConfig, type AgentConfig } from "./agent-config";
import type { ChatMessage } from "./agent-client";
import { validateUserAnswer, type UserAnswer, type UserQuestion } from "./agent-question";

const HISTORY_STORAGE_KEY = "leafer-flow.plugin.agent.history";
const HISTORY_BACKUP_SUFFIX = ".backup";

function getHistoryStorageKey(editor: Editor): string {
  try {
    const document = (editor as Editor & { document?: { snapshot?: () => { id?: unknown } } }).document;
    const id = document?.snapshot?.()?.id;
    if (typeof id === "string" && id) return `${HISTORY_STORAGE_KEY}.${id}`;
  } catch {
    // Test/mock editors may not expose a document; fall back to the legacy key.
  }
  return HISTORY_STORAGE_KEY;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // persist() reports quota/permission failures via the panel error state.
  }
}

function removeStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storages without removal support (e.g. minimal mocks).
  }
}

export interface DisplayToolCall {
  name: string;
  arguments: Record<string, unknown>;
  success?: boolean;
  result?: string;
}

export interface DisplayMessage {
  role: "user" | "assistant";
  content: string;
  toolCalls: DisplayToolCall[];
  phase?: AgentRunPhase;
  isStreaming?: boolean;
}

function displayHistory(history: ChatMessage[]): DisplayMessage[] {
  const messages: DisplayMessage[] = [];
  for (const message of history) {
    if (message.role === "tool") {
      const target = messages.at(-1);
      if (target?.role === "assistant") {
        target.toolCalls.push(parseToolResult(message.content));
      }
    } else {
      messages.push({
        role: message.role === "user" ? "user" : "assistant",
        content: message.content,
        toolCalls: [],
      });
    }
  }
  return messages;
}

function settleToolCall(list: DisplayToolCall[], result: ToolCallResult) {
  const pending = [...list].reverse().find(
    (call) => call.name === result.name && call.success === undefined,
  );
  if (pending) {
    pending.arguments = result.arguments;
    pending.success = result.success;
    pending.result = result.result;
    return;
  }
  list.push(result);
}

export function useAgentChat(editor: Editor) {
  const config = ref(loadAgentConfig());
  const service = new AgentService(editor, config.value);
  const status = ref<"idle" | "sending" | "compressing">("idle");
  const inputMessage = ref("");
  const activeTool = ref("");
  const error = ref("");
  const restoreWarning = ref("");
  const refinementReport = ref<RefinementReport | null>(service.getLastRefinement() ?? null);
  const pendingQuestion = shallowRef<UserQuestion>();
  let resolveQuestion: ((answer: UserAnswer) => void) | undefined;
  const history = shallowRef<ChatMessage[]>([]);
  const hasRestoredHistory = ref(false);
  const messages = ref<DisplayMessage[]>([]);
  const isReady = computed(() => isConfigValid(config.value));
  const isBusy = computed(() => status.value !== "idle");
  const historyCount = computed(() => history.value.length);
  const maxHistory = computed(() => config.value.maxHistoryMessages);
  const contextUsage = computed(() => service.getContextUsage?.() ?? {
    tokens: 0,
    budget: config.value.contextTokenBudget ?? 12000,
    count: historyCount.value,
  });
  const shouldRefine = computed(() =>
    contextUsage.value.tokens > contextUsage.value.budget || historyCount.value > maxHistory.value);
  const shouldCompress = shouldRefine;
  let disposed = false;

  function askQuestion(question: UserQuestion, signal: AbortSignal): Promise<UserAnswer> {
    signal.throwIfAborted();
    if (disposed) return Promise.reject(new Error("面板已关闭"));
    return new Promise((resolve, reject) => {
      pendingQuestion.value = { ...question, options: [...question.options] };
      const cleanup = () => {
        pendingQuestion.value = undefined;
        resolveQuestion = undefined;
        signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => { cleanup(); reject(signal.reason); };
      resolveQuestion = (answer) => { cleanup(); resolve(answer); };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  function answerQuestion(answer: UserAnswer) {
    if (!pendingQuestion.value || !resolveQuestion) return;
    try {
      const validated = validateUserAnswer(pendingQuestion.value, answer);
      error.value = "";
      resolveQuestion(validated);
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : "回答无效";
    }
  }

  const storageKey = getHistoryStorageKey(editor);

  function sync() {
    history.value = service.getHistory();
    messages.value = displayHistory(history.value);
  }

  function persist(messages = history.value) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(messages));
    } catch (cause) {
      error.value = `保存对话失败: ${cause instanceof Error ? cause.message : "未知错误"}`;
    }
  }

  function backupHistory(raw: string) {
    writeStorage(`${storageKey}${HISTORY_BACKUP_SUFFIX}`, raw);
  }

  /** Restore a full transcript, or salvage the longest valid prefix instead of losing everything. */
  function restoreFromStorage(raw: string | null): boolean {
    if (!raw) return false;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (Array.isArray(parsed)) {
      try {
        service.restoreHistory(parsed);
        restoreWarning.value = "";
        return service.getHistory().length > 0;
      } catch {
        for (let end = parsed.length - 1; end > 0; end--) {
          try {
            service.restoreHistory(parsed.slice(0, end));
            backupHistory(raw);
            restoreWarning.value = `对话历史有 ${parsed.length - end} 条消息无法读取，已恢复前 ${end} 条，原始数据已备份。`;
            return true;
          } catch {
            // Try a shorter prefix; restoreHistory validates before mutating state.
          }
        }
      }
    }
    backupHistory(raw);
    error.value = "对话历史读取失败，已开始新对话。原始数据已备份，可联系维护人员恢复。";
    service.clearHistory();
    return false;
  }

  let raw = readStorage(storageKey);
  if (!raw && storageKey !== HISTORY_STORAGE_KEY) {
    const legacy = readStorage(HISTORY_STORAGE_KEY);
    if (legacy) {
      raw = legacy;
      writeStorage(storageKey, legacy);
      removeStorage(HISTORY_STORAGE_KEY);
    }
  }
  hasRestoredHistory.value = restoreFromStorage(raw);
  sync();

  function onStorage(event: StorageEvent) {
    if (event.key !== storageKey || disposed || isBusy.value) return;
    if (event.newValue === null) {
      service.clearHistory();
      hasRestoredHistory.value = false;
      restoreWarning.value = "";
      error.value = "";
      sync();
      return;
    }
    hasRestoredHistory.value = restoreFromStorage(event.newValue);
    sync();
  }
  const canListenStorage = typeof window !== "undefined" && typeof window.addEventListener === "function";
  if (canListenStorage) window.addEventListener("storage", onStorage);

  async function send() {
    const text = inputMessage.value.trim();
    if (!text || isBusy.value || !isReady.value) return;
    status.value = "sending";
    inputMessage.value = "";
    error.value = "";
    messages.value.push({ role: "user", content: text, toolCalls: [] });
    const reply = reactive<DisplayMessage>({
      role: "assistant",
      content: "",
      toolCalls: [],
      phase: "thinking",
      isStreaming: true,
    });
    messages.value.push(reply);
    try {
      const result = await service.processMessage(text, {
        onQuestion: askQuestion,
        onHistoryUpdate(messages) {
          persist(messages);
        },
        onPhase(phase) {
          if (!disposed) {
            reply.phase = phase;
            if (phase === "thinking") activeTool.value = "";
          }
        },
        onToken(token) {
          if (!disposed) {
            reply.content += token;
            reply.phase = "thinking";
          }
        },
        onToolCall(call) {
          if (disposed) return;
          activeTool.value = call.name;
          reply.phase = "acting";
          reply.toolCalls.push({
            name: call.name,
            arguments: call.arguments,
          });
        },
        onToolResult(result) {
          if (!disposed) settleToolCall(reply.toolCalls, result);
          if (!result.success) error.value = `工具 ${result.name} 执行失败：${result.result}`;
          activeTool.value = "";
        },
      });
      if (!disposed && result.warning) error.value = result.warning;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : "发送失败";
    } finally {
      status.value = "idle";
      activeTool.value = "";
      if (!disposed) {
        reply.phase = undefined;
        reply.isStreaming = false;
        sync();
        persist();
        refinementReport.value = service.getLastRefinement() ?? refinementReport.value;
      }
    }
  }

  async function refine() {
    if (isBusy.value || !isReady.value) return;
    status.value = "compressing";
    error.value = "";
    try {
      const result = await service.refineContext();
      if (!result.success) error.value = result.message ?? "精炼失败";
    } finally {
      status.value = "idle";
      if (!disposed) {
        sync();
        persist();
        refinementReport.value = service.getLastRefinement() ?? refinementReport.value;
      }
    }
  }
  const compress = refine;

  function dismissRefinementReport() {
    refinementReport.value = null;
  }

  function clear() {
    if (isBusy.value) return;
    service.clearHistory();
    hasRestoredHistory.value = false;
    restoreWarning.value = "";
    refinementReport.value = null;
    error.value = "";
    sync();
    persist();
  }

  function saveConfig(value: AgentConfig) {
    if (isBusy.value) return false;
    if (!isConfigValid(value)) {
      error.value = "请填写有效的 API 地址、API Key、模型和参数";
      return false;
    }
    try {
      saveAgentConfig(value);
      service.updateConfig(value);
      config.value = value;
      error.value = "";
      return true;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : "无法保存模型配置";
      return false;
    }
  }

  onUnmounted(() => {
    if (canListenStorage) window.removeEventListener("storage", onStorage);
    // Flush the last checkpoint before the panel instance (and its refs) is gone.
    sync();
    persist();
    disposed = true;
    service.cancel();
  });

  return {
    config,
    status,
    inputMessage,
    activeTool,
    pendingQuestion,
    hasRestoredHistory,
    restoreWarning,
    refinementReport,
    dismissRefinementReport,
    answerQuestion,
    error,
    messages,
    isReady,
    isBusy,
    historyCount,
    maxHistory,
    contextUsage,
    shouldRefine,
    shouldCompress,
    send,
    refine,
    compress,
    clear,
    saveConfig,
    cancel: () => service.cancel(),
  };
}
