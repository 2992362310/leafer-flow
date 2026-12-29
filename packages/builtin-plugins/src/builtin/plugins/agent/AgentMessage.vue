<script setup lang="ts">
import { computed, onUnmounted, ref } from "vue";
import { marked } from "marked";
import DOMPurify from "dompurify";
import type { AgentRunPhase } from "./agent-service";
import type { DisplayToolCall } from "./useAgentChat";
import type { UserAnswer } from "./agent-question";

interface Props {
  role: "user" | "assistant";
  content: string;
  toolCalls?: DisplayToolCall[];
  phase?: AgentRunPhase;
  isStreaming?: boolean;
}

const props = defineProps<Props>();
const emit = defineEmits<{ resend: [content: string] }>();

const renderedContent = computed(() =>
  DOMPurify.sanitize(marked.parse(props.content, { async: false, breaks: true, gfm: true }), {
    USE_PROFILES: { html: true },
  }),
);

const hasProcess = computed(() => Boolean(props.toolCalls?.length || props.isStreaming));

/** Live runs start expanded so progress is visible; finished/history runs start collapsed. */
const showProcess = ref(Boolean(props.isStreaming));

const statusLabel = computed(() => {
  if (!props.isStreaming) return "";
  if (props.phase === "acting") return "正在调用工具";
  if (props.content || props.toolCalls?.length) return "继续思考中";
  return "思考中";
});

function formatArgs(args: Record<string, unknown>): string {
  const keys = Object.keys(args);
  if (!keys.length) return "{}";
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}

function resultText(call: DisplayToolCall): string {
  if (call.success === undefined) return "执行中…";
  if (call.name !== "ask_user" || !call.success || !call.result) return call.result ?? "";
  try {
    const answer = JSON.parse(call.result) as UserAnswer;
    return [...answer.selected, answer.text].filter(Boolean).join("；");
  } catch {
    return call.result;
  }
}

function statusText(call: DisplayToolCall): string {
  if (call.success === undefined) return "执行中";
  if (!call.success) return "执行失败";
  return call.name === "ask_user" ? "已回答" : "已完成";
}

const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | undefined;
onUnmounted(() => { if (copyTimer !== undefined) clearTimeout(copyTimer); });

async function copyContent() {
  const text = props.content;
  if (!text) return;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      document.body.removeChild(area);
    }
    copied.value = true;
    if (copyTimer !== undefined) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copied.value = false; }, 1500);
  } catch {
    copied.value = false;
  }
}
</script>

<template>
  <article v-if="content || toolCalls?.length || isStreaming" class="agent-message" :class="`agent-message--${role}`">
    <div class="message-author">
      <Icon v-if="role === 'assistant'" name="agent" class="h-3.5 w-3.5" aria-hidden="true" />
      <span>{{ role === "user" ? "你" : "AI 助手" }}</span>
      <div class="message-actions">
        <button v-if="content" type="button" class="message-action" title="复制原文" aria-label="复制原文"
          @click="copyContent">{{ copied ? '已复制' : '复制' }}</button>
        <button v-if="role === 'user' && content" type="button" class="message-action" title="重新发送这条消息"
          aria-label="重新发送" @click="emit('resend', content)">重新发送</button>
      </div>
    </div>

    <div v-if="role === 'assistant' && hasProcess" class="process-panel" aria-label="思考与调用过程">
      <button
        v-if="toolCalls?.length"
        type="button"
        class="process-toggle"
        :aria-expanded="showProcess"
        @click="showProcess = !showProcess"
      >
        <span class="process-toggle-label">工具调用 · {{ toolCalls.length }}</span>
        <span class="process-toggle-hint">{{ showProcess ? '收起' : '展开' }}</span>
        <Icon name="arrow-down" class="process-chevron h-3 w-3 shrink-0" :class="{ 'process-chevron--open': showProcess }" aria-hidden="true" />
      </button>

      <div v-if="isStreaming && statusLabel" class="message-thinking" role="status">
        <span class="loading loading-dots loading-xs"></span>
        <span>{{ statusLabel }}</span>
      </div>

      <div v-if="toolCalls?.length && showProcess" class="tool-records" aria-label="工具调用过程">
        <details
          v-for="(call, index) in toolCalls"
          :key="`${call.name}-${index}`"
          class="tool-record"
          :class="{
            'tool-record--failed': call.success === false,
            'tool-record--running': call.success === undefined,
          }"
          :open="call.success === false || call.success === undefined"
        >
          <summary>
            <span v-if="call.success === undefined" class="loading loading-spinner loading-xs shrink-0" aria-hidden="true"></span>
            <Icon
              v-else
              :name="call.success ? 'success' : 'error'"
              class="h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
            <span class="tool-name">{{ call.name }}</span>
            <span class="tool-status">{{ statusText(call) }}</span>
            <Icon name="arrow-down" class="tool-chevron h-3 w-3 shrink-0" aria-hidden="true" />
          </summary>
          <div class="tool-body">
            <div class="tool-section">
              <div class="tool-section-label">参数</div>
              <pre class="tool-code">{{ formatArgs(call.arguments) }}</pre>
            </div>
            <div class="tool-section">
              <div class="tool-section-label">结果</div>
              <div class="tool-result" :role="call.success === false ? 'alert' : 'status'">
                {{ resultText(call) }}
              </div>
            </div>
          </div>
        </details>
      </div>
    </div>

    <div v-if="content" class="markdown-body" v-html="renderedContent"></div>
  </article>
</template>

<style scoped>
.agent-message {
  min-width: 0;
  color: var(--color-base-content);
  font-size: 13px;
  line-height: 1.75;
  overflow-wrap: anywhere;
  user-select: text;
}

.message-author {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin-bottom: 8px;
  color: color-mix(in oklab, var(--color-base-content) 52%, transparent);
  font-size: 11px;
  font-weight: 600;
}

.message-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.message-action {
  padding: 1px 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 10px;
  font-weight: 500;
  cursor: pointer;
  opacity: 0;
  transition: opacity 120ms ease;
}

.agent-message:hover .message-action,
.message-action:focus-visible {
  opacity: 1;
}

.message-action:hover {
  color: var(--agent-accent, #087b6b);
}

.agent-message--assistant .message-author :first-child {
  color: var(--agent-accent, #087b6b);
}

.agent-message--user {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}

.agent-message--user .markdown-body {
  max-width: 90%;
  padding: 10px 13px;
  border: 1px solid color-mix(in oklab, var(--agent-accent, #087b6b) 14%, var(--color-base-200));
  border-radius: 8px 8px 2px 8px;
  background: color-mix(in oklab, var(--agent-accent, #087b6b) 7%, var(--color-base-100));
}

.process-panel {
  margin-bottom: 12px;
  padding: 8px 10px;
  border: 1px solid var(--color-base-200);
  border-radius: 8px;
  background: color-mix(in oklab, var(--color-base-200) 35%, var(--color-base-100));
}

.process-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin-bottom: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  color: var(--agent-accent, #087b6b);
  font-size: 11px;
  font-weight: 600;
}

.process-toggle-label {
  flex: 1;
  min-width: 0;
  text-align: left;
}

.process-toggle-hint {
  flex-shrink: 0;
  color: color-mix(in oklab, var(--color-base-content) 48%, transparent);
  font-weight: 400;
  font-size: 10px;
}

.process-chevron {
  transition: transform 150ms ease;
}

.process-chevron--open {
  transform: rotate(180deg);
}

.message-thinking {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  color: color-mix(in oklab, var(--color-base-content) 55%, transparent);
  font-size: 12px;
}

.tool-records {
  border-block: 1px solid color-mix(in oklab, var(--color-base-200) 80%, transparent);
}

.tool-record+.tool-record {
  border-top: 1px solid color-mix(in oklab, var(--color-base-200) 80%, transparent);
}

.tool-record summary {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 35px;
  padding: 5px 2px;
  list-style: none;
  cursor: pointer;
  color: var(--agent-accent, #087b6b);
}

.tool-record summary::-webkit-details-marker {
  display: none;
}

.tool-name {
  flex: 1;
  min-width: 0;
  color: color-mix(in oklab, var(--color-base-content) 72%, transparent);
  font-family: ui-monospace, monospace;
  font-size: 11px;
}

.tool-status {
  flex-shrink: 0;
  font-size: 10px;
}

.tool-chevron {
  transition: transform 150ms ease;
}

.tool-record[open] .tool-chevron {
  transform: rotate(180deg);
}

.tool-body {
  display: grid;
  gap: 8px;
  padding: 0 2px 10px 23px;
}

.tool-section-label {
  margin-bottom: 2px;
  color: color-mix(in oklab, var(--color-base-content) 48%, transparent);
  font-size: 10px;
  font-weight: 600;
}

.tool-code,
.tool-result {
  color: color-mix(in oklab, var(--color-base-content) 65%, transparent);
  font-size: 11px;
  white-space: pre-wrap;
}

.tool-code {
  margin: 0;
  padding: 8px;
  border-radius: 6px;
  background: color-mix(in oklab, var(--color-base-100) 80%, transparent);
  font-family: ui-monospace, monospace;
  overflow-x: auto;
}

.tool-record--failed summary,
.tool-record--failed .tool-result {
  color: var(--color-error);
}

.tool-record--running summary {
  color: color-mix(in oklab, var(--agent-accent, #087b6b) 80%, var(--color-base-content));
}

.markdown-body {
  min-width: 0;
  max-width: 100%;
}

.markdown-body :deep(h1),
.markdown-body :deep(h2),
.markdown-body :deep(h3),
.markdown-body :deep(h4) {
  font-weight: 600;
  margin-top: 0.5em;
  margin-bottom: 0.25em;
}

.markdown-body :deep(h1) {
  font-size: 1.1em;
}

.markdown-body :deep(h2) {
  font-size: 1.05em;
}

.markdown-body :deep(h3) {
  font-size: 1em;
}

.markdown-body :deep(p) {
  margin-bottom: 0.5em;
}

.markdown-body :deep(p:last-child) {
  margin-bottom: 0;
}

.markdown-body :deep(ul),
.markdown-body :deep(ol) {
  padding-left: 1.5em;
  margin-bottom: 0.5em;
}

.markdown-body :deep(ul) {
  list-style: disc;
}

.markdown-body :deep(ol) {
  list-style: decimal;
}

.markdown-body :deep(li) {
  margin-bottom: 0.15em;
}

.markdown-body :deep(code) {
  background-color: rgba(0, 0, 0, 0.1);
  padding: 0.1em 0.3em;
  border-radius: 3px;
  font-size: 0.9em;
  font-family: monospace;
}

.markdown-body :deep(pre) {
  background: var(--color-base-200);
  padding: 12px;
  border-radius: 4px;
  max-width: 100%;
  overflow-x: auto;
  margin-bottom: 0.5em;
}

.markdown-body :deep(pre code) {
  background-color: transparent;
  padding: 0;
}

.markdown-body :deep(blockquote) {
  border-left: 3px solid rgba(0, 0, 0, 0.2);
  padding-left: 0.5em;
  margin-left: 0;
  margin-bottom: 0.5em;
  opacity: 0.8;
}

.markdown-body :deep(table) {
  display: block;
  max-width: 100%;
  overflow-x: auto;
  border-collapse: collapse;
  margin-bottom: 0.5em;
  font-size: 0.85em;
}

.markdown-body :deep(th),
.markdown-body :deep(td) {
  border: 1px solid rgba(0, 0, 0, 0.15);
  padding: 0.3em 0.5em;
}

.markdown-body :deep(th) {
  background-color: rgba(0, 0, 0, 0.05);
  font-weight: 600;
}

.markdown-body :deep(a) {
  color: inherit;
  text-decoration: underline;
}

.markdown-body :deep(hr) {
  border: none;
  border-top: 1px solid rgba(0, 0, 0, 0.1);
  margin: 0.5em 0;
}

.markdown-body :deep(strong) {
  font-weight: 600;
}

.markdown-body :deep(em) {
  font-style: italic;
}
</style>
