import { PointerEvent, type IPointData, type IUI } from "leafer";
import {
  Connector,
  getAutoPortForNode,
  getConnectableNode,
  getNodeBoundsBox,
  pageToWorld,
  visitConnectableNodes,
} from "../core/connector";
import type { ConnectorRouteType, ConnectorSide } from "../core/connector";
import type { ConnectorPort } from "../core/connector-ports";
import type { IDrawOptions, IDrawResult } from "../types";
import { WHITEBOARD } from "../core/whiteboard-palette";
import { DrawBase } from "./draw-base";
import { getConnectorRouteType } from "../core/drawing-settings";

type ConnectorTargetReason = "none" | "hit" | "nearby" | "directional";

type ConnectorTarget = {
  node: IUI | null;
  point: IPointData;
  reason: ConnectorTargetReason;
  confidence: number;
  port?: ConnectorPort;
};

type EditableConnector = Connector & {
  routeType?: ReturnType<typeof getConnectorRouteType>;
};

export class DrawArrow extends DrawBase {
  private options: IDrawOptions;
  private startNode: IUI | null = null;
  private startAnchorPoint: IPointData | null = null;
  private startPort: ConnectorPort | undefined;
  private snapDisabled = false;
  private readonly BASE_SNAP_DISTANCE = 64;

  private getSnapDistance(): number {
    const scale = Math.abs(this.editor?.app.tree.scaleX || 1);
    return this.BASE_SNAP_DISTANCE / (scale > 0 ? scale : 1);
  }

  private getRouteType() {
    const routeType = this.editor?.document.snapshot().settings.connectorRouteType;
    const allowed: ConnectorRouteType[] = [
      "orthogonal", "bezier", "straight", "elbow", "arc", "smooth", "custom",
    ];
    if (allowed.some((type) => type === routeType)) return routeType as ConnectorRouteType;
    return getConnectorRouteType();
  }

  constructor(options?: IDrawOptions) {
    super();
    this.options = {
      stroke: WHITEBOARD.connectorStroke,
      strokeWidth: WHITEBOARD.connectorStrokeWidth,
      cornerRadius: 10,
      opacity: 1,
      ...options,
    };
  }

  protected onDown(evt: PointerEvent) {
    this.snapDisabled = evt.altKey;
    super.onDown(evt);
  }

  protected onMove(evt: PointerEvent) {
    this.snapDisabled = evt.altKey;
    super.onMove(evt);
  }

  protected createElement(startPoint: IPointData): IUI {
    if (!this.editor) {
      throw new Error("Editor is not initialized");
    }

    const startTarget = this.pickConnectableNode(startPoint);
    this.startNode = startTarget.node;
    this.startPort = startTarget.port;
    const fromPoint = startTarget.point;
    this.startAnchorPoint = fromPoint;

    const connector = new Connector(this.editor.app, {
      fromPoint,
      toPoint: fromPoint,
      stroke: this.options.stroke,
      strokeWidth: this.options.strokeWidth,
      cornerRadius: this.options.cornerRadius,
      endArrow: "arrow",
      routeType: this.getRouteType(),
      getNodeId: (node: IUI) => String(node.innerId),
    });

    connector.opacity = this.options.opacity;
    return connector;
  }

  protected updateElement(element: IUI, endPoint: IPointData): void {
    this.points[1] = endPoint;

    const startPoint = this.startAnchorPoint || this.points[0];
    if (startPoint) {
      const connector = element as Connector;
      const endTarget = this.pickConnectableNode(endPoint, startPoint, {
        ignoredNodes: this.getIgnoredNodes(connector),
      });
      connector.setPoints(startPoint, endTarget.point);
    }
  }

  protected onUp(evt: PointerEvent | null) {
    if (!this.element) {
      this.startAnchorPoint = null;
      this.startNode = null;
      this.startPort = undefined;
      this.snapDisabled = false;
      super.onUp(evt);
      return;
    }

    const connector = this.element as Connector;
    const rawEndPoint =
      evt && evt.getPagePoint
        ? this.toWorldPoint(evt.getPagePoint())
        : connector.getPoints()?.to || this.points[1] || { x: 0, y: 0 };
    const startPoint =
      this.startAnchorPoint || this.points[0] || connector.getPoints()?.from || rawEndPoint;
    const endTarget = evt?.altKey
      ? createFreeTarget(rawEndPoint)
      : this.pickConnectableNode(rawEndPoint, startPoint, {
        ignoredNodes: this.getIgnoredNodes(connector),
      });
    const endNode = endTarget.node;
    const startPort = this.startPort;
    const endPort = endTarget.port;

    (connector as EditableConnector).routeType = this.getRouteType();

    if (this.startNode && endNode && this.startNode !== endNode) {
      bindConnectorToNodes(connector, this.startNode, endNode, {
        opt1: this.getTargetOption(startPort),
        opt2: this.getTargetOption(endPort),
      });
    } else {
      const fromPoint =
        this.startAnchorPoint ||
        (this.startNode
          ? getNearestSideAnchor(this.startNode, endTarget.point).point
          : this.points[0] || { x: 0, y: 0 });
      const toPoint = endNode ? getNodeCenter(endNode) : endTarget.point;

      if (this.startNode || endNode) {
        if (!this.startNode) connector.startArrow = "circle";
        if (!endNode) connector.endArrow = "circle";
        connector.switchToMixedMode(
          {
            fromNode: this.startNode || undefined,
            toNode: endNode || undefined,
            fromPoint: this.startNode ? undefined : fromPoint,
            toPoint: endNode ? undefined : endTarget.point,
          },
        );
        const state = connector.getState();
        connector.setState(
          {
            ...state,
            opt1: this.startNode ? this.getTargetOption(startPort) : state.opt1,
            opt2: endNode ? this.getTargetOption(endPort) : state.opt2,
          } as never,
          (id: string | number) => {
            if (this.startNode && matchesNodeId(this.startNode, id)) return this.startNode;
            if (endNode && matchesNodeId(endNode, id)) return endNode;
            return undefined;
          },
        );
      } else {
        connector.setPoints(fromPoint, toPoint);
      }
    }

    connector.hittable = true;
    connector.opacity = 1;
    this.startAnchorPoint = null;
    this.startNode = null;
    this.startPort = undefined;
    super.onUp(evt);
  }

  protected getResult(): IDrawResult {
    return {
      action: "arrow",
      element: this.element,
    };
  }

  private pickConnectableNode(
    point: IPointData,
    toward?: IPointData,
    options: { ignoredNodes?: IUI[] } = {},
  ): ConnectorTarget {
    if (!this.editor || this.snapDisabled) return createFreeTarget(point);

    const root = this.editor.app.tree as unknown as IUI;
    // `point` is page/doc space; `app.pick()` expects viewport/world space.
    const hitPoint = pageToWorld(this.editor.app, point);
    const picked = this.editor.app.pick(hitPoint)?.target as IUI | undefined;
    const pickedNode = picked ? getConnectableNode(picked, root) : null;
    if (
      pickedNode &&
      !options.ignoredNodes?.includes(pickedNode) &&
      !(pickedNode instanceof Connector)
    ) {
      const anchor = getNearestSideAnchor(pickedNode, toward || point);
      return { node: pickedNode, point: anchor.point, reason: "hit", confidence: 1, port: anchor.port };
    }

    const ignoredNodes = options.ignoredNodes || [];
    const nearby = findNearestNode(this.editor.app.tree.children || [], root, point, ignoredNodes);
    if (nearby && nearby.distance <= this.getSnapDistance()) {
      const anchor = getNearestSideAnchor(nearby.node, toward || point);
      return {
        node: nearby.node,
        point: anchor.point,
        reason: "nearby",
        confidence: 1 - nearby.distance / this.getSnapDistance(),
        port: anchor.port,
      };
    }

    if (toward && this.startNode) {
      const directional = findDirectionalNode(
        this.editor.app.tree.children || [],
        root,
        toward,
        point,
        ignoredNodes,
        this.getSnapDistance() * 0.75,
      );
      if (directional) {
        const anchor = getNearestSideAnchor(directional.node, toward);
        return {
          node: directional.node,
          point: anchor.point,
          reason: "directional",
          confidence: 0.5,
          port: anchor.port,
        };
      }
    }

    return createFreeTarget(point);
  }

  private getIgnoredNodes(connector: Connector) {
    return [connector, ...(this.startNode ? [this.startNode] : [])];
  }

  private getTargetOption(port?: ConnectorPort): {
    side: "auto";
    percent: number;
    preferred?: ConnectorPort;
  } {
    return { side: "auto", percent: 0.5, preferred: port };
  }

  protected unBindEvents() {
    super.unBindEvents();
    this.startNode = null;
    this.startAnchorPoint = null;
    this.startPort = undefined;
    this.snapDisabled = false;
  }
}

function bindConnectorToNodes(
  connector: Connector,
  from: IUI,
  to: IUI,
  options: {
    opt1: ReturnType<DrawArrow["getTargetOption"]>;
    opt2: ReturnType<DrawArrow["getTargetOption"]>;
  },
) {
  connector.switchToNodeMode(from, to);
  const state = connector.getState();
  connector.setState(
    {
      ...state,
      opt1: options.opt1,
      opt2: options.opt2,
    } as never,
    (id: string | number) => {
      if (matchesNodeId(from, id)) return from;
      if (matchesNodeId(to, id)) return to;
      return undefined;
    },
  );
}

function createFreeTarget(point: IPointData): ConnectorTarget {
  return { node: null, point, reason: "none", confidence: 0 };
}

function matchesNodeId(node: IUI, id: string | number) {
  return String(node.innerId) === String(id) || String(node.id) === String(id);
}

function findNearestNode(
  nodes: IUI[],
  root: IUI,
  point: IPointData,
  ignoredNodes: IUI[] = [],
): { node: IUI; distance: number } | null {
  let nearest: { node: IUI; distance: number; depth: number } | null = null;

  visitConnectableNodes(nodes, root, (node, depth) => {
    const bounds = getNodeBoundsBox(node);
    if (!bounds) return;
    const distance = distanceToBounds(point, bounds);
    if (
      !nearest
      || distance < nearest.distance
      || (distance === nearest.distance && depth > nearest.depth)
    ) {
      nearest = { node, distance, depth };
    }
  }, ignoredNodes);

  return nearest;
}

function findDirectionalNode(
  nodes: IUI[],
  root: IUI,
  start: IPointData,
  point: IPointData,
  ignoredNodes: IUI[] = [],
  tolerance = 120,
): { node: IUI; distance: number } | null {
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length < 8) return null;

  const ux = dx / length;
  const uy = dy / length;
  let best: { node: IUI; distance: number; depth: number } | null = null;

  visitConnectableNodes(nodes, root, (node, depth) => {
    const bounds = getNodeBoundsBox(node);
    if (!bounds) return;
    const center = getBoundsCenter(bounds);
    const vx = center.x - start.x;
    const vy = center.y - start.y;
    const projection = vx * ux + vy * uy;
    if (projection <= length * 0.35) return;

    const perpendicular = Math.abs(vx * uy - vy * ux);
    const edgeDistance = distanceToBounds(point, bounds);
    const maxTolerance = Math.max(tolerance, Math.min(bounds.width, bounds.height) / 2);
    if (perpendicular > maxTolerance && edgeDistance > tolerance) return;

    const score = Math.max(0, projection - length) + perpendicular * 0.35 + edgeDistance * 0.2;
    if (!best || score < best.distance || (score === best.distance && depth > best.depth)) {
      best = { node, distance: score, depth };
    }
  }, ignoredNodes);

  return best;
}

function getBoundsCenter(bounds: { x: number; y: number; width: number; height: number }) {
  return {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
  };
}

function getNodeCenter(node: IUI): IPointData {
  const bounds = getNodeBoundsBox(node) ?? { x: 0, y: 0, width: 0, height: 0 };
  return {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
  };
}

function getNearestSideAnchor(
  node: IUI,
  toward: IPointData,
): { point: IPointData; side: ConnectorSide; port: ConnectorPort } {
  const bounds = getNodeBoundsBox(node) ?? { x: 0, y: 0, width: 0, height: 0 };
  const port = getAutoPortForNode(node, toward);
  const { side, percent } = port;
  if (side === "left") {
    return { side, port, point: { x: bounds.x, y: bounds.y + bounds.height * percent } };
  }
  if (side === "right") {
    return { side, port, point: { x: bounds.x + bounds.width, y: bounds.y + bounds.height * percent } };
  }
  if (side === "top") {
    return { side, port, point: { x: bounds.x + bounds.width * percent, y: bounds.y } };
  }
  return { side, port, point: { x: bounds.x + bounds.width * percent, y: bounds.y + bounds.height } };
}

function distanceToBounds(
  point: IPointData,
  bounds: { x: number; y: number; width: number; height: number },
) {
  const dx = Math.max(bounds.x - point.x, 0, point.x - (bounds.x + bounds.width));
  const dy = Math.max(bounds.y - point.y, 0, point.y - (bounds.y + bounds.height));
  return Math.hypot(dx, dy);
}
