import type { NodeTypeRegistry } from "./node-type-registry";
import type { JsonObject } from "../document/model";
import { createFlowGraphNode } from "./flow-graph-view";
import { FLOW_BOX_SIZE_PROP, FLOW_SHAPE_KIND_PROP, type FlowNodeKind } from "./flow-node-shape";
import {
    SWIMLANE_DIRECTION_ATTR,
    SWIMLANE_HEADER_SIZE_ATTR,
    SWIMLANE_LANE_COUNT_ATTR,
    layoutSwimlane,
    rebuildSwimlaneVisuals,
} from "./swimlane-shape";
import {
    CURVED_TEXT_CURVATURE_ATTR,
    CURVED_TEXT_DOCUMENT_TYPE,
    CURVED_TEXT_FILL_ATTR,
    CURVED_TEXT_FONT_SIZE_ATTR,
    CURVED_TEXT_FONT_WEIGHT_ATTR,
    CURVED_TEXT_LETTER_SPACING_ATTR,
    CURVED_TEXT_TEXT_ATTR,
    layoutCurvedText,
} from "../tools/draw-curved-text";
import type { FlowGraphNode, FlowGraphNodeStyle } from "./flow-graph";
import type { IUI } from "leafer";
import { PropertyEvent } from "leafer";
import { toLeaferImageFilters } from "../document/image-filters";
import { WHITEBOARD } from "./whiteboard-palette";

export const FLOW_NODE_DOCUMENT_TYPE = "leafer-flow.flow-node";
export const SWIMLANE_DOCUMENT_TYPE = "Swimlane";

export function registerBuiltinNodeTypes(registry: NodeTypeRegistry) {
    for (const type of ["UI", "Group", "Box", "Frame", "Rect", "Ellipse", "Polygon", "Star", "Line", "Path", "Text", "Image", "Video", "Audio"]) {
        registry.register({
            type,
            version: 1,
            label: type,
            acceptsChildren: ["Group", "Box", "Frame"].includes(type),
            render(node, context): JsonObject {
                const data = structuredClone(node.data);
                delete data.customData;
                if (type === "Audio") return {
                    tag: "Group", x: data.x ?? 0, y: data.y ?? 0, width: data.width ?? 240, height: data.height ?? 64,
                    children: [
                        { tag: "Rect", width: data.width ?? 240, height: data.height ?? 64, fill: WHITEBOARD.families.sage.fill, stroke: WHITEBOARD.families.sage.stroke, strokeWidth: WHITEBOARD.strokeWidth, cornerRadius: 8 },
                        { tag: "Text", x: 12, y: 20, width: Number(data.width ?? 240) - 24, text: String(data.name ?? "Audio"), fontSize: 14, fill: WHITEBOARD.ink, textAlign: "center" },
                    ],
                };
                if (type === "Image" || type === "Video") {
                    delete data.poster;
                    const filters = type === "Image" ? toLeaferImageFilters(data.imageFilters) : [];
                    if (type === "Image") delete data.imageFilters;
                    if (typeof data.assetId === "string") {
                        const url = context.resolveAsset(data.assetId);
                        if (filters.length) {
                            data.fill = { type: "image", url, mode: "stretch", filter: filters };
                            delete data.url;
                        } else {
                            data.url = type === "Video" ? `${url}#${node.id}` : url;
                        }
                    }
                    delete data.assetId;
                }
                return { ...data, tag: type };
            },
            read: type === "Video" || type === "Audio" ? (_view, previous) => structuredClone(previous) : (view, previous) => ({ ...previous, ...view }),
        });
    }
    registry.register({
        type: CURVED_TEXT_DOCUMENT_TYPE,
        version: 1,
        label: "弧形文字",
        acceptsChildren: false,
        defaults: {
            text: "弧形文字", curvature: 0.6, fontSize: 20,
            fill: WHITEBOARD.ink, fontWeight: "500", letterSpacing: 0,
            width: 200, height: 80,
        },
        validate(data) {
            if (typeof data.text !== "string") throw new Error("Curved text is required");
            for (const key of ["width", "height"]) {
                if (typeof data[key] !== "number" || !Number.isFinite(data[key]) || data[key] <= 0) {
                    throw new Error("Curved text dimensions must be positive");
                }
            }
        },
        render(node) {
            const data = structuredClone(node.data);
            delete data.customData;
            return {
                tag: CURVED_TEXT_DOCUMENT_TYPE,
                editable: true,
                name: "弧形文字",
                ...data,
                [CURVED_TEXT_TEXT_ATTR]: String(data.text ?? "弧形文字"),
                [CURVED_TEXT_CURVATURE_ATTR]: Number(data.curvature ?? 0.6),
                [CURVED_TEXT_FONT_SIZE_ATTR]: Number(data.fontSize ?? 20),
                [CURVED_TEXT_FILL_ATTR]: String(data.fill ?? WHITEBOARD.ink),
                [CURVED_TEXT_FONT_WEIGHT_ATTR]: String(data.fontWeight ?? "bold"),
                [CURVED_TEXT_LETTER_SPACING_ATTR]: Number(data.letterSpacing ?? 0),
            };
        },
        hydrate(runtime) {
            runtime.on(PropertyEvent.CHANGE, (event: PropertyEvent) => {
                if (["width", "height", CURVED_TEXT_TEXT_ATTR, CURVED_TEXT_CURVATURE_ATTR,
                    CURVED_TEXT_FONT_SIZE_ATTR, CURVED_TEXT_FILL_ATTR,
                    CURVED_TEXT_FONT_WEIGHT_ATTR, CURVED_TEXT_LETTER_SPACING_ATTR].includes(event.attrName)) {
                    layoutCurvedText(runtime);
                }
            });
            layoutCurvedText(runtime);
        },
        read(view, previous) {
            const attrs = view as unknown as Record<string, unknown>;
            const next = structuredClone(previous);
            if (typeof attrs[CURVED_TEXT_TEXT_ATTR] === "string") next.text = attrs[CURVED_TEXT_TEXT_ATTR];
            if (typeof attrs[CURVED_TEXT_CURVATURE_ATTR] === "number") next.curvature = attrs[CURVED_TEXT_CURVATURE_ATTR];
            if (typeof attrs[CURVED_TEXT_FONT_SIZE_ATTR] === "number") next.fontSize = attrs[CURVED_TEXT_FONT_SIZE_ATTR];
            if (typeof attrs[CURVED_TEXT_FILL_ATTR] === "string") next.fill = attrs[CURVED_TEXT_FILL_ATTR];
            if (typeof attrs[CURVED_TEXT_FONT_WEIGHT_ATTR] === "string") next.fontWeight = attrs[CURVED_TEXT_FONT_WEIGHT_ATTR];
            if (typeof attrs[CURVED_TEXT_LETTER_SPACING_ATTR] === "number") next.letterSpacing = attrs[CURVED_TEXT_LETTER_SPACING_ATTR];
            return next;
        },
    });
    registry.register({
        type: "Flow",
        version: 1,
        label: "自动布局容器",
        acceptsChildren: true,
        defaults: {
            flow: "y", gap: 12, padding: 16, width: 220, height: 160,
            fill: WHITEBOARD.surface, stroke: WHITEBOARD.border, strokeWidth: WHITEBOARD.strokeWidth, cornerRadius: 12,
        },
        validate(data) {
            for (const key of ["width", "height"]) {
                if (typeof data[key] !== "number" || !Number.isFinite(data[key]) || data[key] <= 0) {
                    throw new Error("Flow container dimensions must be positive");
                }
            }
            if (data.flow !== undefined && data.flow !== "x" && data.flow !== "y") {
                throw new Error("Flow direction must be x or y");
            }
        },
        render(node) {
            const data = structuredClone(node.data);
            delete data.customData;
            return { flow: "y", gap: 12, padding: 16, ...data, tag: "Flow" };
        },
    });
    registry.register({
        type: SWIMLANE_DOCUMENT_TYPE,
        version: 1,
        label: "泳道",
        acceptsChildren: true,
        defaults: {
            swimlaneDirection: "x", swimlaneHeaderSize: 32, swimlaneLaneCount: 3,
            width: 540, height: 320, name: "泳道",
        },
        validate(data) {
            for (const key of ["width", "height"]) {
                if (typeof data[key] !== "number" || !Number.isFinite(data[key]) || data[key] <= 0) {
                    throw new Error("Swimlane dimensions must be positive");
                }
            }
            if (data.swimlaneDirection !== undefined && data.swimlaneDirection !== "x" && data.swimlaneDirection !== "y") {
                throw new Error("Swimlane direction must be x or y");
            }
            if (data.swimlaneHeaderSize !== undefined && (typeof data.swimlaneHeaderSize !== "number" || data.swimlaneHeaderSize < 16)) {
                throw new Error("Swimlane header size must be at least 16");
            }
        },
        render(node) {
            const data = structuredClone(node.data);
            delete data.customData;
            // Lane visuals persist as real document children; render only the
            // group so the adapter appends children without duplicating them.
            return { swimlaneDirection: "x", swimlaneHeaderSize: 32, ...data, tag: "Swimlane" };
        },
        hydrate(runtime, node) {
            void node;
            // Canvas drag-resize between re-renders must keep lanes aligned.
            runtime.on(PropertyEvent.CHANGE, (event: PropertyEvent) => {
                if (["width", "height", SWIMLANE_DIRECTION_ATTR, SWIMLANE_HEADER_SIZE_ATTR,
                    SWIMLANE_LANE_COUNT_ATTR].includes(event.attrName)) {
                    rebuildSwimlaneVisuals(runtime);
                    layoutSwimlane(runtime);
                }
            });
            rebuildSwimlaneVisuals(runtime);
            layoutSwimlane(runtime);
        },
        read(view, previous) {
            const attrs = view as unknown as Record<string, unknown>;
            const next = structuredClone(previous);
            if (typeof attrs[SWIMLANE_DIRECTION_ATTR] === "string") next[SWIMLANE_DIRECTION_ATTR] = attrs[SWIMLANE_DIRECTION_ATTR];
            if (typeof attrs[SWIMLANE_HEADER_SIZE_ATTR] === "number") next[SWIMLANE_HEADER_SIZE_ATTR] = attrs[SWIMLANE_HEADER_SIZE_ATTR];
            if (typeof attrs[SWIMLANE_LANE_COUNT_ATTR] === "number") next[SWIMLANE_LANE_COUNT_ATTR] = attrs[SWIMLANE_LANE_COUNT_ATTR];
            return next;
        },
    });
    registry.register({
        type: FLOW_NODE_DOCUMENT_TYPE,
        version: 1,
        label: "流程图节点",
        acceptsChildren: true,
        defaults: { kind: "process", text: "处理", x: 0, y: 0, width: 140, height: 56, style: { fill: WHITEBOARD.paper, stroke: WHITEBOARD.border, strokeWidth: WHITEBOARD.strokeWidth } },
        validate(data) {
            if (typeof data.kind !== "string" || typeof data.text !== "string") throw new Error("Flow node kind and text are required");
            for (const key of ["width", "height"]) if (typeof data[key] !== "number" || !Number.isFinite(data[key]) || data[key] <= 0) throw new Error("Flow node dimensions must be positive");
        },
        render(node) {
            const style = node.data.style && typeof node.data.style === "object" && !Array.isArray(node.data.style)
                ? node.data.style as unknown as FlowGraphNodeStyle : undefined;
            const runtime = createFlowGraphNode({
                id: node.id,
                kind: node.data.kind as FlowNodeKind,
                text: String(node.data.text),
                x: Number(node.data.x),
                y: Number(node.data.y),
                width: Number(node.data.width),
                height: Number(node.data.height),
                ...(style ? { style } : {}),
            } satisfies FlowGraphNode);
            try {
                const view = runtime.toJSON() as JsonObject;
                const children = Array.isArray(view.children) ? view.children as JsonObject[] : [];
                const text = children.find((child) => child.tag === "Text");
                if (text) {
                    if (typeof node.data.fontSize === "number") text.fontSize = node.data.fontSize;
                    if (typeof node.data.textColor === "string") text.fill = node.data.textColor;
                }
                const shape = children.find((child) => child.tag !== "Text");
                const style = node.data.style && typeof node.data.style === "object" && !Array.isArray(node.data.style)
                    ? node.data.style as unknown as JsonObject : {};
                if (shape) {
                    if (typeof style.fill === "string") shape.fill = style.fill;
                    if (typeof style.stroke === "string") shape.stroke = style.stroke;
                    if (typeof style.strokeWidth === "number") shape.strokeWidth = style.strokeWidth;
                    if (typeof style.opacity === "number") shape.opacity = style.opacity;
                    if (typeof style.cornerRadius === "number") shape.cornerRadius = style.cornerRadius;
                }
                return view;
            }
            finally { runtime.destroy(); }
        },
        hydrate(view: IUI, node) {
            const children = (view as IUI & { children?: IUI[] }).children ?? [];
            if (children[0]) (children[0] as IUI & { [FLOW_SHAPE_KIND_PROP]?: FlowNodeKind })[FLOW_SHAPE_KIND_PROP] = node.data.kind as FlowNodeKind;
            (view as IUI & { [FLOW_BOX_SIZE_PROP]?: { width: number; height: number } })[FLOW_BOX_SIZE_PROP] = {
                width: Number(node.data.width), height: Number(node.data.height),
            };
        },
        read(view, previous, runtime) {
            const next = structuredClone(previous);
            const children = Array.isArray(view.children) ? view.children as JsonObject[] : [];
            const text = children.find((child) => child.tag === "Text");
            if (typeof text?.text === "string") next.text = text.text;
            if (typeof text?.fontSize === "number") next.fontSize = text.fontSize;
            if (typeof text?.fill === "string") next.textColor = text.fill;
            const shape = children.find((child) => child.tag !== "Text");
            if (shape) {
                const style = next.style && typeof next.style === "object" && !Array.isArray(next.style)
                    ? next.style as JsonObject : {};
                for (const [viewKey, modelKey] of [["fill", "fill"], ["stroke", "stroke"], ["strokeWidth", "strokeWidth"], ["opacity", "opacity"], ["cornerRadius", "cornerRadius"]]) {
                    const value = shape[viewKey!];
                    if (value !== undefined) style[modelKey!] = value;
                }
                next.style = style;
            }
            const size = (runtime as (IUI & { [FLOW_BOX_SIZE_PROP]?: { width: number; height: number } }) | undefined)?.[FLOW_BOX_SIZE_PROP];
            if (size) { next.width = size.width; next.height = size.height; }
            return next;
        },
    });
}
