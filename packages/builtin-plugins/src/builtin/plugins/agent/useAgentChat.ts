import { computed, onUnmounted, reactive, ref, shallowRef } from "vue";
import type Editor from "@leafer-flow/core/editor";
import {
  AgentService,
  parseToolResult,
  type AgentRunPhase,
  type RefinementReport,
  type ToolCallResult,
} from "./agent-service";
import { getConfigError, isConfigValid, loadAgentConfig, saveAgentConfig, type AgentConfig } from "./agent-config";
import type { ChatMessage } from "./agent-client";
import { validateUserAnswer, type UserAnswer, type UserQuestion } from "./agent-question";
import { getTaskStorageKey, serializeAgentTask, type AgentTask } from "./agent-task";

const HISTORY_STORAGE_KEY = "leafer-flow.plugin.agent.history";

function readDocumentId(editor: Editor): string | undefined {
  try {
    const document = (editor as Editor & { document?: { snapshot?: () => { id?: unknown } } }).document;
    const id = document?.snapshot?.()?.id;
    return typeof id === "string" && id ? id : undefined;
  } catch {
    // Test/mock editors may not expose a document.
  }
  return undefined;
}

function getHistoryStorageKey(editor: Editor): string {
  const id = readDocumentId(editor);
  return id ? `${HISTORY_STORAGE_KEY}.${id}` : HISTORY_STORAGE_KEY;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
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
  const refinementReport = ref<RefinementReport | null>(service.getLastRefinement() ?? null);
  const lastScreenshot = ref<{ dataUrl: string; width: number; height: number; inkRatio?: number } | null>(null);
  const pendingQuestion = shallowRef<UserQuestion>();
  let resolveQuestion: ((answer: UserAnswer) => void) | undefined;
  const history = shallowRef<ChatMessage[]>([]);
  const hasRestoredHistory = ref(false);
  const messages = ref<DisplayMessage[]>([]);
  const isReady = computed(() => isConfigValid(config.value));
  const isBusy = computed(() => status.value !== "idle");
  const historyCount = computed(() => history.value.length);
  const taskStorageKey = getTaskStorageKey(readDocumentId(editor));
  const task = shallowRef<AgentTask | undefined>(service.restoreTask(readStorage(taskStorageKey)));
  const canResumeCheckpoint = computed(() => task.value?.status === "interrupted");
  const contextUsage = computed(() => {
    const count = historyCount.value;
    return service.getContextUsage?.() ?? { tokens: 0, count };
  });
  const shouldRefine = computed(() => contextUsage.value.tokens >= 3000);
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

  function persistTask(value = task.value) {
    try {
      if (value) localStorage.setItem(taskStorageKey, serializeAgentTask(value));
      else localStorage.removeItem(taskStorageKey);
    } catch {
      // Checkpoint persistence is best-effort; the in-memory task still works.
    }
  }

  // Coalesce per-tool history/checkpoint writes so a long tool batch does not
  // synchronously serialize the whole transcript and document on every step.
  let pendingPersist: { messages?: ChatMessage[]; task?: AgentTask } | null = null;
  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  function cancelPersist() {
    if (persistTimer !== undefined && typeof clearTimeout === "function") clearTimeout(persistTimer);
    persistTimer = undefined;
    pendingPersist = null;
  }
  function writePersist() {
    persistTimer = undefined;
    const batch = pendingPersist;
    pendingPersist = null;
    if (!batch) return;
    if (batch.messages) persist(batch.messages);
    if (batch.task) persistTask(batch.task);
  }
  function schedulePersist(patch: { messages?: ChatMessage[]; task?: AgentTask }) {
    pendingPersist = { ...pendingPersist, ...patch };
    if (typeof setTimeout !== "function") { writePersist(); return; }
    if (persistTimer === undefined) persistTimer = setTimeout(writePersist, 150);
  }

  function restoreFromStorage(raw: string | null): boolean {
    if (!raw) return false;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error("对话历史不是数组");
      service.restoreHistory(parsed);
      return service.getHistory().length > 0;
    } catch (cause) {
      error.value = cause instanceof Error ? `对话历史读取失败: ${cause.message}` : "对话历史读取失败";
      service.clearHistory();
      return false;
    }
  }

  const raw = readStorage(storageKey);
  hasRestoredHistory.value = restoreFromStorage(raw);
  sync();

  function onStorage(event: StorageEvent) {
    if (event.key !== storageKey || disposed || isBusy.value) return;
    cancelPersist();
    if (event.newValue === null) {
      service.clearHistory();
      hasRestoredHistory.value = false;
      error.value = "";
      sync();
      return;
    }
    hasRestoredHistory.value = restoreFromStorage(event.newValue);
    sync();
  }
  const canListenStorage = typeof window !== "undefined" && typeof window.addEventListener === "function";
  if (canListenStorage) window.addEventListener("storage", onStorage);

  async function send(text?: string) {
    const content = (text ?? inputMessage.value).trim();
    if (!content || isBusy.value || !isReady.value) return;
    status.value = "sending";
    inputMessage.value = "";
    error.value = "";
    messages.value.push({ role: "user", content, toolCalls: [] });
    const reply = reactive<DisplayMessage>({
      role: "assistant",
      content: "",
      toolCalls: [],
      phase: "thinking",
      isStreaming: true,
    });
    messages.value.push(reply);
    // Coalesce streaming tokens into one reactive update per frame so markdown
    // rendering and scroll work stay proportional to frames, not token count.
    let tokenBuffer = "";
    let cancelTokenFlush: (() => void) | undefined;
    const flushTokens = () => {
      cancelTokenFlush = undefined;
      const buffered = tokenBuffer;
      tokenBuffer = "";
      if (!disposed && buffered) {
        reply.content += buffered;
        reply.phase = "thinking";
      }
    };
    try {
      const result = await service.processMessage(content, {
        onQuestion: askQuestion,
        onHistoryUpdate(messages) {
          schedulePersist({ messages });
        },
        onPhase(phase) {
          if (!disposed) {
            reply.phase = phase;
            if (phase === "thinking") activeTool.value = "";
          }
        },
        onToken(token) {
          if (disposed) return;
          tokenBuffer += token;
          if (cancelTokenFlush) return;
          if (typeof requestAnimationFrame === "function") {
            const frame = requestAnimationFrame(flushTokens);
            cancelTokenFlush = () => cancelAnimationFrame(frame);
          } else if (typeof setTimeout === "function") {
            const timer = setTimeout(flushTokens, 16);
            cancelTokenFlush = () => clearTimeout(timer);
          } else {
            flushTokens();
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
        onScreenshot(capture) {
          if (!disposed) lastScreenshot.value = capture;
        },
        onTaskUpdate(next) {
          if (!disposed) {
            task.value = next;
            schedulePersist({ task: next });
          }
        },
      });
      if (!disposed && result.warning) error.value = result.warning;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : "发送失败";
    } finally {
      cancelTokenFlush?.();
      flushTokens();
      status.value = "idle";
      activeTool.value = "";
      cancelPersist();
      if (!disposed) {
        reply.phase = undefined;
        reply.isStreaming = false;
        if (task.value) persistTask(task.value);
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
      cancelPersist();
      if (!disposed) {
        sync();
        persist();
        refinementReport.value = service.getLastRefinement() ?? refinementReport.value;
      }
    }
  }

  function dismissRefinementReport() {
    refinementReport.value = null;
  }

  function clear() {
    if (isBusy.value) return;
    cancelPersist();
    service.clearHistory();
    hasRestoredHistory.value = false;
    refinementReport.value = null;
    lastScreenshot.value = null;
    task.value = undefined;
    persistTask(undefined);
    error.value = "";
    sync();
    persist();
  }

  async function resumeFromCheckpoint() {
    if (isBusy.value || !canResumeCheckpoint.value) return;
    inputMessage.value = "继续";
    await send();
  }

  function saveConfig(value: AgentConfig) {
    if (isBusy.value) return false;
    const configError = getConfigError(value);
    if (configError) {
      error.value = configError;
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
    cancelPersist();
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
    refinementReport,
    lastScreenshot,
    dismissRefinementReport,
    answerQuestion,
    error,
    messages,
    isReady,
    isBusy,
    historyCount,
    task,
    canResumeCheckpoint,
    contextUsage,
    shouldRefine,
    send,
    resumeFromCheckpoint,
    refine,
    clear,
    saveConfig,
    cancel: () => service.cancel(),
  };
}
