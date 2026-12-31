import type { EditorPluginManifest } from "@leafer-flow/core/api/plugin";
import { builtinPlugins } from "../../builtin-plugins";
import { listPurchasedPluginIds } from "./entitlements";

const ENABLED_PLUGINS_KEY = "leafer-flow.enabled-plugins";
const DOT_MATRIX_MIGRATION_KEY = "leafer-flow.dot-matrix-disabled-by-default";
const DOT_MATRIX_PLUGIN_ID = "leafer-flow.canvas-dot-matrix";

export interface PluginMarketItem {
  manifest: EditorPluginManifest;
  builtin: boolean;
  enabled: boolean;
}

export function getEnabledPluginIds() {
  try {
    const requiredIds = getRequiredPluginIds();
    const raw = localStorage.getItem(ENABLED_PLUGINS_KEY);
    if (!raw) {
      return [...requiredIds, ...getDefaultEnabledPluginIds()];
    }

    const ids = JSON.parse(raw) as unknown;
    if (!Array.isArray(ids)) return [...requiredIds];

    const enabledIds = migrateLegacyDotMatrix(
      ids.filter((id): id is string => typeof id === "string"),
    );
    return [...new Set([...requiredIds, ...enabledIds])];
  } catch (error) {
    console.warn("读取插件启用状态失败", error);
    return [...getRequiredPluginIds(), ...getDefaultEnabledPluginIds()];
  }
}

/** Profiles saved before the ink-line-art switch still list the dot-matrix overlay. */
function migrateLegacyDotMatrix(ids: string[]): string[] {
  if (localStorage.getItem(DOT_MATRIX_MIGRATION_KEY)) return ids;
  localStorage.setItem(DOT_MATRIX_MIGRATION_KEY, "1");
  if (!ids.includes(DOT_MATRIX_PLUGIN_ID)) return ids;
  const next = ids.filter((id) => id !== DOT_MATRIX_PLUGIN_ID);
  localStorage.setItem(ENABLED_PLUGINS_KEY, JSON.stringify(next));
  return next;
}

function getRequiredPluginIds() {
  return builtinPlugins
    .filter((plugin) => plugin.manifest.required)
    .map((plugin) => plugin.manifest.id);
}

function getDefaultEnabledPluginIds() {
  const purchasedIds = new Set(listPurchasedPluginIds());
  return builtinPlugins
    .filter(
      (plugin) =>
        (plugin.manifest.enabledByDefault || purchasedIds.has(plugin.manifest.id)) &&
        !plugin.manifest.required,
    )
    .map((plugin) => plugin.manifest.id);
}

export function saveEnabledPluginIds(ids: string[]) {
  localStorage.setItem(
    ENABLED_PLUGINS_KEY,
    JSON.stringify([...new Set([...getRequiredPluginIds(), ...ids])]),
  );
}

export function listPluginMarketItems(): PluginMarketItem[] {
  const enabledIds = new Set(getEnabledPluginIds());
  return builtinPlugins.map((plugin) => ({
    manifest: plugin.manifest,
    builtin: true,
    enabled: enabledIds.has(plugin.manifest.id),
  }));
}

export function getBuiltinPluginById(pluginId: string) {
  return builtinPlugins.find((plugin) => plugin.manifest.id === pluginId);
}
