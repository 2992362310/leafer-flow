import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const uiVue = createRequire(new URL('../packages/ui/package.json', import.meta.url))('vue');
const builtinRequire = createRequire(new URL('../packages/builtin-plugins/package.json', import.meta.url));
const coreRequire = createRequire(new URL('../packages/core/package.json', import.meta.url));

/** Bare modules that tested source files may import; keep values in sync with packages/core/src/constants.ts. */
const SHARED_DEPS = {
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
let uiTransitionsModule = null;
Object.defineProperty(SHARED_DEPS, './core/ui-transitions', {
  get() {
    if (!uiTransitionsModule) uiTransitionsModule = loadModule('packages/core/src/core/ui-transitions.ts');
    return uiTransitionsModule;
  },
});

/**
 * Transpiled output + V8 code cache are persisted per source file so that each
 * parallel test process skips the TypeScript import and recompilation entirely
 * on cache hits. Every load still returns a fresh module instance.
 */
const CACHE_DIR = new URL('../node_modules/.cache/leafer-test-runtime/', import.meta.url);
const compiledCache = new Map();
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
  }
  return compiled;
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
  let children = structuredClone(initial);
  let failRestore = false;
  const { HistoryManager } = loadModule('packages/core/src/core/history.ts');
  const document = {
    snapshot: () => structuredClone(children),
    subscribe: () => () => { },
    replace(data) {
      if (failRestore) throw new Error('restore failed');
      children = structuredClone(data);
    },
  };
  return {
    history: new HistoryManager(document),
    get children() { return children; },
    set failRestore(value) { failRestore = value; },
  };
}

function createOverlayRegistry() {
  const toggle = loadModule('packages/core/src/api/panel-toggle.ts');
  const { OverlayPanelRegistry } = loadModule('packages/core/src/core/overlay-panel-registry.ts', {
    '../api/panel-toggle': toggle,
  });
  return new OverlayPanelRegistry();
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
  const { DocumentStore } = loadModule('packages/core/src/document/document-store.ts', { './model': model }, { structuredClone });
  const operations = loadModule('packages/core/src/document/element-operations.ts', {}, { crypto });
  const flowGraph = loadModule('packages/core/src/core/flow-graph.ts');
  const imageFilters = loadModule('packages/core/src/document/image-filters.ts');
  const { DocumentCommands } = loadModule('packages/core/src/document/commands.ts', {
    './element-operations': operations,
    '../core/flow-graph': flowGraph,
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
    './flow-node-shape': { FLOW_BOX_SIZE_PROP: '__flowBoxSize', FLOW_SHAPE_KIND_PROP: '__flowShapeKind' },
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
    clear() { this.children = []; }
    toJSON() {
      const data = Object.fromEntries(Object.entries(this).filter(([key]) => !['parent', 'children', 'innerId'].includes(key)));
      return { ...structuredClone(data), children: this.children.map(child => child.toJSON()) };
    }
  }
  class Connector extends View {
    setState(state) { this.state = structuredClone(state); }
    getState() { return this.state; }
  }
  const app = {
    tree: new View({ tag: 'Group' }),
    editor: { list: [], cancel() { this.list = []; }, select(nodes) { this.list = Array.isArray(nodes) ? nodes : [nodes]; } },
  };
  const imageFilters = loadModule('packages/core/src/document/image-filters.ts');
  const { LeaferDocumentAdapter } = loadModule('packages/core/src/document/leafer-document-adapter.ts', {
    '../core/connector': { Connector, createConnector: () => new Connector() },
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
  return { ...runtime, app, adapter: new LeaferDocumentAdapter(app, runtime.nodeTypes, runtime.resources) };
}

function loadAgentTools(actionNames = {}) {
  const coreConstants = loadModule('packages/core/src/constants.ts');
  const toolDefinitions = loadModule('packages/core/src/tool-definitions.ts', {
    './constants': coreConstants,
  });
  return loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-tools.ts', {
    '@leafer-flow/core/constants': {
      ACTION_NAME: { ...coreConstants.ACTION_NAME, ...actionNames },
      TOOL_NAME: coreConstants.TOOL_NAME,
    },
    '@leafer-flow/core/tool-definitions': { toolDefinitions: toolDefinitions.toolDefinitions },
    '../../../templates/defs': {},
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
  }, { AbortController, crypto, TextEncoder, setTimeout, clearTimeout, ...globals });
}

function createAgentService(globals = {}, toolModule = { getAgentTools: () => [] }) {
  const { AgentService, parseToolResult } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-service.ts', {
    './agent-config': { isConfigValid: () => true, getApiEndpoint: () => 'https://example.test/chat/completions' },
    './agent-tools': toolModule,
    './agent-client': { requestChat: (...args) => service.requestChat(...args) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, { AbortController, AbortSignal, structuredClone, TextDecoder, ...globals });
  const service = new AgentService({ beginTransaction() { }, endTransaction() { }, autoSave: { async flush() { } } }, { maxHistoryMessages: 6 });
  service.getCanvasContext = () => '';
  service.parseToolResult = parseToolResult;
  return service;
}

function loadAgentClient(globals) {
  return loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-client.ts', {
    './agent-config': { getApiEndpoint: config => config.provider === 'anthropic' ? 'https://example.test/messages' : 'https://example.test/chat/completions' },
    './agent-anthropic': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-anthropic.ts', {}, globals),
  }, globals);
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
    propertyPanels: registry, overlayPanels: registry, nodeTypes: registry,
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
  const { AutoSave } = loadModule('packages/core/src/core/auto-save.ts', { '../document/model': { validateDocument() { } } }, {
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    setTimeout(callback) { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    ...globals,
  });
  const document = {
    snapshot: () => ({ version: 2, nodes: [] }),
    subscribe(handler) { tree.on('change', handler); return () => tree.off('change', handler); },
    replace() { restored++; },
  };
  return { autoSave: new AutoSave(document), tree, editor, storage, timers, get restored() { return restored; } };
}

function createEditor(options = {}) {
  const disposed = [];
  const geometryHandlers = new Set();
  const app = Object.assign(createEmitter(), {
    tree: Object.assign(createEmitter(), { children: [] }),
    editor: Object.assign(createEmitter(), { config: {} }),
    destroy() { disposed.push('app'); },
  });
  class Registry { }
  const dependencies = {
    leafer: { App: class { constructor() { return app; } } },
    './constants': { TOOL_NAME: {} },
    './core/history': { HistoryManager: class { dispose() { } } },
    './core/auto-save': { AutoSave: class { start() { disposed.push('autosave.start'); } async destroy() { disposed.push('autosave'); } } },
    './core/plugin-manager': { PluginManager: class { async destroy() { disposed.push('plugins'); if (options.failPlugins) throw new Error('plugin failure'); } } },
    './core/connector-labels': {},
    './core/connector': {
      onConnectorGeometryUpdated(handler) { geometryHandlers.add(handler); return () => geometryHandlers.delete(handler); },
      hasConnectors: () => false,
    },
    './document/document-store': { DocumentStore: class { connect() { return () => { }; } setBeforeTransaction() { } dispose() { } } },
    './document/leafer-document-adapter': { LeaferDocumentAdapter: class { } },
    './document/commands': { DocumentCommands: class { } },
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
  for (const [filename, name] of [
    ['tool-registry', 'ToolRegistry'], ['command-registry', 'CommandRegistry'],
    ['menu-registry', 'MenuRegistry'], ['action-button-registry', 'ActionButtonRegistry'],
    ['view-control-registry', 'ViewControlRegistry'], ['property-panel-registry', 'PropertyPanelRegistry'],
    ['overlay-panel-registry', 'OverlayPanelRegistry'],
  ]) dependencies[`./core/${filename}`] = { [name]: Registry };
  const { default: Editor } = loadModule('packages/core/src/editor.ts', dependencies, { window: {} });
  return { editor: new Editor({}), app, disposed, geometryHandlers };
}

export { loadModule, uiVue, builtinRequire, coreRequire, createHistory, createOverlayRegistry, createDocumentRuntime, createNodeProjection, loadAgentTools, loadMcpBrowser, createAgentService, loadAgentClient, createPluginManager, createEmitter, createAutoSave, createEditor };
