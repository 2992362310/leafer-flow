import {
  Group,
  Path,
  Rect,
  type App,
  type IArrowStyle,
  type IPointData,
  type ITextInputData,
  type IUI,
} from "leafer";
import { Linker } from "@leafer-in/linker";
import { pageToWorldPoint } from "../utils/selection";
import { FLOW_BOX_SIZE_PROP, getFlowShapeKind } from "./flow-node-shape";
import {
  chooseAutoPort,
  chooseBestPortPair,
  inferSideByVector,
  inferSideFromBounds,
  type ConnectorPort,
  type ConnectorSide,
} from "./connector-ports";
import {
  countRouteConflicts,
  detourBudgetFactor,
  inflateBounds,
  routeAroundObstacles,
  routeConflictsWith,
  routeCrossesObstacles,
  type RoutingBounds,
} from "./connector-routing";
import {
  arcControlPoint,
  sampleCatmullRom,
  sampleQuadratic,
  sampleRoundedPolyline,
} from "./connector-paths";

export type ConnectorRouteType =
  | "orthogonal"
  | "bezier"
  | "straight"
  | "elbow"
  | "arc"
  | "smooth"
  | "custom";
export type ConnectorScaleMode = "world" | "pixel";
export const CONNECTOR_ARROW_SHAPES = ["arrow", "triangle", "circle", "diamond", "square", "angle", "mark"] as const;
export type ConnectorArrowShape = (typeof CONNECTOR_ARROW_SHAPES)[number];
export type { ConnectorSide };

export interface TargetOption {
  side?: ConnectorSide | "auto";
  percent?: number;
  padding?: number;
  margin?: number;
  linkPoint?: IPointData;
  /** Port observed while the connector was being drawn; kept as a soft preference. */
  preferred?: ConnectorPort;
}

export interface ConnectorPoint {
  node?: IUI;
  side: ConnectorSide;
  percent: number;
  margin: number;
  padding: number;
  linkPoint: IPointData;
  paddingPoint: IPointData;
}

export interface ConnectorDrawResult {
  points: IPointData[];
}

export interface ConnectorState {
  mode: "node" | "point" | "mixed";
  fromId?: string | number;
  toId?: string | number;
  fromPoint?: IPointData;
  toPoint?: IPointData;
  routeType: ConnectorRouteType;
  padding: number;
  margin: number;
  cornerRadius: number;
  bezierCurvature: number;
  opt1?: TargetOption;
  opt2?: TargetOption;
  stroke?: string;
  strokeWidth?: number;
  dashPattern?: number[];
  startArrow?: IArrowStyle;
  endArrow?: IArrowStyle;
  scaleMode?: ConnectorScaleMode;
  arrowBaseScale?: number;
  label?: {
    text?: string;
    editable?: boolean;
    style?: Partial<ITextInputData>;
  };
  waypoints?: IPointData[];
}

type ConnectorEndpoints =
  | { from: IUI; to: IUI; fromPoint?: never; toPoint?: never }
  | { from?: never; to?: never; fromPoint: IPointData; toPoint: IPointData };

export type ConnectorOptions = ConnectorEndpoints & {
  padding?: number;
  margin?: number;
  cornerRadius?: number;
  opt1?: TargetOption;
  opt2?: TargetOption;
  routeType?: ConnectorRouteType;
  bezierCurvature?: number;
  routeOptions?: Record<string, unknown>;
  getNodeId?: (node: IUI) => string | number;
  onEndpointEditEnd?: () => void;
  onDraw?: (param: {
    s: ConnectorPoint;
    e: ConnectorPoint;
    defaultResult: ConnectorDrawResult;
  }) => Partial<ConnectorDrawResult> | void;
  stroke?: string;
  strokeWidth?: number;
  dashPattern?: number[];
  startArrow?: IArrowStyle;
  endArrow?: IArrowStyle;
  scaleMode?: ConnectorScaleMode;
  arrowBaseScale?: number;
  label?: ConnectorState["label"];
  pointsEditable?: boolean;
};

type RuntimeOptions = Omit<ConnectorOptions, "from" | "to" | "fromPoint" | "toPoint">;

const DEFAULT_PADDING = 28;
const DEFAULT_MARGIN = 0;
const DEFAULT_CORNER_RADIUS = 10;
const DEFAULT_BEZIER_CURVATURE = 0.45;
const HANDLE_SIZE = 12;
/** Dash pattern applied when a route cannot avoid crossing an element. */
const CROSSING_DASH_PATTERN = [6, 4];
/** Skip crossing detection on extremely dense canvases to keep updates cheap. */
const MAX_CROSSING_OBSTACLES = 160;
/**
 * Direct routes passing this close to an obstacle edge get re-routed so lines
 * keep visible breathing room instead of hugging card borders.
 */
const HUG_PROBE_MARGIN = 8;
/** Normal and fallback clearances used by orthogonal obstacle routing. */
const ROUTE_MIN_CLEARANCE = 8;
const ROUTE_CLEARANCE = 20;
const FALLBACK_ROUTE_CLEARANCE = 32;

type CachedRoutingNode = { node: IUI; bounds: RoutingBounds };
type RoutingSpatialIndex = {
  all: CachedRoutingNode[];
  cells: Map<string, CachedRoutingNode[]>;
  oversized: CachedRoutingNode[];
};
type RoutePorts = {
  from: { node?: IUI; side: ConnectorSide; percent: number };
  to: { node?: IUI; side: ConnectorSide; percent: number };
};
type SharedRoutingData = {
  nodes: CachedRoutingNode[];
  index: RoutingSpatialIndex;
  routes: Array<{ connector: Connector; points: IPointData[]; bounds: RoutingBounds; ports?: RoutePorts }>;
};

function readRoutePorts(connector: Connector): RoutePorts | undefined {
  const endpoints = connector.getLastEndpoints();
  return endpoints ? {
    from: { node: endpoints.from.node, side: endpoints.from.side, percent: endpoints.from.percent },
    to: { node: endpoints.to.node, side: endpoints.to.side, percent: endpoints.to.percent },
  } : undefined;
}

const ROUTE_GRID_SIZE = 160;
const MAX_INDEX_CELLS_PER_NODE = 64;
const MAX_QUERY_CELLS = 512;

function buildRoutingIndex(nodes: CachedRoutingNode[]): RoutingSpatialIndex {
  const index: RoutingSpatialIndex = { all: nodes, cells: new Map(), oversized: [] };
  for (const entry of nodes) {
    const { x, y, width, height } = entry.bounds;
    const minX = Math.floor(x / ROUTE_GRID_SIZE);
    const maxX = Math.floor((x + width - 1) / ROUTE_GRID_SIZE);
    const minY = Math.floor(y / ROUTE_GRID_SIZE);
    const maxY = Math.floor((y + height - 1) / ROUTE_GRID_SIZE);
    if ((maxX - minX + 1) * (maxY - minY + 1) > MAX_INDEX_CELLS_PER_NODE) {
      index.oversized.push(entry);
      continue;
    }
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cy = minY; cy <= maxY; cy++) {
        const key = `${cx}:${cy}`;
        const bucket = index.cells.get(key);
        if (bucket) bucket.push(entry);
        else index.cells.set(key, [entry]);
      }
    }
  }
  return index;
}

function queryRoutingIndex(index: RoutingSpatialIndex, area: RoutingBounds): CachedRoutingNode[] {
  const minX = Math.floor(area.x / ROUTE_GRID_SIZE);
  const maxX = Math.floor((area.x + area.width - 1) / ROUTE_GRID_SIZE);
  const minY = Math.floor(area.y / ROUTE_GRID_SIZE);
  const maxY = Math.floor((area.y + area.height - 1) / ROUTE_GRID_SIZE);
  if ((maxX - minX + 1) * (maxY - minY + 1) > MAX_QUERY_CELLS) return index.all;
  const result = new Set<CachedRoutingNode>();
  for (let cx = minX; cx <= maxX; cx++) {
    for (let cy = minY; cy <= maxY; cy++) {
      for (const entry of index.cells.get(`${cx}:${cy}`) ?? []) result.add(entry);
    }
  }
  for (const entry of index.oversized) result.add(entry);
  return [...result];
}

function boundsOfPoints(points: IPointData[]): RoutingBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Convert a page-space pointer point into the tree's world space. */
export function pageToWorld(app: App | undefined, point: IPointData): IPointData {
  return app ? pageToWorldPoint(app, point) : { x: 0, y: 0 };
}

let routingBatch: { app: App; data: SharedRoutingData } | undefined;
const routingContexts = new WeakMap<App, SharedRoutingData>();
let pendingInvalidation: App[] = [];
/** Coalesce all connector rAF updates in a frame into one shared routing batch. */
const pendingConnectorUpdates = new Map<App, Set<() => void>>();
let scheduledConnectorFrame: number | undefined;

function invalidateRoutingContext(app: App) {
  if (routingBatch?.app === app) return;
  if (pendingInvalidation.includes(app)) return;
  pendingInvalidation.push(app);
  void Promise.resolve().then(() => {
    routingContexts.delete(app);
    pendingInvalidation = pendingInvalidation.filter((item) => item !== app);
  });
}

function collectSharedRoutingData(app: App): SharedRoutingData {
  const nodes: CachedRoutingNode[] = [];
  const routes: SharedRoutingData["routes"] = [];
  const visit = (items: IUI[]) => {
    for (const node of items) {
      if (node instanceof Connector) {
        const points = node.getRoutePoints();
        if (points.length >= 2) {
          routes.push({ connector: node, points, bounds: boundsOfPoints(points), ports: readRoutePorts(node) });
        }
        continue;
      } else if (node.visible !== false && node.name !== "连接线标签") {
        const bounds = getNodeBoundsBox(node);
        if (bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)
          && bounds.width > 0 && bounds.height > 0) {
          nodes.push({ node, bounds });
        }
      }
      const children = (node as IUI & { children?: IUI[] }).children;
      if (children) visit(children);
    }
  };
  visit((app.tree.children as IUI[] | undefined) ?? []);
  return { nodes, index: buildRoutingIndex(nodes), routes };
}

/** Share one immutable routing snapshot across all connectors updated in a batch. */
function beginRoutingBatch(app: App): () => void {
  if (routingBatch?.app === app) return () => { };
  const previous = routingBatch;
  const data = collectSharedRoutingData(app);
  routingContexts.set(app, data);
  routingBatch = { app, data };
  return () => { routingBatch = previous; };
}

function getSharedRoutingData(app: App): SharedRoutingData {
  if (routingBatch?.app === app) return routingBatch.data;
  let data = routingContexts.get(app);
  if (!data) {
    data = collectSharedRoutingData(app);
    routingContexts.set(app, data);
  }
  return data;
}

function boundsOverlap(a: RoutingBounds, b: RoutingBounds): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x
    && a.y < b.y + b.height && a.y + a.height > b.y;
}

function boundsCenterDistance(a: RoutingBounds, b: RoutingBounds): number {
  const dx = (a.x + a.width / 2) - (b.x + b.width / 2);
  const dy = (a.y + a.height / 2) - (b.y + b.height / 2);
  return dx * dx + dy * dy;
}

/** Publish a freshly computed route immediately so later connectors in the same batch avoid it. */
function updateSharedRoute(app: App, connector: Connector) {
  const data = routingBatch?.app === app ? routingBatch.data : routingContexts.get(app);
  if (!data) return;
  const points = connector.getRoutePoints();
  if (points.length < 2) return;
  const entry = data.routes.find((item) => item.connector === connector);
  const ports = readRoutePorts(connector);
  if (entry) {
    entry.points = points;
    entry.bounds = boundsOfPoints(points);
    entry.ports = ports;
  } else {
    data.routes.push({ connector, points, bounds: boundsOfPoints(points), ports });
  }
}
/** Keep in sync with connector-labels.ts (avoid circular import). */
const CONNECTOR_LABEL_OFFSET_X = "__connectorLabelOffsetX";
const CONNECTOR_LABEL_OFFSET_Y = "__connectorLabelOffsetY";

export class Connector extends Group {
  readonly wire: Linker;
  readonly hitArea: Path;
  readonly fromHandle: Rect;
  readonly toHandle: Rect;

  readonly rootApp: App;
  private mode: "node" | "point" | "mixed";
  private fromNode?: IUI;
  private toNode?: IUI;
  private fromPoint?: IPointData;
  private targetPoint?: IPointData;
  private options: RuntimeOptions;
  private lastRoutePoints: IPointData[] = [];
  private lastEndpoints: { from: ConnectorPoint; to: ConnectorPoint } | null = null;
  private cleanupEndpointListeners: (() => void)[] = [];
  private updateScheduled = false;
  private cancelScheduled?: () => void;
  private disposed = false;
  private isUpdating = false;
  private waypoints: IPointData[] = [];
  private waypointHandles: Rect[] = [];
  private handlesVisible = false;
  /** True when the current route cannot avoid passing through an element. */
  private routeCrossing = false;
  /** Dash pattern configured by the user; restored once the route stops crossing. */
  private userDashPattern?: number[];
  /** Labels that should follow this connector's geometry on every update(). */
  private readonly attachedLabels = new Set<IUI>();

  constructor(app: App, options: ConnectorOptions) {
    super({
      name: "连接线",
      // The editor selector only picks elements whose editable !== false
      // (EditSelect.findOne walks the hit path for the first editable leaf),
      // so the group itself must stay editable while children stay false.
      editable: true,
      hittable: true,
      stroke: options.stroke || "#278bfe",
      strokeWidth: options.strokeWidth ?? 2,
      dashPattern: options.dashPattern,
      startArrow: options.startArrow,
      endArrow: options.endArrow,
      cornerRadius: options.cornerRadius ?? DEFAULT_CORNER_RADIUS,
    });
    this.rootApp = app;
    this.options = normalizeOptions(options);
    this.userDashPattern = options.dashPattern ? [...options.dashPattern] : undefined;
    this.mode = hasNodeEndpoints(options) ? "node" : "point";

    this.hitArea = new Path({
      name: "连接线命中区",
      path: "M 0 0",
      fill: "transparent",
      stroke: "rgba(39, 139, 254, 0.001)",
      strokeWidth: Math.max((this.options.strokeWidth ?? 2) + 10, 12),
      editable: false,
      hittable: true,
    });
    this.wire = new Linker({
      name: "连接线主体",
      fill: "transparent",
      stroke: this.options.stroke || "#278bfe",
      strokeWidth: this.options.strokeWidth ?? 2,
      dashPattern: this.options.dashPattern,
      startArrow: this.options.startArrow,
      endArrow: this.options.endArrow,
      editable: false,
      hittable: false,
    });
    this.fromHandle = createHandle();
    this.toHandle = createHandle();
    this.hittable = true;
    this.editable = true;
    this.draggable = false;
    // Connector geometry is fully derived from its endpoints, so direct
    // canvas transforms must never be applied to the connector group
    // (multi-select moves still translate it via the editor list).
    this.editConfig = { moveable: false, resizeable: false, rotateable: false, skewable: false };
    this.add([this.hitArea, this.wire, this.fromHandle, this.toHandle]);
    this.bindEndpointHandle(this.fromHandle, "from");
    this.bindEndpointHandle(this.toHandle, "to");

    if (hasNodeEndpoints(options)) {
      this.fromNode = options.from;
      this.toNode = options.to;
      this.bindEndpointListeners();
    } else {
      this.fromPoint = clonePoint(options.fromPoint);
      this.targetPoint = clonePoint(options.toPoint);
    }

    this.update();
  }

  get routeType() {
    return this.options.routeType || "orthogonal";
  }
  set routeType(value: ConnectorRouteType) {
    this.options.routeType = value;
    this.update();
  }

  getRouteCornerRadius() {
    return getNumericProperty(
      this,
      "cornerRadius",
      this.options.cornerRadius ?? DEFAULT_CORNER_RADIUS,
    );
  }

  setRouteCornerRadius(value: number) {
    this.options.cornerRadius = value;
    (this as unknown as { cornerRadius?: number }).cornerRadius = value;
    this.update();
  }

  bind(from: IUI, to: IUI) {
    this.switchToNodeMode(from, to);
  }

  bindPoints(from: IPointData, to: IPointData) {
    this.switchToPointMode(from, to);
  }

  isPointMode() {
    return this.mode === "point";
  }

  isMixedMode() {
    return this.mode === "mixed";
  }

  getPoints() {
    const endpoints = this.resolveEndpoints();
    if (!endpoints) return null;
    return {
      from: clonePoint(endpoints.from.linkPoint),
      to: clonePoint(endpoints.to.linkPoint),
    };
  }

  setEndpointHandlesVisible(visible: boolean) {
    this.handlesVisible = visible;
    this.fromHandle.visible = visible;
    this.fromHandle.hittable = visible;
    this.toHandle.visible = visible;
    this.toHandle.hittable = visible;
    for (const handle of this.waypointHandles) {
      handle.visible = visible;
      handle.hittable = visible;
    }
  }

  setPoints(from: IPointData, to: IPointData) {
    this.mode = "point";
    this.fromNode = undefined;
    this.toNode = undefined;
    this.cleanupNodeListeners();
    this.fromPoint = clonePoint(from);
    this.targetPoint = clonePoint(to);
    this.update();
  }

  invalidate() {
    invalidateRoutingContext(this.rootApp);
    this.update();
  }

  requestUpdate() {
    invalidateRoutingContext(this.rootApp);
    this.update();
  }

  switchToNodeMode(
    from: IUI,
    to: IUI,
    /** Defer geometry update to the next frame (avoids Layouter races on fresh nodes). */
    opts: { defer?: boolean } = {},
  ) {
    this.mode = "node";
    this.fromNode = from;
    this.toNode = to;
    this.fromPoint = undefined;
    this.targetPoint = undefined;
    this.bindEndpointListeners();
    if (opts.defer) this.scheduleUpdate();
    else this.update();
  }

  switchToPointMode(fromPoint: IPointData, toPoint: IPointData) {
    this.mode = "point";
    this.fromNode = undefined;
    this.toNode = undefined;
    this.cleanupNodeListeners();
    this.fromPoint = clonePoint(fromPoint);
    this.targetPoint = clonePoint(toPoint);
    this.update();
  }

  switchToMixedMode(
    endpoints: { fromNode?: IUI; toNode?: IUI; fromPoint?: IPointData; toPoint?: IPointData },
    opts: { defer?: boolean } = {},
  ) {
    if (
      (!endpoints.fromNode && !endpoints.fromPoint) ||
      (!endpoints.toNode && !endpoints.toPoint)
    ) {
      throw new Error("Invalid mixed connector endpoints");
    }
    if (endpoints.fromNode && endpoints.toNode) {
      this.switchToNodeMode(endpoints.fromNode, endpoints.toNode, opts);
      return;
    }
    if (endpoints.fromPoint && endpoints.toPoint) {
      this.switchToPointMode(endpoints.fromPoint, endpoints.toPoint);
      return;
    }

    this.mode = "mixed";
    this.fromNode = endpoints.fromNode;
    this.toNode = endpoints.toNode;
    this.fromPoint = endpoints.fromPoint ? clonePoint(endpoints.fromPoint) : undefined;
    this.targetPoint = endpoints.toPoint ? clonePoint(endpoints.toPoint) : undefined;
    this.bindEndpointListeners();
    this.update();
  }

  getState(): ConnectorState {
    const points = this.getPoints();
    return {
      mode: this.mode,
      ...(this.mode === "node" && this.fromNode && this.toNode
        ? { fromId: this.getNodeId(this.fromNode), toId: this.getNodeId(this.toNode) }
        : this.mode === "mixed"
          ? {
            ...(this.fromNode
              ? { fromId: this.getNodeId(this.fromNode) }
              : { fromPoint: clonePoint(points?.from || this.fromPoint || { x: 0, y: 0 }) }),
            ...(this.toNode
              ? { toId: this.getNodeId(this.toNode) }
              : { toPoint: clonePoint(points?.to || this.targetPoint || { x: 0, y: 0 }) }),
          }
          : {
            fromPoint: clonePoint(points?.from || this.fromPoint || { x: 0, y: 0 }),
            toPoint: clonePoint(points?.to || this.targetPoint || { x: 0, y: 0 }),
          }),
      routeType: this.routeType,
      padding: this.options.padding ?? DEFAULT_PADDING,
      margin: this.options.margin ?? DEFAULT_MARGIN,
      cornerRadius: this.getRouteCornerRadius(),
      bezierCurvature: this.options.bezierCurvature ?? DEFAULT_BEZIER_CURVATURE,
      opt1: cloneTargetOption(this.options.opt1),
      opt2: cloneTargetOption(this.options.opt2),
      stroke: this.wire.stroke as string | undefined,
      strokeWidth: getNumericProperty(this.wire, "strokeWidth", this.options.strokeWidth ?? 2),
      dashPattern: this.userDashPattern ? [...this.userDashPattern] : undefined,
      startArrow: this.wire.startArrow,
      endArrow: this.wire.endArrow,
      scaleMode: this.options.scaleMode,
      arrowBaseScale: this.options.arrowBaseScale,
      label: this.options.label ? structuredClone(this.options.label) : undefined,
      waypoints: this.waypoints.length > 0 ? this.waypoints.map((p) => ({ ...p })) : undefined,
    };
  }

  setState(state: ConnectorState, resolveNode: (id: string | number) => IUI | undefined) {
    this.options = normalizeOptions({
      ...this.options,
      padding: state.padding,
      margin: state.margin,
      cornerRadius: state.cornerRadius,
      opt1: state.opt1,
      opt2: state.opt2,
      routeType: state.routeType,
      bezierCurvature: state.bezierCurvature,
      scaleMode: state.scaleMode,
      arrowBaseScale: state.arrowBaseScale,
      label: state.label,
      stroke: state.stroke,
      strokeWidth: state.strokeWidth,
      dashPattern: state.dashPattern,
      startArrow: state.startArrow,
      endArrow: state.endArrow,
    });
    this.applyStyle(state);

    if (state.mode === "node" && state.fromId !== undefined && state.toId !== undefined) {
      const from = resolveNode(state.fromId);
      const to = resolveNode(state.toId);
      if (!from || !to) throw new Error("Connector endpoint node not found");
      this.mode = "node";
      this.fromNode = from;
      this.toNode = to;
      this.fromPoint = undefined;
      this.targetPoint = undefined;
      this.bindEndpointListeners();
    } else if (state.mode === "mixed") {
      const from = state.fromId !== undefined ? resolveNode(state.fromId) : undefined;
      const to = state.toId !== undefined ? resolveNode(state.toId) : undefined;
      if (state.fromId !== undefined && !from) throw new Error("Connector from node not found");
      if (state.toId !== undefined && !to) throw new Error("Connector to node not found");
      if (!from && !state.fromPoint) throw new Error("Invalid mixed connector from endpoint");
      if (!to && !state.toPoint) throw new Error("Invalid mixed connector to endpoint");

      this.mode = "mixed";
      this.fromNode = from;
      this.toNode = to;
      this.fromPoint = state.fromPoint ? clonePoint(state.fromPoint) : undefined;
      this.targetPoint = state.toPoint ? clonePoint(state.toPoint) : undefined;
      this.bindEndpointListeners();
    } else if (state.fromPoint && state.toPoint) {
      this.mode = "point";
      this.fromNode = undefined;
      this.toNode = undefined;
      this.cleanupNodeListeners();
      this.fromPoint = clonePoint(state.fromPoint);
      this.targetPoint = clonePoint(state.toPoint);
    } else {
      throw new Error("Invalid connector state");
    }

    // 恢复中间点
    if (state.waypoints && state.waypoints.length > 0) {
      this.waypoints = state.waypoints.map((p) => ({ ...p }));
      this.syncWaypointHandles();
    }

    this.update();
  }

  setLabelText(text: string) {
    this.options.label = { ...(this.options.label || {}), text };
  }

  setLabelStyle(style: Partial<ITextInputData>) {
    this.options.label = { ...(this.options.label || {}), style };
  }

  update() {
    if (this.disposed || this.isUpdating) return;
    this.isUpdating = true;
    try {
      const sharedRouting = this.getSharedRoutingData();
      syncConnectorStyle(this);
      const styleDash = (this as unknown as { dashPattern?: unknown }).dashPattern;
      this.userDashPattern = Array.isArray(styleDash) ? [...styleDash] : undefined;
      this.wire.dashPattern = this.routeCrossing ? CROSSING_DASH_PATTERN : this.userDashPattern;
      const endpoints = this.resolveEndpoints(sharedRouting);
      if (!endpoints?.from?.linkPoint || !endpoints?.to?.linkPoint) return;
      this.lastEndpoints = endpoints;

      let points: IPointData[] = [];
      let routeMiddle: IPointData[] = [];

      if (this.waypoints.length > 0) {
        const allPoints = [endpoints.from.linkPoint, ...this.waypoints, endpoints.to.linkPoint];
        points = allPoints;
        if (this.routeType === "custom" || this.routeType === "smooth") {
          routeMiddle = sampleCatmullRom(allPoints, 10).slice(1, -1);
        }
        this.waypoints.forEach((wp, i) => {
          const handle = this.waypointHandles[i];
          if (handle) {
            handle.x = wp.x - HANDLE_SIZE / 2;
            handle.y = wp.y - HANDLE_SIZE / 2;
          }
        });
      } else {
        const defaultResult = buildRoute(
          endpoints.from.linkPoint,
          endpoints.from.paddingPoint,
          endpoints.to.paddingPoint,
          endpoints.to.linkPoint,
          endpoints.from.side,
          endpoints.to.side,
          this.routeType,
          this.getRouteCornerRadius(),
          this.options.bezierCurvature ?? DEFAULT_BEZIER_CURVATURE,
        );
        const override = this.options.onDraw?.({
          s: endpoints.from,
          e: endpoints.to,
          defaultResult,
        });
        points = override?.points || defaultResult.points;
        if (override?.points && override.points.length > 2) {
          this.waypoints = override.points.slice(1, -1).map(clonePoint);
        }
        if (this.routeType === "arc" || this.routeType === "elbow"
          || this.routeType === "smooth" || this.routeType === "custom") {
          routeMiddle = points.slice(1, -1);
        }
      }

      this.wire.lineType = this.routeType === "straight" && !this.waypoints.length
        ? "straight"
        : this.routeType === "bezier" && !this.waypoints.length
          ? "curve"
          : "polyline";
      this.wire.startPoint = toLinkerPoint(this.wire, endpoints.from);
      this.wire.endPoint = toLinkerPoint(this.wire, endpoints.to);
      const isPolylineRoute = this.routeType === "orthogonal" || this.routeType === "elbow"
        || this.routeType === "smooth" || this.routeType === "custom";
      const simpleMiddle = !this.waypoints.length && isPolylineRoute && !this.options.onDraw
        ? buildOrthogonalPoints(
          endpoints.from.paddingPoint,
          endpoints.to.paddingPoint,
          endpoints.from.side,
          endpoints.to.side,
        ).slice(1, -1)
        : [];
      const middlePoints = routeMiddle.length
        ? routeMiddle
        : this.waypoints.length ? this.waypoints.map(clonePoint) : simpleMiddle;
      const applyMiddlePoints = (middle: IPointData[]) => {
        this.wire.points = middle.length
          ? middle.map((point) => toLinkerLocalPoint(this.wire, point))
          : undefined;
        this.wire.__updatePath();
        this.lastRoutePoints = readLinkerRoutePoints(this.wire);
      };
      // Query only the corridor that can affect this route; far-away nodes cannot
      // influence detours or crossing detection. Memoize the result per update.
      const routeArea = inflateBounds(
        boundsOfPoints([
          endpoints.from.paddingPoint,
          endpoints.to.paddingPoint,
          ...middlePoints,
          ...simpleMiddle,
        ]),
        FALLBACK_ROUTE_CLEARANCE + HUG_PROBE_MARGIN,
      );
      let cachedObstacles: RoutingBounds[] | null = null;
      const getObstacles = (): RoutingBounds[] => cachedObstacles ??= this.getRoutingObstacles(sharedRouting, routeArea);
      // Inflated variant: direct routes hugging obstacle edges trigger a detour.
      let cachedHugObstacles: RoutingBounds[] | null = null;
      const getHugObstacles = (): RoutingBounds[] =>
        cachedHugObstacles ??= getObstacles().map((bounds) => inflateBounds(bounds, HUG_PROBE_MARGIN));
      applyMiddlePoints(middlePoints);
      if (isPolylineRoute && !this.waypoints.length && !this.options.onDraw) {
        const probe = [endpoints.from.paddingPoint, ...simpleMiddle, endpoints.to.paddingPoint];
        const avoidRoutes = this.getRoutingAvoidRoutes(sharedRouting, inflateBounds(routeArea, ROUTE_GRID_SIZE));
        const probeConflicts = avoidRoutes.length > 0 ? routeConflictsWith(probe, avoidRoutes) : 0;
        const crossesHug = routeCrossesObstacles(probe, getHugObstacles());
        if (crossesHug || probeConflicts > 0) {
          const obstacles = getObstacles();
          const simpleLength = polylineLength(probe);
          // Constrain the first and last segments to the port normals. Without
          // this, dense clusters let A* back out of a port and curl into a tiny
          // loop around the adjacent obstacle instead of taking a clean detour.
          const fromNormal = sideDirection(endpoints.from.side);
          const toNormal = sideDirection(endpoints.to.side);
          const routingOptions = {
            avoidRoutes,
            startDirection: fromNormal,
            endDirection: { x: -toNormal.x, y: -toNormal.y },
          };
          let routed = false;
          for (const clearance of [ROUTE_MIN_CLEARANCE, ROUTE_CLEARANCE, FALLBACK_ROUTE_CLEARANCE]) {
            const route = routeAroundObstacles(
              endpoints.from.paddingPoint,
              endpoints.to.paddingPoint,
              obstacles,
              { ...routingOptions, clearance },
            );
            if (!route || route.length <= 1 || route.length > 14) continue;
            const detourLength = polylineLength([
              endpoints.from.linkPoint,
              ...route,
              endpoints.to.linkPoint,
            ]);
            if (simpleLength > 0 && detourLength > simpleLength * detourBudgetFactor(simpleLength)) continue;
            const smoothed = this.routeType === "smooth" || this.routeType === "custom"
              ? sampleRoundedPolyline(route, Math.max(this.getRouteCornerRadius(), 24)).slice(1, -1)
              : route;
            const recheck = [endpoints.from.paddingPoint, ...smoothed, endpoints.to.paddingPoint];
            if (recheck.length < 2 || routeCrossesObstacles(recheck, obstacles)) continue;
            const recheckConflicts = avoidRoutes.length > 0 ? routeConflictsWith(recheck, avoidRoutes) : 0;
            if (!crossesHug && recheckConflicts >= probeConflicts) continue;
            applyMiddlePoints(smoothed);
            routed = true;
            break;
          }
          if (!routed) applyMiddlePoints(simpleMiddle);
        }
      }
      if (this.lastRoutePoints.length < 2) this.lastRoutePoints = points.map(clonePoint);
      this.updateCrossingMarker(getObstacles());
      this.hitArea.path = this.wire.__.path;
      this.hitArea.strokeWidth = Math.max(getNumericProperty(this.wire, "strokeWidth", 2) + 10, 12);
      this.positionHandles(endpoints.from.linkPoint, endpoints.to.linkPoint);
      this.syncAttachedLabels();
      notifyConnectorGeometryUpdated(this);
    } catch {
      // Never let Layouter / bounds races break the editor.
    } finally {
      this.isUpdating = false;
    }
  }

  attachLabel(label: IUI) {
    this.attachedLabels.add(label);
  }

  detachLabel(label: IUI) {
    this.attachedLabels.delete(label);
  }

  /** Reposition bound labels to the current route midpoint (+ stored offsets). */
  syncAttachedLabels() {
    if (this.attachedLabels.size === 0) return;

    const center = routeLabelAnchor(this.lastRoutePoints);
    if (!center) return;

    for (const label of this.attachedLabels) {
      if ((label as unknown as { destroyed?: boolean }).destroyed) {
        this.attachedLabels.delete(label);
        continue;
      }

      const offsetX = getNumericProperty(label, CONNECTOR_LABEL_OFFSET_X, 0);
      const offsetY = getNumericProperty(label, CONNECTOR_LABEL_OFFSET_Y, 0);
      const width = getNumericProperty(label, "width", 36);
      const height = getNumericProperty(label, "height", 20);
      const nextX = center.x + offsetX - width / 2;
      const nextY = center.y + offsetY - height / 2;
      if (label.x !== nextX) label.x = nextX;
      if (label.y !== nextY) label.y = nextY;
    }
  }

  getRoutePoints() {
    return this.lastRoutePoints.map(clonePoint);
  }

  getLastEndpoints() {
    return this.lastEndpoints;
  }

  getEndpointNodes(): { fromNode?: IUI; toNode?: IUI } {
    return { fromNode: this.fromNode, toNode: this.toNode };
  }

  /** False when manual waypoints or a custom draw override own the route. */
  canAutoRefine(): boolean {
    return !this.disposed && this.waypoints.length === 0 && !this.options.onDraw;
  }

  /** Restore a previously computed route without recomputing endpoints. */
  applyRoutePoints(points: readonly IPointData[]) {
    if (this.disposed || points.length < 2) return;
    const middle = points.slice(1, -1).map(clonePoint);
    this.wire.points = middle.length
      ? middle.map((point) => toLinkerLocalPoint(this.wire, point))
      : undefined;
    this.wire.__updatePath();
    this.lastRoutePoints = readLinkerRoutePoints(this.wire);
    this.updateCrossingMarker(this.getRoutingObstacles(this.getSharedRoutingData()));
    this.syncAttachedLabels();
    notifyConnectorGeometryUpdated(this);
  }

  /** Whether the current route passes through an element it could not avoid. */
  isCrossingObstacles() {
    return this.routeCrossing;
  }

  /** Detect unavoidable element crossings and mark the wire with a dash pattern. */
  private updateCrossingMarker(obstacles: RoutingBounds[]) {
    const crossing = obstacles.length > 0
      && obstacles.length <= MAX_CROSSING_OBSTACLES
      && this.lastRoutePoints.length >= 2
      && routeCrossesObstacles(this.lastRoutePoints, obstacles);
    this.routeCrossing = crossing;
    // syncConnectorStyle() resets the dash from user style on every update,
    // so the marker has to be re-applied idempotently.
    this.wire.dashPattern = crossing ? CROSSING_DASH_PATTERN : this.userDashPattern;
  }

  private getSharedRoutingData(): SharedRoutingData {
    return getSharedRoutingData(this.rootApp);
  }

  private getRoutingObstacles(data: SharedRoutingData, area?: RoutingBounds): RoutingBounds[] {
    const candidates = area ? queryRoutingIndex(data.index, area) : data.nodes;
    return candidates
      .filter(({ node }) => node !== this.fromNode && node !== this.toNode
        && !containsNode(node, this) && !containsNode(node, this.fromNode) && !containsNode(node, this.toNode)
        && (!this.fromNode || !containsNode(this.fromNode, node))
        && (!this.toNode || !containsNode(this.toNode, node)))
      .map(({ bounds }) => bounds);
  }

  /** Closest nearby connector routes, capped to keep dense canvases bounded. */
  private getNearbyRoutes(data: SharedRoutingData, area?: RoutingBounds) {
    const routes = data.routes.filter(
      ({ connector, bounds }) => connector !== this && (!area || boundsOverlap(bounds, area)),
    );
    if (area && routes.length > 48) {
      routes.sort((a, b) => boundsCenterDistance(a.bounds, area) - boundsCenterDistance(b.bounds, area));
    }
    return routes.slice(0, 48);
  }

  /** Nearby connector routes, used as a soft avoidance cost during routing. */
  private getRoutingAvoidRoutes(data: SharedRoutingData, area?: RoutingBounds): IPointData[][] {
    return this.getNearbyRoutes(data, area).map(({ points }) => points);
  }

  /** Nearby ports on the same endpoints, used as a soft bonus to keep a shared trunk. */
  private getSharedPorts(data: SharedRoutingData, area: RoutingBounds): { from: ConnectorPort[]; to: ConnectorPort[] } {
    const from: ConnectorPort[] = [];
    const to: ConnectorPort[] = [];
    for (const { ports } of this.getNearbyRoutes(data, area)) {
      if (!ports) continue;
      if (ports.from.node === this.fromNode) from.push({ side: ports.from.side, percent: ports.from.percent });
      if (ports.to.node === this.toNode) to.push({ side: ports.to.side, percent: ports.to.percent });
    }
    return { from, to };
  }

  /** Release external listeners and any queued frame when the runtime connector is removed. */
  destroy(): void {
    if (this.disposed) {
      super.destroy();
      return;
    }
    this.disposed = true;
    this.cancelScheduled?.();
    this.cleanupNodeListeners();
    super.destroy();
  }

  private scheduleUpdate() {
    if (this.disposed || this.updateScheduled) return;
    invalidateRoutingContext(this.rootApp);
    this.updateScheduled = true;
    const app = this.rootApp;
    let pending = pendingConnectorUpdates.get(app);
    if (!pending) {
      pending = new Set();
      pendingConnectorUpdates.set(app, pending);
    }
    const run = () => {
      this.updateScheduled = false;
      this.cancelScheduled = undefined;
      if (!this.disposed) this.update();
    };
    this.cancelScheduled = () => {
      pending.delete(run);
      this.updateScheduled = false;
      this.cancelScheduled = undefined;
    };
    pending.add(run);
    if (scheduledConnectorFrame === undefined) {
      scheduledConnectorFrame = requestAnimationFrame(() => {
        scheduledConnectorFrame = undefined;
        const batches = [...pendingConnectorUpdates];
        pendingConnectorUpdates.clear();
        for (const [targetApp, runners] of batches) {
          const endBatch = beginRoutingBatch(targetApp);
          try {
            runners.forEach((runner) => runner());
          } finally {
            endBatch();
          }
        }
      });
    }
  }

  private bindEndpointListeners() {
    this.cleanupNodeListeners();
    const nodes = [this.fromNode, this.toNode].filter(Boolean) as IUI[];
    const events = ["drag", "move", "move.end", "resize", "resize.end", "rotate", "rotate.end"];
    nodes.forEach((node) => {
      events.forEach((eventName) => {
        const handler = () => this.scheduleUpdate();
        node.on(eventName, handler);
        this.cleanupEndpointListeners.push(() => node.off(eventName, handler));
      });
    });
  }

  private cleanupNodeListeners() {
    this.cleanupEndpointListeners.forEach((cleanup) => cleanup());
    this.cleanupEndpointListeners = [];
  }

  private resolveEndpoints(routingData: SharedRoutingData = getSharedRoutingData(this.rootApp)) {
    if (this.mode === "node" && this.fromNode && this.toNode) {
      // Prefer explicit linkPoints — no Layouter / getBounds needed.
      if (this.options.opt1?.linkPoint && this.options.opt2?.linkPoint) {
        return {
          from: resolveNodeEndpoint(
            this.fromNode,
            this.options.opt1,
            this.options.opt2.linkPoint,
            this.options.padding,
            this.options.margin,
          ),
          to: resolveNodeEndpoint(
            this.toNode,
            this.options.opt2,
            this.options.opt1.linkPoint,
            this.options.padding,
            this.options.margin,
          ),
        };
      }

      const fromBounds = getNodeBoundsBox(this.fromNode);
      const toBounds = getNodeBoundsBox(this.toNode);
      if (!fromBounds || !toBounds) return null;
      const fromCenter = getBoundsCenter(fromBounds);
      const toCenter = getBoundsCenter(toBounds);

      let fromOption = this.options.opt1;
      let toOption = this.options.opt2;
      const fromAuto = isAutoPortOption(fromOption);
      const toAuto = isAutoPortOption(toOption);
      if ((fromAuto || toAuto) && !fromOption?.linkPoint && !toOption?.linkPoint) {
        const routeArea = inflateBounds(
          boundsOfPoints([fromCenter, toCenter]),
          ROUTE_GRID_SIZE + FALLBACK_ROUTE_CLEARANCE,
        );
        const bestPorts = chooseBestPortPair(fromBounds, toBounds, {
          padding: this.options.padding,
          obstacles: this.getRoutingObstacles(routingData, routeArea),
          avoidRoutes: this.getRoutingAvoidRoutes(routingData, routeArea),
          sharedPorts: this.getSharedPorts(routingData, routeArea),
          fromSides: fromAuto ? undefined : [fromOption!.side as ConnectorSide],
          toSides: toAuto ? undefined : [toOption!.side as ConnectorSide],
          fromPercents: getConstrainedPercents(this.fromNode)
            ?? (fromAuto ? undefined : [clamp(fromOption!.percent ?? 0.5, 0, 1)]),
          toPercents: getConstrainedPercents(this.toNode)
            ?? (toAuto ? undefined : [clamp(toOption!.percent ?? 0.5, 0, 1)]),
          preferred: {
            from: fromAuto
              ? fromOption?.preferred ?? connectorPortOf(this.lastEndpoints?.from)
              : explicitPortOf(fromOption),
            to: toAuto
              ? toOption?.preferred ?? connectorPortOf(this.lastEndpoints?.to)
              : explicitPortOf(toOption),
          },
        });
        if (fromAuto) {
          fromOption = { ...(fromOption ?? {}), side: bestPorts.from.side, percent: bestPorts.from.percent };
        }
        if (toAuto) {
          toOption = { ...(toOption ?? {}), side: bestPorts.to.side, percent: bestPorts.to.percent };
        }
      }

      return {
        from: resolveNodeEndpoint(
          this.fromNode,
          fromOption,
          toCenter,
          this.options.padding,
          this.options.margin,
        ),
        to: resolveNodeEndpoint(
          this.toNode,
          toOption,
          fromCenter,
          this.options.padding,
          this.options.margin,
        ),
      };
    }

    if (this.mode === "mixed") {
      if (Boolean(this.fromNode) === Boolean(this.toNode)) return null;
      const node = this.fromNode ?? this.toNode;
      const point = this.fromNode ? this.targetPoint : this.fromPoint;
      if (!node || !point) return null;
      const nodeBounds = getNodeBoundsBox(node);
      if (!nodeBounds) return null;
      const nodeCenter = getBoundsCenter(nodeBounds);
      const nodeIsFrom = Boolean(this.fromNode);
      const nodeOption = nodeIsFrom ? this.options.opt1 : this.options.opt2;

      let nodeEndpoint: ConnectorPoint;
      let pointSide: ConnectorSide;
      if (nodeOption?.linkPoint) {
        nodeEndpoint = resolveNodeEndpoint(
          node,
          nodeOption,
          point,
          this.options.padding,
          this.options.margin,
        );
        pointSide = inferSideByVector(point, nodeEndpoint.linkPoint);
      } else {
        let nodePort = explicitPortOf(nodeOption);
        pointSide = inferSideByVector(point, nodeCenter);
        if (!nodePort) {
          const pointBounds = { x: point.x, y: point.y, width: 0, height: 0 };
          const pointPort = { side: pointSide, percent: 0.5 };
          const routeArea = inflateBounds(
            boundsOfPoints([nodeCenter, point]),
            ROUTE_GRID_SIZE + FALLBACK_ROUTE_CLEARANCE,
          );
          const best = chooseBestPortPair(
            nodeIsFrom ? nodeBounds : pointBounds,
            nodeIsFrom ? pointBounds : nodeBounds,
            {
              padding: this.options.padding,
              obstacles: this.getRoutingObstacles(routingData, routeArea),
              avoidRoutes: this.getRoutingAvoidRoutes(routingData, routeArea),
              sharedPorts: this.getSharedPorts(routingData, routeArea),
              fromSides: nodeIsFrom ? undefined : [pointSide],
              toSides: nodeIsFrom ? [pointSide] : undefined,
              fromPercents: nodeIsFrom ? getConstrainedPercents(node) : [0.5],
              toPercents: nodeIsFrom ? [0.5] : getConstrainedPercents(node),
              preferred: {
                from: nodeIsFrom
                  ? nodeOption?.preferred ?? connectorPortOf(this.lastEndpoints?.from)
                  : pointPort,
                to: nodeIsFrom
                  ? pointPort
                  : nodeOption?.preferred ?? connectorPortOf(this.lastEndpoints?.to),
              },
            },
          );
          nodePort = nodeIsFrom ? best.from : best.to;
        }
        nodeEndpoint = resolveNodeEndpoint(
          node,
          { ...(nodeOption ?? {}), side: nodePort.side, percent: nodePort.percent },
          point,
          this.options.padding,
          this.options.margin,
        );
      }

      const freeEndpoint = pointEndpoint(point, pointSide);
      return nodeIsFrom
        ? { from: nodeEndpoint, to: freeEndpoint }
        : { from: freeEndpoint, to: nodeEndpoint };
    }

    if (this.fromPoint && this.targetPoint) {
      return {
        from: pointEndpoint(this.fromPoint, inferSideByVector(this.fromPoint, this.targetPoint)),
        to: pointEndpoint(this.targetPoint, inferSideByVector(this.targetPoint, this.fromPoint)),
      };
    }

    return null;
  }

  private getNodeId(node: IUI) {
    return this.options.getNodeId?.(node) ?? node.innerId;
  }

  private applyStyle(state: ConnectorState) {
    syncConnectorStyle(this);
    this.options.stroke = state.stroke ?? this.options.stroke;
    this.options.strokeWidth = state.strokeWidth ?? this.options.strokeWidth;
    this.options.dashPattern = state.dashPattern;
    this.options.startArrow = state.startArrow;
    this.options.endArrow = state.endArrow;

    this.stroke = state.stroke ?? this.stroke;
    this.strokeWidth = state.strokeWidth ?? this.strokeWidth;
    this.dashPattern = state.dashPattern;
    this.startArrow = state.startArrow;
    this.endArrow = state.endArrow;

    this.wire.stroke = state.stroke ?? this.wire.stroke;
    this.wire.strokeWidth = state.strokeWidth ?? this.wire.strokeWidth;
    this.userDashPattern = state.dashPattern;
    this.wire.dashPattern = this.routeCrossing ? CROSSING_DASH_PATTERN : state.dashPattern;
    this.wire.startArrow = state.startArrow;
    this.wire.endArrow = state.endArrow;
    this.hitArea.strokeWidth = Math.max(getNumericProperty(this.wire, "strokeWidth", 2) + 10, 12);
  }

  private positionHandles(from: IPointData, to: IPointData) {
    this.fromHandle.x = from.x - HANDLE_SIZE / 2;
    this.fromHandle.y = from.y - HANDLE_SIZE / 2;
    this.toHandle.x = to.x - HANDLE_SIZE / 2;
    this.toHandle.y = to.y - HANDLE_SIZE / 2;
  }

  private bindEndpointHandle(handle: Rect, endpoint: "from" | "to") {
    handle.on("drag", (event: { getPagePoint?: () => IPointData }) => {
      const point = event.getPagePoint?.() ?? {
        x: (handle.x ?? 0) + HANDLE_SIZE / 2,
        y: (handle.y ?? 0) + HANDLE_SIZE / 2,
      };
      this.updateDraggedEndpoint(endpoint, point);
    });
    handle.on("drag.end", () => this.options.onEndpointEditEnd?.());
  }

  private updateDraggedEndpoint(endpoint: "from" | "to", documentPoint: IPointData) {
    // `event.getPagePoint()` is already in page/doc space; only `app.pick()` needs
    // the viewport-space point produced by the inverse tree transform.
    const hitPoint = pageToWorld(this.rootApp, documentPoint);
    const target = this.findEndpointTarget(endpoint, documentPoint, hitPoint);
    const previousNode = endpoint === "from" ? this.fromNode : this.toNode;
    const port = target ? getAutoPortForNode(target, documentPoint) : undefined;
    if (endpoint === "from") {
      this.fromNode = target;
      this.fromPoint = target ? undefined : clonePoint(documentPoint);
      this.options.opt1 = port ? { side: "auto", preferred: port } : undefined;
    } else {
      this.toNode = target;
      this.targetPoint = target ? undefined : clonePoint(documentPoint);
      this.options.opt2 = port ? { side: "auto", preferred: port } : undefined;
    }

    this.mode = this.fromNode && this.toNode ? "node" : this.fromNode || this.toNode ? "mixed" : "point";
    if (previousNode !== target) this.bindEndpointListeners();
    this.update();
  }

  private findEndpointTarget(
    endpoint: "from" | "to",
    documentPoint: IPointData,
    hitPoint: IPointData,
  ): IUI | undefined {
    const tree = this.rootApp.tree;
    if (!tree) return undefined;
    const root = tree as unknown as IUI;
    const oppositeNode = endpoint === "from" ? this.toNode : this.fromNode;
    const picked = this.rootApp.pick(hitPoint)?.target as IUI | undefined;
    const direct = picked ? getConnectableNode(picked, root) : undefined;
    if (direct && direct !== this && direct !== oppositeNode) {
      return direct;
    }

    const scale = Math.abs(tree.scaleX || 1);
    const snapDistance = 64 / (scale > 0 ? scale : 1);
    let nearest: { node: IUI; distance: number; depth: number } | undefined;
    visitConnectableNodes(
      tree.children as IUI[] | undefined,
      root,
      (node, depth) => {
        if (node === this || node === oppositeNode) return;
        const bounds = getNodeBoundsBox(node);
        if (!bounds) return;
        const distance = distanceToBounds(documentPoint, bounds);
        if (distance > snapDistance) return;
        if (
          !nearest
          || distance < nearest.distance
          || (distance === nearest.distance && depth > nearest.depth)
        ) {
          nearest = { node, distance, depth };
        }
      },
      [this, oppositeNode].filter((node): node is IUI => Boolean(node)),
    );
    return nearest?.node;
  }

  // ---- Waypoint 支持 ----

  addWaypoint(point: IPointData) {
    this.waypoints.push({ ...point });
    this.syncWaypointHandles();
    this.update();
  }

  removeWaypoint(index: number) {
    if (index >= 0 && index < this.waypoints.length) {
      this.waypoints.splice(index, 1);
      this.syncWaypointHandles();
      this.update();
    }
  }

  getWaypoints(): IPointData[] {
    return this.waypoints.map((p) => ({ ...p }));
  }

  setWaypoints(points: IPointData[]) {
    this.waypoints = points.map((p) => ({ ...p }));
    this.cleanupWaypoints();
    this.syncWaypointHandles();
    this.update();
  }

  private cleanupWaypoints(): boolean {
    if (this.waypoints.length < 3) return false;
    const kept = this.waypoints.filter((point, index) => {
      if (index === 0 || index === this.waypoints.length - 1) return true;
      const previous = this.waypoints[index - 1];
      const next = this.waypoints[index + 1];
      return !isPointOnSegment(point, previous, next, 1);
    });
    if (kept.length === this.waypoints.length) return false;
    this.waypoints = kept;
    return true;
  }

  private syncWaypointHandles() {
    // 移除多余的 handle
    while (this.waypointHandles.length > this.waypoints.length) {
      const handle = this.waypointHandles.pop();
      if (handle) handle.destroy();
    }
    // 添加不足的 handle
    while (this.waypointHandles.length < this.waypoints.length) {
      const handle = new Rect({
        width: HANDLE_SIZE,
        height: HANDLE_SIZE,
        cornerRadius: HANDLE_SIZE / 2,
        fill: "#ffffff",
        stroke: "#ff6b35",
        strokeWidth: 1.5,
        draggable: true,
        around: "center",
        name: "waypoint-handle",
        visible: this.handlesVisible,
        editable: false,
        hittable: this.handlesVisible,
      });
      this.waypointHandles.push(handle);
      this.add(handle);

      // 拖拽 waypoint handle 更新位置
      handle.on("drag", (e: { target: { x: number; y: number } }) => {
        const idx = this.waypointHandles.indexOf(handle);
        if (idx >= 0) {
          this.waypoints[idx] = {
            x: e.target.x + HANDLE_SIZE / 2,
            y: e.target.y + HANDLE_SIZE / 2,
          };
          this.update();
        }
      });
      handle.on("drag.end", () => {
        if (this.cleanupWaypoints()) {
          this.syncWaypointHandles();
          this.update();
        }
        this.options.onEndpointEditEnd?.();
      });
    }
    // 更新 handle 位置
    this.waypoints.forEach((wp, i) => {
      const handle = this.waypointHandles[i];
      if (handle) {
        handle.x = wp.x - HANDLE_SIZE / 2;
        handle.y = wp.y - HANDLE_SIZE / 2;
      }
    });
  }
}

export function syncConnectors(app: App) {
  const endBatch = beginRoutingBatch(app);
  try {
    visitConnectors(app.tree.children as IUI[] | undefined, (connector) => connector.update());
  } finally {
    endBatch();
  }
}

export interface RefineRoutesOptions {
  /** Runtime nodes touched by the current Agent turn; only attached/nearby connectors are refined. */
  affectedNodes?: readonly IUI[];
  /** Number of refinement passes (default 2, max 3). */
  passes?: number;
  /** Hard cap on refined connectors; larger sets are skipped to avoid global reflow. */
  maxConnectors?: number;
}

/** Post-turn Agent refinement: iterate a bounded connector subset to remove wire crossings and overlaps. */
export function refineConnectorRoutes(app: App, options: RefineRoutesOptions = {}): number {
  const maxConnectors = options.maxConnectors ?? 64;
  const all: Connector[] = [];
  visitConnectors(app.tree.children as IUI[] | undefined, (connector) => {
    if (connector.canAutoRefine()) all.push(connector);
  });
  if (all.length <= 1) return 0;

  let selected = all;
  const affected = options.affectedNodes ?? [];
  if (affected.length > 0) {
    const affectedSet = new Set(affected);
    const affectedBounds = affected
      .map((node) => getNodeBoundsBox(node))
      .filter((bounds): bounds is BoundsBox => Boolean(bounds))
      .map((bounds) => inflateBounds(bounds, ROUTE_GRID_SIZE));
    const attached: Connector[] = [];
    const nearby: Array<{ connector: Connector; distance: number }> = [];
    const maxNearbyDistanceSq = (ROUTE_GRID_SIZE * 4) ** 2;
    for (const connector of all) {
      const { fromNode, toNode } = connector.getEndpointNodes();
      if ((fromNode && affectedSet.has(fromNode)) || (toNode && affectedSet.has(toNode))) {
        attached.push(connector);
        continue;
      }
      const points = connector.getRoutePoints();
      if (points.length < 2 || affectedBounds.length === 0) continue;
      const box = boundsOfPoints(points);
      let distance = Infinity;
      for (const area of affectedBounds) {
        if (boundsOverlap(box, area)) {
          distance = 0;
          break;
        }
        distance = Math.min(distance, boundsCenterDistance(box, area));
      }
      if (distance < maxNearbyDistanceSq) nearby.push({ connector, distance });
    }
    nearby.sort((a, b) => a.distance - b.distance);
    selected = [...attached, ...nearby.map((item) => item.connector)].slice(0, maxConnectors);
  } else if (all.length > maxConnectors) {
    return 0;
  }
  if (selected.length <= 1) return 0;

  // Short links settle first; long trunks then route around them instead of
  // forcing already-settled local links to move.
  const ordered = [...selected].sort((a, b) => connectorSpan(a) - connectorSpan(b));
  const snapshot = () => ordered.map((connector) => connector.getRoutePoints());
  const scoreOf = (routes: IPointData[][]) => countRouteConflicts(routes)
    + ordered.reduce((sum, connector) => sum + (connector.isCrossingObstacles() ? 6 : 0), 0);

  let best = snapshot();
  let bestScore = scoreOf(best);
  const passes = Math.max(1, Math.min(3, options.passes ?? 2));
  for (let pass = 0; pass < passes; pass++) {
    const endBatch = beginRoutingBatch(app);
    try {
      for (const connector of ordered) connector.update();
    } finally {
      endBatch();
    }
    const current = snapshot();
    const currentScore = scoreOf(current);
    if (currentScore < bestScore) {
      bestScore = currentScore;
      best = current;
    }
  }
  if (scoreOf(snapshot()) > bestScore) {
    const endBatch = beginRoutingBatch(app);
    try {
      ordered.forEach((connector, index) => connector.applyRoutePoints(best[index]));
    } finally {
      endBatch();
    }
  }
  return ordered.length;
}

export function hasConnectors(app: App) {
  let found = false;
  visitConnectors(app.tree.children as IUI[] | undefined, () => { found = true; });
  return found;
}

function visitConnectors(nodes: IUI[] | undefined, visit: (connector: Connector) => void) {
  for (const node of nodes ?? []) {
    if (node instanceof Connector) visit(node);
    else visitConnectors((node as IUI & { children?: IUI[] }).children, visit);
  }
}

export function createConnector(app: App, onEndpointEditEnd?: () => void) {
  return new Connector(app, {
    fromPoint: { x: 0, y: 0 },
    toPoint: { x: 0, y: 0 },
    getNodeId: (node: IUI) => String(node.innerId),
    onEndpointEditEnd,
  });
}

export function isConnector(value: unknown): value is Connector {
  return value instanceof Connector;
}

type ConnectorGeometryUpdatedHandler = (connector: Connector) => void;
const geometryUpdatedHandlers = new Set<ConnectorGeometryUpdatedHandler>();

/** Register a listener for connector path/geometry updates (e.g. label follow). */
export function onConnectorGeometryUpdated(handler: ConnectorGeometryUpdatedHandler) {
  geometryUpdatedHandlers.add(handler);
  return () => geometryUpdatedHandlers.delete(handler);
}

function notifyConnectorGeometryUpdated(connector: Connector) {
  updateSharedRoute(connector.rootApp, connector);
  if (geometryUpdatedHandlers.size === 0) return;
  geometryUpdatedHandlers.forEach((handler) => handler(connector));
}

function hasNodeEndpoints(
  options: ConnectorOptions,
): options is ConnectorOptions & { from: IUI; to: IUI } {
  return "from" in options && Boolean(options.from) && "to" in options && Boolean(options.to);
}

function normalizeOptions(options: Partial<RuntimeOptions>): RuntimeOptions {
  return {
    ...options,
    padding: options.padding ?? DEFAULT_PADDING,
    margin: options.margin ?? DEFAULT_MARGIN,
    cornerRadius: options.cornerRadius ?? DEFAULT_CORNER_RADIUS,
    routeType: options.routeType || "orthogonal",
    bezierCurvature: options.bezierCurvature ?? DEFAULT_BEZIER_CURVATURE,
  };
}

function createHandle() {
  return new Rect({
    width: HANDLE_SIZE,
    height: HANDLE_SIZE,
    cornerRadius: HANDLE_SIZE / 2,
    fill: "#ffffff",
    stroke: "#278bfe",
    strokeWidth: 1,
    visible: false,
    editable: false,
    // Hidden until selected; must not steal hits from the connector wire.
    hittable: false,
    draggable: true,
  });
}

function isPointOnSegment(
  point: IPointData,
  start: IPointData,
  end: IPointData,
  tolerance: number,
): boolean {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y) <= tolerance;
  const ratio = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared;
  if (ratio < 0 || ratio > 1) return false;
  const projectedX = start.x + dx * ratio;
  const projectedY = start.y + dy * ratio;
  return Math.hypot(point.x - projectedX, point.y - projectedY) <= tolerance;
}

export function getConnectableNode(picked: IUI, root: IUI): IUI | undefined {
  if (picked === root) return undefined;
  let node: IUI | undefined = picked;
  while (node && node !== root && !isConnectableNode(node, root)) {
    node = node.parent as IUI | undefined;
  }
  return node && node !== root ? node : undefined;
}

export function visitConnectableNodes(
  nodes: readonly IUI[] | undefined,
  root: IUI,
  visit: (node: IUI, depth: number) => void,
  ignoredNodes: readonly IUI[] = [],
  depth = 0,
): void {
  for (const node of nodes ?? []) {
    if (node === root || node.visible === false || node instanceof Connector) continue;
    if (isConnectableNode(node, root) && !ignoredNodes.includes(node)) visit(node, depth);
    visitConnectableNodes(
      (node as IUI & { children?: IUI[] }).children,
      root,
      visit,
      ignoredNodes,
      depth + 1,
    );
  }
}

function isConnectableNode(node: IUI, root: IUI): boolean {
  if (node === root || node instanceof Connector || node.visible === false) return false;
  const attrs = node as unknown as Record<string, unknown>;
  if (attrs.curvedTextRole !== undefined || typeof attrs.swimlaneRole === "string") return false;
  if (typeof attrs.id === "string" || typeof attrs.id === "number") return true;
  return !node.parent || node.parent === root;
}

function distanceToBounds(
  point: IPointData,
  bounds: { x: number; y: number; width: number; height: number },
) {
  const dx = Math.max(bounds.x - point.x, 0, point.x - (bounds.x + bounds.width));
  const dy = Math.max(bounds.y - point.y, 0, point.y - (bounds.y + bounds.height));
  return Math.hypot(dx, dy);
}

function isAutoPortOption(option: TargetOption | undefined): boolean {
  return !option?.linkPoint && (!option?.side || option.side === "auto");
}

function connectorPortOf(point: ConnectorPoint | undefined): ConnectorPort | undefined {
  return point?.node ? { side: point.side, percent: point.percent } : undefined;
}

function explicitPortOf(option: TargetOption | undefined): ConnectorPort | undefined {
  if (!option?.side || option.side === "auto") return undefined;
  return { side: option.side, percent: clamp(option.percent ?? 0.5, 0, 1) };
}

const CARDINAL_ONLY_FLOW_KINDS = new Set(["decision"]);

/** Diamonds touch their bounds only at the four cardinal midpoints. */
function hasConstrainedDescendant(node: IUI): boolean {
  const stack: Array<{ node: IUI; depth: number }> = [{ node, depth: 0 }];
  const seen = new Set<IUI>();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (seen.has(current.node)) continue;
    seen.add(current.node);
    for (const child of (current.node as IUI & { children?: IUI[] }).children ?? []) {
      if (
        CARDINAL_ONLY_FLOW_KINDS.has(getFlowShapeKind(child) ?? "")
        || isDiamondPath((child as unknown as { path?: unknown }).path)
      ) {
        return true;
      }
      if (current.depth < 6) stack.push({ node: child, depth: current.depth + 1 });
    }
  }
  return false;
}

function getConstrainedPercents(node: IUI | undefined): number[] | undefined {
  if (!node) return undefined;
  if (node.name === "判断" || hasConstrainedDescendant(node)) return [0.5];
  return undefined;
}

function isDiamondPath(path: unknown): boolean {
  if (typeof path !== "string") return false;
  return /^M\s*[-\d.]+\s+0\s+L\s*[-\d.]+\s+[-\d.]+\s+L\s*[-\d.]+\s+[-\d.]+\s+L\s+0\s+[-\d.]+\s+Z\s*$/i
    .test(path.trim());
}

function constrainPort(node: IUI, port: ConnectorPort): ConnectorPort {
  return getConstrainedPercents(node) ? { side: port.side, percent: 0.5 } : port;
}

/** Auto port for a node, snapped to the real outline when the node is non-rectangular. */
export function getAutoPortForNode(node: IUI, toward: IPointData): ConnectorPort {
  const bounds = getNodeBoundsBox(node) ?? { x: 0, y: 0, width: 0, height: 0 };
  const percents = getConstrainedPercents(node);
  if (percents) return { side: inferSideFromBounds(bounds, toward), percent: percents[0] };
  return chooseAutoPort(bounds, toward);
}

function resolveNodeEndpoint(
  node: IUI,
  option: TargetOption | undefined,
  toward: IPointData,
  globalPadding = DEFAULT_PADDING,
  globalMargin = DEFAULT_MARGIN,
): ConnectorPoint {
  if (option?.linkPoint) {
    const side =
      option.side && option.side !== "auto"
        ? option.side
        : inferSideByBounds(node, option.linkPoint);
    return pointEndpoint(option.linkPoint, side);
  }

  const bounds = getNodeBoundsBox(node) ?? { x: 0, y: 0, width: 0, height: 0 };
  const auto = !option?.side || option.side === "auto";
  const resolved = auto
    ? getAutoPortForNode(node, toward)
    : { side: option.side as ConnectorSide, percent: clamp(option?.percent ?? 0.5, 0, 1) };
  const constrained = constrainPort(node, resolved);
  const side = constrained.side;
  const percent = constrained.percent;
  const margin = option?.margin ?? globalMargin;
  const padding = option?.padding ?? globalPadding;
  const linkPoint = getSidePoint(bounds, side, percent, margin);
  const dir = sideDirection(side);

  return {
    node,
    side,
    percent,
    margin,
    padding,
    linkPoint,
    paddingPoint: { x: linkPoint.x + dir.x * padding, y: linkPoint.y + dir.y * padding },
  };
}

type BoundsBox = { x: number; y: number; width: number; height: number };

function containsNode(parent: IUI, node: IUI | undefined): boolean {
  for (let current = node; current; current = current.parent as IUI | undefined) {
    if (current === parent) return true;
  }
  return false;
}

function polylineLength(points: IPointData[]): number {
  let length = 0;
  for (let index = 1; index < points.length; index++) {
    length += Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y);
  }
  return length;
}

function connectorSpan(connector: Connector): number {
  const points = connector.getRoutePoints();
  if (points.length < 2) return Infinity;
  const first = points[0];
  const last = points[points.length - 1];
  return Math.abs(first.x - last.x) + Math.abs(first.y - last.y);
}

export function getNodeBoundsBox(node: IUI): BoundsBox | null {
  try {
    const bounds = node.getBounds("box", node.app?.tree ?? "page");
    if (
      bounds &&
      Number.isFinite(bounds.x) &&
      Number.isFinite(bounds.y) &&
      Number.isFinite(bounds.width) &&
      Number.isFinite(bounds.height) &&
      bounds.width > 0 && bounds.height > 0
    ) {
      return bounds;
    }
  } catch {
    // Layouter may throw before the first layout pass.
  }

  return readLocalBoundsBox(node);
}

function readLocalBoundsBox(node: IUI): BoundsBox | null {
  try {
    const x = typeof node.x === "number" ? node.x : 0;
    const y = typeof node.y === "number" ? node.y : 0;
    const stored = (node as unknown as Record<string, unknown>)[FLOW_BOX_SIZE_PROP] as
      | { width?: number; height?: number }
      | undefined;
    let width =
      typeof stored?.width === "number"
        ? stored.width
        : typeof node.width === "number"
          ? node.width
          : 0;
    let height =
      typeof stored?.height === "number"
        ? stored.height
        : typeof node.height === "number"
          ? node.height
          : 0;

    const children = (node as unknown as { children?: IUI[] }).children;
    if ((!width || !height) && Array.isArray(children)) {
      for (const child of children) {
        const childX = typeof child.x === "number" ? child.x : 0;
        const childY = typeof child.y === "number" ? child.y : 0;
        const childW = typeof child.width === "number" ? child.width : 0;
        const childH = typeof child.height === "number" ? child.height : 0;
        if (childW > 0 || childH > 0) {
          width = Math.max(width, childX + childW);
          height = Math.max(height, childY + childH);
        }
      }
    }

    if (!width && !height) return null;
    return { x, y, width, height };
  } catch {
    return null;
  }
}

function pointEndpoint(point: IPointData, side: ConnectorSide): ConnectorPoint {
  return {
    side,
    percent: 0.5,
    margin: 0,
    padding: 0,
    linkPoint: clonePoint(point),
    paddingPoint: clonePoint(point),
  };
}

function toLinkerPoint(linker: Linker, endpoint: ConnectorPoint) {
  if (!endpoint.node) {
    return { point: toLinkerLocalPoint(linker, endpoint.linkPoint), direction: endpoint.side };
  }

  const point = endpoint.side === "left"
    ? { x: 0, y: endpoint.percent, type: "percent" as const }
    : endpoint.side === "right"
      ? { x: 1, y: endpoint.percent, type: "percent" as const }
      : endpoint.side === "top"
        ? { x: endpoint.percent, y: 0, type: "percent" as const }
        : { x: endpoint.percent, y: 1, type: "percent" as const };
  const offset = endpoint.margin > 0
    ? {
      x: endpoint.side === "left" ? -endpoint.margin : endpoint.side === "right" ? endpoint.margin : 0,
      y: endpoint.side === "top" ? -endpoint.margin : endpoint.side === "bottom" ? endpoint.margin : 0,
    }
    : undefined;

  return { id: endpoint.node, direction: endpoint.side, point, offset };
}

function toLinkerLocalPoint(linker: Linker, pagePoint: IPointData): IPointData {
  return linker.getLocalPoint(pagePoint, linker.app?.tree);
}

function linkerLocalToPage(linker: Linker, point: IPointData): IPointData {
  return linker.getWorldPointByLocal(point, linker.app?.tree);
}

function readLinkerRoutePoints(linker: Linker): IPointData[] {
  const path = linker.__.path ?? [];
  const points: IPointData[] = [];
  let current: IPointData | undefined;
  let index = 0;

  while (index < path.length) {
    const command = path[index++];
    if (command === 1 || command === 2) {
      current = { x: path[index++], y: path[index++] };
      points.push(linkerLocalToPage(linker, current));
    } else if (command === 5 && current) {
      const control1 = { x: path[index++], y: path[index++] };
      const control2 = { x: path[index++], y: path[index++] };
      const end = { x: path[index++], y: path[index++] };
      for (let step = 1; step <= 8; step++) {
        points.push(linkerLocalToPage(linker, cubicBezierPoint(current, control1, control2, end, step / 8)));
      }
      current = end;
    } else if (command === 7 && current) {
      const control = { x: path[index++], y: path[index++] };
      const end = { x: path[index++], y: path[index++] };
      for (let step = 1; step <= 8; step++) {
        points.push(linkerLocalToPage(linker, quadraticBezierPoint(current, control, end, step / 8)));
      }
      current = end;
    } else if (command === 11) {
      continue;
    } else {
      break;
    }
  }

  return points;
}

function cubicBezierPoint(start: IPointData, control1: IPointData, control2: IPointData, end: IPointData, t: number) {
  const inverse = 1 - t;
  return {
    x: inverse ** 3 * start.x + 3 * inverse ** 2 * t * control1.x + 3 * inverse * t ** 2 * control2.x + t ** 3 * end.x,
    y: inverse ** 3 * start.y + 3 * inverse ** 2 * t * control1.y + 3 * inverse * t ** 2 * control2.y + t ** 3 * end.y,
  };
}

function quadraticBezierPoint(start: IPointData, control: IPointData, end: IPointData, t: number) {
  const inverse = 1 - t;
  return {
    x: inverse ** 2 * start.x + 2 * inverse * t * control.x + t ** 2 * end.x,
    y: inverse ** 2 * start.y + 2 * inverse * t * control.y + t ** 2 * end.y,
  };
}

export function buildRoute(
  fromLink: IPointData,
  from: IPointData,
  to: IPointData,
  toLink: IPointData,
  fromSide: ConnectorSide,
  toSide: ConnectorSide,
  routeType: ConnectorRouteType,
  cornerRadius: number,
  _bezierCurvature: number,
): ConnectorDrawResult {
  if (routeType === "straight" || routeType === "bezier") {
    return { points: [fromLink, toLink] };
  }

  if (routeType === "arc") {
    const control = arcControlPoint(fromLink, toLink, sideDirection(fromSide));
    return { points: sampleQuadratic(fromLink, control, toLink, 32) };
  }

  if (routeType === "elbow") {
    const fromHorizontal = fromSide === "left" || fromSide === "right";
    const bend = fromHorizontal ? { x: to.x, y: from.y } : { x: from.x, y: to.y };
    return { points: normalizePolyline([fromLink, from, bend, to, toLink]) };
  }

  const routePoints = buildOrthogonalPoints(from, to, fromSide, toSide);
  if (routeType === "smooth") {
    return {
      points: sampleRoundedPolyline(
        normalizePolyline([fromLink, ...routePoints, toLink]),
        Math.max(cornerRadius, 24),
      ),
    };
  }

  if (routeType === "custom") {
    return { points: sampleCatmullRom(normalizePolyline([fromLink, ...routePoints, toLink]), 8) };
  }

  return { points: normalizePolyline([fromLink, ...routePoints, toLink]) };
}

function buildOrthogonalPoints(
  from: IPointData,
  to: IPointData,
  fromSide: ConnectorSide,
  toSide: ConnectorSide,
) {
  const fromHorizontal = fromSide === "left" || fromSide === "right";
  const toHorizontal = toSide === "left" || toSide === "right";

  if (fromHorizontal && toHorizontal) {
    const midX = (from.x + to.x) / 2;
    return normalizePolyline([from, { x: midX, y: from.y }, { x: midX, y: to.y }, to]);
  }
  if (!fromHorizontal && !toHorizontal) {
    const midY = (from.y + to.y) / 2;
    return normalizePolyline([from, { x: from.x, y: midY }, { x: to.x, y: midY }, to]);
  }

  const bend = fromHorizontal ? { x: to.x, y: from.y } : { x: from.x, y: to.y };
  return normalizePolyline([from, bend, to]);
}

function normalizePolyline(points: IPointData[]) {
  const withoutDuplicates: IPointData[] = [];
  points.forEach((point) => {
    const last = withoutDuplicates[withoutDuplicates.length - 1];
    if (!last || last.x !== point.x || last.y !== point.y) withoutDuplicates.push(point);
  });

  const normalized: IPointData[] = [];
  for (let i = 0; i < withoutDuplicates.length; i++) {
    const prev = normalized[normalized.length - 1];
    const point = withoutDuplicates[i];
    const next = withoutDuplicates[i + 1];
    if (!prev || !next) {
      normalized.push(point);
      continue;
    }

    const collinear =
      (prev.x === point.x && point.x === next.x) || (prev.y === point.y && point.y === next.y);
    if (!collinear) normalized.push(point);
  }
  return normalized;
}

function getSidePoint(
  bounds: { x: number; y: number; width: number; height: number },
  side: ConnectorSide,
  percent: number,
  margin: number,
) {
  const x = bounds.x;
  const y = bounds.y;
  const w = bounds.width;
  const h = bounds.height;
  if (side === "top") return { x: x + w * percent, y: y - margin };
  if (side === "bottom") return { x: x + w * percent, y: y + h + margin };
  if (side === "left") return { x: x - margin, y: y + h * percent };
  return { x: x + w + margin, y: y + h * percent };
}

function inferSideByBounds(node: IUI, point: IPointData): ConnectorSide {
  const bounds = getNodeBoundsBox(node);
  if (!bounds) return "right";
  const left = Math.abs(point.x - bounds.x);
  const right = Math.abs(point.x - (bounds.x + bounds.width));
  const top = Math.abs(point.y - bounds.y);
  const bottom = Math.abs(point.y - (bounds.y + bounds.height));
  const min = Math.min(left, right, top, bottom);
  if (min === left) return "left";
  if (min === right) return "right";
  if (min === top) return "top";
  return "bottom";
}

function sideDirection(side: ConnectorSide) {
  if (side === "left") return { x: -1, y: 0 };
  if (side === "right") return { x: 1, y: 0 };
  if (side === "top") return { x: 0, y: -1 };
  return { x: 0, y: 1 };
}

function getBoundsCenter(bounds: { x: number; y: number; width: number; height: number }) {
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

function clonePoint(point: IPointData): IPointData {
  return { x: point.x, y: point.y };
}

function cloneTargetOption(option: TargetOption | undefined) {
  if (!option) return undefined;
  return {
    ...option,
    linkPoint: option.linkPoint ? clonePoint(option.linkPoint) : undefined,
    preferred: option.preferred ? { ...option.preferred } : undefined,
  };
}

function getNumericProperty(source: unknown, key: string, fallback: number) {
  const value = (source as Record<string, unknown>)[key];
  return typeof value === "number" ? value : fallback;
}

function syncConnectorStyle(connector: Connector) {
  const style = connector as unknown as {
    stroke?: unknown;
    strokeWidth?: unknown;
    dashPattern?: unknown;
    startArrow?: unknown;
    endArrow?: unknown;
  };
  connector.wire.stroke = style.stroke as never;
  connector.wire.strokeWidth =
    typeof style.strokeWidth === "number" ? style.strokeWidth : connector.wire.strokeWidth;
  connector.wire.startArrow = style.startArrow as never;
  connector.wire.endArrow = style.endArrow as never;
  connector.hitArea.strokeWidth = Math.max(
    getNumericProperty(connector.wire, "strokeWidth", 2) + 10,
    12,
  );
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

/** Midpoint along a polyline — used to park connector labels. */
function routeLabelAnchor(points: IPointData[]): IPointData | null {
  if (points.length < 2) return null;

  let totalLength = 0;
  const segmentLengths: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const length = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    segmentLengths.push(length);
    totalLength += length;
  }

  if (totalLength === 0) return clonePoint(points[Math.floor(points.length / 2)]);

  const halfLength = totalLength / 2;
  let accumulated = 0;
  for (let i = 0; i < segmentLengths.length; i++) {
    const segmentLength = segmentLengths[i];
    if (accumulated + segmentLength >= halfLength) {
      const t = segmentLength > 0 ? (halfLength - accumulated) / segmentLength : 0;
      return {
        x: points[i].x + t * (points[i + 1].x - points[i].x),
        y: points[i].y + t * (points[i + 1].y - points[i].y),
      };
    }
    accumulated += segmentLength;
  }

  return clonePoint(points[points.length - 1]);
}
