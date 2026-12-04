<script setup lang="ts">
import { computed } from "vue";
import type { PanelId } from "@leafer-flow/core/api/panel";
import type { IconName } from "../assets/icons";
import { usePanelController } from "../composables/usePanelController";

const props = withDefaults(
  defineProps<{
    panelId: PanelId;
    /** 标题，缺省时取注册元数据里的 label。 */
    title?: string;
    /** 标题下方的副标题。 */
    subtitle?: string;
    /** 图标，缺省时取注册元数据里的 icon。 */
    icon?: IconName;
    /** 栏内 flyout 宽度。 */
    width?: number;
    /** 浮动形态宽度。 */
    floatWidth?: number;
    /** 浮动形态最大高度。 */
    maxHeight?: string;
    /** 弹出形态是否撑满视口高度。 */
    fillHeight?: boolean;
    /** 是否提供折叠按钮（默认浮动形态可折叠）。 */
    collapsible?: boolean;
    /** 折叠后的浮动宽度。 */
    collapsedWidth?: number;
    /** 浮动形态是否可拖拽。 */
    draggable?: boolean;
    /** 首次打开时的默认位置。 */
    initialPosition?: { x: number; y: number };
    panelWidth?: number;
    panelHeight?: number;
    /** 内容区附加样式类。 */
    bodyClass?: string;
    /**
     * 内容区是否允许滚动。
     * 固定尺寸的部件（如缩略图画布）应设为 false，避免几像素误差就冒出滚动条。
     */
    scrollable?: boolean;
  }>(),
  {
    width: 288,
    floatWidth: 288,
    maxHeight: "calc(100vh - 8rem)",
    fillHeight: false,
    collapsible: true,
    collapsedWidth: 0,
    draggable: true,
    panelWidth: 288,
    panelHeight: 360,
    bodyClass: "",
    scrollable: true,
  },
);

const panel = usePanelController(props.panelId, {
  initialPosition: props.initialPosition,
  panelWidth: props.panelWidth,
  panelHeight: props.panelHeight,
});

const { mode, isFloat, isFlyout, isCollapsed } = panel;

const resolvedTitle = computed(() => props.title ?? panel.meta.value?.label ?? "");
const resolvedIcon = computed(() => (props.icon ?? panel.meta.value?.icon ?? "settings") as IconName);

/** 折叠：正文隐藏；配置了 collapsedWidth 的还会把卡片收成窄条。 */
const isNarrow = computed(() => isCollapsed.value && props.collapsedWidth > 0);

const collapsedStyle = computed(() => ({
  width: `${isNarrow.value ? props.collapsedWidth : props.floatWidth}px`,
}));

const rootClass = computed(() => [
  "flex flex-col overflow-hidden border border-base-200/80 bg-base-100/95 shadow-xl backdrop-blur-sm",
  isFloat.value ? "z-20 rounded-xl" : "z-50 rounded-2xl",
]);

const rootStyle = computed(() => {
  if (isFlyout.value) {
    return {
      position: "fixed",
      // 右侧让开收纳栏（两列图标约 80px 宽）。
      right: "5.5rem",
      top: "4rem",
      width: `${props.width}px`,
      maxWidth: "calc(100vw - 6.5rem)",
      height: props.fillHeight ? "calc(100vh - 5rem)" : undefined,
      maxHeight: "calc(100vh - 5rem)",
    } as const;
  }

  return {
    position: "fixed",
    left: `${panel.position.value.x}px`,
    top: `${panel.position.value.y}px`,
    ...collapsedStyle.value,
    maxWidth: "calc(100vw - 2rem)",
    maxHeight: props.maxHeight,
  } as const;
});

function handleHeaderMouseDown(event: MouseEvent) {
  if (!props.draggable || !isFloat.value) return;
  panel.startDrag(event);
}
</script>

<template>
  <section v-if="mode !== 'hidden'" :class="rootClass" :style="rootStyle" @click.stop>
    <slot name="header">
      <header
        class="flex shrink-0 select-none items-center justify-between border-b border-base-200/80 bg-base-200/40 px-3 py-2"
        :class="[draggable && isFloat ? 'cursor-move' : '', isCollapsed ? 'border-b-0' : '']"
        @mousedown="handleHeaderMouseDown">
        <div class="flex min-w-0 items-center gap-2">
          <Icon :name="resolvedIcon" class="h-4 w-4 shrink-0 text-base-content/70" />
          <div class="min-w-0">
            <div class="truncate text-xs font-semibold">{{ resolvedTitle }}</div>
            <div v-if="subtitle && !isCollapsed" class="truncate text-[10px] text-base-content/55">
              {{ subtitle }}
            </div>
          </div>
        </div>

        <div class="flex shrink-0 items-center gap-1" @mousedown.stop @click.stop>
          <slot name="actions" />

          <!-- 浮动态：折叠 / 收起到右侧栏。不提供"关闭"，入口在操作工具里。 -->
          <template v-if="isFloat">
            <button v-if="collapsible" type="button" class="btn btn-ghost btn-xs btn-square"
              :title="isCollapsed ? '展开' : '折叠'" :aria-label="isCollapsed ? '展开' : '折叠'"
              @click.stop="panel.toggleCollapse(panel.isDragging.value)">
              <Icon :name="isCollapsed ? 'arrow-down' : 'arrow-up'" class="h-3.5 w-3.5" />
            </button>
            <button type="button" class="btn btn-ghost btn-xs btn-square"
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
    </slot>

    <div v-if="!isCollapsed" class="flex min-h-0 flex-1 flex-col"
      :class="[scrollable ? 'overflow-y-auto' : 'overflow-hidden', bodyClass]">
      <slot />
    </div>
  </section>
</template>
