import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const uiVue = createRequire(new URL('../packages/ui/package.json', import.meta.url))('vue');
const builtinRequire = createRequire(new URL('../packages/builtin-plugins/package.json', import.meta.url));
const coreRequire = createRequire(new URL('../packages/core/package.json', import.meta.url));

/** Bare modules that tested source files may import; keep values in sync with packages/core/src/constants.ts. */
const SHARED_DEPS = {
  vue: uiVue,
  // Resolved lazily because loadModule relies on the compiler caches declared below.
  '@leafer-flow/core/constants': {
    ACTION_NAME: {
      VIEW_FIT: 'viewFit',
      SELECT_ALL: 'selectAll',
    },
  },
  // Side-effect leafer plugin imports in editor.ts register global capabilities
  // in the browser; in the VM sandbox they are stubbed as inert modules.
  '@leafer-in/flow': {},
  '@leafer-in/transition': {},
  '@leafer-in/motion-path': {},
  '@leafer-in/motion-text': {},
};
Object.defineProperty(SHARED_DEPS, '@leafer-flow/core/core/connector', {
  get() {
    return { refineConnectorRoutes: () => 0 };
  },
});
Object.defineProperty(SHARED_DEPS, '@leafer-flow/core/core/layout-rules', {
  get() {
    if (!layoutRulesModule) layoutRulesModule = loadModule('packages/core/src/core/layout-rules.ts');
    return layoutRulesModule;
  },
});
let layoutRulesModule = null;
let idsModule = null;
function getIdsModule() {
  return idsModule ??= loadModule('packages/core/src/document/ids.ts', {}, { crypto });
}
for (const key of ['./ids', '../document/ids', './document/ids']) {
  Object.defineProperty(SHARED_DEPS, key, { get: getIdsModule });
}
let whiteboardPaletteModule = null;
function getWhiteboardPalette() {
  return whiteboardPaletteModule ??= loadModule('packages/core/src/core/whiteboard-palette.ts');
}
Object.defineProperty(SHARED_DEPS, './whiteboard-palette', { get: getWhiteboardPalette });
Object.defineProperty(SHARED_DEPS, './core/whiteboard-palette', { get: getWhiteboardPalette });
Object.defineProperty(SHARED_DEPS, '../core/whiteboard-palette', { get: getWhiteboardPalette });
let uiTransitionsModule = null;
Object.defineProperty(SHARED_DEPS, './core/ui-transitions', {
  get() {
    if (!uiTransitionsModule) uiTransitionsModule = loadModule('packages/core/src/core/ui-transitions.ts');
    return uiTransitionsModule;
  },
});
let selectionModule = null;
function getSelectionModule() {
  return selectionModule ??= loadModule('packages/core/src/utils/selection.ts');
}
Object.defineProperty(SHARED_DEPS, '../utils/selection', { get: getSelectionModule });
Object.defineProperty(SHARED_DEPS, './utils/selection', { get: getSelectionModule });
let persistentModule = null;
Object.defineProperty(SHARED_DEPS, './persistent', {
  get() {
    if (!persistentModule) persistentModule = loadModule('packages/core/src/document/persistent.ts');
    return persistentModule;
  },
});
let agentTaskModule = null;
Object.defineProperty(SHARED_DEPS, './agent-task', {
  get() {
    if (!agentTaskModule) agentTaskModule = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-task.ts');
    return agentTaskModule;
  },
});
/**
 * Transpiled output + V8 code cache are persisted per source file so that each
 * parallel test process skips the TypeScript import and recompilation entirely
 * on cache hits. Every load still returns a fresh module instance.
 */
const CACHE_DIR = new URL('../node_modules/.cache/leafer-test-runtime/', import.meta.url);
const compiledCache = new Map();
const outputCache = new Map();
let lazyRequire = null;

function loadCompiler() {
  if (!lazyRequire) lazyRequire = createRequire(import.meta.url);
  return lazyRequire('typescript');
}

function readDiskCache(filename, hash) {
  try {
    const cached = JSON.parse(fs.readFileSync(new URL(`${filename.replace(/[\\/]/g, '__')}.json`, CACHE_DIR), 'utf8'));
    if (cached.hash === hash) return cached;
  } catch { }
  return null;
}

function writeDiskCache(filename, record) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(new URL(`${filename.replace(/[\\/]/g, '__')}.json`, CACHE_DIR), JSON.stringify(record));
  } catch { /* cache is best-effort */ }
}

function compileModule(filename) {
  let compiled = compiledCache.get(filename);
  if (!compiled) {
    const source = fs.readFileSync(new URL(`../${filename}`, import.meta.url), 'utf8');
    const hash = createHash('sha256').update(source).digest('hex');
    const cached = readDiskCache(filename, hash);
    if (cached) {
      const script = new vm.Script(cached.outputText, {
        filename,
        ...(cached.cachedData ? { cachedData: Buffer.from(cached.cachedData, 'base64') } : {}),
      });
      if (!script.cachedDataRejected) {
        compiled = script;
        compiledCache.set(filename, compiled);
        outputCache.set(filename, cached.outputText);
        return compiled;
      }
    }
    const ts = loadCompiler();
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    compiled = new vm.Script(outputText, { filename, produceCachedData: true });
    writeDiskCache(filename, {
      hash,
      outputText,
      cachedData: compiled.cachedData ? compiled.cachedData.toString('base64') : null,
    });
    compiledCache.set(filename, compiled);
    outputCache.set(filename, outputText);
  }
  return compiled;
}

/** 取某个源文件编译后的 CommonJS 文本（供依赖分析使用）。 */
function transpiledSource(filename) {
  compileModule(filename);
  return outputCache.get(filename) ?? '';
}

/**
 * 从编译后的 CommonJS 里找出「被 new 出来的依赖类」：
 * 返回 相对模块路径 → 导出名集合。
 *
 * 这样 core 里新增/改名注册表时，测试桩不用再手工同步——
 * 桩件直接按 editor.ts 自己的 import 生成。
 */
function detectInstantiatedClasses(source) {
  const namespaces = new Map();
  const requirePattern = /(?:const|var|let)\s+(\w+)\s*=\s*require\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of source.matchAll(requirePattern)) {
    namespaces.set(match[1], match[2]);
  }

  const result = new Map();
  const newPattern = /new\s+(\w+)\.(\w+)\s*\(/g;
  for (const match of source.matchAll(newPattern)) {
    const path = namespaces.get(match[1]);
    if (!path || !path.startsWith('.')) continue;
    if (!result.has(path)) result.set(path, new Set());
    result.get(path).add(match[2]);
  }
  return result;
}

/**
 * 通用桩类：任意方法都是 no-op，任意属性访问都返回一个函数。
 * 用于「只需要能 new 出来、方法随便调」的注册表类依赖。
 */
function createAutoStubClass() {
  class AutoStub {
    toString() { return '[AutoStub]'; }
  }
  const instanceHandler = {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'symbol') return undefined;
      return () => undefined;
    },
  };
  return new Proxy(AutoStub, {
    construct(_target, _args) {
      const instance = Object.create(AutoStub.prototype);
      instance.constructor = AutoStub;
      return new Proxy(instance, instanceHandler);
    },
  });
}

function loadModule(filename, dependencies = {}, globals = {}) {
  const compiled = compileModule(filename);
  const exports = {};
  compiled.runInContext(vm.createContext({
    exports,
    console,
    ...globals,
    require(name) {
      if (Object.hasOwn(dependencies, name)) return dependencies[name];
      if (Object.hasOwn(SHARED_DEPS, name)) return SHARED_DEPS[name];
      throw new Error(`Unexpected dependency: ${name}`);
    },
  }));
  return exports;
}


function createHistory(initial) {
  const { produce } = loadModule('packages/core/src/document/persistent.ts');
  let children = structuredClone(initial);
  let revision = 0;
  let failRestore = false;
  const { HistoryManager } = loadModule('packages/core/src/core/history.ts');
  const document = {
    get revision() { return revision; },
    snapshot: () => children,
    subscribe: () => () => { },
    adopt(data) {
      if (failRestore) throw new Error('restore failed');
      children = data;
      revision++;
      return true;
    },
    replace(data) {
      if (failRestore) throw new Error('restore failed');
      children = structuredClone(data);
      revision++;
      return true;
    },
  };
  return {
    history: new HistoryManager(document),
    update(recipe) { children = produce(children, recipe); revision++; return children; },
    get children() { return children; },
    set failRestore(value) { failRestore = value; },
  };
}

function createPanelRegistry() {
  const toggle = loadModule('packages/core/src/api/panel-toggle.ts');
  const { PanelRegistry } = loadModule('packages/core/src/core/panel-registry.ts', {
    '../api/panel-toggle': toggle,
  });
  return new PanelRegistry();
}

function createDocumentRuntime(limits = {}) {
  const binaryAssetStore = loadModule('packages/core/src/document/binary-asset-store.ts', {}, {
    navigator: undefined, Blob, Response,
  });
  const resourceModule = loadModule('packages/core/src/document/resources.ts', {
    './binary-asset-store': binaryAssetStore,
    '@noble/hashes/sha2.js': coreRequire('@noble/hashes/sha2.js'),
  }, {
    crypto, structuredClone, URL, Blob, Uint8Array, TextEncoder, TransformStream,
  });
  const model = loadModule('packages/core/src/document/model.ts', { './resources': resourceModule }, { crypto });
  const documentIndex = loadModule('packages/core/src/document/document-index.ts');
  const { DocumentStore } = loadModule('packages/core/src/document/document-store.ts', { './model': model, './document-index': documentIndex }, { structuredClone });
  const operations = loadModule('packages/core/src/document/element-operations.ts', {}, { crypto });
  const flowGraph = loadModule('packages/core/src/core/flow-graph.ts');
  const connectorRouting = loadModule('packages/core/src/core/connector-routing.ts');
  const connectorPorts = loadModule('packages/core/src/core/connector-ports.ts', {
    './connector-routing': connectorRouting,
  });
  const imageFilters = loadModule('packages/core/src/document/image-filters.ts');
  const { DocumentCommands } = loadModule('packages/core/src/document/commands.ts', {
    './element-operations': operations,
    '../core/flow-graph': flowGraph,
    '../core/connector-ports': connectorPorts,
    '../core/builtin-node-types': { FLOW_NODE_DOCUMENT_TYPE: 'leafer-flow.flow-node' },
  }, { structuredClone, crypto });
  const { NodeTypeRegistry } = loadModule('packages/core/src/core/node-type-registry.ts');
  const swimlaneShape = loadModule('packages/core/src/core/swimlane-shape.ts', {
    leafer: {
      Group: class { add() { } },
      Rect: class { },
      Text: class { },
      UICreator: { register() { } },
    },
  }, {
    structuredClone,
    window: { addEventListener() { }, removeEventListener() { } },
  });
  const curvedTextShape = {
    CURVED_TEXT_DOCUMENT_TYPE: 'CurvedText',
    CURVED_TEXT_TEXT_ATTR: 'curvedText',
    CURVED_TEXT_CURVATURE_ATTR: 'curvedTextCurvature',
    CURVED_TEXT_FONT_SIZE_ATTR: 'curvedTextFontSize',
    CURVED_TEXT_FILL_ATTR: 'curvedTextFill',
    CURVED_TEXT_FONT_WEIGHT_ATTR: 'curvedTextFontWeight',
    CURVED_TEXT_LETTER_SPACING_ATTR: 'curvedTextLetterSpacing',
    layoutCurvedText() { },
  };
  const { registerBuiltinNodeTypes } = loadModule('packages/core/src/core/builtin-node-types.ts', {
    './flow-graph-view': { createFlowGraphNode() { throw new Error('Rendering not available in document test'); } },
    './flow-node-shape': { FLOW_BOX_SIZE_PROP: '__flowBoxSize', FLOW_SHAPE_KIND_PROP: '__flowShapeKind', getFlowShapeKind: shape => shape?.["__flowShapeKind"] },
    './swimlane-shape': swimlaneShape,
    '../tools/draw-curved-text': curvedTextShape,
    leafer: { PropertyEvent: { CHANGE: 'property.change' } },
    '../document/image-filters': imageFilters,
  }, { structuredClone });
  const { DocumentClipboard } = loadModule('packages/core/src/document/clipboard.ts', {
    './resources': resourceModule,
    './document-store': { DocumentStore },
  }, { structuredClone, crypto });
  const nodeTypes = new NodeTypeRegistry();
  registerBuiltinNodeTypes(nodeTypes);
  const document = new DocumentStore();
  const resources = new resourceModule.ResourceService(document, limits);
  const clipboard = new DocumentClipboard(document, resources);
  return { document, nodeTypes, resources, clipboard, commands: new DocumentCommands(document, nodeTypes, resources, clipboard) };
}

function createNodeProjection() {
  let runtimeId = 0;
  class View {
    constructor(data = {}) {
      const { children = [], ...properties } = structuredClone(data);
      Object.assign(this, properties);
      this.innerId = ++runtimeId;
      this.children = [];
      children.forEach(child => this.add(child));
    }
    set(data) { Object.assign(this, structuredClone(data)); }
    add(data) {
      const child = data instanceof View ? data : new View(data);
      child.parent = this;
      this.children.push(child);
    }
    addAt(data, index) {
      const child = data instanceof View ? data : new View(data);
      if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
      child.parent = this;
      this.children.splice(index, 0, child);
    }
    remove() {
      if (this.parent) {
        const index = this.parent.children.indexOf(this);
        if (index >= 0) this.parent.children.splice(index, 1);
        this.parent = undefined;
      }
    }
    destroy() { this.remove(); this.destroyed = true; }
    clear() { this.children = []; }
    toJSON() {
      const data = Object.fromEntries(Object.entries(this).filter(([key]) => !['parent', 'children', 'innerId'].includes(key)));
      return { ...structuredClone(data), children: this.children.map(child => child.toJSON()) };
    }
  }
  class Connector extends View {
    setState(state) { this.state = structuredClone(state); }
    getState() { return this.state; }
    invalidate() { this.invalidated = (this.invalidated ?? 0) + 1; }
    destroy() { this.remove(); this.destroyed = true; }
  }
  const app = {
    tree: new View({ tag: 'Group' }),
    editor: { list: [], cancel() { this.list = []; }, select(nodes) { this.list = Array.isArray(nodes) ? nodes : [nodes]; } },
  };
  const imageFilters = loadModule('packages/core/src/document/image-filters.ts');
  const selection = loadModule('packages/core/src/utils/selection.ts');
  const routing = { invalidations: 0 };
  const { LeaferDocumentAdapter } = loadModule('packages/core/src/document/leafer-document-adapter.ts', {
    '../utils/selection': selection,
    '../core/connector': {
      Connector,
      createConnector: () => new Connector(),
      cancelPendingConnectorUpdates() { routing.cancelledUpdates = (routing.cancelledUpdates ?? 0) + 1; },
      invalidateConnectorRouting() { routing.invalidations++; },
    },
    '../core/connector-emphasis': { clearConnectorEmphasis() { routing.emphasisClears = (routing.emphasisClears ?? 0) + 1; } },
    '../constants': { CUSTOM_DATA_PROP: '__flowCustomData' },
    '../core/group-selection': { normalizeAtomicGroups() { } },
    './image-filters': imageFilters,
    '../core/connector-labels': {
      persistConnectorLabel() { }, syncConnectorLabels() { },
      CONNECTOR_LABEL_PROP: '__connectorLabelFor',
      CONNECTOR_LABEL_OFFSET_X_PROP: '__connectorLabelOffsetX',
      CONNECTOR_LABEL_OFFSET_Y_PROP: '__connectorLabelOffsetY',
    },
  }, { structuredClone, crypto });
  const runtime = createDocumentRuntime();
  return { ...runtime, app, adapter: new LeaferDocumentAdapter(app, runtime.nodeTypes, runtime.resources), routing };
}

function loadAgentTools(actionNames = {}) {
  const coreConstants = loadModule('packages/core/src/constants.ts');
  const toolDefinitions = loadModule('packages/core/src/tool-definitions.ts', {
    './constants': coreConstants,
  });
  const screenshotCheck = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/screenshot-check.ts', {
    '@leafer-flow/core/utils/selection': SHARED_DEPS['../utils/selection'],
  });
  return loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-tools.ts', {
    './screenshot-check': screenshotCheck,
    '@leafer-flow/core/constants': {
      ACTION_NAME: { ...coreConstants.ACTION_NAME, ...actionNames },
    },
    '@leafer-flow/core/tool-definitions': { toolDefinitions: toolDefinitions.toolDefinitions },
    '@leafer-flow/core/core/drawing-settings': { getConnectorRouteType: () => 'orthogonal' },
    '../../../templates/defs': {
      templateMap: Object.fromEntries([
        "approval", "decision", "workOrder", "crm", "login", "payment",
        "bpmnOrder", "systemArchitecture", "swimlaneCollaboration",
      ].map((kind) => [kind, () => ({ message: "", graph: { nodes: [], edges: [] } })])),
    },
    '../../../templates/insert': {},
    '../../templates/registry': {},
    './agent-skills': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-skills.ts'),
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, { crypto });
}

function loadMcpBrowser(globals = {}, toolModule = loadAgentTools()) {
  return loadModule('packages/builtin-plugins/src/builtin/plugins/agent/mcp-bridge.ts', {
    '@leafer-flow/mcp/protocol': loadModule('packages/mcp/src/protocol.ts'),
    './agent-tools': toolModule,
  }, { AbortController, AbortSignal, crypto, TextEncoder, setTimeout, clearTimeout, ...globals });
}

function createAgentService(globals = {}, toolModule = { getAgentTools: () => [] }, connectorModule) {
  const { AgentService, parseToolResult, extractDocumentIds } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-service.ts', {
    '@leafer-flow/core/core/connector': connectorModule ?? SHARED_DEPS['@leafer-flow/core/core/connector'],
    './agent-config': { isConfigValid: () => true },
    './agent-tools': toolModule,
    './agent-client': { requestChat: (...args) => service.requestChat(...args) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
    './agent-task': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-task.ts'),
  }, { AbortController, AbortSignal, structuredClone, TextDecoder, ...globals });
  const service = new AgentService({ beginTransaction() { }, endTransaction() { }, autoSave: { async flush() { } } }, {});
  service.getCanvasContext = () => '';
  service.parseToolResult = parseToolResult;
  service.extractDocumentIds = extractDocumentIds;
  return service;
}

function loadAgentClient(globals) {
  const clientGlobals = { AbortController, AbortSignal, ...globals };
  const clientDeps = {
    './agent-config': {
      getApiEndpoint: config => config.apiUrl ?? '',
    },
  };
  return loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-client.ts', clientDeps, clientGlobals);
}

function createPluginManager() {
  const { PluginManager } = loadModule('packages/core/src/core/plugin-manager.ts');
  const commands = new Map();
  const removed = [];
  const registry = { unregisterByPlugin(id) { removed.push(id); } };
  const editor = {
    unregisterToolsByPlugin(id) { removed.push(id); },
    commands: {
      register(command) { commands.set(command.id, command); },
      unregisterByPlugin(id) {
        for (const [key, command] of commands) if (command.pluginId === id) commands.delete(key);
      },
    },
    menus: registry, actionButtons: registry, viewControls: registry,
    propertyPanels: registry, panels: registry, nodeTypes: registry,
  };
  return { manager: new PluginManager(editor), commands, removed };
}

function createEmitter() {
  const handlers = new Map();
  return {
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event).add(handler);
    },
    off(event, handler) { handlers.get(event)?.delete(handler); },
    emit(event, ...args) { for (const handler of handlers.get(event) ?? []) handler(...args); },
    count() { return [...handlers.values()].reduce((total, items) => total + items.size, 0); },
  };
}

function createAutoSave(globals = {}) {
  const tree = createEmitter();
  const editor = createEmitter();
  const storage = new Map();
  const timers = new Map();
  let nextTimer = 0;
  let restored = 0;
  let revision = 0;
  let writes = 0;
  let snapshots = 0;
  const { AutoSave } = loadModule('packages/core/src/core/auto-save.ts', { '../document/model': { validateDocument() { } } }, {
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { writes++; storage.set(key, value); },
      removeItem: key => storage.delete(key),
    },
    setTimeout(callback) { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    ...globals,
  });
  const document = {
    get revision() { return revision; },
    snapshot: () => { snapshots++; return { version: 2, nodes: [] }; },
    subscribe(handler) { tree.on('change', handler); return () => tree.off('change', handler); },
    replace() { restored++; },
  };
  return {
    autoSave: new AutoSave(document), tree, editor, storage, timers,
    setRevision(next) { revision = next; },
    get restored() { return restored; },
    get writes() { return writes; },
    get snapshots() { return snapshots; },
  };
}

function createEditor(options = {}) {
  const disposed = [];
  const geometryHandlers = new Set();
  const documentEmitter = createEmitter();
  const documentState = { settings: {} };
  const syncedSettings = [];
  let connectorSyncs = 0;
  let clearedEmphasis = 0;
  let selectedIds = options.selectedIds ?? [];
  const emphasisCalls = [];
  let pendingConnectorSync = options.pendingConnectorSync ?? false;
  let beforeTransaction;
  const { ZOOM_LIMITS } = loadModule('packages/core/src/constants.ts');
  const app = Object.assign(createEmitter(), {
    config: options.config,
    interaction: { dragging: false },
    tree: Object.assign(createEmitter(), { children: [] }),
    editor: Object.assign(createEmitter(), { config: {} }),
    destroy() { disposed.push('app'); },
  });
  const dependencies = {
    leafer: { App: class { constructor(config) { if (config) app.config = config; return app; } } },
    './constants': { TOOL_NAME: {}, ZOOM_LIMITS },
    './core/history': { HistoryManager: class { dispose() { } } },
    './core/auto-save': { AutoSave: class { start() { disposed.push('autosave.start'); } async destroy() { disposed.push('autosave'); } } },
    './core/plugin-manager': { PluginManager: class { async destroy() { disposed.push('plugins'); if (options.failPlugins) throw new Error('plugin failure'); } } },
    './core/connector-labels': {
      CONNECTOR_LABEL_PROP: '__connectorLabelFor',
      CONNECTOR_LABEL_OFFSET_X_PROP: '__connectorLabelOffsetX',
      CONNECTOR_LABEL_OFFSET_Y_PROP: '__connectorLabelOffsetY',
      captureSelectedConnectorLabelOffsets() { },
      syncConnectorLabels() { },
    },
    './core/connector-emphasis': {
      applyConnectorEmphasis(_app, _renderer, _index, emphasisOptions) { emphasisCalls.push(emphasisOptions); },
      clearConnectorEmphasis() { clearedEmphasis++; },
    },
    './action/do-delete': { getSelectedDocumentIds: () => selectedIds },
    './core/connector': {
      Connector: function Connector() { },
      onConnectorGeometryUpdated(handler) { geometryHandlers.add(handler); return () => geometryHandlers.delete(handler); },
      hasConnectors: () => options.hasConnectors ?? false,
      hasPendingConnectorSync: () => pendingConnectorSync,
      cancelPendingConnectorUpdates() { },
      invalidateConnectorRouting() { pendingConnectorSync = true; },
      syncConnectors() { connectorSyncs++; pendingConnectorSync = false; },
    },
    './document/document-store': {
      DocumentStore: class {
        connect() { return () => { }; }
        setBeforeTransaction(callback) { beforeTransaction = callback; }
        transact() { beforeTransaction?.(); return true; }
        snapshot() { return documentState; }
        subscribe(handler) { documentEmitter.on('change', handler); return () => documentEmitter.off('change', handler); }
        dispose() { }
      },
    },
    './document/leafer-document-adapter': { LeaferDocumentAdapter: class { } },
    './document/commands': { DocumentCommands: class { } },
    './core/connector-workbench-settings': {
      syncConnectorWorkbenchModules(settings) { syncedSettings.push(settings); },
    },
    './document/clipboard': { DocumentClipboard: class { dispose() { } } },
    './core/media-controller': { MediaController: class { dispose() { } } },
    './action/document-commands': { registerDocumentCommands() { } },
    './core/node-type-registry': { NodeTypeRegistry: class { subscribe() { return () => { }; } } },
    './document/resources': { ResourceService: class { dispose() { } } },
    './core/builtin-node-types': { registerBuiltinNodeTypes() { } },
    './core/swimlane-shape': {},
    './shape-creation': {
      createDocumentShape: () => null,
      createDocumentConnector: () => null,
    },
  };

  // 注册表一类的依赖（editor.ts 里直接 new 出来的）不再手工列桩：
  // 从 editor.ts 自己的 import 里解析出模块与导出名，缺失的用通用桩补齐。
  // 这样 core 里给注册表改名或新增注册表时，测试不会因为"缺桩"整片报错。
  const instantiated = detectInstantiatedClasses(transpiledSource('packages/core/src/editor.ts'));
  for (const [path, names] of instantiated) {
    const stub = dependencies[path] ?? {};
    for (const name of names) {
      if (!stub[name]) stub[name] = createAutoStubClass();
    }
    dependencies[path] = stub;
  }

  const { default: Editor } = loadModule('packages/core/src/editor.ts', dependencies, { window: {} });
  return {
    editor: new Editor(options.config ?? {}), app, disposed, geometryHandlers, documentState, syncedSettings,
    get connectorSyncs() { return connectorSyncs; },
    get clearedEmphasis() { return clearedEmphasis; },
    get emphasisCalls() { return emphasisCalls; },
    setSelectedIds(ids) { selectedIds = ids; },
    markConnectorRoutingDirty() { pendingConnectorSync = true; },
    get beforeTransaction() { return beforeTransaction; },
    emitDocumentChange(change = { origin: 'command', label: 'test', revision: 1 }) {
      documentEmitter.emit('change', change);
    },
  };
}

/**
 * 给等待外部事件驱动的 promise 加一道硬超时。
 *
 * node:test 自带的 timeout 选项挡不住这类挂死：它的定时器是 unref 的，
 * 事件循环照样会被抽干，然后整个文件里剩余的用例全被判定成 cancelled。
 * 这里用一个普通 setTimeout（非 unref）占住事件循环，超时后主动 reject，
 * 失败被限制在单个用例内，不会连坐后面的用例。
 */
function withTimeout(promise, ms, label) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

export { loadModule, uiVue, builtinRequire, coreRequire, createHistory, createDocumentRuntime, createNodeProjection, loadAgentTools, loadMcpBrowser, createAgentService, loadAgentClient, createPluginManager, createEmitter, createAutoSave, createEditor, withTimeout, transpiledSource, detectInstantiatedClasses, createPanelRegistry };
