import { computed, ref, watch } from "vue";
import type { PanelId, PanelMode } from "@leafer-flow/core/api/panel";
import { useDraggable } from "./useDraggable";
import { usePanelDock } from "./usePanelDock";

export interface PanelControllerOptions {
  /** 首次打开时的默认位置（用户已保存的位置优先）。 */
  initialPosition?: { x: number; y: number };
  /** 拖拽吸附用的面板尺寸。 */
  panelWidth?: number;
  panelHeight?: number;
  /** 关闭视口边缘吸附。 */
  snapToViewport?: boolean;
}

/**
 * 面板统一控制器：把模式、位置、折叠、收纳动作收敛到一处。
 * 面板组件只读 mode / isCollapsed，其余动作通过这里的方法触发。
 */
export function usePanelController(panelId: PanelId, options: PanelControllerOptions = {}) {
  const dock = usePanelDock();

  const saved = dock.getPanelPosition(panelId);
  const initial = saved ?? options.initialPosition ?? { x: 24, y: 96 };

  const { position, isDragging, startDrag, consumeDrag } = useDraggable({
    initialX: initial.x,
    initialY: initial.y,
    snapToViewport: options.snapToViewport ?? true,
    snapThreshold: 16,
    panelWidth: options.panelWidth ?? 288,
    panelHeight: options.panelHeight ?? 360,
    margin: 8,
    onDragEnd: (next) => dock.setPanelPosition(panelId, next),
  });

  const mode = computed<PanelMode>(() => dock.getPanelMode(panelId));
  const isDocked = computed(() => dock.isPanelDocked(panelId));
  const meta = computed(() => dock.getPanelMeta(panelId));

  const isCollapsed = ref(dock.isCollapsed(panelId));
  watch(isCollapsed, (collapsed) => dock.setCollapsed(panelId, collapsed), { immediate: true });

  /** 折叠切换；拖拽结束时的点击不应触发折叠。 */
  function toggleCollapse(wasDragged = false) {
    if (wasDragged) return;
    isCollapsed.value = !isCollapsed.value;
  }

  return {
    panelId,
    mode,
    isDocked,
    meta,
    position,
    isDragging,
    isCollapsed,
    startDrag,
    consumeDrag,
    toggleCollapse,
    open: () => dock.openPanel(panelId),
    close: () => dock.closePanel(panelId),
    toggle: () => dock.togglePanel(panelId),
    dock: (dockOptions?: { open?: boolean }) => dock.dockPanel(panelId, dockOptions),
    undock: () => dock.undockPanel(panelId),
  };
}
