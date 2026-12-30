import { ref, onUnmounted } from "vue";

export type DragBoundaryMode = "free" | "clamp" | "snap";

export interface DraggableOptions {
  initialX?: number;
  initialY?: number;
  /** 拖到视口边缘时的策略：自由、仅防出界、吸附到边缘。默认仅防出界。 */
  boundary?: DragBoundaryMode;
  /** 松手时是否按面板高度把 Y 顶回可视区；自适应高度的面板可设为 false 避免吸顶。 */
  clampYOnDragEnd?: boolean;
  /** 右侧固定 UI（如停靠栏）预留宽度，避免浮动面板压到其下方。 */
  rightInset?: number;
  /** 实时读取面板尺寸；缺省时使用 panelWidth / panelHeight。 */
  getPanelSize?: () => { width: number; height: number };
  /** @deprecated 使用 `boundary: "snap"` 代替。 */
  snapToViewport?: boolean;
  snapThreshold?: number;
  panelWidth?: number;
  panelHeight?: number;
  margin?: number;
  onDragEnd?: (position: { x: number; y: number }) => void;
}

function clampValue(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

/** 小于这个位移视为点击抖动，不进入拖拽，避免误吞折叠按钮的点击 */
const DRAG_THRESHOLD_PX = 4;

/**
 * 可组合函数：为浮动面板提供拖拽功能
 */
export function useDraggable(options: DraggableOptions = {}) {
  const boundary = options.boundary ?? (options.snapToViewport ? "snap" : "clamp");
  const snapThreshold = options.snapThreshold ?? 16;
  const panelWidth = options.panelWidth ?? 260;
  const panelHeight = options.panelHeight ?? 320;
  const margin = options.margin ?? 8;
  const rightInset = options.rightInset ?? 0;

  const position = ref({
    x: options.initialX ?? 0,
    y: options.initialY ?? 0,
  });
  const isDragging = ref(false);
  const hasMoved = ref(false);
  const dragOffset = ref({ x: 0, y: 0 });
  let dragOrigin = { x: 0, y: 0 };
  let rafId: number | null = null;
  let pendingPosition: { x: number; y: number } | null = null;

  const flushPendingPosition = () => {
    rafId = null;
    if (!pendingPosition) return;
    position.value = pendingPosition;
    pendingPosition = null;
  };

  const onDrag = (event: MouseEvent) => {
    if (!isDragging.value) return;
    if (!hasMoved.value) {
      const dx = Math.abs(event.clientX - dragOrigin.x);
      const dy = Math.abs(event.clientY - dragOrigin.y);
      if (dx < DRAG_THRESHOLD_PX && dy < DRAG_THRESHOLD_PX) return;
      hasMoved.value = true;
    }
    pendingPosition = {
      x: event.clientX - dragOffset.value.x,
      y: event.clientY - dragOffset.value.y,
    };
    if (rafId === null) {
      rafId = window.requestAnimationFrame(flushPendingPosition);
    }
  };

  /** Axis "x" corrects only horizontal overlap (e.g. dock rail) without moving the panel vertically. */
  const clampToViewport = (axis: "both" | "x" = "both") => {
    if (boundary === "free") return;

    const size = options.getPanelSize?.() ?? { width: panelWidth, height: panelHeight };
    const maxX = Math.max(margin, window.innerWidth - size.width - rightInset - margin);
    const maxY = Math.max(margin, window.innerHeight - size.height - margin);
    let nextX = clampValue(position.value.x, margin, maxX);
    let nextY = axis === "x" ? position.value.y : clampValue(position.value.y, margin, maxY);

    if (boundary === "snap") {
      if (Math.abs(nextX - margin) <= snapThreshold) nextX = margin;
      if (Math.abs(nextX - maxX) <= snapThreshold) nextX = maxX;
      if (axis === "both") {
        if (Math.abs(nextY - margin) <= snapThreshold) nextY = margin;
        if (Math.abs(nextY - maxY) <= snapThreshold) nextY = maxY;
      }
    }

    if (nextX !== position.value.x || nextY !== position.value.y) {
      position.value = { x: nextX, y: nextY };
    }
  };

  const applyBoundary = () => {
    if (!hasMoved.value) return;
    clampToViewport(options.clampYOnDragEnd === false ? "x" : "both");
  };

  const stopDrag = () => {
    isDragging.value = false;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      flushPendingPosition();
    }
    applyBoundary();
    if (hasMoved.value) options.onDragEnd?.(position.value);
    document.removeEventListener("mousemove", onDrag);
    document.removeEventListener("mouseup", stopDrag);
    // A drag released outside the panel fires no click, so `hasMoved` would
    // otherwise swallow the next collapse/expand click. Clear it after the
    // current click dispatch window.
    if (hasMoved.value && typeof window.setTimeout === "function") {
      window.setTimeout(() => { hasMoved.value = false; }, 0);
    }
  };

  const startDrag = (event: MouseEvent) => {
    isDragging.value = true;
    hasMoved.value = false;
    dragOrigin = { x: event.clientX, y: event.clientY };
    dragOffset.value = {
      x: event.clientX - position.value.x,
      y: event.clientY - position.value.y,
    };

    document.addEventListener("mousemove", onDrag);
    document.addEventListener("mouseup", stopDrag);
    event.preventDefault();
  };

  /** 在拖拽元素自身的 click 处理里调用：只消费本次拖拽标记，避免残留状态吞掉后续点击 */
  const consumeDrag = () => {
    const moved = hasMoved.value;
    hasMoved.value = false;
    return moved;
  };

  onUnmounted(() => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
    }
    document.removeEventListener("mousemove", onDrag);
    document.removeEventListener("mouseup", stopDrag);
  });

  return {
    position,
    isDragging,
    hasMoved,
    startDrag,
    stopDrag,
    consumeDrag,
    clampToViewport,
  };
}

/**
 * 可组合函数：为浮动面板提供折叠功能
 */
export function useCollapsible(initialCollapsed = false) {
  const isCollapsed = ref(initialCollapsed);

  const toggleCollapse = (wasDragged: boolean = false) => {
    if (wasDragged) return;
    isCollapsed.value = !isCollapsed.value;
  };

  return {
    isCollapsed,
    toggleCollapse,
  };
}
