import { TOOL_NAME } from "./constants";
import type { DocumentEdge, DocumentNode } from "./document/model";
import { WHITEBOARD } from "./core/whiteboard-palette";
import { createDocumentId } from "./document/ids";
import { FLOW_NODE_DOCUMENT_TYPE } from "./core/builtin-node-types";
import {
  CURVED_TEXT_CURVATURE_ATTR,
  CURVED_TEXT_DOCUMENT_TYPE,
  CURVED_TEXT_FILL_ATTR,
  CURVED_TEXT_FONT_SIZE_ATTR,
  CURVED_TEXT_FONT_WEIGHT_ATTR,
  CURVED_TEXT_LETTER_SPACING_ATTR,
  CURVED_TEXT_TEXT_ATTR,
} from "./tools/draw-curved-text";
import {
  SWIMLANE_DIRECTION_ATTR,
  SWIMLANE_HEADER_SIZE_ATTR,
  SWIMLANE_LANE_COUNT_ATTR,
  SWIMLANE_DEFAULT_HEADER_SIZE,
  SWIMLANE_DEFAULT_LANES,
} from "./core/swimlane-shape";
import { SWIMLANE_DOCUMENT_TYPE } from "./core/builtin-node-types";
import { toolDefinitions } from "./tool-definitions";

export interface ShapeCreationSpec {
  tool: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
}

export type ShapeDocumentFactory = (spec: ShapeCreationSpec, label: string) => DocumentNode | null;

const shapeDocumentFactories = new Map<string, ShapeDocumentFactory>();

export function registerShapeDocumentFactory(tool: string, factory: ShapeDocumentFactory): () => void {
  shapeDocumentFactories.set(tool, factory);
  return () => {
    if (shapeDocumentFactories.get(tool) === factory) shapeDocumentFactories.delete(tool);
  };
}

export function hasShapeDocumentFactory(tool: string): boolean {
  return shapeDocumentFactories.has(tool);
}

function textNode(spec: ShapeCreationSpec, text: string, widthInset = 20, heightInset = 20): DocumentNode {
  return {
    id: createDocumentId("n"),
    type: "Text",
    version: 1,
    data: {
      x: 10,
      y: 10,
      width: Math.max(spec.width - widthInset, 1),
      height: Math.max(spec.height - heightInset, 1),
      text,
      fill: WHITEBOARD.ink,
      fontSize: 12,
      fontWeight: "500",
      textAlign: "center",
      verticalAlign: "middle",
      editable: true,
      draggable: false,
    },
    children: [],
  };
}

function shapeText(definitionLabel: string, spec: ShapeCreationSpec) {
  return spec.text?.trim() || definitionLabel;
}

registerShapeDocumentFactory("draw_rect", (spec, label) => {
  const text = shapeText(label, spec);
  return {
    id: createDocumentId("n"),
    type: "Group",
    version: 1,
    data: { x: spec.x, y: spec.y, width: spec.width, height: spec.height, name: "矩形", editable: true },
    children: [
      { id: createDocumentId("n"), type: "Rect", version: 1, data: { x: 0, y: 0, width: spec.width, height: spec.height, fill: WHITEBOARD.paper, stroke: WHITEBOARD.border, strokeWidth: WHITEBOARD.strokeWidth, cornerRadius: WHITEBOARD.cornerRadius, opacity: 1, editable: false }, children: [] },
      textNode(spec, text),
    ],
  };
});
registerShapeDocumentFactory("draw_circle", (spec, label) => {
  const text = shapeText(label, spec);
  return {
    id: createDocumentId("n"),
    type: "Group",
    version: 1,
    data: { x: spec.x, y: spec.y, width: spec.width, height: spec.height, name: "圆形", editable: true },
    children: [
      { id: createDocumentId("n"), type: "Ellipse", version: 1, data: { x: 0, y: 0, width: spec.width, height: spec.height, fill: WHITEBOARD.paper, stroke: WHITEBOARD.border, strokeWidth: WHITEBOARD.strokeWidth, opacity: 1, editable: false }, children: [] },
      textNode(spec, text),
    ],
  };
});
registerShapeDocumentFactory("draw_diamond", (spec, label) => {
  const text = shapeText(label, spec);
  return {
    id: createDocumentId("n"),
    type: "Group",
    version: 1,
    data: { x: spec.x, y: spec.y, width: spec.width, height: spec.height, name: "判断", editable: true },
    children: [
      { id: createDocumentId("n"), type: "Path", version: 1, data: { x: 0, y: 0, width: spec.width, height: spec.height, path: `M ${spec.width / 2} 0 L ${spec.width} ${spec.height / 2} L ${spec.width / 2} ${spec.height} L 0 ${spec.height / 2} Z`, fill: WHITEBOARD.paper, stroke: WHITEBOARD.border, strokeWidth: WHITEBOARD.strokeWidth, opacity: 1, editable: false }, children: [] },
      textNode(spec, text),
    ],
  };
});
registerShapeDocumentFactory("draw_text", (spec) => ({
  id: createDocumentId("n"),
  type: "Text",
  version: 1,
  data: { x: spec.x, y: spec.y, width: spec.width, height: spec.height, text: spec.text?.trim() || "文本", fill: "#000000", fontSize: 16, name: "文本", editable: true },
  children: [],
}));
registerShapeDocumentFactory("draw_freehand", (spec) => ({
  id: createDocumentId("n"),
  type: "Path",
  version: 1,
  data: { x: spec.x, y: spec.y, width: spec.width, height: spec.height, name: "自由绘制", path: `M 0 0 L ${spec.width} ${spec.height}`, stroke: WHITEBOARD.border, strokeWidth: WHITEBOARD.strokeWidth, opacity: 1, strokeLineCap: "round", strokeLineJoin: "round", editable: true },
  children: [],
}));
registerShapeDocumentFactory("draw_container", (spec) => ({
  id: createDocumentId("n"),
  type: "Flow",
  version: 1,
  data: { x: spec.x, y: spec.y, width: spec.width, height: spec.height, name: "容器", fill: WHITEBOARD.surface, stroke: WHITEBOARD.border, strokeWidth: WHITEBOARD.strokeWidth, cornerRadius: 12, opacity: 1, flow: "y", gap: 12, padding: 16, editable: true },
  children: [],
}));
registerShapeDocumentFactory("draw_curved_text", (spec) => ({
  id: createDocumentId("n"),
  type: CURVED_TEXT_DOCUMENT_TYPE,
  version: 1,
  data: {
    x: spec.x, y: spec.y, width: spec.width, height: spec.height, name: "弧形文字",
    text: spec.text?.trim() || "弧形文字", curvature: 0.6, fontSize: 20, fill: WHITEBOARD.ink, fontWeight: "500", letterSpacing: 0,
    [CURVED_TEXT_TEXT_ATTR]: spec.text?.trim() || "弧形文字",
    [CURVED_TEXT_CURVATURE_ATTR]: 0.6,
    [CURVED_TEXT_FONT_SIZE_ATTR]: 20,
    [CURVED_TEXT_FILL_ATTR]: WHITEBOARD.ink,
    [CURVED_TEXT_FONT_WEIGHT_ATTR]: "500",
    [CURVED_TEXT_LETTER_SPACING_ATTR]: 0,
  },
  children: [],
}));
registerShapeDocumentFactory("draw_swimlane", (spec) => ({
  id: createDocumentId("n"),
  type: SWIMLANE_DOCUMENT_TYPE,
  version: 1,
  data: { x: spec.x, y: spec.y, width: spec.width, height: spec.height, name: "泳道", [SWIMLANE_DIRECTION_ATTR]: "x", [SWIMLANE_HEADER_SIZE_ATTR]: SWIMLANE_DEFAULT_HEADER_SIZE, [SWIMLANE_LANE_COUNT_ATTR]: SWIMLANE_DEFAULT_LANES },
  children: [],
}));

for (const definition of toolDefinitions) {
  if (definition.registration.type !== "flow-node") continue;
  registerShapeDocumentFactory(definition.tool, (spec, label) => {
    const registration = definition.registration;
    if (registration.type !== "flow-node") return null;
    return {
      id: createDocumentId("n"),
      type: FLOW_NODE_DOCUMENT_TYPE,
      version: 1,
      data: {
        kind: registration.kind,
        text: shapeText(label, spec),
        x: spec.x,
        y: spec.y,
        width: spec.width,
        height: spec.height,
        style: {
          fill: registration.fill,
          stroke: registration.stroke,
          strokeWidth: registration.strokeWidth ?? WHITEBOARD.strokeWidth,
          opacity: 1,
          ...(registration.cornerRadius !== undefined ? { cornerRadius: registration.cornerRadius } : {}),
        },
      },
      children: [],
    };
  });
}

export function createDocumentShape(spec: ShapeCreationSpec): DocumentNode | null {
  const definition = toolDefinitions.find((item) => item.tool === spec.tool);
  if (!definition) return null;

  const registeredFactory = shapeDocumentFactories.get(spec.tool);
  if (registeredFactory) return registeredFactory(spec, definition.label);

  return null;
}

export function createDocumentConnector(spec: ShapeCreationSpec): DocumentEdge | null {
  if (spec.tool !== TOOL_NAME.DRAW_ARROW) return null;
  return {
    id: createDocumentId("e"),
    parentId: null,
    from: { x: spec.x, y: spec.y },
    to: { x: spec.x + Math.max(spec.width, 1), y: spec.y + Math.max(spec.height, 1) },
    data: {
      routeType: "orthogonal",
      endArrow: "arrow",
      stroke: WHITEBOARD.connectorStroke,
      strokeWidth: WHITEBOARD.connectorStrokeWidth,
      opacity: 1,
    },
  };
}
