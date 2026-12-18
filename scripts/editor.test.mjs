import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, uiVue, createPluginManager, createEmitter, createAutoSave, createEditor } from './runtime-helpers.mjs';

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

test('editor commits canvas transforms on drag and gesture end, not during dragging', async () => {
  const state = createEditor();
  const commits = [];
  state.editor.commitInteraction = options => commits.push(options);
  state.app.emit('ready');
  state.app.emit('drag.start');
  state.app.emit('drag');
  assert.equal(commits.length, 0);
  for (const event of ['drag.end', 'move.end', 'zoom.end', 'rotate.end']) {
    const before = commits.length;
    state.app.emit(event);
    assert.equal(commits.length, before + 1, event);
    assert.equal(commits.at(-1).syncConnectorLabels, true);
  }
  await state.editor.dispose();
  state.app.emit('drag.end');
  assert.equal(commits.length, 4);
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
  }, {
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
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
    editor: { commands: registry, actionButtons: registry },
  });
  assert.equal(handlers.size, 1);
  assert.equal(frames.size, 1);
  for (const cleanup of cleanups) await cleanup();
  assert.equal(handlers.size, 0);
  assert.equal(frames.size, 0);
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
