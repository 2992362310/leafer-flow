import { computed, inject, provide, ref, shallowRef, type InjectionKey } from "vue";
import type { PanelId, PanelMode, PanelPlacement } from "@leafer-flow/core/api/panel";

export interface PanelMeta {
  id: PanelId;
  label: string;
  icon: string;
}

export interface PanelPosition {
  x: number;
  y: number;
}

/** 操作工具面板：固定停靠在右侧栏，且永远排在第一位。 */
export const ACTION_BAR_PANEL_ID = "action-bar";

/** 右侧停靠栏占用的水平空间（含外边距），浮动面板拖拽/释放时必须让开。 */
export const DOCK_RAIL_INSET = 96;

/** 由面板注册表派生的入口使用这个命令前缀，UI 直接转成 togglePanel。 */
export const PANEL_COMMAND_PREFIX = "panel:";

const PLACEMENT_KEY = "leafer-flow-panel-placement";
const RAIL_ORDER_KEY = "leafer-flow-panel-rail-order";
const EXPANDED_KEY = "leafer-flow-panel-expanded";
const COLLAPSED_KEY = "leafer-flow-panel-collapsed";
const POSITION_KEY = "leafer-flow-panel-positions";
/** 旧版本的「已停靠面板列表」，只用于一次迁移。 */
const LEGACY_DOCKED_KEY = "leafer-flow-docked-panels";
const LEGACY_HIDDEN_FLOAT_KEY = "leafer-flow-hidden-float-panels";

/** 旧版本每个面板一个位置键，迁移进统一位置表。 */
const LEGACY_POSITION_KEYS: Record<string, string> = {
  "action-bar": "leafer-flow-action-bar-position",
  "status-bar": "leafer-flow-status-bar-position",
  "event-log": "leafer-flow-event-log-position",
  "shape-library": "leafer-flow-shape-library-position",
};

const basePanelMeta: Record<PanelId, PanelMeta> = {
  "shape-library": { id: "shape-library", label: "图形库", icon: "shapes" },
  "property-panel": { id: "property-panel", label: "属性", icon: "sliders" },
  "layer-panel": { id: "layer-panel", label: "元素", icon: "layer" },
  "action-bar": { id: ACTION_BAR_PANEL_ID, label: "操作工具", icon: "toolbar" },
  "event-log": { id: "event-log", label: "事件日志", icon: "activity" },
  "status-bar": { id: "status-bar", label: "状态信息", icon: "info" },
};

/** 宿主面板在收纳栏里的固定顺序（操作工具永远在最前）。 */
const basePanelOrder: PanelId[] = Object.keys(basePanelMeta);

/**
 * 首次打开时的默认位置。
 * 操作工具固定停靠在右侧栏并直接展开，其余面板按原有习惯浮动或收起。
 */
const DEFAULT_PLACEMENT: Record<PanelId, PanelPlacement> = {
  "action-bar": "rail",
  "property-panel": "float",
  "layer-panel": "float",
  "status-bar": "float",
  "shape-library": "closed",
  "event-log": "closed",
};

const DEFAULT_EXPANDED: PanelId[] = [ACTION_BAR_PANEL_ID];

/**
 * 面板状态机：位置（float / rail / closed）与展开度两个正交维度。
 *
 * - `float`：画布上的浮动卡片，可拖动、可折叠成条。
 * - `rail`：停靠在右侧固定栏里，展开时以 flyout 弹出，收起时只留图标。
 * - `closed`：不在画面上，入口在「操作工具 → 面板」和右侧栏未打开区，随时可再打开。
 *
 * 操作工具默认停在 rail 且排在栏首位，但仍可折叠、收起、移出槽位或关闭；关闭后可从右侧栏未打开区恢复。
 */
export function createPanelDock() {
  const panelMetaMap = shallowRef(new Map(Object.entries(basePanelMeta)));
  const placements = ref<Record<PanelId, PanelPlacement>>({});
  const railOrder = ref<PanelId[]>([]);
  const expandedIds = ref<PanelId[]>([]);
  const collapsedIds = ref<PanelId[]>([]);
  const positions = ref<Record<PanelId, PanelPosition>>({});
  let initialized = false;

  function isPanelId(value: string): value is PanelId {
    return typeof value === "string" && value.trim().length > 0;
  }

  function readJson<T>(key: string, fallback: T): T {
    if (typeof window === "undefined") return fallback;
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw) as T;
      return parsed ?? fallback;
    } catch (error) {
      console.warn(`读取面板状态失败: ${key}`, error);
      return fallback;
    }
  }

  function writeJson(key: string, value: unknown) {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn(`保存面板状态失败: ${key}`, error);
    }
  }

  function placementOf(id: PanelId): PanelPlacement {
    return placements.value[id] ?? "closed";
  }

  function isPinnedPanel(id: PanelId) {
    return id === ACTION_BAR_PANEL_ID;
  }

  /**
   * 收纳栏顺序：操作工具在栏内时永远第一，其余按用户拖拽顺序。
   * 这只是一条排序偏好，不限制它被移出栏外。
   */
  function normalizeRailOrder(ids: PanelId[]): PanelId[] {
    if (!ids.includes(ACTION_BAR_PANEL_ID)) return [...ids];
    return [ACTION_BAR_PANEL_ID, ...ids.filter((id) => id !== ACTION_BAR_PANEL_ID)];
  }

  function setPlacement(id: PanelId, placement: PanelPlacement) {
    if (placementOf(id) === placement) return;
    placements.value = { ...placements.value, [id]: placement };
    if (placement === "rail" && !railOrder.value.includes(id)) {
      railOrder.value = normalizeRailOrder([...railOrder.value, id]);
      persistRailOrder();
    }
    persistPlacement();
  }

  function ensureInitialized() {
    if (initialized) return;
    initialized = true;
    if (typeof window === "undefined") return;

    placements.value = { ...DEFAULT_PLACEMENT };
    const storedPlacement = readJson<Record<string, PanelPlacement>>(PLACEMENT_KEY, {});
    let migrated = false;

    // 旧版本的「已停靠面板列表」直接当作 rail 位置，避免用户布局丢失。
    const legacyDocked = readJson<unknown>(LEGACY_DOCKED_KEY, null);
    if (!Object.keys(storedPlacement ?? {}).length && Array.isArray(legacyDocked)) {
      for (const id of legacyDocked) {
        if (typeof id === "string" && isPanelId(id)) placements.value[id] = "rail";
      }
      migrated = true;
    }

    for (const [id, placement] of Object.entries(storedPlacement ?? {})) {
      if (!isPanelId(id)) continue;
      if (placement !== "float" && placement !== "rail" && placement !== "closed") continue;
      placements.value[id] = placement;
    }

    // 操作工具默认停靠在栏里，但用户把它移出后要尊重这个选择。
    if (placements.value[ACTION_BAR_PANEL_ID] === undefined) {
      placements.value[ACTION_BAR_PANEL_ID] = "rail";
    }

    const rail = Object.entries(placements.value)
      .filter(([, placement]) => placement === "rail")
      .map(([id]) => id);
    const storedOrder = readJson<unknown>(RAIL_ORDER_KEY, null);
    railOrder.value = normalizeRailOrder(
      (Array.isArray(storedOrder) ? storedOrder.filter((id): id is PanelId => typeof id === "string" && isPanelId(id)) : rail)
        .filter((id) => rail.includes(id)),
    );

    const expanded = readJson<unknown>(EXPANDED_KEY, DEFAULT_EXPANDED);
    expandedIds.value = Array.isArray(expanded) ? expanded.filter(isPanelId) : [...DEFAULT_EXPANDED];

    // 旧版本用「隐藏的浮动面板」表示关闭，迁移成 closed。
    const legacyHidden = readJson<unknown>(LEGACY_HIDDEN_FLOAT_KEY, null);
    if (Array.isArray(legacyHidden)) {
      for (const id of legacyHidden) {
        if (typeof id === "string" && isPanelId(id) && placementOf(id) === "float") {
          placements.value[id] = "closed";
        }
      }
      migrated = true;
    }

    const collapsed = readJson<unknown>(COLLAPSED_KEY, []);
    collapsedIds.value = Array.isArray(collapsed) ? collapsed.filter(isPanelId) : [];

    positions.value = readPositions();

    if (migrated) persistPlacement();
  }

  function readPositions(): Record<PanelId, PanelPosition> {
    const stored = readJson<Record<string, PanelPosition>>(POSITION_KEY, {});
    const next: Record<PanelId, PanelPosition> = {};

    for (const [id, position] of Object.entries(stored ?? {})) {
      if (!isPanelId(id)) continue;
      if (!position || typeof position.x !== "number" || typeof position.y !== "number") continue;
      next[id] = { x: position.x, y: position.y };
    }

    // One-time migration from the legacy per-panel position keys.
    for (const [id, legacyKey] of Object.entries(LEGACY_POSITION_KEYS)) {
      if (next[id]) continue;
      const legacy = readJson<PanelPosition | null>(legacyKey, null);
      if (legacy && typeof legacy.x === "number" && typeof legacy.y === "number") {
        next[id] = { x: legacy.x, y: legacy.y };
      }
    }

    return next;
  }

  function persistPlacement() {
    writeJson(PLACEMENT_KEY, placements.value);
  }

  function persistRailOrder() {
    writeJson(RAIL_ORDER_KEY, railOrder.value);
  }

  function persistExpanded() {
    writeJson(EXPANDED_KEY, expandedIds.value);
  }

  function persistCollapsed() {
    writeJson(COLLAPSED_KEY, collapsedIds.value);
  }

  function persistPositions() {
    writeJson(POSITION_KEY, positions.value);
  }

  ensureInitialized();

  /** 收纳栏里显示的面板，操作工具固定第一。 */
  const dockedPanels = computed(() => normalizeRailOrder(railOrder.value)
    .filter((id) => placementOf(id) === "rail")
    .flatMap((id) => {
      const meta = panelMetaMap.value.get(id);
      return meta ? [meta] : [];
    }));

  /** 所有已注册的面板（宿主 + 插件），供「操作工具 → 面板」列出全部入口。 */
  const availablePanels = computed<PanelMeta[]>(() => {
    const registered = [...panelMetaMap.value.values()]
      .filter((meta) => !basePanelOrder.includes(meta.id));
    return [
      ...basePanelOrder.map((id) => panelMetaMap.value.get(id)).filter((meta): meta is PanelMeta => Boolean(meta)),
      ...registered,
    ];
  });

  function syncPanels(panels: PanelMeta[]) {
    // 面板元数据以注册处为准，`basePanelMeta` 只做兜底与默认顺序。
    const next = new Map(Object.entries(basePanelMeta));
    for (const panel of panels) next.set(panel.id, panel);
    const removed = new Set([...panelMetaMap.value.keys()].filter((id) => !next.has(id)));
    panelMetaMap.value = next;

    const known = new Set(next.keys());
    const nextPlacement = { ...placements.value };
    let placementChanged = false;
    for (const id of removed) {
      if (nextPlacement[id] !== undefined) {
        delete nextPlacement[id];
        placementChanged = true;
      }
    }
    for (const panel of panels) {
      if (nextPlacement[panel.id] === undefined) {
        nextPlacement[panel.id] = DEFAULT_PLACEMENT[panel.id] ?? "closed";
        placementChanged = true;
      }
    }
    if (nextPlacement[ACTION_BAR_PANEL_ID] === undefined) {
      nextPlacement[ACTION_BAR_PANEL_ID] = DEFAULT_PLACEMENT[ACTION_BAR_PANEL_ID];
      placementChanged = true;
    }
    if (placementChanged) {
      placements.value = nextPlacement;
      persistPlacement();
    }

    const railIds = Object.entries(nextPlacement)
      .filter(([, placement]) => placement === "rail")
      .map(([id]) => id);
    const nextOrder = normalizeRailOrder(railOrder.value.filter((id) => railIds.includes(id)));
    for (const id of railIds) if (!nextOrder.includes(id)) nextOrder.push(id);
    if (nextOrder.length !== railOrder.value.length || nextOrder.some((id, i) => id !== railOrder.value[i])) {
      railOrder.value = nextOrder;
      persistRailOrder();
    }

    const nextExpanded = expandedIds.value.filter((id) => known.has(id));
    if (nextExpanded.length !== expandedIds.value.length) {
      expandedIds.value = nextExpanded;
      persistExpanded();
    }
    const nextCollapsed = collapsedIds.value.filter((id) => known.has(id));
    if (nextCollapsed.length !== collapsedIds.value.length) {
      collapsedIds.value = nextCollapsed;
      persistCollapsed();
    }
  }

  function getPanelMeta(id: PanelId) {
    return panelMetaMap.value.get(id) ?? null;
  }

  function getPanelPlacement(id: PanelId): PanelPlacement {
    return placementOf(id);
  }

  /**
   * 是否为「主面板」（当前即操作工具）。
   * 只影响两件事：默认停靠在栏里、在栏内时排在第一位。
   * 用户仍然可以折叠、收起、移出槽位或关闭它。
   */
  function isPanelPinned(id: PanelId) {
    return isPinnedPanel(id);
  }

  function isPanelDocked(id: PanelId) {
    return placementOf(id) === "rail";
  }

  function isPanelFloating(id: PanelId) {
    return placementOf(id) === "float";
  }

  /** 面板内容当前是否可见（浮动态或栏内展开态）。 */
  function isPanelVisible(id: PanelId) {
    const placement = placementOf(id);
    if (placement === "float") return true;
    if (placement === "rail") return expandedIds.value.includes(id);
    return false;
  }

  /** 停靠到右侧栏：`open` 默认 true，直接以 flyout 弹出。 */
  function dockPanel(id: PanelId, options: { open?: boolean } = {}) {
    if (!panelMetaMap.value.has(id)) return false;
    setPlacement(id, "rail");
    if (options.open !== false) setExpanded(id, true);
    return true;
  }

  /** 移出右侧栏：恢复为浮动形态并保持展开。 */
  function undockPanel(id: PanelId) {
    if (placementOf(id) !== "rail") return;
    setExpanded(id, false);
    setCollapsed(id, false);
    setPlacement(id, "float");
  }

  /** 栏内拖拽排序；操作工具参与排序时会自动回到首位（见 `normalizeRailOrder`）。 */
  function moveDockedPanel(sourceId: PanelId, targetId: PanelId) {
    if (sourceId === targetId) return;
    const sourceIndex = railOrder.value.indexOf(sourceId);
    const targetIndex = railOrder.value.indexOf(targetId);
    if (sourceIndex < 0 || targetIndex < 0) return;

    const next = [...railOrder.value];
    const [moved] = next.splice(sourceIndex, 1);
    next.splice(targetIndex, 0, moved);
    railOrder.value = normalizeRailOrder(next);
    persistRailOrder();
  }

  function setExpanded(id: PanelId, expanded: boolean) {
    const next = expandedIds.value.filter((item) => item !== id);
    if (expanded) next.push(id);
    if (next.length === expandedIds.value.length && next.every((item, i) => item === expandedIds.value[i])) return;
    expandedIds.value = next;
    persistExpanded();
  }

  function isExpanded(id: PanelId) {
    if (placementOf(id) === "float") return !collapsedIds.value.includes(id);
    return expandedIds.value.includes(id);
  }

  function isCollapsed(id: PanelId) {
    return collapsedIds.value.includes(id);
  }

  function setCollapsed(id: PanelId, collapsed: boolean) {
    const next = collapsedIds.value.filter((item) => item !== id);
    if (collapsed) next.push(id);
    if (next.length === collapsedIds.value.length && next.every((item, i) => item === collapsedIds.value[i])) return;
    collapsedIds.value = next;
    persistCollapsed();
  }

  function toggleCollapsed(id: PanelId) {
    setCollapsed(id, !isCollapsed(id));
  }

  function getPanelPosition(id: PanelId): PanelPosition | null {
    return positions.value[id] ?? null;
  }

  function setPanelPosition(id: PanelId, position: PanelPosition) {
    positions.value = { ...positions.value, [id]: { x: position.x, y: position.y } };
    persistPositions();
  }

  function getPanelMode(id: PanelId): PanelMode {
    const placement = placementOf(id);
    if (placement === "float") return "float";
    if (placement === "rail") return expandedIds.value.includes(id) ? "flyout" : "hidden";
    return "hidden";
  }

  /** 打开面板：栏内面板展开 flyout，收起/关闭的面板恢复成浮动卡片。 */
  function openPanel(id: PanelId) {
    if (placementOf(id) === "rail") {
      setExpanded(id, true);
      return;
    }
    setCollapsed(id, false);
    setPlacement(id, "float");
  }

  /**
   * 关闭面板：
   * - 栏内：收起 flyout，图标仍留在栏里，随时可以再展开。
   * - 浮动：移出画面；入口在「操作工具 → 面板」里，不会丢失。
   */
  function closePanel(id: PanelId) {
    if (placementOf(id) === "rail") {
      setExpanded(id, false);
      return;
    }
    setPlacement(id, "closed");
  }

  /** 切换面板：当前可见则关闭，不可见则打开。 */
  function togglePanel(id: PanelId) {
    if (isPanelVisible(id)) closePanel(id);
    else openPanel(id);
  }

  return {
    dockedPanels,
    availablePanels,
    syncPanels,
    getPanelMeta,
    getPanelPlacement,
    isPanelPinned,
    isPanelDocked,
    isPanelFloating,
    isPanelVisible,
    isExpanded,
    setExpanded,
    dockPanel,
    undockPanel,
    moveDockedPanel,
    openPanel,
    closePanel,
    togglePanel,
    isCollapsed,
    setCollapsed,
    toggleCollapsed,
    getPanelPosition,
    setPanelPosition,
    getPanelMode,
  };
}

const PANEL_DOCK_KEY: InjectionKey<ReturnType<typeof createPanelDock>> = Symbol("panel-dock");

export function providePanelDock() {
  const dock = createPanelDock();
  provide(PANEL_DOCK_KEY, dock);
  return dock;
}

export function usePanelDock() {
  const dock = inject(PANEL_DOCK_KEY);
  if (!dock) throw new Error("usePanelDock requires an editor panel dock provider");
  return dock;
}

/** 返回面板当前渲染模式：float（浮动）| flyout（槽位弹出）| hidden（已收起，不渲染） */
export function usePanelMode(id: PanelId) {
  const dock = usePanelDock();
  return computed((): PanelMode => dock.getPanelMode(id));
}
