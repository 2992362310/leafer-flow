<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import type Editor from "@leafer-flow/core/editor";
import {
  useDraggable,
  useCollapsible,
  usePanelDock,
  usePanelMode,
} from "@leafer-flow/ui/composables";
import { PanelFlyoutWrapper } from "@leafer-flow/ui/components";
import { useAgentChat } from "./useAgentChat";
import { AGENT_PROVIDERS, type AgentConfig } from "./agent-config";
import { ACTION_NAME } from "@leafer-flow/core/constants";
import {
  canvasLockActive,
  lockCanvasPreferred,
  releaseCanvasLock,
  setAgentRunActive,
} from "./agent-canvas-lock";
import AgentMessage from "./AgentMessage.vue";
import AgentSettings from "./AgentSettings.vue";
import AgentQuestion from "./AgentQuestion.vue";
import McpConnection from "./McpConnection.vue";
import { EditorMcpBridge, type ConnectionOptions } from "./mcp-bridge";

interface Props {
  editor: Editor;
}

const props = defineProps<Props>();

const { position, startDrag, consumeDrag } = useDraggable({
  initialX: Math.max(8, window.innerWidth - 424),
  initialY: 70,
});
const { isCollapsed, toggleCollapse } = useCollapsible(false);
const { togglePanelDock } = usePanelDock();
const mode = usePanelMode("agent-chat");

const showSettings = ref(false);
const showMcp = ref(false);
const mcpStatus = ref<"disconnected" | "connecting" | "connected">("disconnected");
const mcpError = ref("");
const mcpSessionId = ref("");
const mcpPort = ref(4318);
const mcpWriteGranted = ref(false);
const mcpBridge = new EditorMcpBridge(props.editor, (status, error, sessionId) => {
  mcpStatus.value = status;
  mcpError.value = error ?? "";
  mcpSessionId.value = sessionId ?? "";
});
onUnmounted(() => mcpBridge.disconnect());

function connectMcp(options: ConnectionOptions) {
  mcpPort.value = options.port;
  mcpWriteGranted.value = options.allowWrite;
  try { mcpBridge.connect(options); }
  catch (error) { mcpError.value = error instanceof Error ? error.message : "MCP 连接失败"; }
}
const messagesContainerRef = ref<HTMLElement | null>(null);
const {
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
  messages: displayMessages,
  isReady,
  isBusy,
  historyCount,
  contextUsage,
  shouldRefine,
  send: handleSend,
  refine: handleRefineContext,
  clear: handleClearHistory,
  saveConfig,
  cancel,
} = useAgentChat(props.editor);
const isLoading = computed(() => status.value === "sending");
const isCompressing = computed(() => status.value === "compressing");
const providerName = computed(() => AGENT_PROVIDERS.find((provider) => provider.id === config.value.provider)?.name ?? "自定义模型");
const busyLabel = computed(() =>
  activeTool.value
    ? `调用 ${activeTool.value}`
    : isCompressing.value
      ? "精炼上下文中"
      : "思考中");
const flyoutTitle = computed(() => (isBusy.value ? `AI 助手 · ${busyLabel.value}` : "AI 助手"));

/** Canvas lock: active while the agent runs, unless disabled in settings or user-released. */
watch(isBusy, (busy) => setAgentRunActive(busy), { immediate: true });
watch(
  () => config.value.lockCanvasDuringRun,
  (value) => { lockCanvasPreferred.value = value !== false; },
  { immediate: true },
);
onUnmounted(() => setAgentRunActive(false));

const EDITING_KEYS = ["delete", "backspace", "arrowleft", "arrowright", "arrowup", "arrowdown"];
const EDITING_COMBO_KEYS = ["z", "y", "x", "c", "v", "d", "a", "g", "s"];
function onLockKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
  const key = event.key.toLowerCase();
  const blocked = EDITING_KEYS.includes(key)
    || ((event.ctrlKey || event.metaKey) && EDITING_COMBO_KEYS.includes(key));
  if (blocked) {
    event.preventDefault();
    event.stopPropagation();
  }
}

/** Emergency rollback: undo one step while the canvas is locked. */
const undoFeedback = ref("");
async function undoCanvasOnce() {
  try {
    const result = await props.editor.commands.execute(ACTION_NAME.UNDO);
    undoFeedback.value = result.success ? "已撤销一步" : result.message || "没有可撤销的操作";
  } catch (cause) {
    undoFeedback.value = cause instanceof Error ? cause.message : "撤销失败";
  }
  window.setTimeout(() => { undoFeedback.value = ""; }, 2000);
}
watch(canvasLockActive, (active) => {
  if (typeof window === "undefined") return;
  if (active) window.addEventListener("keydown", onLockKeydown, true);
  else window.removeEventListener("keydown", onLockKeydown, true);
});
onUnmounted(() => {
  if (typeof window !== "undefined") window.removeEventListener("keydown", onLockKeydown, true);
});

/** 折叠态按钮自身可拖拽：拖拽松手后的 click 不应展开，且标记必须消费掉 */
function onCollapsedClick() {
  if (consumeDrag()) return;
  toggleCollapse();
}

function handleSaveConfig(newConfig: AgentConfig) {
  if (saveConfig(newConfig)) showSettings.value = false;
}

watch(
  displayMessages,
  async () => {
    await nextTick();
    const container = messagesContainerRef.value;
    if (container) container.scrollTop = container.scrollHeight;
  },
  { deep: true },
);

function handleKeydown(e: KeyboardEvent) {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    handleSend();
  }
}
</script>

<template>
  <Transition name="slide-fade">
    <component :is="mode === 'flyout' ? PanelFlyoutWrapper : 'div'"
      v-if="mode === 'flyout' || (!isCollapsed && mode === 'float')"
      v-bind="mode === 'flyout' ? { panelId: 'agent-chat', title: flyoutTitle, icon: 'agent', width: 400, fillHeight: true } : {}"
      :class="{ 'agent-floating': mode === 'float' }" :style="mode === 'float' ? {
        left: `clamp(8px, ${position.x}px, calc(100vw - min(25rem, calc(100vw - 1rem)) - 8px))`,
        top: `clamp(8px, ${position.y}px, max(8px, calc(100dvh - min(42rem, calc(100dvh - 16px)) - 8px)))`,
      } : {}">
      <section class="agent-shell" aria-label="AI 助手对话">
        <header class="agent-header" :class="{ 'agent-header--draggable': mode === 'float' }"
          @mousedown="mode === 'float' && startDrag($event)">
          <div class="agent-identity">
            <div class="agent-mark">
              <Icon name="agent" class="h-5 w-5" aria-hidden="true" />
            </div>
            <div class="min-w-0">
              <h2>AI 助手</h2>
              <div class="agent-model" :title="isReady ? `${providerName} · ${config.model}` : '尚未连接模型'">
                <span class="connection-dot" :class="{ 'connection-dot--ready': isReady }"></span>
                <span>{{
                  pendingQuestion
                    ? '等待你的回答'
                    : activeTool
                      ? `调用 ${activeTool}`
                      : isLoading
                        ? '思考中'
                        : isReady
                          ? config.model
                          : '尚未连接模型'
                }}</span>
              </div>
            </div>
          </div>
          <nav class="agent-actions" aria-label="对话操作" @mousedown.stop>
            <button v-if="shouldRefine && isReady" class="agent-icon-button" title="精炼上下文" aria-label="精炼上下文"
              :disabled="isBusy" @click="handleRefineContext">
              <Icon name="compress" class="h-4 w-4" />
            </button>
            <button class="agent-icon-button" :class="{ 'is-active': showSettings }" title="设置" aria-label="设置"
              :aria-pressed="showSettings" :disabled="isBusy" @click="showSettings = !showSettings; showMcp = false">
              <Icon name="settings" class="h-4 w-4" />
            </button>
            <button class="agent-icon-button" :class="{ 'is-active': showMcp || mcpStatus === 'connected' }"
              title="MCP 连接" aria-label="MCP 连接" :aria-pressed="showMcp" :disabled="isBusy"
              @click="showMcp = !showMcp; showSettings = false">
              <Icon :name="mcpStatus === 'connected' ? 'unlock' : 'lock'" class="h-4 w-4" />
            </button>
            <button class="agent-icon-button" title="清空历史" aria-label="清空历史"
              :disabled="isBusy || !displayMessages.length" @click="handleClearHistory">
              <Icon name="clear" class="h-4 w-4" />
            </button>
            <button v-if="mode === 'float'" class="agent-icon-button" title="收纳到右侧槽" aria-label="收纳到右侧槽"
              @click="togglePanelDock('agent-chat')">
              <Icon name="arrow-up" class="h-4 w-4 rotate-90" />
            </button>
            <button v-if="mode === 'float'" class="agent-icon-button" title="折叠" aria-label="折叠"
              @click.stop="toggleCollapse()">
              <Icon name="arrow-down" class="h-4 w-4" />
            </button>
          </nav>
        </header>

        <div v-if="isBusy" class="agent-busy-bar" aria-hidden="true"></div>
        <div v-if="isBusy" class="agent-canvas-hint" role="status">
          AI 执行中：画布可正常操作，但改动 AI 正在编辑的元素可能导致对应步骤失败。
        </div>

        <div v-if="error" role="alert" class="agent-error">{{ error }}</div>

        <div v-if="showMcp" class="agent-settings-area">
          <McpConnection :status="mcpStatus" :error="mcpError" :session-id="mcpSessionId" :connection-port="mcpPort"
            :write-granted="mcpWriteGranted" @connect="connectMcp" @disconnect="mcpBridge.disconnect()"
            @close="showMcp = false" />
        </div>
        <div v-else-if="showSettings" class="agent-settings-area">
          <AgentSettings :config="config" @save="handleSaveConfig" @close="showSettings = false" />
        </div>
        <template v-else>
          <div v-if="hasRestoredHistory" class="agent-resume-notice" role="status">
            已恢复本地对话。若上次中断，请先核对画布与工具执行结果再继续。
          </div>
          <div v-if="restoreWarning" class="agent-resume-notice agent-resume-notice--warning" role="status">
            {{ restoreWarning }}
          </div>
          <div v-if="refinementReport" class="agent-resume-notice agent-refine-report" role="status">
            <div class="agent-refine-report-body">
              <span>
                已精炼 {{ refinementReport.refinedCount }} 条：保留 {{ refinementReport.documentIds.length }} 个文档 ID、
                {{ refinementReport.pendingCount }} 项待完成
                <template v-if="refinementReport.missingIds.length">，自动补齐 {{ refinementReport.missingIds.length }} 个遗漏 ID</template>
                <template v-if="refinementReport.usedFallback">；模型不可用，已用本地规则</template>
                <template v-else-if="!refinementReport.verified">；仍有信息未能核对</template>
                <template v-if="refinementReport.verification?.status === 'passed'">；语义核对通过</template>
                <template v-else-if="refinementReport.verification?.status === 'issues'">；语义核对发现 {{ refinementReport.verification.issues.length }} 处疑点</template>
                <template v-else-if="refinementReport.verification">；语义核对不可用</template>
              </span>
              <div v-if="refinementReport.verification?.status === 'issues'" class="agent-refine-issues">
                <div v-for="(issue, index) in refinementReport.verification.issues" :key="index">· {{ issue }}</div>
              </div>
            </div>
            <button class="agent-refine-report-close" aria-label="关闭精炼报告" @click="dismissRefinementReport">×</button>
          </div>
          <div v-if="shouldRefine && isReady" class="agent-history-notice">
            <span>上下文约 {{ contextUsage.tokens }} / {{ contextUsage.budget }} tokens · {{ historyCount }} 条</span>
            <button :disabled="isBusy" @click="handleRefineContext">{{ isCompressing ? '精炼中...' : '精炼上下文' }}</button>
          </div>
          <div ref="messagesContainerRef" class="agent-messages" role="log" aria-label="对话消息">
            <div v-if="!displayMessages.length" class="agent-empty">
              <Icon name="agent" class="h-8 w-8" aria-hidden="true" />
              <h3>{{ isReady ? '新对话' : '连接你的模型' }}</h3>
              <template v-if="!isReady">
                <p>配置支持工具调用的模型后开始对话。</p>
                <button class="agent-primary-button" @click="showSettings = true">
                  <Icon name="settings" class="h-3.5 w-3.5" />配置 API
                </button>
              </template>
            </div>
            <AgentMessage
              v-for="(msg, index) in displayMessages"
              :key="index"
              :role="msg.role"
              :content="msg.content"
              :tool-calls="msg.toolCalls"
              :phase="msg.phase"
              :is-streaming="Boolean(msg.isStreaming && !pendingQuestion)"
            />
          </div>
          <div v-if="pendingQuestion" class="agent-question-area">
            <AgentQuestion :question="pendingQuestion" @answer="answerQuestion" @cancel="cancel" />
          </div>
          <footer v-else class="agent-composer-area">
            <div class="agent-composer" :class="{ 'agent-composer--disabled': !isReady }">
              <textarea v-model="inputMessage" :placeholder="isReady ? '输入指令...' : '请先配置 API'" aria-label="消息" rows="2"
                :disabled="isBusy || !isReady" @keydown="handleKeydown"></textarea>
              <div class="agent-composer-bottom">
                <span class="composer-model">{{ isReady ? providerName : '未配置 API' }}</span>
                <button v-if="!isBusy" class="agent-send" title="发送" aria-label="发送"
                  :disabled="!isReady || !inputMessage.trim()" @click="handleSend">
                  <Icon name="arrow-up" class="h-4 w-4" />
                </button>
                <button v-else class="agent-send agent-send--stop" title="停止请求" aria-label="停止请求" @click="cancel">
                  <Icon name="error" class="h-4 w-4" />
                </button>
              </div>
            </div>
          </footer>
        </template>
      </section>
    </component>
  </Transition>
  <div v-if="canvasLockActive" class="agent-canvas-lock" @contextmenu.prevent>
    <div class="agent-canvas-lock-card">
      <span class="loading loading-spinner loading-sm" aria-hidden="true"></span>
      <span>AI 执行中，画布已临时锁定</span>
      <button class="agent-canvas-lock-release" title="回滚最近一次画布修改" @click="undoCanvasOnce">撤销一步</button>
      <button class="agent-canvas-lock-release" @click="releaseCanvasLock">解锁画布</button>
      <Transition name="slide-fade">
        <span v-if="undoFeedback" class="agent-undo-feedback" role="status">{{ undoFeedback }}</span>
      </Transition>
    </div>
  </div>
  <button v-if="isCollapsed && mode === 'float'" class="agent-collapsed" :style="{
    left: `clamp(8px, ${position.x}px, calc(100vw - 120px))`, top: `clamp(8px, ${position.y}px, calc(100dvh - 48px))`,
  }" @mousedown="startDrag" @click="onCollapsedClick">
    <Icon name="agent" class="h-4 w-4" />AI 助手
    <span v-if="isBusy" class="collapsed-busy">
      <span class="loading loading-dots loading-xs" aria-hidden="true"></span>{{ busyLabel }}
    </span>
  </button>
</template>

<style scoped>
.agent-floating {
  position: fixed;
  z-index: 20;
  display: flex;
  flex-direction: column;
  width: min(25rem, calc(100vw - 1rem));
  height: min(42rem, calc(100dvh - 16px));
  max-height: calc(100dvh - 16px);
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--color-base-content) 13%, var(--color-base-100));
  border-radius: 8px;
  box-shadow: 0 16px 56px -16px #00000030, 0 2px 8px #00000008;
}

.agent-shell {
  --agent-accent: light-dark(#087b6b, #65d9c0);
  --agent-muted: color-mix(in oklab, var(--color-base-content) 48%, transparent);
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-height: 0;
  max-height: 100%;
  overflow: hidden;
  color: var(--color-base-content);
  background: var(--color-base-100);
  font-size: 13px;
  letter-spacing: 0;
}

.agent-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  gap: 8px;
  padding: 14px 12px 14px 16px;
  border-bottom: 1px solid var(--color-base-200);
  background: color-mix(in oklab, var(--color-base-200) 36%, var(--color-base-100));
}

.agent-header--draggable {
  cursor: move;
  user-select: none;
}

.agent-busy-bar {
  position: relative;
  flex-shrink: 0;
  height: 2px;
  overflow: hidden;
  background: color-mix(in oklab, var(--agent-accent, #087b6b) 14%, transparent);
}

.agent-busy-bar::after {
  content: "";
  position: absolute;
  inset: 0;
  width: 36%;
  background: var(--agent-accent, #087b6b);
  animation: agent-busy-slide 1.1s ease-in-out infinite;
}

@keyframes agent-busy-slide {
  from {
    transform: translateX(-110%);
  }

  to {
    transform: translateX(310%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .agent-busy-bar::after {
    animation: none;
    width: 100%;
  }
}

.agent-canvas-hint {
  flex-shrink: 0;
  padding: 6px 16px;
  border-bottom: 1px solid color-mix(in oklab, var(--color-warning) 24%, transparent);
  color: color-mix(in oklab, var(--color-warning) 78%, var(--color-base-content));
  background: color-mix(in oklab, var(--color-warning) 6%, var(--color-base-100));
  font-size: 10.5px;
  line-height: 1.5;
}

.agent-identity {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.agent-mark {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  color: var(--agent-accent);
  background: color-mix(in oklab, var(--agent-accent) 9%, var(--color-base-100));
  border-radius: 8px;
}

.agent-header h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  line-height: 1.5;
}

.agent-model {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
  color: var(--agent-muted);
  font-size: 10px;
  min-width: 0;
}

.agent-model>span:last-child {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.connection-dot {
  width: 5px;
  height: 5px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--color-warning);
}

.connection-dot--ready {
  background: var(--agent-accent);
}

.agent-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 1px;
}

.agent-icon-button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 30px;
  border: 0;
  border-radius: 5px;
  color: var(--agent-muted);
  background: transparent;
  cursor: pointer;
  transition: background 150ms, color 150ms;
}

.agent-icon-button:hover,
.agent-icon-button.is-active {
  color: var(--agent-accent);
  background: color-mix(in oklab, var(--agent-accent) 8%, transparent);
}

.agent-icon-button:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.agent-icon-button:focus-visible,
.agent-send:focus-visible,
.agent-primary-button:focus-visible {
  outline: 2px solid var(--agent-accent);
  outline-offset: 3px;
}

.agent-settings-area {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px;
}

.agent-messages {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 22px 20px;
  gap: 24px;
  scrollbar-width: thin;
  scrollbar-color: var(--color-base-300) transparent;
}

.agent-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 14px;
  padding: 24px 0;
  margin-block: auto;
  color: var(--agent-muted);
}

.agent-empty> :first-child {
  color: var(--agent-accent);
}

.agent-empty h3 {
  margin: 0;
  color: var(--color-base-content);
  font-size: 19px;
  font-weight: 600;
}

.agent-empty p {
  max-width: 260px;
  margin: 0;
  font-size: 12px;
  line-height: 1.8;
}

.agent-primary-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 8px 12px;
  border-radius: 6px;
  border: 0;
  background: var(--agent-accent);
  color: var(--color-base-100);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.agent-error {
  flex-shrink: 0;
  max-height: 100px;
  overflow-y: auto;
  padding: 10px 16px;
  border-bottom: 1px solid color-mix(in oklab, var(--color-error) 18%, transparent);
  color: var(--color-error);
  background: color-mix(in oklab, var(--color-error) 5%, var(--color-base-100));
  font-size: 11px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.agent-history-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  gap: 10px;
  padding: 8px 20px;
  border-bottom: 1px solid var(--color-base-200);
  color: var(--agent-muted);
  font-size: 11px;
}

.agent-resume-notice {
  flex-shrink: 0;
  padding: 8px 20px;
  border-bottom: 1px solid color-mix(in oklab, var(--agent-accent) 18%, transparent);
  color: color-mix(in oklab, var(--agent-accent) 80%, var(--color-base-content));
  background: color-mix(in oklab, var(--agent-accent) 6%, var(--color-base-100));
  font-size: 11px;
  line-height: 1.5;
}

.agent-resume-notice--warning {
  border-bottom-color: color-mix(in oklab, var(--color-warning) 28%, transparent);
  color: var(--color-warning);
  background: color-mix(in oklab, var(--color-warning) 7%, var(--color-base-100));
}

.agent-refine-report {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.agent-refine-report-body {
  min-width: 0;
}

.agent-refine-issues {
  margin-top: 4px;
  color: var(--color-warning);
  overflow-wrap: anywhere;
}

.agent-refine-report-close {
  flex-shrink: 0;
  padding: 0 2px;
  border: 0;
  color: inherit;
  background: transparent;
  cursor: pointer;
  font-size: 14px;
  line-height: 1.2;
}

.agent-history-notice button {
  color: var(--agent-accent);
  background: none;
  border: 0;
  cursor: pointer;
}

.agent-working {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--agent-muted);
  font-size: 11px;
  overflow-wrap: anywhere;
}

.agent-question-area {
  flex-shrink: 0;
  max-height: 60%;
  overflow-y: auto;
  border-top: 1px solid var(--color-base-200);
  padding: 16px 20px;
  background: color-mix(in oklab, var(--color-base-200) 24%, var(--color-base-100));
}

.agent-composer-area {
  flex-shrink: 0;
  padding: 0 14px 14px;
  background: var(--color-base-100);
}

.agent-composer {
  border: 1px solid color-mix(in oklab, var(--color-base-content) 15%, var(--color-base-100));
  border-radius: 8px;
  background: var(--color-base-100);
  box-shadow: 0 2px 4px #00000003;
  transition: border-color 150ms, box-shadow 150ms;
}

.agent-composer:focus-within {
  border-color: var(--agent-accent);
  box-shadow: 0 0 0 2px color-mix(in oklab, var(--agent-accent) 10%, transparent);
}

.agent-composer--disabled {
  background: color-mix(in oklab, var(--color-base-200) 30%, var(--color-base-100));
}

.agent-composer textarea {
  display: block;
  width: 100%;
  min-height: 66px;
  max-height: 120px;
  padding: 13px 13px 4px;
  resize: none;
  overflow-y: auto;
  outline: none;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1.6;
}

.agent-composer textarea::placeholder {
  color: var(--agent-muted);
}

.agent-composer-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px 8px 13px;
}

.composer-model {
  color: var(--agent-muted);
  font-size: 10px;
}

.agent-send {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 6px;
  background: var(--agent-accent);
  color: var(--color-base-100);
  cursor: pointer;
}

.agent-send:disabled {
  color: var(--agent-muted);
  background: var(--color-base-200);
  cursor: not-allowed;
}

.agent-send--stop {
  background: var(--color-base-200);
  color: var(--color-error);
}

.agent-canvas-lock {
  position: fixed;
  inset: 0;
  z-index: 15;
  display: grid;
  place-items: center;
  cursor: not-allowed;
  touch-action: none;
  background: transparent;
}

.agent-canvas-lock-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border: 1px solid color-mix(in oklab, var(--agent-accent, #087b6b) 30%, transparent);
  border-radius: 999px;
  background: color-mix(in oklab, var(--color-base-100) 88%, transparent);
  box-shadow: 0 6px 24px #00000022;
  color: var(--color-base-content);
  font-size: 12px;
  pointer-events: none;
}

.agent-canvas-lock-release {
  padding: 3px 10px;
  border: 1px solid color-mix(in oklab, var(--agent-accent, #087b6b) 40%, transparent);
  border-radius: 6px;
  background: transparent;
  color: var(--agent-accent, #087b6b);
  cursor: pointer;
  font-size: 11px;
  pointer-events: auto;
}

.agent-canvas-lock-release:hover {
  background: color-mix(in oklab, var(--agent-accent, #087b6b) 10%, transparent);
}

.agent-canvas-lock-card {
  pointer-events: none;
}

.agent-canvas-lock .agent-canvas-lock-release {
  pointer-events: auto;
}

.agent-undo-feedback {
  color: color-mix(in oklab, var(--color-base-content) 62%, transparent);
  font-size: 10.5px;
}

.agent-collapsed {
  position: fixed;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  padding: 0 12px;
  border: 1px solid var(--color-base-300);
  border-radius: 6px;
  background: var(--color-base-100);
  color: var(--color-base-content);
  box-shadow: 0 4px 16px #00000010;
  cursor: move;
  font-size: 12px;
}

.collapsed-busy {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 140px;
  overflow: hidden;
  white-space: nowrap;
  color: var(--agent-accent, #087b6b);
  font-size: 11px;
}

.slide-fade-enter-active,
.slide-fade-leave-active {
  transition: opacity 160ms ease, transform 160ms ease;
}

.slide-fade-enter-from,
.slide-fade-leave-to {
  transform: translateY(6px);
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {

  .slide-fade-enter-active,
  .slide-fade-leave-active {
    transition: none;
  }
}
</style>
