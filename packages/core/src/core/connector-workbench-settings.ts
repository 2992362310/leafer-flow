import type Editor from "../editor";
import type { FlowDocumentSettings } from "../document/model";
import { getConnectorRouteType, setConnectorRouteType } from "./drawing-settings";
import { DEFAULT_PORT_GRID_STEP, getConnectorPortGridStep, setConnectorPortGridStep } from "./connector-ports";

const CONNECTOR_ANIMATION_STORAGE_PREFIX = "leafer-flow.plugin.leafer-flow.connector-animation.";
const CONNECTOR_ANIMATION_ENABLED_KEY = `${CONNECTOR_ANIMATION_STORAGE_PREFIX}enabled`;
const CONNECTOR_ANIMATION_SPEED_KEY = `${CONNECTOR_ANIMATION_STORAGE_PREFIX}speed`;
const CONNECTOR_ANIMATION_SCOPE_KEY = `${CONNECTOR_ANIMATION_STORAGE_PREFIX}scope`;
const CONNECTOR_ANIMATION_DIRECTION_KEY = `${CONNECTOR_ANIMATION_STORAGE_PREFIX}direction`;

export type ConnectorFlowAnimationSettings = NonNullable<FlowDocumentSettings["connectorFlowAnimation"]>;

const ROUTE_TYPES = new Set<NonNullable<FlowDocumentSettings["connectorRouteType"]>>([
  "orthogonal", "bezier", "straight", "elbow", "arc", "smooth", "custom",
]);

function parseStorageValue<T>(raw: string | null): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function readStorage(key: string): string | null {
  return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
}

export function normalizeConnectorRouteType(value: unknown): FlowDocumentSettings["connectorRouteType"] {
  return ROUTE_TYPES.has(value as NonNullable<FlowDocumentSettings["connectorRouteType"]>)
    ? value as NonNullable<FlowDocumentSettings["connectorRouteType"]>
    : undefined;
}

export function normalizeConnectorPortGridStep(value: unknown): number {
  const step = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(step) || step <= 0) return DEFAULT_PORT_GRID_STEP;
  return Math.min(0.5, Math.max(0.05, step));
}

export function normalizeConnectorFlowAnimation(value: unknown): ConnectorFlowAnimationSettings {
  const input = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const speed = typeof input.speed === "number" ? input.speed : Number(input.speed);
  return {
    enabled: Boolean(input.enabled),
    speed: Number.isFinite(speed) ? Math.min(6, Math.max(0.2, speed)) : 1,
    scope: input.scope === "selected" ? "selected" : "all",
    direction: input.direction === "reverse" ? "reverse" : "forward",
  };
}

/** Legacy plugin localStorage is only read for migration, never treated as document truth. */
export function getLegacyConnectorFlowAnimation(): ConnectorFlowAnimationSettings | undefined {
  const enabled = parseStorageValue<boolean>(readStorage(CONNECTOR_ANIMATION_ENABLED_KEY));
  const speed = parseStorageValue<number>(readStorage(CONNECTOR_ANIMATION_SPEED_KEY));
  const scope = parseStorageValue<unknown>(readStorage(CONNECTOR_ANIMATION_SCOPE_KEY));
  const direction = parseStorageValue<unknown>(readStorage(CONNECTOR_ANIMATION_DIRECTION_KEY));
  if (enabled === undefined && speed === undefined && scope === undefined && direction === undefined) {
    return undefined;
  }
  return normalizeConnectorFlowAnimation({ enabled, speed, scope, direction });
}

export function readFlowDocumentSettings(editor: Editor): FlowDocumentSettings {
  const settings = editor.document.snapshot().settings as FlowDocumentSettings | undefined;
  return {
    connectorRouteType: normalizeConnectorRouteType(settings?.connectorRouteType),
    connectorPortGridStep: settings?.connectorPortGridStep === undefined
      ? undefined
      : normalizeConnectorPortGridStep(settings.connectorPortGridStep),
    connectorFlowAnimation: settings?.connectorFlowAnimation === undefined
      ? undefined
      : normalizeConnectorFlowAnimation(settings.connectorFlowAnimation),
  };
}

/** Module variables are runtime caches; `document.settings` is the source of truth. */
export function syncConnectorWorkbenchModules(settings?: unknown): void {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return;
  const input = settings as FlowDocumentSettings;
  const routeType = normalizeConnectorRouteType(input.connectorRouteType);
  if (routeType && routeType !== getConnectorRouteType()) setConnectorRouteType(routeType);
  if (input.connectorPortGridStep !== undefined) {
    const step = normalizeConnectorPortGridStep(input.connectorPortGridStep);
    if (step !== getConnectorPortGridStep()) setConnectorPortGridStep(step);
  }
}

export function getConnectorWorkbenchSettings(editor?: Editor): FlowDocumentSettings {
  const documentSettings = editor ? readFlowDocumentSettings(editor) : undefined;
  return {
    connectorRouteType: documentSettings?.connectorRouteType ?? getConnectorRouteType(),
    connectorPortGridStep: documentSettings?.connectorPortGridStep ?? getConnectorPortGridStep(),
    connectorFlowAnimation: documentSettings?.connectorFlowAnimation ?? getLegacyConnectorFlowAnimation(),
  };
}

export async function applyConnectorWorkbenchSettings(
  editor: Editor,
  settings?: FlowDocumentSettings,
): Promise<void> {
  if (!settings) return;
  syncConnectorWorkbenchModules(settings);

  const animation = normalizeConnectorFlowAnimation(settings.connectorFlowAnimation);
  if (editor.commands.has("setConnectorFlowAnimationSpeed")) {
    await editor.commands.execute("setConnectorFlowAnimationSpeed", { speed: animation.speed });
  }
  if (editor.commands.has("setConnectorFlowAnimationScope")) {
    await editor.commands.execute("setConnectorFlowAnimationScope", { scope: animation.scope });
  }
  if (editor.commands.has("setConnectorFlowAnimationDirection")) {
    await editor.commands.execute("setConnectorFlowAnimationDirection", { direction: animation.direction });
  }
  if (editor.commands.has("setConnectorFlowAnimationEnabled")) {
    await editor.commands.execute("setConnectorFlowAnimationEnabled", { enabled: animation.enabled });
  }
}
