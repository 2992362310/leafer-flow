import type { ConnectorRouteType } from "./connector";

export type { ConnectorRouteType };

/** Shared connector route options so every panel lists the same routes. */
export const CONNECTOR_ROUTE_OPTIONS: Array<{ value: ConnectorRouteType; label: string }> = [
  { value: "orthogonal", label: "直角线" },
  { value: "bezier", label: "曲线" },
  { value: "straight", label: "直线" },
  { value: "elbow", label: "肘形线" },
  { value: "arc", label: "圆弧线" },
  { value: "smooth", label: "平滑线" },
  { value: "custom", label: "自定义" },
];

let connectorRouteType: ConnectorRouteType = "orthogonal";
let freehandSmoothness = 1;
let snapEnabled = true;

export function setConnectorRouteType(type: ConnectorRouteType) {
  connectorRouteType = type;
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("leafer-flow:connector-route-type-changed", {
        detail: { type },
      }),
    );
  }
}

export function setFreehandSmoothness(value: number) {
  freehandSmoothness = Math.max(0.5, Math.min(4, value));
}

export function getConnectorRouteType() {
  return connectorRouteType;
}

export function getFreehandSmoothness() {
  return freehandSmoothness;
}

export function setSnapEnabled(value: boolean) {
  snapEnabled = value;
}

export function getSnapEnabled() {
  return snapEnabled;
}
