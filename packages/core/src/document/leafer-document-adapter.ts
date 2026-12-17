import type { App, IUI } from "leafer";
import { Connector, createConnector } from "../core/connector";
import { CUSTOM_DATA_PROP } from "../constants";
import { normalizeAtomicGroups } from "../core/group-selection";
import {
    bindConnectorLabel,
    persistConnectorLabel,
    restoreConnectorLabelRuntimeProps,
    syncConnectorLabels,
    CONNECTOR_LABEL_PROP,
    CONNECTOR_LABEL_OFFSET_X_PROP,
    CONNECTOR_LABEL_OFFSET_Y_PROP,
} from "../core/connector-labels";
import type { DocumentEdge, DocumentEndpoint, DocumentNode, EditorDocument, JsonObject } from "./model";
import type { NodeTypeRegistry } from "../core/node-type-registry";
import type { ResourceService } from "./resources";
import { fromLeaferImageFilters } from "./image-filters";

const TRANSFORM_KEYS = ["x", "y", "width", "height", "rotation", "scaleX", "scaleY", "skewX", "skewY", "opacity"] as const;

/** Tag of the editor's internal multi-select helper element. */
const INTERNAL_SIMULATE_TAG = "SimulateElement";

/**
 * The leafer editor adds its multi-select helper (SimulateElement) into the
 * zoom layer whenever several elements are selected. Those runtime helpers
 * must never enter (or stay in) the document — otherwise they come back as
 * giant placeholder boxes after the next full render.
 */
function isInternalEditorElement(node: IUI): boolean {
    return node.tag === INTERNAL_SIMULATE_TAG
        || (node as IUI & { skipJSON?: boolean }).skipJSON === true;
}

function findDocumentNode(nodes: DocumentNode[], id: string): DocumentNode | undefined {
    for (const node of nodes) {
        if (node.id === id) return node;
        const child = findDocumentNode(node.children, id);
        if (child) return child;
    }
    return undefined;
}

export class LeaferDocumentAdapter {
    private ids = new WeakMap<IUI, string>();
    private runtimeById = new Map<string, IUI>();
    private models = new WeakMap<IUI, DocumentNode>();
    private lastRendered?: EditorDocument;
    private visualChildren = new WeakSet<IUI>();
    private transforms = new WeakMap<IUI, Record<string, unknown>>();
    private projecting = false;

    constructor(
        private app: App,
        private nodeTypes: NodeTypeRegistry,
        private resources: ResourceService,
        private onConnectorEndpointEditEnd?: () => void,
    ) { }

    get isProjecting() { return this.projecting; }

    acceptInteraction(document: EditorDocument) {
        const runtime = new Map<string, IUI>();
        const collect = (items: IUI[]) => {
            for (const item of items) {
                if (isInternalEditorElement(item)) continue;
                runtime.set(this.getId(item), item);
                if (!(item instanceof Connector)) collect(this.documentChildren(item));
            }
        };
        collect(this.app.tree.children as IUI[]);
        const remember = (nodes: DocumentNode[]) => {
            for (const node of nodes) {
                const view = runtime.get(node.id);
                if (view) this.rememberNode(node, view);
                remember(node.children);
            }
        };
        remember(document.nodes);
        // 交互提交会把运行时状态写回文档；同步基准快照，避免后续命令用旧值误判 patch。
        this.lastRendered = structuredClone(document);
    }

    getNode(id: string): IUI | undefined {
        const cached = this.runtimeById.get(id);
        if (cached && !cached.destroyed) return cached;
        // 交互新建、尚未经过全量 render 的节点走一次遍历，并回填索引。
        const visit = (nodes: IUI[]): IUI | undefined => {
            for (const node of nodes) {
                if (this.ids.get(node) === id) {
                    this.runtimeById.set(id, node);
                    return node;
                }
                const found = visit(this.children(node));
                if (found) return found;
            }
        };
        return visit(this.app.tree.children as IUI[]);
    }

    getId(node: IUI): string {
        if (this.visualChildren.has(node) && node.parent) return this.getId(node.parent);
        let id = this.ids.get(node);
        if (!id) {
            id = crypto.randomUUID();
            this.ids.set(node, id);
        }
        return id;
    }

    readInteraction(document: EditorDocument): EditorDocument {
        const next = structuredClone(document);
        const previousEdges = new Map(document.edges.map((edge) => [edge.id, edge]));
        const runtimeIds = new Map<string, string>();
        const register = (nodes: IUI[]) => {
            for (const node of nodes) {
                if (isInternalEditorElement(node)) continue;
                runtimeIds.set(String(node.innerId), this.getId(node));
                if (!(node instanceof Connector)) register(this.documentChildren(node));
            }
        };
        register(this.app.tree.children as IUI[]);
        const edges: DocumentEdge[] = [];
        const endpoint = (id: unknown, port: unknown, point: unknown): DocumentEndpoint => {
            const nodeId = id === undefined ? undefined : runtimeIds.get(String(id));
            if (nodeId) return { nodeId, port: this.json(port ?? {}) };
            const coordinates = point as { x?: number; y?: number } | undefined;
            return { x: coordinates?.x ?? 0, y: coordinates?.y ?? 0 };
        };
        const visit = (nodes: IUI[], parentId: string | null): DocumentNode[] => {
            const output: DocumentNode[] = [];
            for (const node of nodes) {
                if (isInternalEditorElement(node)) continue;
                const id = this.getId(node);
                if (node instanceof Connector) {
                    const state = this.json(node.getState());
                    const { fromId, toId, fromPoint, toPoint, opt1, opt2 } = state;
                    const data = { ...state };
                    delete data.mode;
                    delete data.fromId;
                    delete data.toId;
                    delete data.fromPoint;
                    delete data.toPoint;
                    const properties = { ...structuredClone(previousEdges.get(id)?.data ?? {}), ...data };
                    if (properties.locked !== undefined || node.locked === true) properties.locked = node.locked === true;
                    if (properties.visible !== undefined || node.visible === false) properties.visible = node.visible !== false;
                    if (properties.zIndex !== undefined || node.zIndex) properties.zIndex = Number(node.zIndex ?? 0);
                    edges.push({ id, parentId, from: endpoint(fromId, opt1, fromPoint), to: endpoint(toId, opt2, toPoint), data: properties });
                    continue;
                }
                const { data, type, version } = this.readNode(node);
                persistConnectorLabel(node, data);
                delete data.tag;
                delete data.children;
                const target = data[CONNECTOR_LABEL_PROP];
                const edgeId = target === undefined ? undefined : runtimeIds.get(String(target));
                const label = edgeId ? {
                    edgeId,
                    offsetX: Number(data[CONNECTOR_LABEL_OFFSET_X_PROP] ?? 0),
                    offsetY: Number(data[CONNECTOR_LABEL_OFFSET_Y_PROP] ?? 0),
                } : undefined;
                delete data[CONNECTOR_LABEL_PROP];
                delete data[CONNECTOR_LABEL_OFFSET_X_PROP];
                delete data[CONNECTOR_LABEL_OFFSET_Y_PROP];
                if (type === "Image" || type === "Video") {
                    const fill = data.fill && typeof data.fill === "object" && !Array.isArray(data.fill)
                        ? data.fill as JsonObject
                        : undefined;
                    const imageFill = type === "Image" && fill?.type === "image" ? fill : undefined;
                    const source = typeof imageFill?.url === "string" ? imageFill.url : data.url;
                    if (typeof source === "string") {
                        data.assetId = this.resources.capture(next, source);
                        delete data.url;
                    }
                    if (imageFill) {
                        const filters = fromLeaferImageFilters(imageFill.filter);
                        if (filters.exposure || filters.contrast || filters.saturation) data.imageFilters = filters;
                        else delete data.imageFilters;
                        delete data.fill;
                    }
                }
                output.push({ id, type, version, data, children: visit(this.documentChildren(node), id), ...(label ? { label } : {}) });
            }
            return output;
        };
        next.nodes = visit(this.app.tree.children as IUI[], null);
        next.edges = edges;
        return next;
    }

    /**
     * 仅当文档拓扑（节点/边集合、父子关系、类型/版本、标签、资源设置）完全一致，
     * 且差异只落在节点的 transform 字段上时，返回可直接就地 patch 的变换表。
     * 任何结构或非变换字段变化都返回 undefined，交由全量 render 处理。
     */
    private transformPatch(previous: EditorDocument, next: EditorDocument): Map<string, Partial<Record<(typeof TRANSFORM_KEYS)[number], number>>> | undefined {
        if (previous.id !== next.id || previous.schema !== next.schema || previous.version !== next.version) return undefined;
        if (JSON.stringify(previous.assets) !== JSON.stringify(next.assets)) return undefined;
        if (JSON.stringify(previous.settings) !== JSON.stringify(next.settings)) return undefined;
        if (previous.nodes.length !== next.nodes.length || previous.edges.length !== next.edges.length) return undefined;
        const patch = new Map<string, Partial<Record<(typeof TRANSFORM_KEYS)[number], number>>>();
        const transformSet = new Set<string>(TRANSFORM_KEYS);
        const nodePairs: Array<[DocumentNode, DocumentNode]> = [];
        const visit = (a: DocumentNode[], b: DocumentNode[]): boolean => {
            if (a.length !== b.length) return false;
            for (let i = 0; i < a.length; i++) {
                const left = a[i];
                const right = b[i];
                if (left.id !== right.id || left.type !== right.type || left.version !== right.version) return false;
                if (JSON.stringify(left.label) !== JSON.stringify(right.label)) return false;
                if (!visit(left.children, right.children)) return false;
                nodePairs.push([left, right]);
            }
            return true;
        };
        if (!visit(previous.nodes, next.nodes)) return undefined;

        // 逐节点比较 data：只允许 transform 键的数值变化。
        for (const [left, right] of nodePairs) {
            const keys = new Set([...Object.keys(left.data), ...Object.keys(right.data)]);
            const delta: Partial<Record<(typeof TRANSFORM_KEYS)[number], number>> = {};
            for (const key of keys) {
                const before = left.data[key];
                const after = right.data[key];
                if (Object.is(before, after)) continue;
                if (transformSet.has(key) && typeof after === "number" && Number.isFinite(after)) {
                    delta[key as (typeof TRANSFORM_KEYS)[number]] = after;
                    continue;
                }
                return undefined;
            }
            if (Object.keys(delta).length) patch.set(right.id, delta);
        }

        // 边必须完全一致（端点/层级/data 任一变化都走全量重建）。
        for (let i = 0; i < previous.edges.length; i++) {
            const left = previous.edges[i];
            const right = next.edges[i];
            if (left.id !== right.id || left.parentId !== right.parentId
                || JSON.stringify(left.from) !== JSON.stringify(right.from)
                || JSON.stringify(left.to) !== JSON.stringify(right.to)
                || JSON.stringify(left.data) !== JSON.stringify(right.data)) return undefined;
        }
        return patch;
    }

    render(document: EditorDocument) {
        const previous = this.lastRendered;
        if (previous) {
            const patch = this.transformPatch(previous, document);
            if (patch) {
                this.applyTransformPatch(patch, document);
                return;
            }
        }
        this.renderFull(document);
    }

    private applyTransformPatch(
        patch: Map<string, Partial<Record<(typeof TRANSFORM_KEYS)[number], number>>>,
        document: EditorDocument,
    ) {
        this.projecting = true;
        try {
            for (const [id, delta] of patch) {
                const runtime = this.runtimeById.get(id);
                if (!runtime || runtime.destroyed) continue;
                runtime.set(delta);
                // 保持 models/transforms 弱表与新文档一致，后续 readInteraction 才不会读回旧变换。
                const model = findDocumentNode(document.nodes, id);
                if (model) {
                    this.models.set(runtime, structuredClone(model));
                    this.transforms.set(runtime, Object.fromEntries(
                        TRANSFORM_KEYS.map((key) => [key, runtime[key]]),
                    ));
                }
            }
            for (const edge of document.edges) {
                const connector = this.runtimeById.get(edge.id);
                if (connector && connector instanceof Connector) connector.invalidate();
            }
            this.lastRendered = structuredClone(document);
        } finally {
            this.projecting = false;
        }
    }

    private renderFull(document: EditorDocument) {
        this.projecting = true;
        const selection = (this.app.editor?.list as IUI[] ?? []).map((node) => this.ids.get(node));
        try {
            this.app.editor?.cancel();
            this.app.tree.clear();
            this.runtimeById.clear();
            const nodes = new Map<string, IUI>();
            const childOffsets = new Map<string, number>();
            const encode = (node: DocumentNode): JsonObject => {
                const definition = this.nodeTypes.get(node.type, node.version);
                definition?.validate?.(structuredClone(node.data));
                const view = definition ? definition.render(structuredClone(node), {
                    resolveAsset: (id) => this.resources.resolve(id, document),
                }) : this.placeholder(node);
                const visual = Array.isArray(view.children) ? view.children : [];
                const children = [...visual, ...node.children.map(encode)];
                childOffsets.set(node.id, visual.length);
                return {
                    ...view,
                    ...(typeof node.data.locked === "boolean" ? { locked: node.data.locked } : {}),
                    ...(typeof node.data.visible === "boolean" ? { visible: node.data.visible } : {}),
                    ...(typeof node.data.zIndex === "number" ? { zIndex: node.data.zIndex } : {}),
                    ...(children.length ? { children } : {}),
                };
            };
            const markVisual = (runtime: IUI) => {
                this.visualChildren.add(runtime);
                this.children(runtime).forEach(markVisual);
            };
    const bind = (model: DocumentNode, runtime: IUI) => {
        this.ids.set(runtime, model.id);
        this.runtimeById.set(model.id, runtime);
        this.rememberNode(model, runtime);
        nodes.set(model.id, runtime);
                if (model.data.customData !== undefined) {
                    (runtime as IUI & Record<string, unknown>)[CUSTOM_DATA_PROP] = structuredClone(model.data.customData);
                }
                const children = this.children(runtime);
                const offset = childOffsets.get(model.id) ?? 0;
                children.slice(0, offset).forEach(markVisual);
                model.children.forEach((child, index) => bind(child, children[offset + index]));
                this.nodeTypes.get(model.type, model.version)?.hydrate?.(runtime, model);
            };
            for (const node of document.nodes) {
                // The editor helper is runtime-only and must never enter document state.
                if (node.type === INTERNAL_SIMULATE_TAG) continue;
                this.app.tree.add(encode(node));
                bind(node, this.app.tree.children[this.app.tree.children.length - 1] as IUI);
            }
            normalizeAtomicGroups(this.app.tree.children as IUI[]);
            const connectors = new Map<string, Connector>();
            for (const edge of document.edges) {
                const connector = createConnector(this.app, this.onConnectorEndpointEditEnd);
                const parent = edge.parentId ? nodes.get(edge.parentId) : this.app.tree;
                if (!parent || !("add" in parent)) throw new Error(`Invalid connector parent: ${edge.parentId}`);
                (parent as App["tree"]).add(connector);
                connector.locked = edge.data.locked === true;
                connector.visible = edge.data.visible !== false;
                connector.zIndex = Number(edge.data.zIndex ?? 0);
                this.ids.set(connector, edge.id);
                this.runtimeById.set(edge.id, connector);
                connectors.set(edge.id, connector);
                const fromNode = "nodeId" in edge.from ? nodes.get(edge.from.nodeId) : undefined;
                const toNode = "nodeId" in edge.to ? nodes.get(edge.to.nodeId) : undefined;
                const state = {
                    ...edge.data,
                    mode: fromNode && toNode ? "node" : fromNode || toNode ? "mixed" : "point",
                    ...(fromNode && "port" in edge.from ? { fromId: fromNode.innerId, opt1: edge.from.port } : { fromPoint: edge.from }),
                    ...(toNode && "port" in edge.to ? { toId: toNode.innerId, opt2: edge.to.port } : { toPoint: edge.to }),
                };
                connector.setState(state as never, (id) => [...nodes.values()].find((node) => String(node.innerId) === String(id)));
            }
            const labels = (items: DocumentNode[]) => {
                for (const node of items) {
                    if (node.label) {
                        const runtime = nodes.get(node.id)!;
                        const connector = connectors.get(node.label.edgeId)!;
                        restoreConnectorLabelRuntimeProps(runtime, {
                            [CONNECTOR_LABEL_PROP]: connector.innerId,
                            [CONNECTOR_LABEL_OFFSET_X_PROP]: node.label.offsetX,
                            [CONNECTOR_LABEL_OFFSET_Y_PROP]: node.label.offsetY,
                        });
                        bindConnectorLabel(connector, runtime);
                    }
                    labels(node.children);
                }
            };
            labels(document.nodes);
            const reorder = (parent: App["tree"] | IUI, offset: number, elements: Array<{ id: string; order: number; zIndex?: number }>) => {
                const container = parent as unknown as { addAt(node: IUI, index: number): void };
                elements.sort((left, right) => (left.zIndex ?? left.order) - (right.zIndex ?? right.order) || left.order - right.order)
                    .forEach((element, index) => {
                        const runtime = nodes.get(element.id) ?? connectors.get(element.id);
                        if (runtime) container.addAt(runtime, offset + index);
                    });
            };
            const reorderTree = (items: DocumentNode[]) => {
                for (const node of items) {
                    const children = [...node.children, ...document.edges.filter((edge) => edge.parentId === node.id)];
                    reorder(nodes.get(node.id)!, childOffsets.get(node.id) ?? 0, children.map((item, index) => ({
                        id: item.id,
                        order: index,
                        zIndex: item.data.zIndex as number | undefined,
                    })));
                    reorderTree(node.children);
                }
            };
            const root = [
                ...document.nodes.map((node, index) => ({ id: node.id, order: index, zIndex: node.data.zIndex as number | undefined })),
                ...document.edges.filter((edge) => edge.parentId === null).map((edge, index) => ({ id: edge.id, order: document.nodes.length + index, zIndex: edge.data.zIndex as number | undefined })),
            ];
            reorder(this.app.tree, 0, root);
            reorderTree(document.nodes);
            syncConnectorLabels(this.app);
            const selected = selection.flatMap((id) => {
                const node = id ? nodes.get(id) ?? connectors.get(id) : undefined;
                return node ? [node] : [];
            });
            if (selected.length) this.app.editor?.select(selected);
            this.lastRendered = structuredClone(document);
        } finally {
            this.projecting = false;
        }
    }

    private children(node: IUI): IUI[] {
        return (node as IUI & { children?: IUI[] }).children ?? [];
    }

    private documentChildren(node: IUI): IUI[] {
        return this.children(node).filter((child) => {
            if (this.visualChildren.has(child)) return false;
            const attrs = child as unknown as Record<string, unknown>;
            if (attrs.curvedTextRole === "char") return false;
            if (typeof attrs.swimlaneRole === "string") return false;
            return true;
        });
    }

    private rememberNode(model: DocumentNode, runtime: IUI) {
        this.models.set(runtime, structuredClone(model));
        this.transforms.set(runtime, Object.fromEntries(TRANSFORM_KEYS.map((key) => [key, runtime[key]])));
    }

    private readNode(node: IUI) {
        const model = this.models.get(node);
        const view = this.json(node.toJSON());
        const definition = model ? this.nodeTypes.get(model.type, model.version) : undefined;
        const data = model
            ? definition?.read?.(structuredClone(view), structuredClone(model.data), node) ?? structuredClone(model.data)
            : view;
        if (model) {
            for (const key of TRANSFORM_KEYS) {
                const value = node[key];
                if (typeof value === "number" && !Object.is(value, this.transforms.get(node)?.[key])) data[key] = value;
            }
        }
        this.captureCustomData(node, data);
        return { data, type: model?.type ?? String(view.tag ?? node.tag), version: model?.version ?? 1 };
    }

    private placeholder(node: DocumentNode): JsonObject {
        const view: JsonObject = { tag: "Group", editable: true, name: node.type };
        for (const key of TRANSFORM_KEYS) {
            if (typeof node.data[key] === "number") view[key] = node.data[key];
        }
        const width = typeof view.width === "number" ? view.width : 160;
        const height = typeof view.height === "number" ? view.height : 80;
        view.children = [
            { tag: "Rect", width, height, fill: "#f4f4f5", stroke: "#a1a1aa", strokeWidth: 1, dashPattern: [6, 4], editable: false },
            { tag: "Text", x: 8, y: 8, width: Math.max(0, width - 16), height: Math.max(0, height - 16), text: `${node.type} v${node.version}`, fontSize: 12, fill: "#52525b", editable: false },
        ];
        return view;
    }

    private captureCustomData(node: IUI, data: JsonObject) {
        const customData = (node as IUI & Record<string, unknown>)[CUSTOM_DATA_PROP];
        if (customData !== undefined) data.customData = this.json(customData);
    }

    private json(value: unknown): JsonObject {
        return JSON.parse(JSON.stringify(value)) as JsonObject;
    }
}
