<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { getApiEndpoint, getConfigError, isAnthropicEndpoint, isInsecureEndpoint, type AgentConfig } from "./agent-config";
import { testToolCalling } from "./agent-client";

interface Props {
  config: AgentConfig;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  save: [config: AgentConfig];
  close: [];
}>();

const localConfig = ref<AgentConfig>({ ...props.config });
const protocolName = computed(() => isAnthropicEndpoint(localConfig.value) ? "Anthropic Messages" : "OpenAI 兼容");
const resolvedEndpoint = computed(() => getApiEndpoint(localConfig.value));
const showsResolvedEndpoint = computed(() =>
  Boolean(resolvedEndpoint.value) && resolvedEndpoint.value !== localConfig.value.apiUrl.trim().replace(/\/+$/, ""),
);
const insecureEndpoint = computed(() => isInsecureEndpoint(localConfig.value));
const showApiKey = ref(false);
const testStatus = ref<"idle" | "testing" | "success" | "error">("idle");
const testMessage = ref("");
let testController: AbortController | undefined;
onUnmounted(() => testController?.abort());

watch(
  () => props.config,
  (newConfig) => {
    localConfig.value = { ...newConfig };
  },
);

watch(localConfig, () => {
  testController?.abort();
  testController = undefined;
  testStatus.value = "idle";
  testMessage.value = "";
}, { deep: true });

function clearApiKey() {
  localConfig.value = { ...localConfig.value, apiKey: "" };
}

function handleSave() {
  emit("save", localConfig.value);
}

async function handleTest() {
  if (testStatus.value === "testing") return;
  const configError = getConfigError(localConfig.value);
  if (configError) {
    testStatus.value = "error";
    testMessage.value = configError;
    return;
  }

  testStatus.value = "testing";
  testMessage.value = "正在验证工具调用...";
  const controller = new AbortController();
  testController = controller;

  try {
    await testToolCalling({ ...localConfig.value }, controller.signal);
    if (testController !== controller) return;
    testStatus.value = "success";
    testMessage.value = "工具调用验证通过（未修改画布）。此探测不保证复杂参数和布局的生成质量。";
  } catch (error) {
    if (testController !== controller) return;
    testStatus.value = "error";
    testMessage.value = `工具调用验证失败: ${error instanceof Error ? error.message : "未知错误"}`;
  } finally {
    if (testController === controller) testController = undefined;
  }
}
</script>

<template>
  <div class="agent-settings">
    <div class="settings-heading">
      <h3>模型连接</h3>
      <button class="settings-back" title="返回对话" @click="emit('close')">
        <Icon name="arrow-up" class="h-3 w-3 -rotate-90" aria-hidden="true" />返回对话
      </button>
    </div>

    <!-- API URL -->
    <label class="form-control w-full">
      <div class="label p-1">
        <span class="label-text text-xs">API 地址</span>
      </div>
      <input v-model="localConfig.apiUrl" type="text" placeholder="https://api.openai.com/v1/chat/completions"
        class="input input-bordered input-xs w-full" />
      <div class="label p-1">
        <span class="label-text-alt text-[10px] opacity-70">填写完整端点；当前按 {{ protocolName }} 协议发送（以 /messages 结尾走 Messages，其余走 OpenAI 兼容，基础地址自动补全 /chat/completions）</span>
      </div>
      <div v-if="showsResolvedEndpoint" class="label p-1">
        <span class="label-text-alt text-[10px] opacity-70">实际请求地址：{{ resolvedEndpoint }}</span>
      </div>
      <div v-if="insecureEndpoint" class="label p-1">
        <span class="label-text-alt text-[10px] text-warning">明文 HTTP 连接会暴露 API Key，请仅用于本机或可信内网代理。</span>
      </div>
    </label>

    <!-- API Key -->
    <div class="form-control w-full">
      <div class="label p-1">
        <span class="label-text text-xs">API Key</span>
      </div>
      <div class="settings-key">
        <input v-model="localConfig.apiKey" :type="showApiKey ? 'text' : 'password'" placeholder="粘贴 sk-... 后保存即可"
          autocomplete="off" spellcheck="false" class="input input-bordered input-xs w-full" />
        <button v-if="localConfig.apiKey" type="button" class="settings-key-clear" title="清除密钥" aria-label="清除密钥"
          @click="clearApiKey">
          <Icon name="clear" class="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button type="button" class="settings-key-toggle" :title="showApiKey ? '隐藏密钥' : '显示密钥'"
          :aria-label="showApiKey ? '隐藏密钥' : '显示密钥'" @click="showApiKey = !showApiKey">
          <Icon :name="showApiKey ? 'hidden' : 'visible'" class="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <label class="settings-remember">
        <input v-model="localConfig.rememberApiKey" type="checkbox" class="checkbox checkbox-xs" />
        <span>记住 API Key（保存在本机浏览器）</span>
      </label>
      <div class="label p-1">
        <span class="label-text-alt text-[10px] opacity-70">
          {{
            localConfig.rememberApiKey
              ? '密钥会留在本机，刷新或重开标签页后仍可直接使用；仅保存在当前浏览器。'
              : '关闭“记住”后，密钥只保存在当前标签页会话，关闭标签页需重新输入。'
          }}
        </span>
      </div>
    </div>

    <!-- 模型 ID -->
    <label class="form-control w-full">
      <div class="label p-1">
        <span class="label-text text-xs">模型 ID</span>
      </div>
      <input v-model="localConfig.model" type="text" placeholder="填写账号中可用且支持工具调用的模型 ID"
        class="input input-bordered input-xs w-full" />
      <div class="label p-1">
        <span class="label-text-alt text-[10px] opacity-70">选择可靠支持 Function Calling 的模型</span>
      </div>
    </label>

    <!-- 测试连接状态 -->
    <div v-if="testStatus !== 'idle'" class="text-xs p-2 rounded" :class="{
      'bg-info/20 text-info': testStatus === 'testing',
      'bg-success/20 text-success': testStatus === 'success',
      'bg-error/20 text-error': testStatus === 'error',
    }">
      {{ testMessage }}
    </div>

    <!-- 执行期间锁定画布 -->
    <label class="settings-remember">
      <input v-model="localConfig.lockCanvasDuringRun" type="checkbox" class="checkbox checkbox-xs" />
      <span>AI 执行期间锁定画布（防止画布操作与 AI 修改冲突）</span>
    </label>
    <div class="label p-1">
      <span class="label-text-alt text-[10px] opacity-70">
        开启后 AI 回复完成前画布不可编辑，可随时点击解锁按钮手动恢复；关闭则画布始终可操作，冲突步骤会失败并提示。
      </span>
    </div>

    <!-- 按钮组 -->
    <div class="settings-actions">
      <button class="settings-test" :disabled="testStatus === 'testing'" @click="handleTest">
        {{ testStatus === "testing" ? "测试中..." : "测试工具调用" }}
      </button>
      <button class="settings-save" @click="handleSave">保存设置</button>
    </div>
  </div>
</template>

<style scoped>
.agent-settings {
  display: flex;
  flex-direction: column;
  gap: 17px;
  min-width: 0;
  font-size: 12px;
}

.settings-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 3px;
}

.settings-heading h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.settings-back {
  display: flex;
  align-items: center;
  gap: 5px;
  background: none;
  border: 0;
  color: var(--agent-accent, #087b6b);
  font-size: 11px;
  cursor: pointer;
}

.form-control {
  display: block;
  min-width: 0;
}

.label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 0 7px;
  white-space: normal;
}

.label-text {
  font-size: 11px;
  font-weight: 600;
}

.label-text-alt {
  font-size: 10px;
  font-weight: 400;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.form-control>.label:last-child:not(:first-child) {
  padding: 6px 0 0;
}

.input {
  min-width: 0;
  width: 100%;
  height: 35px;
  min-height: 35px;
  border: 1px solid var(--color-base-300);
  border-radius: 6px;
  background-color: var(--color-base-100);
  color: var(--color-base-content);
  padding-inline: 10px;
  font-size: 12px;
  box-shadow: none;
}

.input::placeholder {
  color: color-mix(in oklab, var(--color-base-content) 35%, transparent);
}

.input:focus {
  border-color: var(--agent-accent, #087b6b);
  outline: 2px solid color-mix(in oklab, var(--agent-accent, #087b6b) 12%, transparent);
  outline-offset: 0;
}

.range {
  color: var(--agent-accent, #087b6b);
  --range-bg: var(--color-base-200);
}

.settings-key {
  position: relative;
}

.settings-key input {
  padding-right: 66px;
}

.settings-key-toggle,
.settings-key-clear {
  position: absolute;
  top: 3px;
  display: grid;
  place-items: center;
  width: 29px;
  height: 29px;
  background: none;
  border: 0;
  border-radius: 4px;
  color: color-mix(in oklab, var(--color-base-content) 45%, transparent);
  cursor: pointer;
}

.settings-key-toggle {
  right: 3px;
}

.settings-key-clear {
  right: 32px;
}

.settings-key-toggle:hover,
.settings-key-clear:hover {
  background: var(--color-base-200);
  color: var(--agent-accent, #087b6b);
}

.settings-remember {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  color: color-mix(in oklab, var(--color-base-content) 72%, transparent);
  font-size: 11px;
  cursor: pointer;
}

.settings-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  padding-top: 16px;
  border-top: 1px solid var(--color-base-200);
}

.settings-actions button {
  min-height: 35px;
  border: 1px solid var(--color-base-300);
  border-radius: 6px;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.settings-test {
  background: var(--color-base-100);
  color: var(--color-base-content);
}

.settings-test:disabled {
  opacity: 0.5;
  cursor: wait;
}

.settings-actions .settings-save {
  background: var(--agent-accent, #087b6b);
  border-color: var(--agent-accent, #087b6b);
  color: var(--color-base-100);
}

button:focus-visible {
  outline: 2px solid var(--agent-accent, #087b6b);
  outline-offset: 3px;
}
</style>
