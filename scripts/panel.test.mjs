import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, uiVue, createPanelRegistry } from './runtime-helpers.mjs';

function loadHostPanels() {
    const { registerHostPanels } = loadModule('packages/ui/src/builtin/panels/register-host-panels.ts', {
        vue: { defineAsyncComponent: (loader) => loader },
        '@leafer-flow/core/constants': { BUILTIN_PLUGIN_ID: 'leafer-flow.builtin-core' },
        '../action-tool-panels': { ALIGN_PANEL_SECTIONS: [] },
    });
    const registered = [];
    const editor = { panels: { register(panel) { registered.push(panel); } } };
    registerHostPanels(editor, { pluginMarket: {}, templateMarket: {} });
    return registered;
}

/** 每个用例用独立 localStorage，避免上一个用例的布局漏到下一个。 */
function createDock(seed = {}) {
    const storage = new Map(Object.entries(seed));
    const { createPanelDock } = loadModule('packages/ui/src/composables/usePanelDock.ts', { vue: uiVue }, {
        window: {
            localStorage: {
                getItem: (key) => storage.get(key) ?? null,
                setItem: (key, value) => storage.set(key, value),
            },
        },
    });
    return { dock: createPanelDock(), storage };
}

test('panel registration accepts plugin ids and release handles cannot remove replacements', () => {
    const registry = createPanelRegistry();
    let changes = 0;
    const unsubscribe = registry.subscribe(() => changes++);
    const panel = { id: 'example.custom-panel', label: 'Custom panel', component: {}, pluginId: 'example' };
    const release = registry.register(panel);
    assert.equal(changes, 1);
    assert.throws(() => registry.register(panel), /already registered/);
    release();
    assert.equal(changes, 2);
    const replacement = { ...panel };
    registry.register(replacement);
    release();
    assert.equal(registry.list()[0], replacement);
    registry.unregisterByPlugin('example');
    assert.equal(registry.list().length, 0);
    assert.equal(changes, 4);
    unsubscribe();
    registry.register(panel);
    assert.equal(changes, 4);
});

test('the action tool panel defaults to the rail and sorts first while docked', () => {
    const { dock } = createDock();

    // 默认就停在右侧栏，并且是展开的。
    assert.equal(dock.getPanelPlacement('action-bar'), 'rail');
    assert.equal(dock.getPanelMode('action-bar'), 'flyout');
    assert.equal(dock.dockedPanels.value[0].id, 'action-bar');

    // 其他面板停靠后排在它后面；把它拖到后面也会被排回首位。
    dock.dockPanel('shape-library');
    assert.equal(dock.dockedPanels.value.map((panel) => panel.id).join(','), 'action-bar,shape-library');
    dock.moveDockedPanel('shape-library', 'action-bar');
    assert.equal(dock.dockedPanels.value.map((panel) => panel.id).join(','), 'action-bar,shape-library');

    // 停靠顺序真的会变（上一版这里改的是没人读的列表，拖拽是空操作）。
    dock.dockPanel('property-panel');
    dock.moveDockedPanel('property-panel', 'shape-library');
    assert.equal(
        dock.dockedPanels.value.map((panel) => panel.id).join(','),
        'action-bar,property-panel,shape-library',
    );

    // 可以收起成栏里的图标，再点开。
    dock.closePanel('action-bar');
    assert.equal(dock.getPanelPlacement('action-bar'), 'rail');
    assert.equal(dock.isPanelVisible('action-bar'), false);
    dock.togglePanel('action-bar');
    assert.equal(dock.getPanelMode('action-bar'), 'flyout');
});

test('the action tool panel can be undocked and closed like any other panel', () => {
    const { dock } = createDock();

    // 移出槽位：恢复浮动，不再占着栏里的第一位。
    dock.undockPanel('action-bar');
    assert.equal(dock.getPanelPlacement('action-bar'), 'float');
    assert.equal(dock.isPanelVisible('action-bar'), true);
    assert.equal(dock.dockedPanels.value.some((panel) => panel.id === 'action-bar'), false);

    // 浮动时同样可以折叠、关闭。
    dock.toggleCollapsed('action-bar');
    assert.equal(dock.isCollapsed('action-bar'), true);
    dock.closePanel('action-bar');
    assert.equal(dock.getPanelPlacement('action-bar'), 'closed');
    assert.equal(dock.isPanelVisible('action-bar'), false);

    // 重新停靠后依旧排第一。
    dock.dockPanel('action-bar');
    assert.equal(dock.dockedPanels.value[0].id, 'action-bar');
});

test('undocking the action tool panel survives a reload', () => {
    const { dock, storage } = createDock();
    dock.undockPanel('action-bar');
    assert.equal(dock.getPanelPlacement('action-bar'), 'float');

    // 刷新不能又把它拽回栏里。
    const restored = loadModule('packages/ui/src/composables/usePanelDock.ts', { vue: uiVue }, {
        window: {
            localStorage: {
                getItem: (key) => storage.get(key) ?? null,
                setItem: (key, value) => storage.set(key, value),
            },
        },
    }).createPanelDock();
    assert.equal(restored.getPanelPlacement('action-bar'), 'float');
    assert.equal(restored.isPanelVisible('action-bar'), true);
});

test('rail panels expand into a flyout and collapse back to just an icon', () => {
    const { dock } = createDock();
    dock.syncPanels([{ id: 'example.panel', label: 'Example', icon: 'settings' }]);

    // 插件面板默认是关闭的，不出现在画面上。
    assert.equal(dock.getPanelPlacement('example.panel'), 'closed');
    assert.equal(dock.isPanelVisible('example.panel'), false);

    // 停靠：进入右侧栏并直接展开。
    dock.dockPanel('example.panel');
    assert.equal(dock.getPanelPlacement('example.panel'), 'rail');
    assert.equal(dock.getPanelMode('example.panel'), 'flyout');
    assert.equal(dock.isPanelVisible('example.panel'), true);

    // 收起：只剩下栏里的图标，位置仍然是 rail。
    dock.togglePanel('example.panel');
    assert.equal(dock.getPanelMode('example.panel'), 'hidden');
    assert.equal(dock.isPanelVisible('example.panel'), false);
    assert.equal(dock.getPanelPlacement('example.panel'), 'rail');

    // 再点一次：重新展开。
    dock.togglePanel('example.panel');
    assert.equal(dock.getPanelMode('example.panel'), 'flyout');

    // 移出槽位：恢复浮动态，且保持展开。
    dock.undockPanel('example.panel');
    assert.equal(dock.getPanelPlacement('example.panel'), 'float');
    assert.equal(dock.getPanelMode('example.panel'), 'float');
    assert.equal(dock.isPanelVisible('example.panel'), true);
});

test('floating panels can be dragged to a position and collapsed independently of docking', () => {
    const { dock } = createDock();

    assert.equal(dock.getPanelPlacement('property-panel'), 'float');
    assert.equal(dock.isExpanded('property-panel'), true);

    // 折叠只是隐藏正文，位置仍是 float。
    dock.toggleCollapsed('property-panel');
    assert.equal(dock.isCollapsed('property-panel'), true);
    assert.equal(dock.isExpanded('property-panel'), false);
    assert.equal(dock.getPanelMode('property-panel'), 'float');

    // 折叠状态与停靠互不影响：收进栏后仍然记录着折叠标记，移出时恢复。
    dock.dockPanel('property-panel');
    assert.equal(dock.getPanelPlacement('property-panel'), 'rail');
    dock.undockPanel('property-panel');
    assert.equal(dock.getPanelPlacement('property-panel'), 'float');

    // 位置持久化。
    dock.setPanelPosition('property-panel', { x: 40, y: 60 });
    assert.deepEqual({ ...dock.getPanelPosition('property-panel') }, { x: 40, y: 60 });
});

test('a drag released outside the panel does not swallow the next expand click', () => {
    const listeners = new Map();
    const timers = [];
    const { useDraggable } = loadModule('packages/ui/src/composables/useDraggable.ts', { vue: uiVue }, {
        window: {
            requestAnimationFrame: (fn) => { fn(); return 1; },
            cancelAnimationFrame() { },
            setTimeout: (fn) => { timers.push(fn); return timers.length; },
        },
        document: {
            addEventListener(name, handler) { listeners.set(name, handler); },
            removeEventListener(name) { listeners.delete(name); },
        },
    });
    const draggable = useDraggable({ initialX: 10, initialY: 20 });
    const mouse = (x, y) => ({ clientX: x, clientY: y, preventDefault() { } });
    const flushTimers = () => { while (timers.length) timers.shift()(); };

    // 拖拽后的紧邻 click 仍被识别为拖拽，避免误触发折叠/展开。
    draggable.startDrag(mouse(10, 20));
    listeners.get('mousemove')(mouse(60, 70));
    listeners.get('mouseup')(mouse(60, 70));
    assert.equal(draggable.consumeDrag(), true);
    assert.equal(draggable.consumeDrag(), false);

    // 鼠标在面板外松开时没有 click，延迟清理后下一次展开点击不会被吞掉。
    draggable.startDrag(mouse(60, 70));
    listeners.get('mousemove')(mouse(120, 130));
    listeners.get('mouseup')(mouse(120, 130));
    flushTimers();
    assert.equal(draggable.consumeDrag(), false);
});

test('closing a floating panel removes it from the canvas but keeps a registry entry', () => {
    const { dock } = createDock();

    // 浮动面板关闭 = 移出画面，不再变成"栏里一个永远点不开的图标"。
    dock.closePanel('event-log');
    assert.equal(dock.getPanelPlacement('event-log'), 'closed');
    assert.equal(dock.isPanelVisible('event-log'), false);
    assert.equal(dock.getPanelMode('event-log'), 'hidden');

    // 但仍然能在注册表派生的入口清单里找到，点了就恢复浮动。
    assert.ok(dock.availablePanels.value.some((panel) => panel.id === 'event-log'));
    dock.openPanel('event-log');
    assert.equal(dock.getPanelPlacement('event-log'), 'float');
    assert.equal(dock.isPanelVisible('event-log'), true);

    // 栏内面板关闭只是收起 flyout，图标仍固定在栏里。
    dock.dockPanel('event-log');
    dock.closePanel('event-log');
    assert.equal(dock.getPanelPlacement('event-log'), 'rail');
    assert.equal(dock.isPanelVisible('event-log'), false);
});

test('every registered panel is listed as an entry so none can be stranded', () => {
    const { dock } = createDock();
    dock.syncPanels([{ id: 'example.plugin-panel', label: 'Plugin panel', icon: 'settings' }]);

    const ids = dock.availablePanels.value.map((panel) => panel.id);
    for (const id of ['shape-library', 'property-panel', 'layer-panel', 'action-bar', 'event-log', 'status-bar']) {
        assert.ok(ids.includes(id), `缺少宿主面板: ${id}`);
    }
    assert.ok(ids.includes('example.plugin-panel'));

    // 任何面板都能从入口直接打开。
    assert.equal(dock.isPanelVisible('example.plugin-panel'), false);
    dock.openPanel('example.plugin-panel');
    assert.equal(dock.getPanelPlacement('example.plugin-panel'), 'float');
    assert.equal(dock.isPanelVisible('example.plugin-panel'), true);
});

test('panel placement and layout survive a reload', () => {
    const { dock, storage } = createDock();
    dock.syncPanels([{ id: 'history-panel', label: '撤销历史', icon: 'history' }]);

    dock.dockPanel('history-panel');
    dock.closePanel('event-log');
    dock.toggleCollapsed('status-bar');
    dock.setPanelPosition('status-bar', { x: 12, y: 34 });

    const reopened = loadModule('packages/ui/src/composables/usePanelDock.ts', { vue: uiVue }, {
        window: {
            localStorage: {
                getItem: (key) => storage.get(key) ?? null,
                setItem: (key, value) => storage.set(key, value),
            },
        },
    }).createPanelDock();

    assert.equal(reopened.getPanelPlacement('history-panel'), 'rail');
    assert.equal(reopened.getPanelPlacement('event-log'), 'closed');
    assert.equal(reopened.isCollapsed('status-bar'), true);
    assert.deepEqual({ ...reopened.getPanelPosition('status-bar') }, { x: 12, y: 34 });
});

test('legacy docked list and per-panel position keys migrate into the new model', () => {
    const { dock } = createDock({
        'leafer-flow-docked-panels': JSON.stringify(['shape-library']),
        'leafer-flow-hidden-float-panels': JSON.stringify(['status-bar']),
        'leafer-flow-action-bar-position': JSON.stringify({ x: 120, y: 240 }),
    });

    // 旧版「已停靠」→ rail；旧版「隐藏的浮窗」→ closed。
    assert.equal(dock.getPanelPlacement('shape-library'), 'rail');
    assert.equal(dock.getPanelPlacement('status-bar'), 'closed');
    // 旧版按面板分散存的坐标会被迁移进统一位置表。
    assert.deepEqual({ ...dock.getPanelPosition('action-bar') }, { x: 120, y: 240 });
});

test('unloading a plugin drops its panel from the rail and the entry list', () => {
    const { dock } = createDock();
    const meta = { id: 'example.custom-panel', label: 'Custom panel', icon: 'settings' };
    dock.syncPanels([meta]);
    dock.dockPanel(meta.id);
    assert.equal(dock.getPanelPlacement(meta.id), 'rail');

    dock.syncPanels([]);
    assert.equal(dock.dockedPanels.value.some((panel) => panel.id === meta.id), false);
    assert.equal(dock.availablePanels.value.some((panel) => panel.id === meta.id), false);
    assert.equal(dock.isPanelVisible(meta.id), false);
});

test('retired duplicate panels are no longer registered', () => {
    const registered = loadHostPanels();
    const ids = registered.map((panel) => panel.id);

    // 与元素面板重复的「图层与状态」与只放三个按钮的「导出」都已下线。
    assert.equal(ids.includes('layer-tools-panel'), false);
    assert.equal(ids.includes('export-panel'), false);
    assert.equal(ids.includes('align-panel'), true);
    assert.equal(ids.includes('connector-panel'), true);
});

test('shortcut catalog covers every default shortcut action', () => {
    const coreConstants = loadModule('packages/core/src/constants.ts');
    const toolShortcuts = loadModule('packages/core/src/core/tool-shortcuts.ts', { '../constants': coreConstants });
    const catalog = loadModule('packages/core/src/core/shortcut-catalog.ts', { '../constants': coreConstants });
    const { ShortcutConfig } = loadModule('packages/core/src/core/shortcut-config.ts', {
        '../constants': coreConstants,
        './tool-shortcuts': toolShortcuts,
    }, {
        localStorage: { getItem: () => null, setItem() { } },
    });

    const actions = new ShortcutConfig().getAll().map((entry) => entry.action);
    assert.ok(actions.length > 0);
    for (const action of actions) {
        assert.ok(catalog.SHORTCUT_CATALOG[action], `缺少快捷键目录项: ${action}`);
    }

    const config = new ShortcutConfig();
    assert.equal(config.setShortcut('custom.action', 'k'), true);
    assert.equal(config.getByKey('k').type, 'action', ' newly bound actions keep action type');
    assert.equal(config.setShortcut(coreConstants.ACTION_NAME.DELETE, 'space'), true);
    assert.equal(config.getByKey('space').type, 'action');
    assert.equal(config.getByKey('v').type, 'tool', ' existing tool shortcuts keep their type');

    // 目录外的动作落到「其他」分组，不会静默消失。
    assert.equal(catalog.getShortcutCatalogEntry('unknown.action').group, '其他');
    assert.equal(catalog.sortShortcutGroups(['其他', '通用', '绘图工具']).join(','), '通用,绘图工具,其他');
});

const marqueeWindowListeners = [];

test('selection marquee converts viewport coordinates to page space under zoom and pan', () => {
    const selectionUtils = loadModule('packages/core/src/utils/selection.ts');
    const { useSelectionMarquee } = loadModule('packages/ui/src/composables/useSelectionMarquee.ts', {
        vue: uiVue,
        '@leafer-flow/core/constants': { TOOL_NAME: { SELECT: 'select' } },
        '@leafer-flow/core/utils/selection': selectionUtils,
    }, {
        window: {
            addEventListener(name, handler) { marqueeWindowListeners.push({ name, handler }); },
            removeEventListener() { },
        },
    });
    const listeners = { down: [], move: [], up: [] };
    const container = {
        getBoundingClientRect: () => ({ left: 0, top: 0 }),
        addEventListener(name, handler) { if (name === 'pointerdown') listeners.down.push(handler); },
        removeEventListener() { },
    };
    const windowListeners = marqueeWindowListeners;
    const makeNode = (id, x, y, width, height) => ({
        id,
        getBounds: () => ({ x, y, width, height }),
    });
    const nodeA = makeNode('a', 20, 20, 80, 40);
    const nodeB = makeNode('b', 200, 0, 100, 60);
    // Leafer injects SimulateElement into the zoom layer during multi-selection.
    const simulate = { id: 'simulate', tag: 'SimulateElement', skipJSON: true, getBounds: () => ({ x: -1000, y: -1000, width: 5000, height: 5000 }) };
    let selected = [];
    let clientConversions = 0;
    const editor = {
        app: {
            view: container,
            tree: {
                scaleX: 2, scaleY: 2, x: 100, y: 50,
                getPagePointByClient: ({ clientX, clientY }) => {
                    clientConversions++;
                    return { x: (clientX - 100) / 2, y: (clientY - 50) / 2 };
                },
                children: [nodeA, nodeB, simulate],
            },
            editor: { select(items) { selected = items; } },
        },
    };
    const cleanups = [];
    useSelectionMarquee({
        editor: uiVue.ref(editor),
        selectedTool: uiVue.ref('select'),
        addCleanup: cleanup => cleanups.push(cleanup),
    }).bind(editor);
    assert.equal(listeners.down.length, 1);
    const onDown = listeners.down[0];
    const onMove = windowListeners.find(entry => entry.name === 'pointermove')?.handler;
    const onUp = windowListeners.find(entry => entry.name === 'pointerup')?.handler;
    assert.ok(onMove && onUp);

    // 起点落在节点 A 的视口区域时不应启动框选（命中测试也在 page 空间），
    // SimulateElement 的巨大包围盒也不能挡住框选起点。
    onDown({ button: 0, target: container, clientX: 200, clientY: 120 });
    assert.equal(selected.length, 0);

    // 视口矩形 110..350 对应 page 5..125，只应命中节点 A，不应带出节点 B 或内部辅助元素。
    onDown({ button: 0, target: container, clientX: 110, clientY: 60 });
    onMove({ clientX: 350, clientY: 180 });
    onUp({ clientX: 350, clientY: 180 });
    assert.deepEqual(selected.map(item => item.id), ['a']);
    assert.ok(clientConversions >= 3);
    cleanups.forEach(cleanup => cleanup());
});

test('space+drag pan does not start the selection marquee', () => {
    const listeners = [];
    const windowListeners = [];
    const fakeWindow = {
        addEventListener(name, handler) { windowListeners.push({ name, handler }); },
        removeEventListener() { },
    };
    const { useSelectionMarquee } = loadModule('packages/ui/src/composables/useSelectionMarquee.ts', {
        vue: uiVue,
        '@leafer-flow/core/constants': { TOOL_NAME: { SELECT: 'select' } },
        '@leafer-flow/core/utils/selection': loadModule('packages/core/src/utils/selection.ts'),
    }, { window: fakeWindow });
    const container = {
        getBoundingClientRect: () => ({ left: 0, top: 0 }),
        addEventListener(name, handler) { if (name === 'pointerdown') listeners.push(handler); },
        removeEventListener() { },
    };
    const editor = {
        app: {
            view: container,
            interaction: { isHoldSpaceKey: false },
            tree: { getPagePointByClient: ({ clientX, clientY }) => ({ x: clientX, y: clientY }), children: [] },
            editor: { select() { } },
        },
    };
    const cleanups = [];
    const marquee = uiVue.ref({ active: false, x: 0, y: 0, width: 0, height: 0 });
    useSelectionMarquee({
        editor: uiVue.ref(editor),
        selectedTool: uiVue.ref('select'),
        marquee,
        addCleanup: cleanup => cleanups.push(cleanup),
    }).bind(editor);

    const onDown = listeners[0];
    const onMove = windowListeners.find(entry => entry.name === 'pointermove')?.handler;
    const onKeyDown = windowListeners.find(entry => entry.name === 'keydown')?.handler;
    const onKeyUp = windowListeners.find(entry => entry.name === 'keyup')?.handler;
    assert.ok(onMove && onKeyDown && onKeyUp);

    // Space+drag pans the viewport: marquee must stay inactive.
    onKeyDown({ code: 'Space' });
    onDown({ button: 0, target: container, clientX: 10, clientY: 10 });
    assert.equal(marquee.value.active, false, 'space held suppresses marquee start');
    onMove({ clientX: 200, clientY: 200 });
    assert.equal(marquee.value.active, false, 'no marquee during space pan');
    onKeyUp({ code: 'Space' });

    // Releasing Space restores normal box selection.
    onDown({ button: 0, target: container, clientX: 10, clientY: 10 });
    assert.equal(marquee.value.active, true);

    // A large connector's bounding box must not block box selection of nodes.
    editor.renderer = { getId: item => item.id };
    editor.document = { index: { getEdge: id => (id === 'wire' ? { id } : undefined) } };
    editor.app.tree.children.push({
        id: 'wire',
        getBounds: () => ({ x: -1000, y: -1000, width: 5000, height: 5000 }),
    });
    onDown({ button: 0, target: container, clientX: 10, clientY: 10 });
    assert.equal(marquee.value.active, true, 'huge connector bounds do not block the marquee');
    cleanups.forEach(cleanup => cleanup());
});

test('canvas coordinate helpers convert client, world and page spaces consistently', () => {
    const { clientToPagePoint, worldToPagePoint, pageToWorldPoint } = loadModule('packages/core/src/utils/selection.ts');
    const app = {
        tree: {
            scaleX: 2, scaleY: 2, x: 100, y: 50,
            getPagePointByClient: ({ clientX, clientY }) => ({ x: (clientX - 100) / 2, y: (clientY - 50) / 2 }),
            getPagePoint: point => ({ x: (point.x - 100) / 2, y: (point.y - 50) / 2 }),
            getWorldPointByPage: point => ({ x: point.x * 2 + 100, y: point.y * 2 + 50 }),
        },
    };
    assert.deepEqual(clientToPagePoint(app, 500, 250), { x: 200, y: 100 });
    assert.deepEqual(worldToPagePoint(app, { x: 500, y: 250 }), { x: 200, y: 100 });
    assert.deepEqual(pageToWorldPoint(app, { x: 200, y: 100 }), { x: 500, y: 250 });
});

test('shape drop places new shapes at page coordinates under zoom and pan', () => {
    const selectionUtils = loadModule('packages/core/src/utils/selection.ts');
    const { useShapeDrop } = loadModule('packages/ui/src/composables/useShapeDrop.ts', {
        '@leafer-flow/core/shape-library': { SHAPE_DROP_MIME: 'application/x-leafer-shape' },
        '@leafer-flow/core/utils/selection': selectionUtils,
    });
    const listeners = {};
    const container = {
        addEventListener(name, handler) { listeners[name] = handler; },
        removeEventListener() { },
    };
    let created;
    const editor = {
        app: {
            view: container,
            tree: {
                scaleX: 2, scaleY: 2, x: 100, y: 50,
                getPagePointByClient: ({ clientX, clientY }) => ({ x: (clientX - 100) / 2, y: (clientY - 50) / 2 }),
            },
        },
        createShape(spec) { created = spec; return {}; },
    };
    const cleanups = [];
    useShapeDrop({
        editor: uiVue.ref(editor),
        addCleanup: cleanup => cleanups.push(cleanup),
    }).bind(editor);
    listeners.drop({
        clientX: 500,
        clientY: 250,
        preventDefault() { },
        dataTransfer: {
            getData: () => JSON.stringify({ tool: 'rect', label: 'Rect', width: 120, height: 72 }),
        },
    });
    // client (500,250) -> page (200,100), centered 120x72 -> (140,64)
    assert.equal(created.x, 140);
    assert.equal(created.y, 64);
    cleanups.forEach(cleanup => cleanup());
});
