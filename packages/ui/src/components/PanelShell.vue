<script setup lang="ts">
import { computed, ref } from "vue";
import type { PanelId } from "@leafer-flow/core/api/panel";
import type { IconName } from "../assets/icons";
import { usePanelController } from "../composables/usePanelController";
import { DOCK_RAIL_INSET } from "../composables/usePanelDock";
import type { DragBoundaryMode } from "../composables/useDraggable";

interface PanelSizing {
  /** 栏内 flyout 宽度，默认 288。 */
  flyoutWidth?: number;
  /** 浮动卡片宽度，默认等于 flyoutWidth。 */
  floatWidth?: number;
  /** 浮动卡片固定高度；内容依赖容器查询（如 AI 助手）时提供确定高度，避免正文塌成 0。 */
  floatHeight?: string | number;
  /** 浮动卡片最大高度。 */
  floatMaxHeight?: string;
  /** 栏内弹出最大高度；fillFlyoutHeight 时也用它作为高度。 */
  flyoutMaxHeight?: string;
  /** 弹出形态是否撑满可用高度。 */
  fillFlyoutHeight?: boolean;
  /** 拖拽边界计算使用的面板高度；宽度取 floatWidth。 */
  snapHeight?: number;
}

const props = withDefaults(
  defineProps<{
    panelId: PanelId;
    /** 标题，缺省时取注册元数据里的 label。 */
    title?: string;
    /** 标题下方的副标题。 */
    subtitle?: string;
    /** 图标，缺省时取注册元数据里的 icon。 */
    icon?: IconName;
    /** 尺寸与高度策略。 */
    sizing?: PanelSizing;
    /** 是否提供折叠按钮（默认浮动形态可折叠）。 */
    collapsible?: boolean;
    /** 是否提供彻底关闭按钮；默认关闭，避免普通面板关掉后找不到入口。 */
    closable?: boolean;
    /** 折叠后的浮动宽度。 */
    collapsedWidth?: number;
    /** 浮动形态是否可拖拽。 */
    draggable?: boolean;
    /** 拖到视口边缘时的策略，默认仅防止出界。 */
    boundary?: DragBoundaryMode;
    /** 首次打开时的默认位置。 */
    initialPosition?: { x: number; y: number };
    /** 内容区附加样式类。 */
    bodyClass?: string;
    /**
     * 内容区是否允许滚动。
     * 固定尺寸的部件（如缩略图画布）应设为 false，避免几像素误差就冒出滚动条。
     */
    scrollable?: boolean;
  }>(),
  {
    sizing: () => ({}),
    collapsible: true,
    closable: false,
    collapsedWidth: 176,
    draggable: true,
    boundary: "clamp",
    bodyClass: "",
    scrollable: true,
  },
);

const resolvedSizing = computed(() => {
  const flyoutWidth = props.sizing.flyoutWidth ?? 288;
  return {
    flyoutWidth,
    floatWidth: props.sizing.floatWidth ?? flyoutWidth,
    floatHeight: props.sizing.floatHeight,
    floatMaxHeight: props.sizing.floatMaxHeight ?? "calc(100vh - 8rem)",
    flyoutMaxHeight: props.sizing.flyoutMaxHeight ?? "calc(100vh - 5rem)",
    fillFlyoutHeight: props.sizing.fillFlyoutHeight ?? false,
    snapHeight: props.sizing.snapHeight ?? 360,
  };
});

const rootRef = ref<HTMLElement | null>(null);

const panel = usePanelController(props.panelId, {
  initialPosition: props.initialPosition,
  panelWidth: resolvedSizing.value.floatWidth,
  panelHeight: resolvedSizing.value.snapHeight,
  boundary: props.boundary,
  rightInset: DOCK_RAIL_INSET,
  // snapHeight is only a fallback; real panels (e.g. status bar) are much shorter
  // and must be allowed down to the actual bottom of the viewport.
  getPanelSize: () => ({
    width: rootRef.value?.offsetWidth ?? resolvedSizing.value.floatWidth,
    height: rootRef.value?.offsetHeight ?? resolvedSizing.value.snapHeight,
  }),
});

const { mode, isFloat, isFlyout, isCollapsed, isDocked } = panel;

const resolvedTitle = computed(() => props.title ?? panel.meta.value?.label ?? "");
const resolvedIcon = computed(() => (props.icon ?? panel.meta.value?.icon ?? "settings") as IconName);

/** 折叠：正文隐藏；配置了 collapsedWidth 的还会把卡片收成窄条。 */
const isNarrow = computed(() => isCollapsed.value && props.collapsedWidth > 0);

const collapsedStyle = computed(() => ({
  width: `${isNarrow.value ? props.collapsedWidth : resolvedSizing.value.floatWidth}px`,
}));

const rootClass = computed(() => [
  "flex flex-col overflow-hidden border border-base-300/70 bg-base-100/95 shadow-lg backdrop-blur-sm",
  isFloat.value ? "z-20 rounded-box" : "z-50 rounded-box",
]);

/** Never force a panel to the top just because expanding would overflow the bottom. */
const floatMaxHeight = computed(() =>
  `min(${resolvedSizing.value.floatMaxHeight}, calc(100dvh - ${panel.position.value.y}px - 16px))`,
);

const rootStyle = computed(() => {
  if (isFlyout.value) {
    return {
      position: "fixed",
      // 右侧让开收纳栏（两列图标约 80px 宽）。
      right: "5.5rem",
      top: "4rem",
      width: `${resolvedSizing.value.flyoutWidth}px`,
      maxWidth: "calc(100vw - 6.5rem)",
      height: resolvedSizing.value.fillFlyoutHeight ? resolvedSizing.value.flyoutMaxHeight : undefined,
      maxHeight: resolvedSizing.value.flyoutMaxHeight,
    } as const;
  }

  return {
    position: "fixed",
    left: `${panel.position.value.x}px`,
    top: `${panel.position.value.y}px`,
    ...collapsedStyle.value,
    height: !isCollapsed.value && resolvedSizing.value.floatHeight !== undefined
      ? typeof resolvedSizing.value.floatHeight === "number"
        ? `${resolvedSizing.value.floatHeight}px`
        : resolvedSizing.value.floatHeight
      : undefined,
    maxWidth: "calc(100vw - 2rem)",
    maxHeight: floatMaxHeight.value,
  } as const;
});

function startPanelDrag(event: MouseEvent) {
  if (!props.draggable || !isFloat.value) return;
  panel.startDrag(event);
}

function toggleCollapse() {
  panel.toggleCollapse(panel.consumeDrag());
}

function expandFromPill() {
  if (!isCollapsed.value) return;
  if (panel.consumeDrag()) return;
  panel.toggleCollapse(false);
}

function closePanel() {
  if (isDocked.value) panel.undock();
  panel.close();
}
</script>

<template>
  <section v-if="mode !== 'hidden'" ref="rootRef" :class="rootClass" :style="rootStyle" @click.stop>
    <header
      class="flex shrink-0 select-none items-center justify-between border-b border-base-300/60 bg-gradient-to-b from-base-100 to-base-200/55 px-3 py-2"
      :class="[draggable && isFloat ? 'cursor-move' : '', isCollapsed ? 'border-b-0' : '']"
      @mousedown="startPanelDrag">
      <button v-if="draggable && isFloat && !isNarrow" type="button" class="btn btn-ghost btn-xs btn-square cursor-move shrink-0 opacity-55 hover:opacity-100"
        title="拖动面板" aria-label="拖动面板" @mousedown.stop="startPanelDrag">
        <span class="flex h-3 w-2 flex-col justify-between" aria-hidden="true">
          <span class="h-0.5 w-full rounded bg-current"></span>
          <span class="h-0.5 w-full rounded bg-current"></span>
          <span class="h-0.5 w-full rounded bg-current"></span>
        </span>
      </button>

      <div class="flex min-w-0 flex-1 items-center gap-2" :class="isCollapsed ? 'cursor-pointer' : ''"
        @click="expandFromPill">
        <Icon :name="resolvedIcon" class="h-4 w-4 shrink-0 text-accent" />
        <div class="min-w-0">
          <slot name="title">
            <div class="truncate text-xs font-semibold tracking-wide">{{ resolvedTitle }}</div>
          </slot>
          <slot v-if="!isCollapsed" name="subtitle">
            <div v-if="subtitle" class="truncate text-[10px] text-base-content/55">
              {{ subtitle }}
            </div>
          </slot>
        </div>
      </div>

      <div v-if="!isNarrow || isCollapsed" class="flex shrink-0 items-center gap-1" @mousedown.stop @click.stop>
        <template v-if="!isNarrow">
          <slot name="actions" />

          <button v-if="closable" type="button" class="btn btn-ghost btn-xs btn-square" title="关闭" aria-label="关闭"
            @click.stop="closePanel">
            <Icon name="close" class="h-3.5 w-3.5" />
          </button>
        </template>

        <!-- 浮动态：折叠 / 收起到右侧栏。窄条态至少保留展开按钮。 -->
        <template v-if="isFloat">
          <button v-if="collapsible" type="button" class="btn btn-ghost btn-xs btn-square"
            :title="isCollapsed ? '展开' : '折叠'" :aria-label="isCollapsed ? '展开' : '折叠'"
            @click.stop="toggleCollapse()">
            <Icon :name="isCollapsed ? 'arrow-down' : 'arrow-up'" class="h-3.5 w-3.5" />
          </button>
          <button v-if="!isNarrow" type="button" class="btn btn-ghost btn-xs btn-square"
            title="收起到右侧栏" aria-label="收起到右侧栏" @click.stop="panel.dock({ open: false })">
            <Icon name="arrow-up" class="h-3.5 w-3.5 rotate-90" />
          </button>
        </template>

        <!-- 栏内展开态：收起只合上弹窗（图标留在栏里）；移出槽位才恢复浮动。 -->
        <template v-else-if="isFlyout">
          <button type="button" class="btn btn-ghost btn-xs btn-square" title="收起" aria-label="收起"
            @click.stop="panel.close()">
            <Icon name="arrow-down" class="h-3.5 w-3.5" />
          </button>
          <button type="button" class="btn btn-ghost btn-xs btn-square"
            title="移出槽位，恢复浮动" aria-label="移出槽位，恢复浮动" @click.stop="panel.undock()">
            <Icon name="arrow-up" class="h-3.5 w-3.5 -rotate-90" />
          </button>
        </template>
      </div>
    </header>

    <div v-if="!isCollapsed" class="flex min-h-0 flex-1 flex-col"
      :class="[scrollable ? 'overflow-y-auto' : 'overflow-hidden', bodyClass]">
      <slot />
    </div>
  </section>
</template>
