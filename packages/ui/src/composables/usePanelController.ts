import { computed, watch } from "vue";
import type { PanelId, PanelMode, PanelPlacement } from "@leafer-flow/core/api/panel";
import { useDraggable, type DragBoundaryMode } from "./useDraggable";
import { usePanelDock } from "./usePanelDock";

export interface PanelControllerOptions {
  /** 首次打开时的默认位置（用户已保存的位置优先）。 */
  initialPosition?: { x: number; y: number };
  /** 拖拽边界计算用的面板尺寸。 */
  panelWidth?: number;
  panelHeight?: number;
  /** 浮动面板拖到视口边缘时的策略，默认仅防止出界。 */
  boundary?: DragBoundaryMode;
  /** 右侧固定 UI（停靠栏）预留宽度。 */
  rightInset?: number;
  /** 实时读取面板尺寸，用于更准确的边界保护。 */
  getPanelSize?: () => { width: number; height: number };
  /** @deprecated 使用 `boundary: "snap"` 代替。 */
  snapToViewport?: boolean;
}

/**
 * 面板统一控制器：把位置、展开度、折叠、收纳动作收敛到一处。
 * 面板组件只读 mode / placement / isCollapsed，其余动作通过这里的方法触发。
 */
export function usePanelController(panelId: PanelId, options: PanelControllerOptions = {}) {
  const dock = usePanelDock();

  const saved = dock.getPanelPosition(panelId);
  const initial = saved ?? options.initialPosition ?? { x: 24, y: 96 };

  const { position, isDragging, startDrag, consumeDrag, clampToViewport } = useDraggable({
    initialX: initial.x,
    initialY: initial.y,
    boundary: options.boundary ?? (options.snapToViewport ? "snap" : "clamp"),
    // PanelShell caps float height by the current top position, so dragging a
    // tall panel down must not snap it back to the top edge.
    clampYOnDragEnd: false,
    rightInset: options.rightInset ?? 0,
    getPanelSize: options.getPanelSize,
    snapThreshold: 16,
    panelWidth: options.panelWidth ?? 288,
    panelHeight: options.panelHeight ?? 360,
    margin: 8,
    onDragEnd: (next) => dock.setPanelPosition(panelId, next),
  });

  const mode = computed<PanelMode>(() => dock.getPanelMode(panelId));
  const placement = computed<PanelPlacement>(() => dock.getPanelPlacement(panelId));

  // 旧版本保存的位置可能压到停靠栏；初始化与从栏内释放时各校正一次。
  if (options.rightInset) clampToViewport("x");
  watch(placement, (next, previous) => {
    if (previous === "rail" && next === "float") clampToViewport("x");
  });
  const meta = computed(() => dock.getPanelMeta(panelId));
  const isFloat = computed(() => placement.value === "float");
  const isFlyout = computed(() => placement.value === "rail" && mode.value === "flyout");
  const isDocked = computed(() => placement.value === "rail");
  const isPinned = computed(() => dock.isPanelPinned(panelId));
  const isVisible = computed(() => dock.isPanelVisible(panelId));

  /** 折叠态（仅浮动态有意义）：标题栏保留、正文隐藏。 */
  const isCollapsed = computed(() => isFloat.value && dock.isCollapsed(panelId));

  // 折叠/展开会改变实际尺寸，重新校正边界，避免展开后压到停靠栏或越界。
  watch(isCollapsed, () => clampToViewport("x"));

  /** 折叠切换；拖拽结束时的点击不应触发折叠。 */
  function toggleCollapse(wasDragged = false) {
    if (wasDragged || !isFloat.value) return;
    dock.toggleCollapsed(panelId);
  }

  /** 浮动 → 栏内：默认直接展开成 flyout。 */
  function dockToRail(dockOptions?: { open?: boolean }) {
    return dock.dockPanel(panelId, dockOptions);
  }

  /** 栏内 → 浮动：保留当前位置与展开态。 */
  function undock() {
    dock.undockPanel(panelId);
  }

  return {
    panelId,
    mode,
    placement,
    meta,
    position,
    isDragging,
    isCollapsed,
    isFloat,
    isFlyout,
    isDocked,
    isPinned,
    isVisible,
    startDrag,
    consumeDrag,
    toggleCollapse,
    open: () => dock.openPanel(panelId),
    close: () => dock.closePanel(panelId),
    toggle: () => dock.togglePanel(panelId),
    dock: dockToRail,
    undock,
  };
}
