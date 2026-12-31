import { App, Text, type IAppConfig, type IPointData, type IUI } from "leafer";
// Side-effect imports register leafer plugin capabilities (Flow auto-layout
// containers, Transition value interpolation, motion-path / motion-text).
import "@leafer-in/flow";
import "@leafer-in/transition";
import "@leafer-in/motion-path";
import "@leafer-in/motion-text";
import "./core/swimlane-shape";
import type { IExecuteCommand, TCallback } from "./types";
import { getSwimlaneZone, getSwimlaneZoneBounds } from "./core/swimlane-shape";
import { TOOL_NAME, ZOOM_LIMITS } from "./constants";
import { HistoryManager } from "./core/history";
import { AutoSave } from "./core/auto-save";
import { PluginManager } from "./core/plugin-manager";
import { ToolRegistry } from "./core/tool-registry";
import { CommandRegistry } from "./core/command-registry";
import { MenuRegistry } from "./core/menu-registry";
import { ActionButtonRegistry } from "./core/action-button-registry";
import { ViewControlRegistry } from "./core/view-control-registry";
import { PropertyPanelRegistry } from "./core/property-panel-registry";
import { PanelRegistry } from "./core/panel-registry";
import type { ToolContribution } from "./api/tool";
import type { Snap } from "leafer-x-easy-snap";
import {
  captureSelectedConnectorLabelOffsets,
  syncConnectorLabels,
  CONNECTOR_LABEL_PROP,
  CONNECTOR_LABEL_OFFSET_X_PROP,
  CONNECTOR_LABEL_OFFSET_Y_PROP,
} from "./core/connector-labels";
import { Connector, hasConnectors, hasPendingConnectorSync, onConnectorGeometryUpdated, syncConnectors } from "./core/connector";
import { applyConnectorEmphasis, clearConnectorEmphasis, type ConnectorEmphasisMode } from "./core/connector-emphasis";
import { getSelectedDocumentIds } from "./action/do-delete";
import { isInternalEditorElement } from "./utils/selection";
import type { JsonObject } from "./document/model";
import { fadeInUI } from "./core/ui-transitions";
import { DocumentStore } from "./document/document-store";
import { LeaferDocumentAdapter } from "./document/leafer-document-adapter";
import { DocumentCommands } from "./document/commands";
import { registerDocumentCommands } from "./action/document-commands";
import { NodeTypeRegistry } from "./core/node-type-registry";
import { registerBuiltinNodeTypes } from "./core/builtin-node-types";
import { ResourceService } from "./document/resources";
import { DocumentClipboard } from "./document/clipboard";
import { MediaController } from "./core/media-controller";
import { createDocumentConnector, createDocumentShape, type ShapeCreationSpec } from "./shape-creation";
import { syncConnectorWorkbenchModules } from "./core/connector-workbench-settings";

const INTERACTION_TRANSFORM_KEYS = ["x", "y", "width", "height", "rotation", "scaleX", "scaleY", "skewX", "skewY", "opacity"] as const;

const INIT_CONFIG = {
  view: window,
  editor: {
    // Skip nested children when box-selecting containers (e.g. swimlanes),
    // so a drag-select never grabs both the container and its descendants.
    skipNested: true,
  },
  move: {
    // Pan with Space+drag or middle-drag without switching to the hand tool.
    holdSpaceKey: true,
    holdMiddleKey: true,
  },
  wheel: {
    // Wheel zooms directly in any tool; keep the step gentle for mouse wheels.
    zoomMode: true as boolean | "mouse",
    zoomSpeed: 0.12,
    delta: { x: 20, y: 20 },
  },
  tree: {},
  zoom: { ...ZOOM_LIMITS },
};

function getDrawResultElement(result: unknown): IUI | null {
  if (!result || typeof result !== "object" || !("element" in result)) return null;
  return (result as { element?: IUI | null }).element ?? null;
}

export default class Editor {
  app: App;
  public pluginManager: PluginManager;
  public toolRegistry: ToolRegistry;
  public commands: CommandRegistry;
  public menus: MenuRegistry;
  public actionButtons: ActionButtonRegistry;
  public viewControls: ViewControlRegistry;
  public propertyPanels: PropertyPanelRegistry;
  public panels: PanelRegistry;
  public readonly nodeTypes: NodeTypeRegistry;
  private currentCursorClass: string = "";
  private syncingConnectors = false;
  private connectorEmphasisMode: ConnectorEmphasisMode = "dynamic";
  private hoveredDocumentId?: string;
  private appliedEmphasisKey?: string;
  private emphasisFrame?: number;
  private disposed = false;
  private initialized = false;
  private disposePromise?: Promise<void>;
  private cleanups: Array<() => void> = [];
  public snap?: Snap;

  public history: HistoryManager;
  public autoSave: AutoSave;
  public readonly document: DocumentStore;
  public readonly renderer: LeaferDocumentAdapter;
  public readonly documentCommands: DocumentCommands;
  public readonly resources: ResourceService;
  public readonly clipboard: DocumentClipboard;
  public readonly media: MediaController;

  constructor(config: IAppConfig = INIT_CONFIG) {
    // Leafer's design mode allows 0.01–256 zoom by default; keep wheel, buttons
    // and Agent zoom commands inside one bounded range.
    const appConfig: IAppConfig = {
      ...INIT_CONFIG,
      ...config,
      // Caller editor overrides (e.g. hideOnMove) must not drop skipNested.
      editor: { ...INIT_CONFIG.editor, ...config.editor },
      move: { ...INIT_CONFIG.move, ...config.move },
      wheel: { ...INIT_CONFIG.wheel, ...config.wheel },
      zoom: { ...ZOOM_LIMITS, ...config.zoom },
    };
    const app = new App(appConfig);
    this.app = app;
    this.document = new DocumentStore();
    this.resources = new ResourceService(this.document);
    this.clipboard = new DocumentClipboard(this.document, this.resources);
    this.nodeTypes = new NodeTypeRegistry();
    registerBuiltinNodeTypes(this.nodeTypes);
    this.renderer = new LeaferDocumentAdapter(
      app,
      this.nodeTypes,
      this.resources,
      (connector) => this.commitConnectorEdit(connector),
    );
    this.renderer.setDocumentIndex?.(this.document.index);
    this.media = new MediaController(app, this.resources, (id) => this.renderer.getNode(id));
    this.cleanups.push(this.nodeTypes.subscribe(() => {
      if (!this.disposed) {
        this.media.beforeRender();
        const snapshot = this.document.snapshot();
        this.renderer.render(snapshot);
        this.media.sync(snapshot);
      }
    }));
    this.cleanups.push(this.document.connect({
      apply: (document, origin) => {
        this.resources.validate(document);
        if (origin === "interaction") this.renderer.acceptInteraction(document);
        else {
          if (origin === "load") this.media.reset();
          this.media.beforeRender();
          this.renderer.render(document);
          this.media.sync(document);
        }
      },
    }));
    // Settings live in the document. Module variables are only fast caches for
    // drawing tools and panels, so refresh them on load/history/command changes.
    let lastSettings = this.document.snapshot().settings;
    syncConnectorWorkbenchModules(lastSettings);
    this.cleanups.push(this.document.subscribe(() => {
      const settings = this.document.snapshot().settings;
      if (settings !== lastSettings) {
        lastSettings = settings;
        syncConnectorWorkbenchModules(settings);
      }
      this.scheduleConnectorEmphasis();
    }));
    this.history = new HistoryManager(this.document, this.resources);
    this.autoSave = new AutoSave(this.document, this.resources);
    this.pluginManager = new PluginManager(this);
    this.toolRegistry = new ToolRegistry(this);
    this.commands = new CommandRegistry(this);
    this.documentCommands = new DocumentCommands(this.document, this.nodeTypes, this.resources, this.clipboard);
    registerDocumentCommands(this);
    this.menus = new MenuRegistry(this);
    this.actionButtons = new ActionButtonRegistry();
    this.viewControls = new ViewControlRegistry();
    this.propertyPanels = new PropertyPanelRegistry();
    this.panels = new PanelRegistry();

    // 使用 Leafer 的 ready 事件确保 editor 已就绪后再初始化监听
    const onReady = () => {
      if (this.disposed || this.initialized) return;
      this.initialized = true;
      this.initHistoryListeners();
      this.autoSave.start();
    };
    app.on("ready", onReady);
    this.cleanups.push(() => app.off("ready", onReady));
  }

  get isDisposed() {
    return this.disposed;
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposed = true;
    const errors: unknown[] = [];
    for (const cleanup of [
      ...this.cleanups.splice(0).reverse(),
      () => {
        if (this.emphasisFrame !== undefined && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(this.emphasisFrame);
        }
        clearConnectorEmphasis(this.app);
      },
      () => this.clearCursor(),
    ]) {
      try {
        cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    this.disposePromise = (async () => {
      for (const cleanup of [
        () => this.autoSave.destroy(),
        () => this.pluginManager.destroy(),
        () => this.history.dispose(),
        () => this.media.dispose(),
        () => this.clipboard.dispose(),
        () => this.resources.dispose(),
        () => this.document.dispose(),
        () => this.app.destroy(),
      ]) {
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, "Editor disposal failed");
    })();
    return this.disposePromise;
  }

  private initHistoryListeners() {
    // 使用字符串字面量避免 import 问题
    // 监听由编辑器产生的变换操作 (拖拽移动、缩放、旋转结束)
    if (!this.app.editor) return;

    const render = () => this.syncConnectorsAfterRender();
    const transform = () => this.saveAfterTransform();
    const textEditClose = (event: { editTarget?: IUI }) => {
      const target = event.editTarget;
      if (!(target instanceof Text)) return;
      const text = target.text;
      if (text === undefined) return;
      const id = this.renderer.getId(target);
      queueMicrotask(() => {
        if (this.disposed) return;
        const node = this.document.getNode(id);
        if (node?.type !== "Text" || node.data.text === text) return;
        this.documentCommands.updateNode(id, { text });
      });
    };
    const { app } = this;
    const editor = app.editor;
    app.on("render.end", render);
    app.tree.on("render.end", render);
    this.cleanups.push(() => app.off("render.end", render), () => app.tree.off("render.end", render));
    for (const event of ["drag.end", "move.end", "zoom.end", "rotate.end"]) {
      app.on(event, transform);
      this.cleanups.push(() => app.off(event, transform));
    }
    const updateConnectorHandles = () => this.updateConnectorHandles();
    editor.on("editor.select", updateConnectorHandles);
    this.cleanups.push(() => editor.off("editor.select", updateConnectorHandles));
    this.updateConnectorHandles();
    this.scheduleConnectorEmphasis();

    // Dynamic lineage emphasis: selection is the primary focus (including
    // multi-select), hover previews the lineage when nothing is selected.
    // pointer.move is used instead of pointer.over/out because Leafer only emits
    // over/out when the topmost hit leaf changes, which misses nested visual
    // children and leaves stale hover state on dense diagrams.
    const onPointerMove = (event: { target?: IUI }) => {
      if (this.app.interaction?.dragging) return;
      const id = this.resolveDocumentIdFromElement(event.target);
      if (id === this.hoveredDocumentId) return;
      this.hoveredDocumentId = id;
      this.scheduleConnectorEmphasis();
    };
    const onPointerOut = () => {
      if (this.hoveredDocumentId === undefined) return;
      this.hoveredDocumentId = undefined;
      this.scheduleConnectorEmphasis();
    };
    const onSelectEmphasis = () => this.scheduleConnectorEmphasis();
    app.on("pointer.move", onPointerMove);
    app.tree.on("pointer.leave", onPointerOut);
    editor.on("editor.select", onSelectEmphasis);
    this.cleanups.push(
      () => app.off("pointer.move", onPointerMove),
      () => app.tree.off("pointer.leave", onPointerOut),
      () => editor.off("editor.select", onSelectEmphasis),
    );
    editor.on("innerEditor.close", textEditClose);
    this.cleanups.push(() => editor.off("innerEditor.close", textEditClose));
    // Labels follow inside Connector.update via attachLabel; this is a safety net.
    this.cleanups.push(onConnectorGeometryUpdated((connector) => {
      if (this.disposed || this.syncingConnectors || connector.app !== this.app) return;
      connector.syncAttachedLabels();
    }));
  }

  private syncConnectorsAfterRender() {
    if (this.disposed || this.syncingConnectors || !hasConnectors(this.app) || !hasPendingConnectorSync()) return;
    this.syncingConnectors = true;
    try {
      syncConnectors(this.app);
      syncConnectorLabels(this.app);
    } finally {
      this.syncingConnectors = false;
    }
  }

  /** Switch between dynamic lineage emphasis and full-opacity wire inspection. */
  setConnectorEmphasisMode(mode: ConnectorEmphasisMode) {
    if (this.connectorEmphasisMode === mode) return;
    this.connectorEmphasisMode = mode;
    this.appliedEmphasisKey = undefined;
    this.applyConnectorEmphasisNow();
  }

  getConnectorEmphasisMode(): ConnectorEmphasisMode {
    return this.connectorEmphasisMode;
  }

  /** Release pointer/selection emphasis state before runtimes are destroyed. */
  clearHoverState() {
    this.hoveredDocumentId = undefined;
    this.appliedEmphasisKey = undefined;
    if (this.emphasisFrame !== undefined && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.emphasisFrame);
    }
    this.emphasisFrame = undefined;
    clearConnectorEmphasis(this.app);
    const editor = this.app.editor as typeof this.app.editor & { hoverTarget?: IUI | null } | undefined;
    if (editor) editor.hoverTarget = undefined;
  }

  private resolveDocumentIdFromElement(element?: IUI): string | undefined {
    const index = this.document.index;
    let current = element;
    while (current) {
      const id = this.renderer.getId(current);
      if (id && (index.getNode(id) || index.getEdge(id))) return id;
      current = current.parent as IUI | undefined;
    }
    return undefined;
  }

  private scheduleConnectorEmphasis() {
    if (this.disposed || this.emphasisFrame !== undefined) return;
    if (typeof requestAnimationFrame !== "function") {
      this.applyConnectorEmphasisNow();
      return;
    }
    this.emphasisFrame = requestAnimationFrame(() => {
      this.emphasisFrame = undefined;
      this.applyConnectorEmphasisNow();
    });
  }

  private applyConnectorEmphasisNow() {
    if (this.disposed) return;
    const mode = this.connectorEmphasisMode;
    if (mode === "all") {
      if (this.appliedEmphasisKey !== "all") {
        clearConnectorEmphasis(this.app);
        this.appliedEmphasisKey = "all";
      }
      return;
    }
    if (this.hoveredDocumentId
      && !this.document.index?.getNode(this.hoveredDocumentId)
      && !this.document.index?.getEdge(this.hoveredDocumentId)) {
      this.hoveredDocumentId = undefined;
    }
    const selectedIds = getSelectedDocumentIds(this);
    const markedIds: string[] = [];
    for (const node of this.document.index?.getNodeMap?.().values() ?? []) {
      if (node.data.emphasis === "primary" || node.data.important === true) markedIds.push(node.id);
    }
    const importantIds = [...new Set([...selectedIds, ...markedIds])];
    // Selection wins over hover so the lineage stays stable after clicking;
    // hover only previews when nothing is selected.
    const focusIds = selectedIds.length
      ? selectedIds
      : (this.hoveredDocumentId ? [this.hoveredDocumentId] : []);
    // Include revision so full rebuilds (deletes, loads, history) reapply emphasis
    // to freshly created runtimes even when the focused id set did not change.
    const key = `dynamic|${this.document.revision}|${focusIds.join(",")}|${importantIds.join(",")}`;
    if (this.appliedEmphasisKey === key) return;
    applyConnectorEmphasis(this.app, {
      getId: (element) => this.renderer.getId(element),
      getDocumentChildren: (element) => this.renderer.getDocumentChildren(element),
    }, {
      getEdgeIdsForNode: (id) => this.document.index.getEdgeIdsForNode(id),
      getEdge: (id) => this.document.index.getEdge(id),
      getNode: (id) => this.document.index.getNode(id),
      getImportantNodeIds: () => markedIds,
    }, { mode, focusIds, importantIds });
    this.appliedEmphasisKey = key;
  }

  private updateConnectorHandles() {
    const selected = this.app.editor?.list as IUI[] | undefined;
    const active = selected?.length === 1 && selected[0] instanceof Connector ? selected[0] : undefined;
    const visit = (nodes: IUI[]) => {
      for (const node of nodes) {
        if (node instanceof Connector) node.setEndpointHandlesVisible(node === active);
        const children = (node as IUI & { children?: IUI[] }).children;
        if (children) visit(children);
      }
    };
    visit(this.app.tree.children as IUI[]);
  }

  private saveAfterTransform() {
    // Flush the finished drag/transform as an explicit delta instead of
    // re-reading the entire runtime tree into the document.
    syncConnectors(this.app);
    clearConnectorEmphasis(this.app);
    captureSelectedConnectorLabelOffsets(this.app);
    syncConnectorLabels(this.app);
    const { nodes, labels } = this.collectInteractionPatches();
    if (Object.keys(nodes).length) this.documentCommands.updateNodes(nodes);
    for (const [id, offset] of Object.entries(labels)) {
      this.documentCommands.updateConnectorLabelOffset(id, offset.offsetX, offset.offsetY);
    }
    this.nestSelectedElement();
  }

  private collectInteractionPatches() {
    const nodes: Record<string, JsonObject> = {};
    const labels: Record<string, { offsetX: number; offsetY: number }> = {};
    const selected = (this.app.editor?.list ?? []) as IUI[];
    for (const element of selected) {
      if (isInternalEditorElement(element) || element instanceof Connector) continue;
      const id = this.renderer.getId(element);
      const node = this.document.getNode?.(id);
      if (!node) continue;
      const patch: JsonObject = {};
      for (const key of INTERACTION_TRANSFORM_KEYS) {
        const value = element[key];
        if (typeof value === "number" && Number.isFinite(value) && !Object.is(node.data[key], value)) {
          patch[key] = value;
        }
      }
      if (Object.keys(patch).length) nodes[id] = patch;
      const attrs = element as IUI & Record<string, unknown>;
      if (attrs[CONNECTOR_LABEL_PROP] != null && node.label) {
        const offsetX = Number(attrs[CONNECTOR_LABEL_OFFSET_X_PROP] ?? 0);
        const offsetY = Number(attrs[CONNECTOR_LABEL_OFFSET_Y_PROP] ?? 0);
        if (node.label.offsetX !== offsetX || node.label.offsetY !== offsetY) {
          labels[id] = { offsetX, offsetY };
        }
      }
    }
    return { nodes, labels };
  }

  private commitConnectorEdit(connector: Connector) {
    const id = this.renderer.getId(connector);
    const edge = this.document.getEdge?.(id);
    if (!edge) return;
    const state = connector.getState();
    const { fromNode, toNode } = connector.getEndpointNodes();
    const from = fromNode
      ? { nodeId: this.renderer.getId(fromNode), port: this.json(state.opt1 ?? {}) }
      : state.fromPoint ?? edge.from;
    const to = toNode
      ? { nodeId: this.renderer.getId(toNode), port: this.json(state.opt2 ?? {}) }
      : state.toPoint ?? edge.to;
    const waypoints = state.waypoints?.map((point) => ({ x: point.x, y: point.y }));
    this.documentCommands.updateConnectorEndpoints(id, {
      from: from as typeof edge.from,
      to: to as typeof edge.to,
      waypoints,
    });
  }

  private json(value: unknown): JsonObject {
    return JSON.parse(JSON.stringify(value)) as JsonObject;
  }

  private nestSelectedElement() {
    const selected = (this.app.editor?.list as IUI[] | undefined)?.[0];
    if (!selected || selected.tag === "SimulateElement") return;

    const selectedId = this.renderer.getId(selected);
    if (!selectedId) return;

    const selectedBounds = selected.getBounds("box", "world");
    const center = { x: selectedBounds.x + selectedBounds.width / 2, y: selectedBounds.y + selectedBounds.height / 2 };
    const target = this.findContainerAtPoint(center, selected);
    if (!target) return;

    const targetId = this.renderer.getId(target);
    if (!targetId || targetId === selectedId) return;

    const targetNode = this.document.getNode(targetId);
    if (!targetNode || !this.nodeTypes.get(targetNode.type, targetNode.version)?.acceptsChildren) return;

    try {
      this.documentCommands.placeElement(selectedId, targetId, "inside");
      if (target.tag === "Swimlane") {
        const zone = getSwimlaneZone(target, center);
        const zoneBounds = getSwimlaneZoneBounds(target, zone);
        const selectedBounds = selected.getBounds("box", "world");
        const selectedWidth = Math.max(selectedBounds.width, 1);
        const selectedHeight = Math.max(selectedBounds.height, 1);
        const localX = zoneBounds.x - target.getBounds("box", "world").x;
        const localY = zoneBounds.y - target.getBounds("box", "world").y;
        const x = localX + Math.max((zoneBounds.width - selectedWidth) / 2, 8);
        const y = localY + Math.max((zoneBounds.height - selectedHeight) / 2, 8);
        this.documentCommands.updateNode(selectedId, { x, y, width: selectedWidth, height: selectedHeight });
      }
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("does not accept")) throw error;
    }
  }

  private findContainerAtPoint(point: { x: number; y: number }, source: IUI): IUI | undefined {
    let target: IUI | undefined;
    const visit = (items: IUI[]) => {
      for (const item of [...items].reverse()) {
        if (item === source) continue;
        const attrs = item as unknown as Record<string, unknown>;
        if (item.tag !== "Flow" && item.tag !== "Swimlane") {
          const children = attrs.children as IUI[] | undefined;
          if (children) visit(children);
          continue;
        }
        const bounds = item.getBounds("box", "world");
        if (
          point.x >= bounds.x && point.x <= bounds.x + bounds.width
          && point.y >= bounds.y && point.y <= bounds.y + bounds.height
        ) {
          target = item;
          return;
        }
        const children = attrs.children as IUI[] | undefined;
        if (children) visit(children);
      }
    };
    visit(this.app.tree.children as IUI[]);
    return target;
  }

  commitInteraction(options: {
    syncConnectorLabels?: boolean;
  } = {}) {
    if (this.disposed || this.renderer.isProjecting) return;
    syncConnectors(this.app);
    // Emphasis opacity is view-only; restore authored values before any readback.
    clearConnectorEmphasis(this.app);
    this.appliedEmphasisKey = undefined;

    if (options.syncConnectorLabels) {
      captureSelectedConnectorLabelOffsets(this.app);
      syncConnectorLabels(this.app);
    }

    const committed = this.document.snapshot();
    try {
      this.document.replace(this.renderer.readInteraction(committed), "interaction", "Canvas interaction");
    } catch (error) {
      this.renderer.render(committed);
      throw error;
    }
  }

  get isInTransaction() {
    return this.history.isInTransaction;
  }

  /** 开始事务：事务期间的 commitMutation 不会产生新的历史记录 */
  beginTransaction() {
    if (this.disposed) return;
    this.history.beginTransaction();
  }

  /** 结束事务：提交一次历史保存 */
  endTransaction() {
    if (this.disposed) return;
    this.history.endTransaction();
  }

  /** 取消事务：把文档回滚到事务开始前的状态，不产生历史条目 */
  rollbackTransaction(): boolean {
    if (this.disposed) return false;
    return this.history.rollbackTransaction();
  }

  registerTool(contribution: ToolContribution) {
    return this.toolRegistry.register(contribution);
  }

  unregisterTool(id: string) {
    this.toolRegistry.unregister(id);
  }

  unregisterToolsByPlugin(pluginId: string) {
    this.toolRegistry.unregisterByPlugin(pluginId);
  }

  createShape(spec: ShapeCreationSpec, options: { select?: boolean } = {}): IUI | null {
    if (this.disposed) return null;

    const connector = createDocumentConnector(spec);
    if (connector) {
      const edgeId = this.documentCommands.insertEdge(connector);
      const rendered = this.renderer.getNode(edgeId);
      if (rendered) {
        fadeInUI(rendered);
        if (options.select !== false) this.app.editor.select(rendered);
      }
      return rendered ?? null;
    }

    const node = createDocumentShape(spec);
    if (!node) return null;

    this.documentCommands.insertNode(node);
    const rendered = this.renderer.getNode(node.id);
    if (rendered) {
      fadeInUI(rendered);
      if (options.select !== false) this.app.editor.select(rendered);
    }
    return rendered ?? null;
  }

  createShapes(specs: ShapeCreationSpec[], options: { select?: boolean } = {}): IUI[] {
    if (this.disposed || !specs.length) return [];
    const nodes = specs
      .map((spec) => createDocumentShape(spec))
      .filter((node): node is NonNullable<typeof node> => Boolean(node));
    const edges = specs
      .map((spec) => createDocumentConnector(spec))
      .filter((edge): edge is NonNullable<typeof edge> => Boolean(edge));
    if (!nodes.length && !edges.length) return [];

    const inserted = this.documentCommands.insertElements(nodes, edges);
    const ids = [
      ...inserted.nodes.map(({ id }) => id),
      ...inserted.edges.map(({ id }) => id),
    ];
    const rendered = ids
      .map((id) => this.renderer.getNode(id))
      .filter((element): element is IUI => Boolean(element));
    for (const element of rendered) fadeInUI(element);
    if (options.select !== false && rendered.length) this.app.editor.select(rendered);
    return rendered;
  }

  execute(command: IExecuteCommand, callback: TCallback) {
    if (this.disposed) return;
    const { pre, command: next } = command;
    const tool = this.toolRegistry.get(pre);

    // 1. 如果有前置工具在运行，先取消它
    if (tool) {
      tool.cancel(() => {
        callback({
          next: next, // 告知上层我们要切换到 next
          action: "cancel execute",
          tool: pre,
        });
        // 链式执行下一步
        this.runTool(next, callback);
      });
    } else {
      // 2. 直接执行新工具
      this.runTool(next, callback);
    }
  }

  private runTool(name: string, callback: TCallback) {
    const { app } = this;
    const tool = this.toolRegistry.get(name);

    // 清除之前的强制光标样式
    this.clearCursor();

    // 情况 A: 切换回选择模式 (Select) 或未知工具
    if (!tool) {
      app.editor.config.selector = true;
      this.clearCursor();
      return;
    }

    // 情况 B: 激活绘图工具
    // 1. 禁用原生的选择器，防止干扰
    app.editor.config.selector = false;

    // 2. 设置对应的强制光标
    const cursorType =
      name === TOOL_NAME.PAN
        ? "cursor-grab-force"
        : name === TOOL_NAME.ZOOM
          ? "cursor-zoom-force"
          : name === TOOL_NAME.DRAW_TEXT
            ? "cursor-text-force"
            : "cursor-crosshair-force";
    this.setCursor(cursorType);

    // 3. 执行工具逻辑
    tool.execute((result) => {
      if (this.disposed) return;
      // 工具执行完毕后的回调 (例如画完了一个矩形)
      const element = getDrawResultElement(result);
      if (element) {
        app.editor.select(element);
      } else {
        app.editor.target = undefined;
      }

      // 保存历史记录
      this.commitInteraction({ syncConnectorLabels: true });

      // 恢复选择器
      app.editor.config.selector = true;
      // 清除强制光标
      this.clearCursor();

      callback({
        next: null, // null 表示回到了默认状态 (Select)
        action: "success execute",
        tool: name,
      });
    });
  }

  private setCursor(className: string) {
    const container = this.app.view as HTMLElement;
    if (container) {
      container.classList.add(className);
      this.currentCursorClass = className;
    }
  }

  private clearCursor() {
    const container = this.app.view as HTMLElement;
    if (container && this.currentCursorClass) {
      container.classList.remove(this.currentCursorClass);
    }
    this.currentCursorClass = "";
    // 强制移除所有可能的光标类，确保干净
    if (container) {
      container.classList.remove(
        "cursor-crosshair-force",
        "cursor-text-force",
        "cursor-grab-force",
        "cursor-zoom-force",
      );
    }
  }
}
