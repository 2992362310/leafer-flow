<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, toRef } from "vue";
import type { Editor } from "@leafer-flow/core";
import { Connector } from "@leafer-flow/core/core/connector";
import { getConnectorPortGridStep } from "@leafer-flow/core/core/connector-ports";
import {
  getConnectorRouteType,
  CONNECTOR_ROUTE_OPTIONS,
  type ConnectorRouteType,
} from "@leafer-flow/core/core/drawing-settings";
import { useInjectedPageCommands } from "../context";
import { useSelectionInspector } from "../composables/useSelectionInspector";
import PanelShell from "./PanelShell.vue";

const props = defineProps<{
  editor?: Editor;
}>();

const { handleAction } = useInjectedPageCommands();

const CONNECTOR_PORT_GRID_CHANGED_EVENT = "leafer-flow:connector-port-grid-changed";
const initialPosition = { x: Math.max(window.innerWidth - 380, 24), y: 120 };

const routeType = ref<ConnectorRouteType>(getConnectorRouteType());
const portGridStep = ref(getConnectorPortGridStep());
const emphasisMode = ref<"dynamic" | "all">(props.editor?.getConnectorEmphasisMode?.() ?? "dynamic");
const animationEnabled = ref(false);
const animationSpeed = ref(1);
const animationScope = ref<"all" | "selected">("all");
const animationDirection = ref<"forward" | "reverse">("forward");

const routeOptions = CONNECTOR_ROUTE_OPTIONS;
const portGridOptions = [
  { value: 0.125, label: "精细" },
  { value: 0.25, label: "默认" },
  { value: 0.5, label: "稀疏" },
];

const {
  selectedElements,
  hasSelection,
  hasSelectedConnector,
  hasSingleConnector,
} = useSelectionInspector({ editor: toRef(props, "editor") });

const selectedConnectorCount = computed(
  () => selectedElements.value.filter((element) => element instanceof Connector).length,
);
const animationAvailable = computed(() =>
  Boolean(props.editor?.commands.has("setConnectorFlowAnimationEnabled")),
);
const routeHint = computed(() =>
  selectedConnectorCount.value > 0
    ? `已选中 ${selectedConnectorCount.value} 条连线，切换会同时应用；颜色、箭头等实例样式在属性面板调整。`
    : "只影响之后新建的连线；选中连线后切换会同时应用。",
);

function setEmphasisMode(mode: "dynamic" | "all") {
  emphasisMode.value = mode;
  props.editor?.setConnectorEmphasisMode?.(mode);
}

function syncRouteType() {
  routeType.value = getConnectorRouteType();
}

function onRouteTypeChanged(event: Event) {
  const detail = (event as CustomEvent<{ type?: ConnectorRouteType }>).detail;
  if (!detail?.type) {
    syncRouteType();
    return;
  }
  routeType.value = detail.type;
}

function onPortGridChanged(event: Event) {
  const step = (event as CustomEvent<{ step?: number }>).detail?.step;
  if (typeof step === "number" && Number.isFinite(step)) portGridStep.value = step;
}

function onAnimationChanged(event: Event) {
  const detail = (event as CustomEvent<{
    enabled?: boolean;
    speed?: number;
    scope?: "all" | "selected";
    direction?: "forward" | "reverse";
  }>).detail;
  animationEnabled.value = Boolean(detail?.enabled);
  if (typeof detail?.speed === "number") animationSpeed.value = detail.speed;
  if (detail?.scope === "selected" || detail?.scope === "all") animationScope.value = detail.scope;
  if (detail?.direction === "forward" || detail?.direction === "reverse") {
    animationDirection.value = detail.direction;
  }
}

const ROUTE_ACTIONS: Record<ConnectorRouteType, string> = {
  orthogonal: "connectorRouteOrthogonal",
  bezier: "connectorRouteBezier",
  straight: "connectorRouteStraight",
  elbow: "connectorRouteElbow",
  arc: "connectorRouteArc",
  smooth: "connectorRouteSmooth",
  custom: "connectorRouteCustom",
};

async function setRoute(type: ConnectorRouteType) {
  await handleAction(ROUTE_ACTIONS[type]);
  routeType.value = type;
}

async function setPortGrid(step: number) {
  if (portGridStep.value === step) return;
  if (!props.editor?.commands.has("setConnectorPortGridStep")) return;
  const result = await props.editor.commands.execute("setConnectorPortGridStep", { step });
  if (result && result.success === false) return;
  portGridStep.value = step;
}

async function selectAllConnectors() {
  await handleAction("selectAllConnectors");
}

async function selectSameType() {
  await handleAction("selectByType");
}

async function setAnimationScope(scope: "all" | "selected") {
  if (animationScope.value === scope) return;
  animationScope.value = scope;
  await props.editor?.commands.execute("setConnectorFlowAnimationScope", { scope });
}

async function setAnimationDirection(direction: "forward" | "reverse") {
  if (animationDirection.value === direction) return;
  animationDirection.value = direction;
  await props.editor?.commands.execute("setConnectorFlowAnimationDirection", { direction });
}

async function setAnimationEnabled(enabled: boolean) {
  if (animationEnabled.value === enabled) return;
  animationEnabled.value = enabled;
  await props.editor?.commands.execute("setConnectorFlowAnimationEnabled", { enabled });
}

function onSpeedInput(event: Event) {
  animationSpeed.value = Number((event.target as HTMLInputElement).value);
}

async function commitAnimationSpeed() {
  if (!props.editor?.commands.has("setConnectorFlowAnimationSpeed")) return;
  await props.editor.commands.execute("setConnectorFlowAnimationSpeed", {
    speed: animationSpeed.value,
  });
}

async function run(command: string) {
  await handleAction(command);
}

onMounted(() => {
  syncRouteType();
  portGridStep.value = getConnectorPortGridStep();
  window.addEventListener("leafer-flow:connector-route-type-changed", onRouteTypeChanged);
  window.addEventListener(CONNECTOR_PORT_GRID_CHANGED_EVENT, onPortGridChanged);
  window.addEventListener("leafer-flow:connector-flow-animation-changed", onAnimationChanged);
  window.dispatchEvent(new CustomEvent("leafer-flow:connector-flow-animation-probe"));
});

onUnmounted(() => {
  window.removeEventListener("leafer-flow:connector-route-type-changed", onRouteTypeChanged);
  window.removeEventListener(CONNECTOR_PORT_GRID_CHANGED_EVENT, onPortGridChanged);
  window.removeEventListener("leafer-flow:connector-flow-animation-changed", onAnimationChanged);
});
</script>

<template>
  <PanelShell panel-id="connector-panel" title="连线中心" icon="draw_arrow"
    :sizing="{ flyoutWidth: 340, floatMaxHeight: 'min(78vh, 36rem)', snapHeight: 520 }"
    :initial-position="initialPosition">
    <div class="space-y-3 p-3">
      <div class="rounded-box border border-primary/15 bg-primary/5 p-2.5 text-[11px] leading-relaxed text-base-content/70">
        <div class="mb-1 font-semibold text-base-content/80">怎么用</div>
        <p>
          工具栏「连接线」负责绘制；这里设置新连线的默认值。选中连线后切换线型会同时应用，
          颜色、箭头等实例样式在右侧属性面板调整。
        </p>
      </div>

      <section class="rounded-box border border-base-300/60 bg-base-100/60 p-2.5">
        <div class="mb-2 flex items-center justify-between">
          <h3 class="text-[11px] font-semibold tracking-wide text-base-content/70">当前选区</h3>
          <span class="badge badge-xs" :class="selectedConnectorCount ? 'badge-primary' : ''">
            {{ selectedConnectorCount ? `${selectedConnectorCount} 条连线` : "未选中连线" }}
          </span>
        </div>
        <div class="grid grid-cols-2 gap-2">
          <button class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start" @click="selectAllConnectors">
            <Icon name="select" class="h-4 w-4" />
            全选连线
          </button>
          <button
            class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start disabled:opacity-40 disabled:cursor-not-allowed"
            :disabled="!hasSelection" title="先选中一个元素"
            @click="selectSameType"
          >
            <Icon name="select" class="h-4 w-4" />
            选中同类型
          </button>
        </div>
      </section>

      <section class="rounded-box border border-base-300/60 bg-base-100/60 p-2.5">
        <h3 class="mb-1 text-[11px] font-semibold tracking-wide text-base-content/70">显示模式</h3>
        <p class="mb-2 text-[11px] leading-relaxed text-base-content/55">
          常态浅化连线、突出节点；选中元素（含多选）时优先以靛蓝色点亮整条关联脉络并淡化其余，未选中时悬停可预览。需要检查全部走线时切到「全部显示」。
        </p>
        <div class="grid grid-cols-2 gap-1.5">
          <button
            class="btn btn-xs"
            :class="emphasisMode === 'dynamic' ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
            :aria-pressed="emphasisMode === 'dynamic'"
            @click="setEmphasisMode('dynamic')"
          >
            动态脉络
          </button>
          <button
            class="btn btn-xs"
            :class="emphasisMode === 'all' ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
            :aria-pressed="emphasisMode === 'all'"
            @click="setEmphasisMode('all')"
          >
            全部显示
          </button>
        </div>
      </section>

      <section class="rounded-box border border-base-300/60 bg-base-100/60 p-2.5">
        <h3 class="mb-1 text-[11px] font-semibold tracking-wide text-base-content/70">默认线型</h3>
        <p class="mb-2 text-[11px] leading-relaxed text-base-content/55">{{ routeHint }}</p>
        <div class="grid grid-cols-4 gap-1.5">
          <button
            v-for="option in routeOptions" :key="option.value"
            class="btn btn-xs min-h-7"
            :class="routeType === option.value ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
            :aria-pressed="routeType === option.value"
            @click="setRoute(option.value)"
          >
            {{ option.label }}
          </button>
        </div>
      </section>

      <section class="rounded-box border border-base-300/60 bg-base-100/60 p-2.5">
        <div class="mb-1 flex items-center justify-between">
          <h3 class="text-[11px] font-semibold tracking-wide text-base-content/70">端点网格</h3>
          <span class="text-[11px] tabular-nums text-base-content/55">{{ portGridStep.toFixed(3) }}</span>
        </div>
        <p class="mb-2 text-[11px] leading-relaxed text-base-content/55">
          控制自动端点沿边吸附的间距；数值越小越精细，显式锚点不受影响。
        </p>
        <div class="grid grid-cols-3 gap-1.5">
          <button
            v-for="option in portGridOptions" :key="option.value"
            class="btn btn-xs"
            :class="portGridStep === option.value ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
            :aria-pressed="portGridStep === option.value"
            @click="setPortGrid(option.value)"
          >
            {{ option.label }} {{ option.value }}
          </button>
        </div>
      </section>

      <section v-if="animationAvailable" class="space-y-2.5 rounded-box border border-base-300/60 bg-base-100/60 p-2.5">
        <h3 class="text-[11px] font-semibold tracking-wide text-base-content/70">流动动画</h3>
        <div class="join w-full">
          <button
            class="btn btn-xs join-item flex-1"
            :class="animationEnabled ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
            :aria-pressed="animationEnabled"
            @click="setAnimationEnabled(true)"
          >
            开启
          </button>
          <button
            class="btn btn-xs join-item flex-1"
            :class="!animationEnabled ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
            :aria-pressed="!animationEnabled"
            @click="setAnimationEnabled(false)"
          >
            关闭
          </button>
        </div>

        <div>
          <div class="mb-1 text-[11px] text-base-content/65">作用范围</div>
          <div class="join w-full">
            <button
              class="btn btn-xs join-item flex-1"
              :class="animationScope === 'all' ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
              :aria-pressed="animationScope === 'all'"
              @click="setAnimationScope('all')"
            >
              全局
            </button>
            <button
              class="btn btn-xs join-item flex-1"
              :class="animationScope === 'selected' ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
              :aria-pressed="animationScope === 'selected'"
              :disabled="!hasSelectedConnector" title="先选中连线"
              @click="setAnimationScope('selected')"
            >
              仅选中
            </button>
          </div>
        </div>

        <div>
          <div class="mb-1 text-[11px] text-base-content/65">流动方向</div>
          <div class="join w-full">
            <button
              class="btn btn-xs join-item flex-1"
              :class="animationDirection === 'forward' ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
              :aria-pressed="animationDirection === 'forward'"
              @click="setAnimationDirection('forward')"
            >
              正向
            </button>
            <button
              class="btn btn-xs join-item flex-1"
              :class="animationDirection === 'reverse' ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
              :aria-pressed="animationDirection === 'reverse'"
              @click="setAnimationDirection('reverse')"
            >
              反向
            </button>
          </div>
        </div>

        <div>
          <div class="mb-1 flex items-center justify-between text-[11px] text-base-content/65">
            <span>速度</span>
            <span class="tabular-nums">{{ animationSpeed.toFixed(1) }}</span>
          </div>
          <input
            type="range"
            min="0.2"
            max="6"
            step="0.2"
            :value="animationSpeed"
            class="range range-xs"
            @input="onSpeedInput"
            @change="commitAnimationSpeed"
          />
        </div>
      </section>
      <div v-else class="rounded-box border border-dashed border-base-300 bg-base-200/30 p-2.5 text-[11px] text-base-content/55">
        流动动画插件未启用，启用后可在这里调整速度、范围与方向。
      </div>

      <section class="rounded-box border border-base-300/60 bg-base-100/60 p-2.5">
        <h3 class="mb-1 text-[11px] font-semibold tracking-wide text-base-content/70">连线编辑</h3>
        <p v-if="!hasSingleConnector" class="mb-2 text-[11px] text-base-content/55">
          中间点操作需要选中单根连线；全部置顶作用于所有顶层连线。
        </p>
        <div class="grid grid-cols-2 gap-2">
          <button
            class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start disabled:opacity-40 disabled:cursor-not-allowed"
            :disabled="!hasSingleConnector" title="在选中连线中点添加中间点"
            @click="run('addConnectorWaypoint')"
          >
            <Icon name="draw_arrow" class="h-4 w-4" /> 添加中间点
          </button>
          <button
            class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start disabled:opacity-40 disabled:cursor-not-allowed"
            :disabled="!hasSingleConnector" title="删除选中连线的最后一个中间点"
            @click="run('removeConnectorWaypoint')"
          >
            <Icon name="clear" class="h-4 w-4" /> 删除末点
          </button>
          <button
            class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start disabled:opacity-40 disabled:cursor-not-allowed"
            :disabled="!hasSingleConnector" title="清空选中连线的全部中间点"
            @click="run('removeConnectorWaypoints')"
          >
            <Icon name="clear" class="h-4 w-4" /> 清空中间点
          </button>
          <button
            class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start"
            title="把所有顶层连线移到最上层"
            @click="run('connectorsToFront')"
          >
            <Icon name="draw_arrow" class="h-4 w-4" /> 全部置顶
          </button>
        </div>
      </section>
    </div>
  </PanelShell>
</template>
