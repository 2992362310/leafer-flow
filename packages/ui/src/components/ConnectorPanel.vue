<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";
import type { Editor } from "@leafer-flow/core";
import { Connector } from "@leafer-flow/core/core/connector";
import { useInjectedPageCommands } from "../context";
import PanelShell from "./PanelShell.vue";
import { getConnectorRouteType, CONNECTOR_ROUTE_OPTIONS, type ConnectorRouteType } from "@leafer-flow/core/core/drawing-settings";

const props = defineProps<{
  editor?: Editor;
}>();

const { handleAction } = useInjectedPageCommands();

const initialPosition = { x: Math.max(window.innerWidth - 360, 24), y: 120 };

const routeType = ref<ConnectorRouteType>(getConnectorRouteType());
const animationEnabled = ref(false);
const animationSpeed = ref(1);
const animationScope = ref<"all" | "selected">("all");
const animationDirection = ref<"forward" | "reverse">("forward");

const routeOptions = CONNECTOR_ROUTE_OPTIONS;

const selectedConnector = shallowRef<Connector | null>(null);
const hasSingleConnector = computed(() => selectedConnector.value !== null);

function syncSelection() {
  const list = props.editor?.app?.editor?.list ?? [];
  const connectors = list.filter((item): item is Connector => item instanceof Connector);
  selectedConnector.value = connectors.length === 1 ? connectors[0] : null;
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

async function toggleAnimation() {
  await handleAction("toggleConnectorFlowAnimation");
}

async function setAnimationEnabled(enabled: boolean) {
  if (animationEnabled.value === enabled) return;
  await props.editor?.commands.execute("setConnectorFlowAnimationEnabled", { enabled });
}

async function setAnimationSpeed(nextSpeed: number) {
  const speed = Number(nextSpeed.toFixed(1));
  animationSpeed.value = speed;
  await props.editor?.commands.execute("setConnectorFlowAnimationSpeed", { speed });
}

async function run(command: string) {
  await handleAction(command);
}

onMounted(() => {
  syncRouteType();
  syncSelection();
  props.editor?.app?.editor?.on("select", syncSelection);
  window.addEventListener("leafer-flow:connector-route-type-changed", onRouteTypeChanged);
  window.addEventListener("leafer-flow:connector-flow-animation-changed", onAnimationChanged);
  window.dispatchEvent(new CustomEvent("leafer-flow:connector-flow-animation-probe"));
});

onUnmounted(() => {
  props.editor?.app?.editor?.off("select", syncSelection);
  window.removeEventListener("leafer-flow:connector-route-type-changed", onRouteTypeChanged);
  window.removeEventListener("leafer-flow:connector-flow-animation-changed", onAnimationChanged);
});
</script>

<template>
  <PanelShell panel-id="connector-panel" title="连线中心" icon="draw_arrow"
    :sizing="{ flyoutWidth: 320, floatMaxHeight: 'min(72vh, 32rem)', snapHeight: 480 }"
    :initial-position="initialPosition">
    <div class="space-y-4 p-3">
      <section class="rounded-xl border border-base-200/80 bg-base-100 p-3">
        <div class="mb-2 text-[11px] font-semibold tracking-wide text-base-content/55">选择</div>
        <div class="grid grid-cols-2 gap-2">
          <button class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start" @click="selectAllConnectors">
            <Icon name="select" class="h-4 w-4" />
            全选连线
          </button>
          <button class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start" @click="selectSameType">
            <Icon name="select" class="h-4 w-4" />
            选中同类型
          </button>
        </div>
      </section>

      <section class="rounded-xl border border-base-200/80 bg-base-100 p-3">
        <div class="mb-1 text-[11px] font-semibold tracking-wide text-base-content/55">默认线型</div>
        <div class="mb-2 text-[11px] text-base-content/55">仅影响新绘制的连线；选中连线后可在右侧属性面板单独调整。</div>
        <div class="join w-full">
          <button
            v-for="option in routeOptions" :key="option.value" class="btn btn-xs join-item flex-1"
            :class="routeType === option.value ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
            @click="setRoute(option.value)"
          >
            {{ option.label }}
          </button>
        </div>
      </section>

      <section class="space-y-3 rounded-xl border border-base-200/80 bg-base-100 p-3">
        <div class="text-[11px] font-semibold tracking-wide text-base-content/55">流动动画</div>
        <div class="join w-full">
          <button
            class="btn btn-xs join-item flex-1"
            :class="animationEnabled ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
            @click="setAnimationEnabled(true)"
          >
            开启
          </button>
          <button
            class="btn btn-xs join-item flex-1"
            :class="!animationEnabled ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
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
              @click="setAnimationScope('all')"
            >
              全局
            </button>
            <button
              class="btn btn-xs join-item flex-1"
              :class="animationScope === 'selected' ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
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
              @click="setAnimationDirection('forward')"
            >
              正向
            </button>
            <button
              class="btn btn-xs join-item flex-1"
              :class="animationDirection === 'reverse' ? 'btn-primary' : 'btn-ghost bg-base-200/45 hover:bg-base-200'"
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
            @input="setAnimationSpeed(Number(($event.target as HTMLInputElement).value))"
          />
        </div>

        <button class="btn btn-sm btn-ghost w-full" @click="toggleAnimation">
          <Icon name="draw_arrow" class="h-4 w-4" />
          快速切换动画
        </button>
      </section>

      <section class="rounded-xl border border-base-200/80 bg-base-100 p-3">
        <div class="mb-1 text-[11px] font-semibold tracking-wide text-base-content/55">连线编辑</div>
        <div v-if="!hasSingleConnector" class="mb-2 text-[11px] text-base-content/55">
          请先选中一条连线，再编辑中间点或层级。
        </div>
        <div class="grid grid-cols-4 gap-2">
          <button
            class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start"
            :disabled="!hasSingleConnector" title="请先选中一条连线"
            @click="run('addConnectorWaypoint')"
          >
            <Icon name="draw_arrow" class="h-4 w-4" /> 中间点
          </button>
          <button
            class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start"
            :disabled="!hasSingleConnector" title="请先选中一条连线"
            @click="run('removeConnectorWaypoint')"
          >
            <Icon name="clear" class="h-4 w-4" /> 删末点
          </button>
          <button
            class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start"
            :disabled="!hasSingleConnector" title="请先选中一条连线"
            @click="run('removeConnectorWaypoints')"
          >
            <Icon name="clear" class="h-4 w-4" /> 清中间点
          </button>
          <button
            class="btn btn-sm btn-ghost bg-base-200/45 hover:bg-base-200 justify-start"
            :disabled="!hasSingleConnector" title="请先选中一条连线"
            @click="run('connectorsToFront')"
          >
            <Icon name="draw_arrow" class="h-4 w-4" /> 置顶
          </button>
        </div>
      </section>
    </div>
  </PanelShell>
</template>
