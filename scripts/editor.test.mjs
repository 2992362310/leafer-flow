import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, uiVue, createPluginManager, createEmitter, createAutoSave, createEditor } from './runtime-helpers.mjs';

function CustomEventStub(type, options) {
  this.type = type;
  this.detail = options.detail;
}

test('plugin activation is serialized and deduplicated', async () => {
  const { manager } = createPluginManager();
  let starts = 0;
  const plugin = { manifest: { id: 'test' }, async activate() { starts++; } };
  await Promise.all([manager.activate(plugin), manager.activate(plugin)]);
  assert.equal(starts, 1);
  assert.equal(manager.isActive('test'), true);
});

test('failed activation releases resources and contributions and can be retried', async () => {
  const { manager, commands } = createPluginManager();
  let cleaned = 0;
  const plugin = {
    manifest: { id: 'test' },
    activate(ctx) {
      ctx.onDispose(() => { cleaned++; });
      ctx.editor.commands.register({ id: 'test.command', pluginId: 'test' });
      throw new Error('activation failed');
    },
  };
  await assert.rejects(manager.activate(plugin), /activation failed/);
  assert.equal(commands.size, 0);
  assert.equal(cleaned, 1);
  assert.equal(manager.isActive('test'), false);
  await manager.activate({ manifest: plugin.manifest, activate() { } });
  assert.equal(manager.isActive('test'), true);
});

test('autosave subscribes once, flushes pending changes and unsubscribes on disposal', async () => {
  const state = createAutoSave();
  state.autoSave.start();
  state.autoSave.start();
  assert.equal(state.tree.count() + state.editor.count(), 1);
  state.tree.emit('change', { origin: 'command' });
  assert.equal(state.timers.size, 1);
  const disposal = state.autoSave.destroy();
  assert.equal(state.autoSave.destroy(), disposal);
  await disposal;
  assert.equal(state.storage.size, 1);
  assert.equal(state.timers.size, 0);
  assert.equal(state.tree.count() + state.editor.count(), 0);
  state.autoSave.start();
  state.tree.emit('change', { origin: 'command' });
  assert.equal(state.timers.size, 0);
  assert.equal(await state.autoSave.save(), false);
  assert.equal((await state.autoSave.load()).loaded, false);
  assert.equal(state.restored, 0);
});

test('autosave skips unchanged revisions and writes again after clear', async () => {
  const state = createAutoSave();
  assert.equal(await state.autoSave.save(), true);
  assert.equal(state.writes, 1);
  assert.equal(state.snapshots, 1);
  assert.equal(await state.autoSave.save(), true);
  assert.equal(state.writes, 1, 'same revision is not persisted twice');
  assert.equal(state.snapshots, 1, 'same revision is not serialized twice');

  state.setRevision(1);
  assert.equal(await state.autoSave.save(), true);
  assert.equal(state.writes, 2);
  assert.equal(state.snapshots, 2);
  assert.equal(await state.autoSave.save(), true);
  assert.equal(state.writes, 2);

  await state.autoSave.clear();
  assert.equal(await state.autoSave.save(), true);
  assert.equal(state.writes, 3, 'clear invalidates the saved revision');
  await state.autoSave.destroy();
});

test('caller editor config does not drop skipNested', () => {
  const state = createEditor({ config: { editor: { hideOnMove: true }, tree: { type: 'design' } } });
  assert.equal(state.app.config.editor.skipNested, true, ' nested container/descendant filtering stays enabled');
  assert.equal(state.app.config.editor.hideOnMove, true, ' caller editor options are preserved');
  assert.equal(state.app.config.tree.type, 'design');
});

test('editor commits canvas transforms as delta commands on drag and gesture end', async () => {
  const state = createEditor();
  const commits = [];
  const updates = [];
  state.editor.commitInteraction = options => commits.push(options);
  state.editor.documentCommands.updateNodes = patches => updates.push(patches);
  state.editor.renderer.getId = () => 'node-1';
  state.editor.document.getNode = id => ({ id, data: { x: 0, y: 0 }, label: undefined });
  state.app.editor.list = [{ tag: 'Rect', x: 10, y: 20, getBounds: () => ({ x: 10, y: 20, width: 10, height: 10 }) }];
  state.app.emit('ready');
  state.app.emit('drag.start');
  state.app.emit('drag');
  assert.equal(updates.length, 0);
  for (const event of ['drag.end', 'move.end', 'zoom.end', 'rotate.end']) {
    const before = updates.length;
    state.app.emit(event);
    assert.equal(updates.length, before + 1, event);
    assert.equal(JSON.stringify(updates.at(-1)), JSON.stringify({ 'node-1': { x: 10, y: 20 } }));
  }
  assert.deepEqual(commits, [], ' transform end does not re-read the whole runtime tree');
  await state.editor.dispose();
  state.app.emit('drag.end');
  assert.equal(updates.length, 4);
});

test('document commands do not force an interaction readback before running', async () => {
  const state = createEditor();
  const events = [];
  state.editor.commitInteraction = () => events.push('commitInteraction');
  assert.equal(state.beforeTransaction, undefined, ' editor has no global beforeTransaction hook');
  state.editor.document.transact('Delete elements', () => { });
  assert.deepEqual(events, [], ' command path is document-only, without a full canvas readback');
  await state.editor.dispose();
});

test('drag end flushes interaction delta before inspecting nesting targets', async () => {
  const state = createEditor();
  const events = [];
  state.app.emit('ready');
  state.app.editor.list = [{ tag: 'Rect', x: 5, getBounds: () => ({ x: 0, y: 0, width: 10, height: 10 }) }];
  state.editor.document.getNode = () => ({ id: 'node-1', data: { x: 0 }, label: undefined });
  state.editor.documentCommands.updateNodes = () => events.push('updateNodes');
  state.editor.renderer.getId = () => { events.push('readSelectionId'); return 'node-1'; };
  state.app.emit('drag.end');
  assert.ok(events.includes('updateNodes'), ' drag transform is submitted as a delta');
  assert.ok(events.indexOf('updateNodes') < events.lastIndexOf('readSelectionId'),
    ' delta is committed before container nesting reads geometry');
  await state.editor.dispose();
});

test('editor disposes once and releases instance-specific listeners and services', async () => {
  const state = createEditor();
  state.app.emit('ready');
  state.app.emit('ready');
  assert.equal(state.disposed.filter(item => item === 'autosave.start').length, 1);
  let synced = 0;
  for (const handler of state.geometryHandlers) {
    handler({ app: {}, syncAttachedLabels() { synced++; } });
    handler({ app: state.app, syncAttachedLabels() { synced++; } });
  }
  assert.equal(synced, 1);
  const disposal = state.editor.dispose();
  assert.equal(state.editor.dispose(), disposal);
  await disposal;
  assert.deepEqual(state.disposed.slice(-3), ['autosave', 'plugins', 'app']);
  assert.equal(state.app.count() + state.app.tree.count() + state.app.editor.count(), 0);
  assert.equal(state.geometryHandlers.size, 0);
  assert.equal(state.editor.isDisposed, true);
  state.editor.commitInteraction();
  assert.equal(state.disposed.includes('history.save'), false);
});

test('connector animation cleanup cancels frames and removes probe listeners', async () => {
  const handlers = new Map();
  const frames = new Map();
  const cleanups = [];
  const { connectorAnimationPlugin } = loadModule('packages/builtin-plugins/src/builtin/plugins/connector-animation/index.ts', {
    '@leafer-flow/core/core/connector': {},
    '@leafer-flow/core/core/connector-workbench-settings': {
      getLegacyConnectorFlowAnimation: () => ({ enabled: true, speed: 1, scope: 'all', direction: 'forward' }),
      normalizeConnectorFlowAnimation: value => ({
        enabled: Boolean(value?.enabled),
        speed: Number.isFinite(value?.speed) ? value.speed : 1,
        scope: value?.scope === 'selected' ? 'selected' : 'all',
        direction: value?.direction === 'reverse' ? 'reverse' : 'forward',
      }),
    },
  }, {
    CustomEvent: CustomEventStub,
    window: {
      addEventListener(event, handler) { handlers.set(event, handler); },
      removeEventListener(event, handler) { if (handlers.get(event) === handler) handlers.delete(event); },
      dispatchEvent() { },
    },
    requestAnimationFrame(callback) { frames.set(1, callback); return 1; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  const registry = { register() { } };
  connectorAnimationPlugin.activate({
    pluginId: 'test',
    storage: { get(key) { return key === 'enabled' ? true : undefined; } },
    onDispose(cleanup) { cleanups.push(cleanup); },
    editor: {
      commands: registry,
      actionButtons: registry,
      document: { snapshot: () => ({ settings: {} }), subscribe: () => () => { } },
      documentCommands: { updateSettings() { } },
    },
  });
  assert.equal(handlers.size, 1);
  assert.equal(frames.size, 1);
  for (const cleanup of cleanups) await cleanup();
  assert.equal(handlers.size, 0);
  assert.equal(frames.size, 0);
});

test('connector animation settings persist to the document and follow load changes', () => {
  const normalize = value => ({
    enabled: Boolean(value?.enabled),
    speed: Number.isFinite(value?.speed) ? value.speed : 1,
    scope: value?.scope === 'selected' ? 'selected' : 'all',
    direction: value?.direction === 'reverse' ? 'reverse' : 'forward',
  });
  const commands = new Map();
  const updates = [];
  const events = [];
  let documentHandler;
  let documentSettings = {
    connectorFlowAnimation: { enabled: false, speed: 1, scope: 'all', direction: 'forward' },
  };
  const { connectorAnimationPlugin } = loadModule('packages/builtin-plugins/src/builtin/plugins/connector-animation/index.ts', {
    '@leafer-flow/core/core/connector': {},
    '@leafer-flow/core/core/connector-workbench-settings': {
      getLegacyConnectorFlowAnimation: () => undefined,
      normalizeConnectorFlowAnimation: normalize,
    },
  }, {
    CustomEvent: CustomEventStub,
    window: { addEventListener() { }, removeEventListener() { }, dispatchEvent(event) { events.push(event); } },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() { },
  });
  const registry = { register(command) { commands.set(command.id, command); } };
  connectorAnimationPlugin.activate({
    pluginId: 'test',
    storage: { get() { return undefined; } },
    onDispose() { },
    editor: {
      commands: registry,
      actionButtons: registry,
      document: {
        snapshot: () => ({ settings: documentSettings }),
        subscribe(handler) { documentHandler = handler; return () => { }; },
      },
      documentCommands: {
        updateSettings(patch) {
          updates.push(patch);
          documentSettings = { ...documentSettings, ...patch };
        },
      },
    },
  });
  const detail = () => events.at(-1).detail;

  commands.get('setConnectorFlowAnimationEnabled').run({}, { enabled: true });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].connectorFlowAnimation.enabled, true);
  assert.equal(detail().enabled, true);

  documentSettings = {
    ...documentSettings,
    connectorFlowAnimation: { enabled: false, speed: 2, scope: 'selected', direction: 'reverse' },
  };
  documentHandler({ origin: 'load' });
  assert.equal(detail().enabled, false, 'load settings replace the runtime state');
  assert.equal(detail().speed, 2);
  assert.equal(detail().scope, 'selected');
  assert.equal(detail().direction, 'reverse');
});

test('page initialization waits for restore and releases the active editor on unmount', async () => {
  let unmount;
  let disposed = 0;
  let restored = false;
  const tree = createEmitter();
  const currentEditor = {
    app: { tree },
    autoSave: { async load() { restored = true; return { loaded: false }; } },
    async dispose() { disposed++; },
  };
  const { useEditorAppInit } = loadModule('apps/web/src/composables/useEditorAppInit.ts', {
    vue: { onUnmounted(callback) { unmount = callback; } },
    leafer: { WatchEvent: { DATA: 'data' }, LeaferEvent: { SCALE: 'leafer.scale' } },
    '../editor': { initEditor: async () => currentEditor },
  });
  const editor = { value: undefined };
  const { initializeApp } = useEditorAppInit({
    editor, editorElement: { value: {} }, logRef: { value: null },
    refreshRuntimeToolContributions() { }, bindSelectionMarquee() { }, bindShapeDrop() { }, refreshEditorStats() { },
  });
  assert.equal(await initializeApp(), true);
  assert.equal(restored, true);
  // Two live listeners: WatchEvent.DATA (content stats) + LeaferEvent.SCALE (zoom percent).
  assert.equal(tree.count(), 2);
  unmount();
  assert.equal(tree.count(), 0);
  assert.equal(disposed, 1);
  assert.equal(editor.value, undefined);
});

test('collapsible toolbar keeps toggling after drags and small click jitter', () => {
  const listeners = new Map();
  const document = {
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const window = {
    innerWidth: 1200,
    innerHeight: 800,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() { },
  };
  const { useDraggable, useCollapsible } = loadModule('packages/ui/src/composables/useDraggable.ts', {
    vue: { ...uiVue, onUnmounted() { } },
  }, { window, document });
  const { hasMoved, startDrag, consumeDrag } = useDraggable({ onDragEnd() { } });
  const { isCollapsed, toggleCollapse } = useCollapsible(false);
  const clickCollapsed = () => { if (!consumeDrag()) toggleCollapse(); };
  const press = (x, y) => startDrag({ clientX: x, clientY: y, preventDefault() { } });
  const move = (x, y) => listeners.get('mousemove')({ clientX: x, clientY: y });
  const release = () => listeners.get('mouseup')();

  toggleCollapse();
  assert.equal(isCollapsed.value, true);

  press(100, 100);
  move(102, 101);
  release();
  assert.equal(hasMoved.value, false, '点击抖动不应触发拖拽');
  clickCollapsed();
  assert.equal(isCollapsed.value, false, '普通点击应展开');

  toggleCollapse();
  press(100, 100);
  move(160, 140);
  release();
  assert.equal(hasMoved.value, true);
  clickCollapsed();
  assert.equal(isCollapsed.value, true, '拖拽松手不应展开');
  clickCollapsed();
  assert.equal(isCollapsed.value, false, '拖拽后的下一次点击仍应展开');
});

test('draggable boundary modes clamp or snap only when configured', () => {
  const createRuntime = (options = {}) => {
    const listeners = new Map();
    const document = {
      addEventListener(type, handler) { listeners.set(type, handler); },
      removeEventListener(type) { listeners.delete(type); },
    };
    const window = {
      innerWidth: 1200,
      innerHeight: 800,
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() { },
    };
    const { useDraggable } = loadModule('packages/ui/src/composables/useDraggable.ts', {
      vue: { ...uiVue, onUnmounted() { } },
    }, { window, document });
    let ended = null;
    const drag = useDraggable({
      initialX: 100,
      initialY: 100,
      panelWidth: 260,
      panelHeight: 320,
      onDragEnd(position) { ended = position; },
      ...options,
    });
    return {
      position: drag.position,
      clampToViewport: drag.clampToViewport,
      ended: () => ended,
      press: (x, y) => drag.startDrag({ clientX: x, clientY: y, preventDefault() { } }),
      move: (x, y) => listeners.get('mousemove')({ clientX: x, clientY: y }),
      release: () => listeners.get('mouseup')(),
    };
  };

  const clamp = createRuntime();
  clamp.press(100, 100);
  clamp.move(100, 20);
  clamp.release();
  assert.equal(clamp.position.value.y, 20, '面板靠近顶部时不应自动吸顶');

  clamp.press(100, 20);
  clamp.move(5000, 5000);
  clamp.release();
  assert.equal(clamp.position.value.x, 932, '越界时只做边界保护');
  assert.equal(clamp.position.value.y, 472, '越界时只做边界保护');
  assert.equal(clamp.ended().x, clamp.position.value.x);
  assert.equal(clamp.ended().y, clamp.position.value.y);

  const free = createRuntime({ boundary: 'free' });
  free.press(100, 100);
  free.move(5000, 5000);
  free.release();
  assert.equal(free.position.value.x, 5000, 'free 模式不修正位置');
  assert.equal(free.position.value.y, 5000, 'free 模式不修正位置');

  const snap = createRuntime({ boundary: 'snap' });
  snap.press(100, 100);
  snap.move(100, 20);
  snap.release();
  assert.equal(snap.position.value.y, 8, 'snap 模式保留显式边缘吸附');

  const inset = createRuntime({ rightInset: 96, initialX: 1200 - 260 - 40 });
  inset.press(inset.position.value.x, 100);
  inset.move(5000, 100);
  inset.release();
  assert.equal(inset.position.value.x, 1200 - 260 - 96 - 8, ' 右边界为停靠栏预留空间，不会压到栏下');

  const measured = createRuntime({
    initialX: 100,
    initialY: 400,
    getPanelSize: () => ({ width: 260, height: 110 }),
  });
  measured.press(100, 400);
  measured.move(100, 5000);
  measured.release();
  assert.equal(measured.position.value.y, 800 - 110 - 8, ' 短面板按实际高度贴到视口底部，不被静态 snapHeight 卡住');

  const tallPanel = createRuntime({
    initialX: 100,
    initialY: 100,
    panelWidth: 400,
    panelHeight: 672,
    rightInset: 96,
    clampYOnDragEnd: false,
  });
  tallPanel.press(100, 100);
  tallPanel.move(5000, 300);
  tallPanel.release();
  assert.equal(tallPanel.position.value.y, 300, ' 高面板拖到下方后松手不会被顶回顶部吸顶');
  assert.equal(tallPanel.position.value.x, 1200 - 400 - 96 - 8, ' 仍保护右侧停靠栏');
  tallPanel.clampToViewport('x');
  assert.equal(tallPanel.position.value.y, 300, ' 折叠/展开时的横向校正不改变纵向位置');
});

test('undocking a panel from the rail clears the dock rail instead of sticking to it', async () => {
  const listeners = new Map();
  const storage = new Map();
  const window = {
    innerWidth: 1200,
    innerHeight: 800,
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() { },
  };
  const document = {
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const { createPanelDock, DOCK_RAIL_INSET } = loadModule('packages/ui/src/composables/usePanelDock.ts', { vue: uiVue }, { window });
  const dock = createPanelDock();
  const { usePanelController } = loadModule('packages/ui/src/composables/usePanelController.ts', {
    vue: uiVue,
    './useDraggable': loadModule('packages/ui/src/composables/useDraggable.ts', {
      vue: { ...uiVue, onUnmounted() { } },
    }, { window, document }),
    './usePanelDock': { usePanelDock: () => dock },
  }, { window, document });

  dock.syncPanels([{ id: 'connector-panel', label: '连线中心', icon: 'draw_arrow' }]);
  dock.dockPanel('connector-panel');
  const panel = usePanelController('connector-panel', {
    initialPosition: { x: 1200 - 380, y: 120 },
    panelWidth: 340,
    panelHeight: 520,
    rightInset: DOCK_RAIL_INSET,
  });
  const clearX = 1200 - 340 - DOCK_RAIL_INSET - 8;
  assert.equal(panel.position.value.x, clearX, ' initial position stays clear of the dock rail');

  dock.setPanelPosition('connector-panel', { x: 1200 - 380, y: 120 });
  dock.undockPanel('connector-panel');
  await uiVue.nextTick();
  assert.equal(panel.position.value.x, clearX, ' releasing from rail clears the dock rail');
  assert.equal(dock.getPanelPlacement('connector-panel'), 'float');
});


test('connector tool starts drawing instead of opening the connector panel', () => {
  const { useEditorCommands } = loadModule('packages/ui/src/composables/useEditorCommands.ts', {
    '../shortcuts': { useEditorShortcuts: () => ({ syncCurrentTool() { } }) },
    '@leafer-flow/core/constants': { TOOL_NAME: { DRAW_ARROW: 'draw_arrow', SELECT: 'select' } },
  });
  const panelRequests = [];
  const executions = [];
  const logs = [];
  const editor = {
    panels: {
      request(id, action) { panelRequests.push([id, action]); },
    },
    execute(evt) { executions.push(evt); },
    commands: {
      get() { return undefined; },
      async execute() { return { success: true }; },
    },
  };
  const activeTool = { value: 'select' };
  const commands = useEditorCommands({
    editor: { value: editor },
    logRef: { value: { addLog(entry) { logs.push(entry); } } },
    activeTool,
    toolShortcuts: { value: {} },
    refreshEditorStats() { },
  });

  commands.activateTool('draw_arrow', 'select');
  assert.deepEqual(panelRequests, [], '点击连接线不应打开连线中心');
  assert.equal(executions.length, 1);
  assert.equal(executions[0].command, 'draw_arrow');
  assert.equal(activeTool.value, 'draw_arrow', '连接线进入绘制态');
  assert.equal(logs.at(-1).message, '开始执行工具: draw_arrow');

  commands.activateTool('draw_arrow', 'draw_arrow');
  assert.equal(executions.length, 1, '绘制中重复点击不应重启工具');
  assert.deepEqual(panelRequests, [], '重复点击也不应打开面板');
});

test('delete filters non-document selections and clears the canvas selection', () => {
  const { doDelete } = loadModule('packages/core/src/action/do-delete.ts');
  let removed;
  let selected = [{}];
  const editor = {
    app: {
      editor: {
        list: [{ __id: 'node-1' }, { __id: 'nested-1' }, { __id: 'internal-1' }],
        select(target) { selected = target; },
      },
    },
    document: {
      snapshot: () => ({
        nodes: [{ id: 'node-1', children: [{ id: 'nested-1', children: [] }] }],
        edges: [{ id: 'edge-1' }],
      }),
    },
    renderer: { getId: (node) => node["__id"] },
    clearHoverState() { },
    documentCommands: {
      remove(ids) {
        removed = ids;
        return ids.length;
      },
    },
  };

  const result = doDelete(editor);
  assert.equal(result.success, true);
  assert.equal(JSON.stringify(removed), JSON.stringify(['node-1', 'nested-1']), ' unknown runtime ids never reach the delete command');
  assert.equal(JSON.stringify(selected), '[]', ' selection is cleared after deletion');
});

test('delete releases Leafer selection before destroying runtimes so viewport interaction survives', () => {
  const { doDelete } = loadModule('packages/core/src/action/do-delete.ts');
  const events = [];
  const editor = {
    app: { editor: { config: { selector: false }, list: [{ __id: 'node-1' }], cancel() { events.push('cancel'); } } },
    document: { snapshot: () => ({ nodes: [{ id: 'node-1', children: [] }], edges: [] }) },
    renderer: { getId: (node) => node['__id'] },
    clearHoverState() { events.push('clearHover'); },
    documentCommands: {
      remove() {
        events.push('remove');
        editor.app.editor.list = [];
        return 1;
      },
    },
  };
  const result = doDelete(editor);
  assert.equal(result.success, true);
  assert.equal(JSON.stringify(events[0]), '"cancel"', ' selection is released before runtime destruction');
  assert.ok(events.indexOf('clearHover') > 0 && events.indexOf('clearHover') < events.indexOf('remove'),
    ' hover/emphasis state is released before runtime destruction');
  assert.equal(events.filter((event) => event === 'remove').length, 1);
  assert.equal(editor.app.editor.config.selector, true, ' selector is re-enabled for subsequent pan/zoom');
});

test('command delete shares the canonical deletion path and releases hover state', () => {
  const deletion = loadModule('packages/core/src/action/do-delete.ts');
  const { registerDocumentCommands } = loadModule('packages/core/src/action/document-commands.ts', {
    './do-delete': deletion,
  });
  const commands = new Map();
  const events = [];
  const editor = {
    commands: { register(command) { commands.set(command.id, command); } },
    app: { editor: { list: [{ __id: 'node-1' }], cancel() { events.push('cancel'); } } },
    document: { snapshot: () => ({ nodes: [{ id: 'node-1', children: [] }], edges: [] }) },
    renderer: { getId: (node) => node['__id'] },
    clearHoverState() { events.push('clearHover'); },
    documentCommands: {
      remove(ids) {
        events.push('remove');
        return ids.length;
      },
    },
  };
  registerDocumentCommands(editor);
  const result = commands.get('document.elements.delete').run(editor, { ids: ['node-1', 'missing'] });
  assert.equal(result.success, true);
  assert.equal(JSON.stringify(events), JSON.stringify(['cancel', 'clearHover', 'remove', 'cancel', 'clearHover']),
    ' command deletion follows the exact same release-before-destroy sequence as keyboard delete');
});

test('delete with no document-backed selection fails and clears stale selection', () => {
  const { doDelete } = loadModule('packages/core/src/action/do-delete.ts');
  let removed = false;
  let selected = [{}];
  const editor = {
    app: {
      editor: {
        list: [{ __id: 'internal-1' }],
        select(target) { selected = target; },
      },
    },
    document: { snapshot: () => ({ nodes: [], edges: [] }) },
    renderer: { getId: (node) => node["__id"] },
    clearHoverState() { },
    documentCommands: {
      remove() {
        removed = true;
        return 0;
      },
    },
  };

  const result = doDelete(editor);
  assert.equal(result.success, false);
  assert.equal(removed, false, ' no delete transaction for non-document elements');
  assert.equal(JSON.stringify(selected), '[]', ' stale selection is cleared');
});

test('clearing editor selection prefers Leafer native cancel', () => {
  const { clearEditorSelection } = loadModule('packages/core/src/action/do-delete.ts');
  let canceled = 0;
  const editor = {
    app: {
      editor: {
        cancel() { canceled++; },
        select() { throw new Error('select should not be used when cancel exists'); },
      },
    },
  };
  clearEditorSelection(editor);
  assert.equal(canceled, 1);
});

function createShortcutHarness() {
  const coreConstants = loadModule('packages/core/src/constants.ts');
  const toolShortcuts = loadModule('packages/core/src/core/tool-shortcuts.ts', { '../constants': coreConstants });
  const { getShortcutConfig } = loadModule('packages/core/src/core/shortcut-config.ts', {
    '../constants': coreConstants,
    './tool-shortcuts': toolShortcuts,
  }, {
    localStorage: { getItem: () => null, setItem() { } },
    window: { dispatchEvent() { } },
    Event: Object,
  });

  let keydown;
  const { useEditorShortcuts } = loadModule('packages/ui/src/shortcuts.ts', {
    vue: { onMounted(fn) { fn(); }, onUnmounted() { } },
    '@leafer-flow/core/types': {},
    '@leafer-flow/core/constants': { TOOL_NAME: coreConstants.TOOL_NAME },
    '@leafer-flow/core/core/shortcut-config': { getShortcutConfig },
  }, {
    window: {
      addEventListener(type, fn) { if (type === 'keydown') keydown = fn; },
      removeEventListener() { },
    },
  });
  return { coreConstants, getShortcutConfig, useEditorShortcuts, keydown: (event) => keydown(event) };
}

test('Delete and Backspace shortcuts dispatch the delete action', () => {
  const { coreConstants, useEditorShortcuts, keydown } = createShortcutHarness();

  const actions = [];
  useEditorShortcuts({ onTool() { }, onAction: (action) => actions.push(action) });
  for (const key of ['Delete', 'Backspace']) {
    let prevented = false;
    keydown({ key, target: { tagName: 'BODY', isContentEditable: false }, preventDefault() { prevented = true; } });
    assert.equal(prevented, true, `${key} is intercepted by the canvas shortcut handler`);
  }
  let preventedWithoutTarget = false;
  keydown({ key: 'Delete', target: null, preventDefault() { preventedWithoutTarget = true; } });
  assert.equal(preventedWithoutTarget, true, ' missing event target must not break the shortcut handler');
  assert.deepEqual(actions, [
    coreConstants.ACTION_NAME.DELETE,
    coreConstants.ACTION_NAME.DELETE,
    coreConstants.ACTION_NAME.DELETE,
  ]);
});

test('delete succeeds even when clearing a stale Leafer selection throws', () => {
  const { doDelete } = loadModule('packages/core/src/action/do-delete.ts');
  let removed;
  const editor = {
    app: {
      editor: {
        list: [{ __id: 'node-1' }],
        cancel() { throw new Error('stale selection'); },
      },
    },
    document: { snapshot: () => ({ nodes: [{ id: 'node-1', children: [] }], edges: [] }) },
    renderer: { getId: (node) => node['__id'] },
    clearHoverState() { },
    documentCommands: {
      remove(ids) { removed = ids; return ids.length; },
    },
  };
  const originalError = console.error;
  console.error = () => { };
  try {
    const result = doDelete(editor);
    assert.equal(result.success, true, ' selection cleanup must not turn a committed delete into a failure');
    assert.equal(result.message, '已删除 1 个元素');
    assert.equal(JSON.stringify(removed), JSON.stringify(['node-1']));
  } finally {
    console.error = originalError;
  }
});

test('delete surfaces the original command error in its failure message', () => {
  const { doDelete } = loadModule('packages/core/src/action/do-delete.ts');
  const editor = {
    app: { editor: { list: [{ __id: 'node-1' }], cancel() { } } },
    document: { snapshot: () => ({ nodes: [{ id: 'node-1', children: [] }], edges: [] }) },
    renderer: { getId: (node) => node['__id'] },
    clearHoverState() { },
    documentCommands: { remove() { throw new Error('projection failed'); } },
  };
  const originalError = console.error;
  console.error = () => { };
  try {
    const result = doDelete(editor);
    assert.equal(result.success, false);
    assert.equal(result.message, '删除操作失败: projection failed');
  } finally {
    console.error = originalError;
  }
});

test('selection-driven actions only receive stable document ids', () => {
  const deletion = loadModule('packages/core/src/action/do-delete.ts');
  const { doNudge } = loadModule('packages/core/src/action/do-nudge.ts', { './do-delete': deletion });
  const { doToggleLock } = loadModule('packages/core/src/action/do-layer.ts', { './do-delete': deletion });
  let moved;
  let locked;
  const editor = {
    app: { editor: { list: [{ __id: 'node-1' }, { __id: 'internal-1' }, { __id: 'node-1' }] } },
    document: { snapshot: () => ({ nodes: [{ id: 'node-1', children: [] }], edges: [] }) },
    renderer: { getId: (node) => node['__id'] },
    documentCommands: {
      moveElements(ids) { moved = ids; return ids.length; },
      setElementState(ids) { locked = ids; return ids.length; },
    },
  };
  assert.equal(JSON.stringify(deletion.getSelectedDocumentIds(editor)), JSON.stringify(['node-1']));
  assert.equal(doNudge(editor, 1, 0).success, true);
  assert.equal(doToggleLock(editor, true).success, true);
  assert.equal(JSON.stringify(moved), JSON.stringify(['node-1']));
  assert.equal(JSON.stringify(locked), JSON.stringify(['node-1']));
});

test('select all and select by type exclude Leafer internal multi-select helpers', () => {
  const selection = loadModule('packages/core/src/utils/selection.ts');
  const { doSelectAll } = loadModule('packages/core/src/action/do-select-all.ts', {
    '../utils/selection': selection,
  });
  const { doSelectByType } = loadModule('packages/core/src/action/do-select-by-type.ts', {
    '../utils/selection': selection,
  });
  const nodeA = { tag: 'Rect', name: '' };
  const nodeB = { tag: 'Rect', name: '' };
  const simulate = { tag: 'SimulateElement', skipJSON: true };
  const editor = {
    app: {
      tree: { children: [nodeA, nodeB, simulate] },
      editor: { list: [nodeA], select(items) { this.list = items; } },
    },
  };
  assert.equal(JSON.stringify(selection.collectSelectableItems(editor.app.tree.children).map(item => item.tag)), JSON.stringify(['Rect', 'Rect']));
  assert.equal(doSelectAll(editor).success, true);
  assert.equal(editor.app.editor.list.length, 2);
  assert.equal(doSelectByType(editor).success, true);
  assert.equal(editor.app.editor.list.length, 2);
});

test('shortcut handler respects IME composition, key repeat and space normalization', () => {
  const { coreConstants, getShortcutConfig, useEditorShortcuts, keydown } = createShortcutHarness();
  assert.equal(getShortcutConfig().setShortcut(coreConstants.ACTION_NAME.DELETE, 'space'), true);
  const actions = [];
  useEditorShortcuts({ onTool() { }, onAction: (action) => actions.push(action) });
  const evt = (extra = {}) => ({ target: { tagName: 'BODY', isContentEditable: false }, preventDefault() { }, ...extra });

  keydown(evt({ key: ' ', isComposing: true }));
  keydown(evt({ key: 'Delete', repeat: true }));
  assert.equal(actions.length, 0, ' IME composition and repeated delete are ignored');
  keydown(evt({ key: ' ' }));
  assert.deepEqual(actions, [coreConstants.ACTION_NAME.DELETE], ' custom space shortcut triggers');
  keydown(evt({ key: 'ArrowLeft', repeat: true }));
  assert.equal(actions.at(-1), 'nudgeLeft:1', ' arrow nudging stays repeatable');
});

test('shortcut handler swallows rejected async actions', async () => {
  const { useEditorShortcuts, keydown } = createShortcutHarness();
  useEditorShortcuts({ onTool() { }, onAction: () => Promise.reject(new Error('boom')) });
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    assert.doesNotThrow(() => keydown({ key: 'Delete', target: null, preventDefault() { } }));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    console.error = originalError;
  }
  assert.equal(errors.length, 1, ' async shortcut failure is reported instead of unhandled');
});

test('handleAction logs command failures with their original message', async () => {
  const { useEditorCommands } = loadModule('packages/ui/src/composables/useEditorCommands.ts', {
    '../shortcuts': { useEditorShortcuts: () => ({ syncCurrentTool() { } }) },
    '@leafer-flow/core/constants': { TOOL_NAME: { DRAW_ARROW: 'draw_arrow', SELECT: 'select' } },
  });
  const logs = [];
  const originalError = console.error;
  console.error = () => { };
  try {
    const commands = useEditorCommands({
      editor: { value: { commands: {
        get: () => ({ panelId: 'layer-panel' }),
        async execute() { throw new Error('projection failed'); },
      } } },
      logRef: { value: { addLog(entry) { logs.push(entry); } } },
      activeTool: { value: 'select' },
      toolShortcuts: { value: {} },
      refreshEditorStats() { },
    });
    await commands.handleAction('delete');
  } finally {
    console.error = originalError;
  }
  assert.equal(logs.at(-1).message, '执行操作失败: projection failed');
  assert.equal(logs.at(-1).level, 'error');
  assert.equal(logs.at(-1).panelId, 'layer-panel');
});

test('editor syncs connector workbench settings from document changes', async () => {
  const state = createEditor();
  assert.equal(state.syncedSettings.length, 1, ' initial document settings are applied');

  state.documentState.settings = { connectorRouteType: 'bezier', connectorPortGridStep: 0.1 };
  state.emitDocumentChange({ origin: 'load', label: 'Open document', revision: 2 });
  assert.equal(state.syncedSettings.length, 2);
  assert.equal(state.syncedSettings[1].connectorRouteType, 'bezier');
  assert.equal(state.syncedSettings[1].connectorPortGridStep, 0.1);

  state.emitDocumentChange({ origin: 'command', label: 'No settings change', revision: 3 });
  assert.equal(state.syncedSettings.length, 2, ' unchanged settings are not replayed');
  await state.editor.dispose();
});

test('editor applies bounded zoom config and keeps caller overrides', async () => {
  const { ZOOM_LIMITS } = loadModule('packages/core/src/constants.ts');
  const state = createEditor({ config: { zoom: { max: 3 } } });
  assert.equal(state.app.config.zoom.min, ZOOM_LIMITS.min);
  assert.equal(state.app.config.zoom.max, 3, ' caller-provided bounds still win');
  await state.editor.dispose();
});

test('document delete command rejects unknown ids and clears stale selection', () => {
  const deletion = loadModule('packages/core/src/action/do-delete.ts');
  const { registerDocumentCommands } = loadModule('packages/core/src/action/document-commands.ts', {
    './do-delete': deletion,
  });
  const commands = new Map();
  let selected = [{}];
  let removed;
  const editor = {
    commands: { register(command) { commands.set(command.id, command); } },
    app: { editor: { select(items) { selected = items; } } },
    document: {
      snapshot: () => ({
        nodes: [{ id: 'node-1', children: [] }],
        edges: [{ id: 'edge-1' }],
      }),
    },
    clearHoverState() { },
    documentCommands: {
      remove(ids) {
        removed = ids;
        return ids.length;
      },
    },
  };
  registerDocumentCommands(editor);
  const command = commands.get('document.elements.delete');
  assert.ok(command);

  const missing = command.run(editor, { ids: ['missing'] });
  assert.equal(missing.success, false);
  assert.equal(removed, undefined, ' unknown ids never reach the delete transaction');
  assert.equal(JSON.stringify(selected), '[]', ' stale selection is cleared');

  const invalid = command.run(editor, { ids: 'node-1' });
  assert.equal(invalid.success, false);
  assert.match(invalid.message, /无效/);
  assert.equal(removed, undefined, ' malformed ids never reach the delete transaction');

  selected = [{}];
  const deleted = command.run(editor, { ids: ['node-1', 'edge-1', 'missing'] });
  assert.equal(deleted.success, true);
  assert.equal(JSON.stringify(removed), '["node-1","edge-1"]');
  assert.equal(JSON.stringify(selected), '[]');
});

test('document commands validate ids and target types before mutating', () => {
  const deletion = loadModule('packages/core/src/action/do-delete.ts');
  const { registerDocumentCommands } = loadModule('packages/core/src/action/document-commands.ts', {
    './do-delete': deletion,
  });
  const commands = new Map();
  const calls = [];
  const editor = {
    commands: { register(command) { commands.set(command.id, command); } },
    app: { editor: { select() { }, cancel() { } } },
    document: {
      snapshot: () => ({
        nodes: [{ id: 'group', children: [{ id: 'child', children: [] }] }],
        edges: [{ id: 'edge' }],
      }),
    },
    documentCommands: {
      alignElements(ids) { calls.push(['align', ids]); return ids.length; },
      updatePresentations(patches) { calls.push(['presentations', Object.keys(patches)]); return 1; },
      groupElements(ids) { calls.push(['group', ids]); return { count: 1 }; },
      copyElements(ids) { calls.push(['copy', ids]); return 1; },
      resetConnectorPorts(ids) { calls.push(['resetPorts', ids]); return ids.length; },
      updateNodes(patches) { calls.push(['nodes', Object.keys(patches)]); return 1; },
      insertEdge(edge) { calls.push(['edge', edge.id]); },
    },
  };
  registerDocumentCommands(editor);

  const run = (id, payload) => commands.get(id).run(editor, payload);
  assert.equal(run('document.elements.align', { ids: ['missing'], action: 'left' }).success, false);
  assert.equal(run('document.elements.align', { ids: 'group', action: 'left' }).success, false);
  assert.equal(run('document.presentations.update', { patches: { missing: {} } }).success, false);
  assert.equal(run('document.elements.group', { ids: ['edge'] }).success, false);
  assert.equal(run('document.clipboard.copy', { ids: [12, 'missing'] }).success, false);
  assert.equal(run('document.connectors.resetPorts', { ids: ['group'] }).success, false);
  assert.equal(run('document.nodes.update', { patches: { edge: {} } }).success, false);
  assert.equal(run('document.edge.create', {
    id: 'new-edge', parentId: null, from: { nodeId: 'missing', port: {} }, to: { x: 1, y: 2 }, data: {},
  }).success, false);
  assert.equal(calls.length, 0, ' invalid ids never reach document commands');

  assert.equal(run('document.elements.align', { ids: ['group', 'child', 'missing'], action: 'left' }).success, true);
  assert.equal(run('document.presentations.update', { patches: { group: {}, edge: {} } }).success, true);
  assert.equal(run('document.connectors.resetPorts', { ids: ['edge', 'group'] }).success, true);
  assert.equal(JSON.stringify(calls[0]), '["align",["group","child"]]');
  assert.equal(JSON.stringify(calls[1]), '["presentations",["group","edge"]]');
  assert.equal(JSON.stringify(calls[2]), '["resetPorts",["edge"]]');
});

test('command registry executes atomic batches and rolls back on failure', async () => {
  const { CommandRegistry } = loadModule('packages/core/src/core/command-registry.ts');
  const events = [];
  const registry = new CommandRegistry({
    beginTransaction() { events.push('begin'); },
    endTransaction() { events.push('end'); },
    rollbackTransaction() { events.push('rollback'); return true; },
  });
  registry.register({
    id: 'batch.first', label: 'First',
    run: (_editor, payload) => { events.push(`first:${payload?.value}`); return { success: true, message: 'first ok', refreshZoom: true }; },
  });
  registry.register({
    id: 'batch.second', label: 'Second',
    run: () => { events.push('second'); return { success: false, message: 'second failed' }; },
  });
  registry.register({
    id: 'batch.third', label: 'Third',
    run: () => { events.push('third'); return { success: true, message: 'third ok' }; },
  });

  const ok = await registry.executeBatch([{ id: 'batch.first', payload: { value: 7 } }, { id: 'batch.third' }]);
  assert.equal(ok.success, true);
  assert.equal(ok.refreshZoom, true);
  assert.equal(ok.results.length, 2);
  assert.equal(JSON.stringify(events), JSON.stringify(['begin', 'first:7', 'third', 'end']));

  events.length = 0;
  const failed = await registry.executeBatch([{ id: 'batch.first' }, { id: 'batch.second' }, { id: 'batch.third' }]);
  assert.equal(failed.success, false);
  assert.equal(failed.rolledBack, true);
  assert.match(failed.message, /second failed/);
  assert.equal(failed.results.length, 2, ' stopOnError stops before the third command');
  assert.equal(failed.results[0].reverted, true, ' committed entries are marked reverted after rollback');
  assert.match(failed.message, /第 2 项\(batch\.second\)/);
  assert.equal(JSON.stringify(events), JSON.stringify(['begin', 'first:undefined', 'second', 'rollback']));

  events.length = 0;
  const partial = await registry.executeBatch(
    [{ id: 'batch.first' }, { id: 'batch.second' }, { id: 'batch.third' }],
    { atomic: false, stopOnError: false },
  );
  assert.equal(partial.success, false);
  assert.equal(partial.rolledBack, undefined);
  assert.equal(partial.results.length, 3);
  assert.equal(JSON.stringify(events), JSON.stringify(['first:undefined', 'second', 'third']));
});

test('unlock at cursor maps client coordinates into page space under zoom', () => {
  const { doUnlockAtCursor } = loadModule('packages/core/src/action/do-layer.ts', {
    './do-delete': loadModule('packages/core/src/action/do-delete.ts'),
  });
  const locked = { tag: 'Rect', locked: true, getBounds: () => ({ x: 20, y: 20, width: 80, height: 40 }) };
  let stateCall;
  const editor = {
    app: {
      tree: {
        scaleX: 2, scaleY: 2, x: 100, y: 50,
        getPagePointByClient: ({ clientX, clientY }) => ({ x: (clientX - 100) / 2, y: (clientY - 50) / 2 }),
        children: [locked],
      },
      editor: { select() { } },
    },
    renderer: { getId: () => 'node-lock', getNode: () => locked },
    documentCommands: { setElementState(ids, patch) { stateCall = { ids, patch }; } },
  };
  // client (200,120) -> page (50,35), inside locked bounds 20..100 x 20..60
  assert.equal(doUnlockAtCursor(editor, 200, 120).success, true);
  assert.equal(JSON.stringify(stateCall.ids), JSON.stringify(['node-lock']));
  assert.equal(stateCall.patch.locked, false);
  assert.equal(doUnlockAtCursor(editor, 600, 400).success, false);
});

test('command batch converts thrown command errors and reports rollback failures', async () => {
  const { CommandRegistry } = loadModule('packages/core/src/core/command-registry.ts');
  const events = [];
  let rollbackResult = true;
  let rollbackThrows = false;
  const registry = new CommandRegistry({
    beginTransaction() { events.push('begin'); },
    endTransaction() { events.push('end'); },
    rollbackTransaction() {
      events.push('rollback');
      if (rollbackThrows) throw new Error('rollback crashed');
      return rollbackResult;
    },
  });
  registry.register({
    id: 'batch.ok', label: 'Ok',
    run: () => ({ success: true, message: 'ok' }),
  });
  registry.register({
    id: 'batch.throws', label: 'Throws',
    run: () => { throw new Error('command crashed'); },
  });

  const thrown = await registry.executeBatch([{ id: 'batch.ok' }, { id: 'batch.throws' }]);
  assert.equal(thrown.success, false);
  assert.equal(thrown.rolledBack, true);
  assert.match(thrown.results[1].message, /command crashed/);
  assert.equal(thrown.results[0].reverted, true);

  rollbackResult = false;
  const noRollback = await registry.executeBatch([{ id: 'batch.ok' }, { id: 'batch.throws' }]);
  assert.equal(noRollback.rollbackFailed, true);
  assert.equal(noRollback.rolledBack, false);
  assert.match(noRollback.message, /回滚失败/);
  assert.equal(noRollback.warning, true);

  rollbackThrows = true;
  const rollbackError = await registry.executeBatch([{ id: 'batch.ok' }, { id: 'batch.throws' }]);
  assert.equal(rollbackError.rollbackFailed, true);
  assert.equal(rollbackError.success, false);
  assert.match(rollbackError.message, /回滚失败/);
});

test('command batch leaves an outer transaction to its caller', async () => {
  const { CommandRegistry } = loadModule('packages/core/src/core/command-registry.ts');
  const events = [];
  const registry = new CommandRegistry({
    isInTransaction: true,
    beginTransaction() { events.push('begin'); },
    endTransaction() { events.push('end'); },
    rollbackTransaction() { events.push('rollback'); return true; },
  });
  registry.register({
    id: 'batch.fail', label: 'Fail',
    run: () => ({ success: false, message: 'failed inside outer transaction' }),
  });
  const result = await registry.executeBatch([{ id: 'batch.fail' }, { id: 'batch.fail' }]);
  assert.equal(result.success, false);
  assert.equal(result.rolledBack, false);
  assert.match(result.message, /外层事务接管/);
  assert.equal(JSON.stringify(events), JSON.stringify([]));
});

test('autosave chunked serialization preserves large documents and yields between chunks', async () => {
  const nodes = Array.from({ length: 1600 }, (_, index) => ({
    id: `n-${index}`, type: 'Task', version: 1,
    data: { x: index * 100, y: 0, width: 80, height: 40, text: `步骤 ${index}` }, children: [],
  }));
  const content = {
    schema: 'leafer-flow.document', version: 6, id: 'doc-large',
    nodes, edges: [], assets: {}, settings: {},
  };
  const state = createAutoSave({ setTimeout });
  state.autoSave.document.snapshot = () => content;
  state.setRevision(1);
  const saved = await state.autoSave.save();
  assert.equal(saved, true);
  assert.equal(state.writes, 1);
  const parsed = JSON.parse(state.storage.get('leafer-flow.document.v6'));
  assert.equal(parsed.nodes.length, 1600);
  assert.equal(parsed.nodes[1599].data.text, '步骤 1599');
});

test('connector endpoint drag commits only the changed endpoints', async () => {
  const state = createEditor();
  let captured;
  state.editor.document.getEdge = () => ({ id: 'e1', from: { nodeId: 'n1', port: {} }, to: { nodeId: 'n2', port: {} }, data: {} });
  state.editor.renderer.getId = element => element.docId ?? 'e1';
  state.editor.documentCommands.updateConnectorEndpoints = (id, patch) => { captured = { id, patch }; };
  const connector = {
    getState: () => ({
      opt1: { side: 'left', percent: 0.5 },
      opt2: { side: 'right', percent: 0.5 },
      waypoints: [{ x: 1, y: 2 }],
    }),
    getEndpointNodes: () => ({ fromNode: { docId: 'n1' }, toNode: { docId: 'n2' } }),
  };
  state.editor.commitConnectorEdit(connector);
  assert.equal(captured.id, 'e1');
  assert.equal(JSON.stringify(captured.patch.from), JSON.stringify({ nodeId: 'n1', port: { side: 'left', percent: 0.5 } }));
  assert.equal(JSON.stringify(captured.patch.to), JSON.stringify({ nodeId: 'n2', port: { side: 'right', percent: 0.5 } }));
  assert.equal(JSON.stringify(captured.patch.waypoints), JSON.stringify([{ x: 1, y: 2 }]));
  await state.editor.dispose();
});

test('render.end only resyncs connectors when routing is dirty', () => {
  const state = createEditor({ hasConnectors: true, pendingConnectorSync: true });
  state.app.emit('ready');
  state.app.emit('render.end');
  assert.equal(state.connectorSyncs, 1);
  state.app.emit('render.end');
  state.app.tree.emit('render.end');
  assert.equal(state.connectorSyncs, 1, 'stable frames must not re-run full connector routing');
  state.markConnectorRoutingDirty();
  state.app.emit('render.end');
  assert.equal(state.connectorSyncs, 2, 'topology changes trigger one fresh sync');
});

test('dot-matrix overlay is off by default and migrated out of saved profiles', () => {
  const dotMatrixId = 'leafer-flow.canvas-dot-matrix';
  const store = new Map();
  const localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
  };
  const registry = loadModule('apps/web/src/editor/plugins/market/builtin-registry.ts', {
    '../../builtin-plugins': {
      builtinPlugins: [
        { manifest: { id: 'leafer-flow.builtin-core', required: true, enabledByDefault: true } },
        { manifest: { id: dotMatrixId, required: false, enabledByDefault: false } },
      ],
    },
    './entitlements': { listPurchasedPluginIds: () => [] },
  }, { localStorage });
  const dotMatrix = loadModule('packages/builtin-plugins/src/builtin/plugins/canvas-dot-matrix/index.ts', {
    'leafer-x-dot-matrix': { DotMatrix: function DotMatrix() { } },
  });

  assert.equal(dotMatrix.canvasDotMatrixPlugin.manifest.enabledByDefault, false);
  assert.equal(registry.getEnabledPluginIds().includes(dotMatrixId), false);

  store.set('leafer-flow.enabled-plugins', JSON.stringify(['leafer-flow.builtin-core', dotMatrixId]));
  assert.equal(registry.getEnabledPluginIds().includes(dotMatrixId), false);
  assert.equal(JSON.parse(store.get('leafer-flow.enabled-plugins')).includes(dotMatrixId), false);

  registry.saveEnabledPluginIds([...registry.getEnabledPluginIds(), dotMatrixId]);
  assert.equal(registry.getEnabledPluginIds().includes(dotMatrixId), true);
});

test('selection drives lineage emphasis and takes precedence over hover via pointer.move', () => {
  const state = createEditor();
  state.editor.renderer.getId = element => element.id;
  state.editor.document.index = {
    getNode: id => ({ id }),
    getEdge: () => undefined,
  };
  state.app.emit('ready');
  const lastFocus = () => JSON.stringify(state.emphasisCalls.at(-1)?.focusIds ?? []);

  state.app.emit('pointer.move', { target: { id: 'a', parent: null } });
  assert.equal(lastFocus(), '["a"]', 'pointer.move resolves hovered document id');

  state.setSelectedIds(['b', 'c']);
  state.app.editor.emit('editor.select');
  assert.equal(lastFocus(), '["b","c"]', 'selection highlights all selected lineages');

  state.app.emit('pointer.move', { target: { id: 'a', parent: null } });
  assert.equal(lastFocus(), '["b","c"]', 'hover does not override an active selection');

  state.setSelectedIds([]);
  state.app.editor.emit('editor.select');
  assert.equal(lastFocus(), '["a"]', 'hover preview resumes when selection clears');

  state.app.tree.emit('pointer.leave');
  assert.equal(lastFocus(), '[]', 'leaving the canvas returns to quiet default');
});

test('wheel zoom and space/middle-key pan work without switching tools', () => {
  const state = createEditor();
  assert.equal(state.app.config.wheel.zoomMode, true, 'wheel zooms in select mode');
  assert.ok(state.app.config.wheel.zoomSpeed > 0 && state.app.config.wheel.zoomSpeed <= 0.2);
  assert.equal(state.app.config.move.holdSpaceKey, true);
  assert.equal(state.app.config.move.holdMiddleKey, true);

  const custom = createEditor({ config: { wheel: { zoomMode: 'mouse' }, move: { holdMiddleKey: false } } });
  assert.equal(custom.app.config.wheel.zoomMode, 'mouse');
  assert.equal(custom.app.config.move.holdSpaceKey, true, 'partial caller config keeps space pan');
  assert.equal(custom.app.config.move.holdMiddleKey, false);
});
