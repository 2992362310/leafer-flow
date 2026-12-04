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
    /** 右侧槽弹出宽度。 */
    width?: number;
    /** 浮动形态宽度。 */
    floatWidth?: number;
    /** 浮动形态最大高度。 */
    maxHeight?: string;
    /** 弹出形态是否撑满视口高度。 */
    fillHeight?: boolean;
    /** 是否提供折叠按钮。 */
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
  /** 隐藏"位置"操作（收纳到右侧栏 / 移出槽位 / 收起弹出）。 */
  hideDock?: boolean;
}>(),
  {
    width: 288,
    floatWidth: 288,
    maxHeight: "calc(100vh - 8rem)",
    fillHeight: false,
    collapsible: false,
    collapsedWidth: 0,
    draggable: true,
    panelWidth: 288,
    panelHeight: 360,
    bodyClass: "",
    hideDock: false,
  },
);

const panel = usePanelController(props.panelId, {
  initialPosition: props.initialPosition,
  panelWidth: props.panelWidth,
  panelHeight: props.panelHeight,
});

const mode = panel.mode;
const isFloat = computed(() => mode.value === "float");
const isFlyout = computed(() => mode.value === "flyout");
const isCollapsed = computed(() => panel.isCollapsed.value);

const resolvedTitle = computed(() => props.title ?? panel.meta.value?.label ?? "");
const resolvedIcon = computed(() => (props.icon ?? panel.meta.value?.icon ?? "settings") as IconName);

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

  const collapsed = isCollapsed.value && props.collapsedWidth > 0;
  return {
    position: "fixed",
    left: `${panel.position.value.x}px`,
    top: `${panel.position.value.y}px`,
    width: `${collapsed ? props.collapsedWidth : props.floatWidth}px`,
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
        :class="draggable && isFloat ? 'cursor-move' : ''" @mousedown="handleHeaderMouseDown">
        <div class="flex min-w-0 items-center gap-2">
          <Icon :name="resolvedIcon" class="h-4 w-4 shrink-0 text-base-content/70" />
          <div class="min-w-0">
            <div v-if="!isCollapsed || !collapsedWidth" class="truncate text-xs font-semibold">{{ resolvedTitle }}</div>
            <div v-if="subtitle && (!isCollapsed || !collapsedWidth)" class="truncate text-[10px] text-base-content/55">
              {{ subtitle }}
            </div>
          </div>
        </div>

        <div class="flex shrink-0 items-center gap-1" @mousedown.stop @click.stop>
          <slot name="actions" />

          <!-- 浮动态：让面板从眼前消失只有一条路——收进右侧栏成为固定项。 -->
          <button v-if="!hideDock && isFloat" type="button" class="btn btn-ghost btn-xs btn-square"
            title="收起到右侧栏" aria-label="收起到右侧栏" @click.stop="panel.dock({ open: false })">
            <Icon name="arrow-up" class="h-3.5 w-3.5 rotate-90" />
          </button>

          <!-- 栏内弹出态：收起只是合上弹窗（图标留在栏里），移出槽位才恢复浮动。 -->
          <template v-else-if="!hideDock && isFlyout">
            <button type="button" class="btn btn-ghost btn-xs btn-square" title="收起" aria-label="收起"
              @click.stop="panel.close()">
              <Icon name="arrow-down" class="h-3.5 w-3.5" />
            </button>
            <button type="button" class="btn btn-ghost btn-xs btn-square" title="移出槽位，恢复浮动"
              aria-label="移出槽位，恢复浮动" @click.stop="panel.undock()">
              <Icon name="arrow-up" class="h-3.5 w-3.5 -rotate-90" />
            </button>
          </template>

          <!-- 折叠只对浮动形态有意义：栏内已经是收起态。 -->
          <button v-if="collapsible && isFloat" type="button" class="btn btn-ghost btn-xs btn-square"
            :title="isCollapsed ? '展开' : '折叠'" :aria-label="isCollapsed ? '展开' : '折叠'"
            @click.stop="panel.toggleCollapse(panel.isDragging.value)">
            <Icon :name="isCollapsed ? 'arrow-down' : 'arrow-up'" class="h-3.5 w-3.5" />
          </button>
        </div>
      </header>
    </slot>

    <div v-show="!isCollapsed" class="flex min-h-0 flex-1 flex-col overflow-y-auto" :class="bodyClass">
      <slot />
    </div>
  </section>
</template>
