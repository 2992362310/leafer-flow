import { computed, inject, provide, ref, shallowRef, type InjectionKey } from "vue";
import type { PanelId, PanelMode } from "@leafer-flow/core/api/panel";

export interface PanelMeta {
  id: PanelId;
  label: string;
  icon: string;
}

export interface PanelPosition {
  x: number;
  y: number;
}

const STORAGE_KEY = "leafer-flow-docked-panels";
const HIDDEN_FLOAT_KEY = "leafer-flow-hidden-float-panels";
const COLLAPSED_KEY = "leafer-flow-collapsed-panels";
const POSITION_KEY = "leafer-flow-panel-positions";

/** Legacy per-panel position keys, migrated into the unified position store. */
const LEGACY_POSITION_KEYS: Record<string, string> = {
  "action-bar": "leafer-flow-action-bar-position",
  "status-bar": "leafer-flow-status-bar-position",
  "event-log": "leafer-flow-event-log-position",
  "shape-library": "leafer-flow-shape-library-position",
};

const basePanelMeta: Record<PanelId, PanelMeta> = {
  "shape-library": { id: "shape-library", label: "图形库", icon: "shapes" },
  "property-panel": { id: "property-panel", label: "属性", icon: "sliders" },
  "layer-panel": { id: "layer-panel", label: "图层", icon: "layer" },
  "action-bar": { id: "action-bar", label: "操作工具", icon: "toolbar" },
  "event-log": { id: "event-log", label: "事件日志", icon: "activity" },
  "status-bar": { id: "status-bar", label: "状态信息", icon: "info" },
};

/** 宿主面板在收纳栏里的固定顺序。 */
const basePanelOrder: PanelId[] = Object.keys(basePanelMeta);

/**
 * 面板状态机：float（浮动）/ flyout（右侧槽弹出）/ hidden（不渲染）。
 * 所有面板的显隐、收纳、折叠与位置都由这里统一持有。
 */
export function createPanelDock() {
  const panelMetaMap = shallowRef(new Map(Object.entries(basePanelMeta)));
  const dockedIds = ref<PanelId[]>([]);
  const hiddenFloatIds = ref<PanelId[]>([]);
  const collapsedIds = ref<PanelId[]>([]);
  const positions = ref<Record<PanelId, PanelPosition>>({});
  const activeFlyoutId = ref<PanelId | null>(null);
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

  function ensureInitialized() {
    if (initialized) return;
    initialized = true;
    if (typeof window === "undefined") return;

    const parsed = readJson<unknown>(STORAGE_KEY, []);
    if (Array.isArray(parsed)) {
      const filtered = parsed.filter((id): id is PanelId => typeof id === "string" && isPanelId(id));
      dockedIds.value = normalizeDockedIds(filtered);
      if (dockedIds.value.length !== parsed.length
        || dockedIds.value.some((id, index) => id !== parsed[index])) persist();
    } else {
      dockedIds.value = [];
      persist();
    }

    const hidden = readJson<unknown>(HIDDEN_FLOAT_KEY, ["shape-library"]);
    hiddenFloatIds.value = Array.isArray(hidden) ? hidden.filter(isPanelId) : ["shape-library"];
    if (!Array.isArray(hidden)) persistHiddenFloats();

    const collapsed = readJson<unknown>(COLLAPSED_KEY, []);
    collapsedIds.value = Array.isArray(collapsed) ? collapsed.filter(isPanelId) : [];

    positions.value = readPositions();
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

  function persist() {
    writeJson(STORAGE_KEY, dockedIds.value);
  }

  function persistHiddenFloats() {
    writeJson(HIDDEN_FLOAT_KEY, hiddenFloatIds.value);
  }

  function persistCollapsed() {
    writeJson(COLLAPSED_KEY, collapsedIds.value);
  }

  function persistPositions() {
    writeJson(POSITION_KEY, positions.value);
  }

  ensureInitialized();

  function normalizeDockedIds(ids: PanelId[]) {
    if (!ids.includes("action-bar")) return ids;
    return ["action-bar", ...ids.filter((id) => id !== "action-bar")];
  }

  const dockedPanels = computed(() => normalizeDockedIds(dockedIds.value).flatMap((id) => {
    const meta = panelMetaMap.value.get(id);
    return meta ? [meta] : [];
  }));

  /**
   * 收纳栏展示的全部面板：宿主面板在前，插件面板按注册顺序在后。
   * 未打开的面板也列出来，这样任何面板都能从收纳栏直接调出，
   * 不会因为缺少入口而再也找不回来。
   */
  const availablePanels = computed<PanelMeta[]>(() => {
    const registered = [...panelMetaMap.value.values()]
      .filter((meta) => !basePanelOrder.includes(meta.id));
    const ordered = [
      ...basePanelOrder.map((id) => panelMetaMap.value.get(id)).filter((meta): meta is PanelMeta => Boolean(meta)),
      ...registered,
    ];
    return ordered;
  });

  function syncPanels(panels: PanelMeta[]) {
    const next = new Map(Object.entries(basePanelMeta));
    for (const panel of panels) next.set(panel.id, panel);
    const removed = new Set([...panelMetaMap.value.keys()].filter((id) => !next.has(id)));
    panelMetaMap.value = next;

    const nextHidden = hiddenFloatIds.value.filter((id) => !removed.has(id));
    for (const panel of panels) {
      if (!isPanelDocked(panel.id) && !nextHidden.includes(panel.id)) nextHidden.push(panel.id);
    }
    if (nextHidden.length !== hiddenFloatIds.value.length
      || nextHidden.some((id, index) => id !== hiddenFloatIds.value[index])) {
      hiddenFloatIds.value = nextHidden;
      persistHiddenFloats();
    }

    if (removed.size) {
      dockedIds.value = normalizeDockedIds(dockedIds.value.filter((id) => !removed.has(id)));
      if (activeFlyoutId.value && removed.has(activeFlyoutId.value)) activeFlyoutId.value = null;
      persist();
    }
  }

  function getPanelMeta(id: PanelId) {
    return panelMetaMap.value.get(id) ?? null;
  }

  function isPanelDocked(id: PanelId) {
    return dockedIds.value.includes(id);
  }

  /**
   * 收纳到右侧槽：面板进入停靠列表，成为右侧栏里的固定项。
   * 默认立即以 flyout 弹出，用户能看到它被收去哪里；`open: false` 只固定不展开。
   * @returns 是否成功收纳（面板未注册时返回 false）。
   */
  function dockPanel(id: PanelId, options: { open?: boolean } = {}) {
    if (!panelMetaMap.value.has(id)) return false;
    if (!isPanelDocked(id)) {
      dockedIds.value = normalizeDockedIds([...dockedIds.value, id]);
      setFloatHidden(id, false);
      persist();
    }
    if (options.open !== false) activeFlyoutId.value = id;
    return true;
  }

  /** 移出右侧槽：恢复为浮动形态并保持可见。 */
  function undockPanel(id: PanelId) {
    if (!isPanelDocked(id)) return;
    dockedIds.value = dockedIds.value.filter((item) => item !== id);
    if (activeFlyoutId.value === id) activeFlyoutId.value = null;
    setFloatHidden(id, false);
    persist();
  }

  function moveDockedPanel(sourceId: PanelId, targetId: PanelId) {
    if (sourceId === targetId) return;
    const sourceIndex = dockedIds.value.indexOf(sourceId);
    const targetIndex = dockedIds.value.indexOf(targetId);
    if (sourceIndex < 0 || targetIndex < 0) return;

    const next = [...dockedIds.value];
    const [moved] = next.splice(sourceIndex, 1);
    next.splice(targetIndex, 0, moved);
    dockedIds.value = normalizeDockedIds(next);
    persist();
  }

  function isFloatHidden(id: PanelId) {
    return hiddenFloatIds.value.includes(id);
  }

  function setFloatHidden(id: PanelId, hidden: boolean) {
    const next = hiddenFloatIds.value.filter((item) => item !== id);
    if (hidden) next.push(id);
    if (next.length === hiddenFloatIds.value.length && next.every((item, index) => item === hiddenFloatIds.value[index])) {
      return;
    }
    hiddenFloatIds.value = next;
    persistHiddenFloats();
  }

  function closeFlyout() {
    activeFlyoutId.value = null;
  }

  function isFlyoutOpen(id: PanelId) {
    return activeFlyoutId.value === id;
  }

  /** 打开面板：停靠面板以 flyout 打开，浮动面板恢复浮动形态。 */
  function openPanel(id: PanelId) {
    if (isPanelDocked(id)) {
      activeFlyoutId.value = id;
      return;
    }
    setFloatHidden(id, false);
  }

  /**
   * 关闭面板：面板不会凭空消失。
   * - 已在右侧槽：收起 flyout，图标仍留在栏里，随时可以再展开。
   * - 还在浮动：收进右侧栏成为固定项，图标留在栏里，随时可以再点开。
   */
  function closePanel(id: PanelId) {
    if (isPanelDocked(id)) {
      if (activeFlyoutId.value === id) activeFlyoutId.value = null;
      return;
    }
    if (dockPanel(id, { open: false })) return;
    // 面板已不在注册表里（例如插件被禁用），只能彻底隐藏。
    setFloatHidden(id, true);
  }

  /** 切换面板：当前可见则关闭，已隐藏则按停靠状态重新打开。 */
  function togglePanel(id: PanelId) {
    if (getPanelMode(id) === "hidden") {
      openPanel(id);
      return;
    }
    closePanel(id);
  }

  function isCollapsed(id: PanelId) {
    return collapsedIds.value.includes(id);
  }

  function setCollapsed(id: PanelId, collapsed: boolean) {
    const next = collapsedIds.value.filter((item) => item !== id);
    if (collapsed) next.push(id);
    if (next.length === collapsedIds.value.length && next.every((item, index) => item === collapsedIds.value[index])) {
      return;
    }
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
    if (!isPanelDocked(id)) return isFloatHidden(id) ? "hidden" : "float";
    return isFlyoutOpen(id) ? "flyout" : "hidden";
  }

  return {
    dockedPanels,
    availablePanels,
    syncPanels,
    getPanelMeta,
    activeFlyoutId,
    isPanelDocked,
    isFloatHidden,
    isFlyoutOpen,
    dockPanel,
    undockPanel,
    closeFlyout,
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
