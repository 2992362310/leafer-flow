<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import type Editor from "@leafer-flow/core/editor";
import { PanelShell } from "@leafer-flow/ui/components";
import { useAgentChat } from "./useAgentChat";
import type { AgentConfig } from "./agent-config";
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

const initialPosition = { x: Math.max(8, window.innerWidth - 424), y: 70 };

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
  refinementReport,
  lastScreenshot,
  dismissRefinementReport,
  answerQuestion,
  error,
  messages: displayMessages,
  isReady,
  isBusy,
  historyCount,
  task,
  canResumeCheckpoint,
  contextUsage,
  shouldRefine,
  send: handleSend,
  resumeFromCheckpoint: handleResumeCheckpoint,
  refine: handleRefineContext,
  clear: handleClearHistory,
  saveConfig,
  cancel,
} = useAgentChat(props.editor);
const isCompressing = computed(() => status.value === "compressing");
const busyLabel = computed(() =>
  activeTool.value
    ? `调用 ${activeTool.value}`
    : isCompressing.value
      ? "精炼上下文中"
      : "思考中");
const flyoutTitle = computed(() => (isBusy.value ? `AI 助手 · ${busyLabel.value}` : "AI 助手"));
const agentSubtitle = computed(() => {
  if (pendingQuestion.value) return "等待你的回答";
  if (isReady.value) return `OpenAI 兼容 · ${config.value.model}`;
  return "尚未连接模型";
});
function downloadScreenshot() {
  const capture = lastScreenshot.value;
  if (!capture) return;
  const link = document.createElement("a");
  link.href = capture.dataUrl;
  link.download = `agent-canvas-check-${Date.now()}.png`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

const screenshotLightbox = ref(false);
const screenshotZoom = ref(1);
const screenshotPan = ref({ x: 0, y: 0 });
let lightboxDrag: { x: number; y: number; panX: number; panY: number } | null = null;

function openScreenshotLightbox() {
  if (!lastScreenshot.value) return;
  screenshotZoom.value = 1;
  screenshotPan.value = { x: 0, y: 0 };
  screenshotLightbox.value = true;
}

function closeScreenshotLightbox() {
  screenshotLightbox.value = false;
  lightboxDrag = null;
}

function setScreenshotZoom(next: number) {
  screenshotZoom.value = Math.min(4, Math.max(0.5, Number(next.toFixed(2))));
  if (screenshotZoom.value === 1) screenshotPan.value = { x: 0, y: 0 };
}

function onScreenshotWheel(event: WheelEvent) {
  event.preventDefault();
  setScreenshotZoom(screenshotZoom.value * (event.deltaY < 0 ? 1.15 : 1 / 1.15));
}

function onLightboxPointerDown(event: PointerEvent) {
  lightboxDrag = { x: event.clientX, y: event.clientY, panX: screenshotPan.value.x, panY: screenshotPan.value.y };
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
}

function onLightboxPointerMove(event: PointerEvent) {
  if (!lightboxDrag) return;
  screenshotPan.value = {
    x: lightboxDrag.panX + event.clientX - lightboxDrag.x,
    y: lightboxDrag.panY + event.clientY - lightboxDrag.y,
  };
}

function onLightboxPointerUp() {
  lightboxDrag = null;
}

function onLightboxKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && screenshotLightbox.value) closeScreenshotLightbox();
}

watch(screenshotLightbox, (open) => {
  if (typeof window === "undefined") return;
  if (open) window.addEventListener("keydown", onLightboxKeydown, true);
  else window.removeEventListener("keydown", onLightboxKeydown, true);
});

onUnmounted(() => {
  if (typeof window !== "undefined") window.removeEventListener("keydown", onLightboxKeydown, true);
  screenshotLightbox.value = false;
  lightboxDrag = null;
});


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

function handleSaveConfig(newConfig: AgentConfig) {
  if (saveConfig(newConfig)) showSettings.value = false;
}

function handleResend(content: string) {
  if (isBusy.value || !isReady.value) return;
  void handleSend(content);
}

watch(
  [
    () => displayMessages.value.length,
    () => displayMessages.value.at(-1)?.content,
    () => displayMessages.value.at(-1)?.toolCalls.length,
  ],
  async () => {
    await nextTick();
    const container = messagesContainerRef.value;
    if (!container) return;
    // Only follow the tail while the user is near the bottom; don't yank them
    // back while they scroll up to read earlier messages.
    if (container.scrollHeight - container.scrollTop - container.clientHeight < 80) {
      container.scrollTop = container.scrollHeight;
    }
  },
);

function handleKeydown(e: KeyboardEvent) {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    handleSend();
  }
}
</script>

<template>
  <PanelShell panel-id="agent-chat" :title="flyoutTitle" :subtitle="agentSubtitle" icon="agent"
    :sizing="{ flyoutWidth: 400, floatHeight: 'min(672px, calc(100dvh - 16px))', floatMaxHeight: 'calc(100dvh - 16px)', fillFlyoutHeight: true, snapHeight: 672 }"
    :initial-position="initialPosition" :collapsed-width="160" :scrollable="false">
    <template #actions>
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
    </template>

    <section class="agent-shell" aria-label="AI 助手对话">

        <div v-if="isBusy" class="agent-busy-bar" aria-hidden="true"></div>
        <div v-if="isBusy" class="agent-canvas-hint" role="status">
          AI 执行中：{{ canvasLockActive ? '画布已临时锁定，解锁后可手动操作' : '画布可正常操作' }}，改动 AI 正在编辑的元素可能导致对应步骤失败。
        </div>

        <div v-if="error" role="alert" class="agent-error">{{ error }}</div>

        <div v-if="task && (task.status === 'interrupted' || task.toolCount > 0)" class="agent-checkpoint-bar" role="status">
          <div class="agent-checkpoint-info">
            <strong>任务检查点</strong>
            <span>
              {{ task.goal }} · 已完成 {{ task.completedToolIds.length }} 项工具调用
              <template v-if="task.anchor.revision !== undefined"> · revision {{ task.anchor.revision }}</template>
              <template v-if="task.interruptionReason"> · {{ task.interruptionReason }}</template>
            </span>
          </div>
          <button v-if="canResumeCheckpoint" class="agent-checkpoint-resume" :disabled="isBusy || !isReady"
            title="从检查点继续" @click="handleResumeCheckpoint">
            从检查点继续
          </button>
        </div>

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
          <div v-if="refinementReport" class="agent-resume-notice agent-refine-report" role="status">
            <div class="agent-refine-report-body">
              <span>
                已精炼 {{ refinementReport.refinedCount }} 条，保留最近 {{ refinementReport.keptCount }} 条 · 保留
                {{ refinementReport.documentIds.length }} 个文档 ID
                <template v-if="refinementReport.savedTokens"> · 节省约 {{ refinementReport.savedTokens }} tokens</template>
                <template v-if="refinementReport.fallback"> · 使用本地规则摘要</template>
                <template v-if="refinementReport.pairingIntact === false"> · 注意：工具调用配对不完整</template>
                <template v-if="refinementReport.verification?.status === 'passed'"> · 语义核对通过</template>
                <template v-else-if="refinementReport.verification?.status === 'issues'"> · 语义核对发现 {{ refinementReport.verification.issues.length }} 处疑点</template>
              </span>
              <div v-if="refinementReport.verification?.status === 'issues'" class="agent-refine-issues">
                <div v-for="(issue, index) in refinementReport.verification.issues" :key="index">· {{ issue }}</div>
              </div>
            </div>
            <button class="agent-refine-report-close" aria-label="关闭精炼报告" @click="dismissRefinementReport">×</button>
          </div>
          <div v-if="shouldRefine && isReady" class="agent-history-notice">
            <span>上下文约 {{ contextUsage.tokens }} tokens · {{ historyCount }} 条</span>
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
              @resend="handleResend"
            />
          </div>
          <div v-if="lastScreenshot" class="agent-screenshot-preview" role="status">
            <img :src="lastScreenshot.dataUrl" alt="画布自校验截图" title="点击放大查看" @click="openScreenshotLightbox" />
            <div class="agent-screenshot-meta">
              <span>画布自校验截图 · {{ lastScreenshot.width }}×{{ lastScreenshot.height }}</span>
              <button title="放大查看" @click="openScreenshotLightbox">放大</button>
              <button title="下载截图" @click="downloadScreenshot">下载</button>
              <button title="关闭预览" aria-label="关闭预览" @click="lastScreenshot = null">×</button>
            </div>
          </div>
          <div v-if="pendingQuestion" class="agent-question-area">
            <AgentQuestion :question="pendingQuestion" @answer="answerQuestion" @cancel="cancel" />
          </div>
          <footer v-else class="agent-composer-area">
            <div class="agent-composer" :class="{ 'agent-composer--disabled': !isReady }">
              <textarea v-model="inputMessage" :placeholder="isReady ? '输入指令...' : '请先配置 API'" aria-label="消息" rows="2"
                :disabled="isBusy || !isReady" @keydown="handleKeydown"></textarea>
              <div class="agent-composer-bottom">
                <span class="composer-model">{{ isReady ? config.model : '未配置 API' }}</span>
                <button v-if="!isBusy" class="agent-send" title="发送" aria-label="发送"
                  :disabled="!isReady || !inputMessage.trim()" @click="handleSend()">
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
  </PanelShell>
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
  <Teleport to="body">
    <div
      v-if="screenshotLightbox && lastScreenshot"
      class="agent-screenshot-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="画布自校验截图放大预览"
      @click.self="closeScreenshotLightbox"
    >
      <div class="agent-screenshot-lightbox-bar">
        <span>画布自校验截图 · {{ lastScreenshot.width }}×{{ lastScreenshot.height }} · {{ Math.round(screenshotZoom * 100) }}%</span>
        <button title="缩小" @click="setScreenshotZoom(screenshotZoom / 1.25)">−</button>
        <button title="重置缩放" @click="setScreenshotZoom(1)">100%</button>
        <button title="放大" @click="setScreenshotZoom(screenshotZoom * 1.25)">+</button>
        <button title="下载截图" @click="downloadScreenshot">下载</button>
        <button title="关闭（Esc）" aria-label="关闭放大预览" @click="closeScreenshotLightbox">×</button>
      </div>
      <div
        class="agent-screenshot-lightbox-stage"
        @wheel="onScreenshotWheel"
        @pointerdown="onLightboxPointerDown"
        @pointermove="onLightboxPointerMove"
        @pointerup="onLightboxPointerUp"
        @pointercancel="onLightboxPointerUp"
      >
        <img
          :src="lastScreenshot.dataUrl"
          alt="画布自校验截图放大预览"
          :style="{ transform: `translate(${screenshotPan.x}px, ${screenshotPan.y}px) scale(${screenshotZoom})` }"
          draggable="false"
        />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.agent-shell {
  container-name: agent-panel;
  container-type: size;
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
  flex: 1 1 0;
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

.agent-checkpoint-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  gap: 10px;
  padding: 8px 16px;
  border-bottom: 1px solid color-mix(in oklab, var(--agent-accent, #087b6b) 22%, transparent);
  background: color-mix(in oklab, var(--agent-accent, #087b6b) 6%, var(--color-base-100));
  font-size: 11px;
  line-height: 1.5;
}

.agent-checkpoint-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.agent-checkpoint-info strong {
  color: var(--agent-accent, #087b6b);
}

.agent-checkpoint-resume {
  flex-shrink: 0;
  padding: 4px 10px;
  border: 1px solid var(--agent-accent, #087b6b);
  border-radius: 4px;
  background: var(--agent-accent, #087b6b);
  color: #fff;
  cursor: pointer;
  font-size: 11px;
}

.agent-checkpoint-resume:disabled {
  opacity: 0.5;
  cursor: not-allowed;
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
  display: flex;
  flex-direction: column;
  flex: 0 1 auto;
  min-height: 0;
  max-height: 100%;
  overflow: hidden;
  border-top: 1px solid var(--color-base-200);
  padding: 16px 20px;
  background: color-mix(in oklab, var(--color-base-200) 24%, var(--color-base-100));
}

.agent-screenshot-preview {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  border-top: 1px solid var(--color-base-200);
  padding: 8px 14px;
  background: color-mix(in oklab, var(--color-base-200) 24%, var(--color-base-100));
}
.agent-screenshot-preview img {
  display: block;
  max-width: 100%;
  max-height: 120px;
  object-fit: contain;
  border: 1px solid var(--color-base-300);
  border-radius: 6px;
  background: #fff;
  cursor: zoom-in;
}
.agent-screenshot-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  font-size: 11px;
  color: var(--agent-muted);
}
.agent-screenshot-meta span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agent-screenshot-meta button {
  border: 1px solid var(--color-base-300);
  border-radius: 4px;
  padding: 1px 6px;
  color: var(--color-base-content);
  background: var(--color-base-100);
  cursor: pointer;
}
.agent-screenshot-meta button:hover {
  border-color: var(--agent-accent);
}

.agent-screenshot-lightbox {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  background: rgba(15, 23, 42, 0.82);
  color: #fff;
}

.agent-screenshot-lightbox-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  background: rgba(15, 23, 42, 0.92);
  font-size: 12px;
}

.agent-screenshot-lightbox-bar span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agent-screenshot-lightbox-bar button {
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 4px;
  padding: 3px 9px;
  color: #fff;
  background: rgba(255, 255, 255, 0.1);
  cursor: pointer;
}

.agent-screenshot-lightbox-bar button:hover {
  background: rgba(255, 255, 255, 0.22);
}

.agent-screenshot-lightbox-stage {
  flex: 1;
  display: grid;
  place-items: center;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
}

.agent-screenshot-lightbox-stage:active {
  cursor: grabbing;
}

.agent-screenshot-lightbox-stage img {
  max-width: 94vw;
  max-height: 88vh;
  object-fit: contain;
  background: #fff;
  border-radius: 4px;
  transform-origin: center center;
  user-select: none;
  pointer-events: none;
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

/* Keep the confirmation actions reachable when the panel is dragged short or the viewport is small. */
@container agent-panel (max-height: 420px) {
  .agent-canvas-hint,
  .agent-resume-notice,
  .agent-history-notice,
  .agent-screenshot-preview {
    display: none;
  }

  .agent-checkpoint-bar {
    padding: 6px 12px;
  }

  .agent-question-area {
    padding: 10px 14px;
  }

  .agent-composer-area {
    padding: 0 10px 10px;
  }

  .agent-composer textarea {
    min-height: 38px;
    padding: 8px 12px 2px;
  }
}

@container agent-panel (max-height: 260px) {
  .agent-checkpoint-info span {
    display: none;
  }

  .agent-error {
    max-height: 32px;
    overflow-y: auto;
  }

  .agent-question-area {
    padding: 6px 12px;
  }
}

@container agent-panel (max-height: 180px) {
  .agent-checkpoint-bar,
  .agent-error {
    display: none;
  }

  .agent-composer textarea {
    min-height: 0;
    height: 26px;
  }
}
</style>
