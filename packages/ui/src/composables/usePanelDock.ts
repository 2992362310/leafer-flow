import { computed, inject, provide, ref, shallowRef, type InjectionKey } from "vue";
import type { PanelId, PanelMode } from "@leafer-flow/core/api/panel";

export interface PanelMeta {
  id: PanelId;
  label: string;
  icon: string;
}

const STORAGE_KEY = "leafer-flow-docked-panels";
const HIDDEN_FLOAT_KEY = "leafer-flow-hidden-float-panels";
const COLLAPSED_KEY = "leafer-flow-collapsed-panels";

const basePanelMeta: Record<PanelId, PanelMeta> = {
  "shape-library": { id: "shape-library", label: "图形库", icon: "shapes" },
  "property-panel": { id: "property-panel", label: "属性", icon: "sliders" },
  "layer-panel": { id: "layer-panel", label: "图层", icon: "layer" },
  "action-bar": { id: "action-bar", label: "操作工具", icon: "toolbar" },
  "event-log": { id: "event-log", label: "事件日志", icon: "activity" },
  "status-bar": { id: "status-bar", label: "状态信息", icon: "info" },
};

export function createPanelDock() {
  const panelMetaMap = shallowRef(new Map(Object.entries(basePanelMeta)));
  const dockedIds = ref<PanelId[]>([]);
  const hiddenFloatIds = ref<PanelId[]>([]);
  const collapsedIds = ref<PanelId[]>([]);
  const activeFlyoutId = ref<PanelId | null>(null);
  let initialized = false;

  function isPanelId(value: string): value is PanelId {
    return typeof value === "string" && value.trim().length > 0;
  }

  function ensureInitialized() {
    if (initialized) return;
    initialized = true;
    if (typeof window === "undefined") return;

    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        dockedIds.value = [];
        persist();
      } else {
        const parsed = JSON.parse(raw) as string[];
        if (Array.isArray(parsed)) {
          const filtered = parsed.filter((id) => isPanelId(id));
          dockedIds.value = normalizeDockedIds(filtered);
          if (dockedIds.value.length !== parsed.length
            || dockedIds.value.some((id, index) => id !== parsed[index])) persist();
        }
      }

      const hiddenRaw = window.localStorage.getItem(HIDDEN_FLOAT_KEY);
      if (hiddenRaw) {
        const hidden = JSON.parse(hiddenRaw) as string[];
        if (Array.isArray(hidden)) hiddenFloatIds.value = hidden.filter(isPanelId);
      } else {
        hiddenFloatIds.value = ["shape-library"];
        persistHiddenFloats();
      }

      const collapsedRaw = window.localStorage.getItem(COLLAPSED_KEY);
      if (collapsedRaw) {
        const collapsed = JSON.parse(collapsedRaw) as string[];
        if (Array.isArray(collapsed)) collapsedIds.value = collapsed.filter(isPanelId);
      }
    } catch (error) {
      console.warn("读取停靠面板状态失败", error);
    }
  }

  function persist() {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(dockedIds.value));
    } catch (error) {
      console.warn("保存停靠面板状态失败", error);
    }
  }

  function persistHiddenFloats() {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(HIDDEN_FLOAT_KEY, JSON.stringify(hiddenFloatIds.value));
    } catch (error) {
      console.warn("保存浮动面板显隐状态失败", error);
    }
  }

  function persistCollapsed() {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsedIds.value));
    } catch (error) {
      console.warn("保存面板折叠状态失败", error);
    }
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

  function isPanelDocked(id: PanelId) {
    return dockedIds.value.includes(id);
  }

  function dockPanel(id: PanelId) {
    if (!panelMetaMap.value.has(id) || isPanelDocked(id)) return;
    dockedIds.value = normalizeDockedIds([...dockedIds.value, id]);
    // Keep the panel visible as a flyout after docking; otherwise it becomes "hidden".
    activeFlyoutId.value = id;
    persist();
  }

  function undockPanel(id: PanelId) {
    if (!isPanelDocked(id)) return;
    dockedIds.value = dockedIds.value.filter((item) => item !== id);
    if (activeFlyoutId.value === id) activeFlyoutId.value = null;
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

  function toggleFlyout(id: PanelId) {
    if (!panelMetaMap.value.has(id) || !isPanelDocked(id)) return;
    activeFlyoutId.value = activeFlyoutId.value === id ? null : id;
  }

  function closeFlyout() {
    activeFlyoutId.value = null;
  }

  function isFlyoutOpen(id: PanelId) {
    return activeFlyoutId.value === id;
  }

  function openPanel(id: PanelId) {
    if (isPanelDocked(id)) {
      activeFlyoutId.value = id;
      return;
    }
    setFloatHidden(id, false);
  }

  function closePanel(id: PanelId) {
    if (isPanelDocked(id)) {
      closeFlyout();
      return;
    }
    setFloatHidden(id, true);
  }

  function togglePanel(id: PanelId) {
    if (isPanelDocked(id)) {
      toggleFlyout(id);
      return;
    }
    setFloatHidden(id, !isFloatHidden(id));
  }

  function isCollapsed(id: PanelId) {
    return collapsedIds.value.includes(id);
  }

  function setCollapsed(id: PanelId, collapsed: boolean) {
    const next = collapsedIds.value.filter((item) => item !== id);
    if (collapsed) next.push(id);
    collapsedIds.value = next;
    persistCollapsed();
  }

  function toggleCollapsed(id: PanelId) {
    setCollapsed(id, !isCollapsed(id));
  }

  function getPanelMode(id: PanelId): PanelMode {
    if (!isPanelDocked(id)) return isFloatHidden(id) ? "hidden" : "float";
    return isFlyoutOpen(id) ? "flyout" : "hidden";
  }

  return {
    dockedPanels,
    syncPanels,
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
