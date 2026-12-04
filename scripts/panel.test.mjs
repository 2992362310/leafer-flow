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

test('dynamic dock metadata is instance scoped and unload removes active flyouts', () => {
    const storage = new Map();
    const { createPanelDock } = loadModule('packages/ui/src/composables/usePanelDock.ts', { vue: uiVue }, {
        window: {
            localStorage: {
                getItem: key => storage.get(key) ?? null,
                setItem: (key, value) => storage.set(key, value),
            }
        },
    });
    const first = createPanelDock();
    const second = createPanelDock();
    const meta = { id: 'example.custom-panel', label: 'Custom panel', icon: 'settings' };
    first.syncPanels([meta]);
    second.syncPanels([meta]);
    assert.equal(first.isFloatHidden(meta.id), true);
    assert.equal(second.isFloatHidden(meta.id), true);
    first.openPanel(meta.id);
    assert.equal(first.isFloatHidden(meta.id), false);
    first.closePanel(meta.id);
    assert.equal(first.isFloatHidden(meta.id), true);
    first.dockPanel(meta.id);
    assert.equal(first.dockedPanels.value.find(panel => panel.id === meta.id)?.label, 'Custom panel');
    assert.equal(first.isFlyoutOpen(meta.id), true);
    assert.equal(second.isPanelDocked(meta.id), false);
    first.syncPanels([]);
    assert.equal(first.dockedPanels.value.some(panel => panel.id === meta.id), false);
    assert.equal(first.activeFlyoutId.value, null);
    assert.equal(first.isPanelDocked(meta.id), false);
});

test('action tool dock stays first when docking or reordering panels', () => {
    const storage = new Map();
    const { createPanelDock } = loadModule('packages/ui/src/composables/usePanelDock.ts', { vue: uiVue }, {
        window: {
            localStorage: {
                getItem: key => storage.get(key) ?? null,
                setItem: (key, value) => storage.set(key, value),
            }
        },
    });
    const dock = createPanelDock();

    dock.dockPanel('shape-library');
    dock.dockPanel('action-bar');
    assert.equal(dock.dockedPanels.value.map(panel => panel.id).join(','), 'action-bar,shape-library');

    dock.moveDockedPanel('shape-library', 'action-bar');
    assert.equal(dock.dockedPanels.value.map(panel => panel.id).join(','), 'action-bar,shape-library');
});

test('dock moves a panel into the rail and undock restores the floating panel', () => {
    const storage = new Map();
    const { createPanelDock } = loadModule('packages/ui/src/composables/usePanelDock.ts', { vue: uiVue }, {
        window: {
            localStorage: {
                getItem: key => storage.get(key) ?? null,
                setItem: (key, value) => storage.set(key, value),
            }
        },
    });
    const dock = createPanelDock();
    dock.syncPanels([{ id: 'example.panel', label: 'Example', icon: 'settings' }]);

    assert.equal(dock.getPanelMode('example.panel'), 'hidden');

    // 收纳：进入右侧槽并以 flyout 弹出。
    dock.dockPanel('example.panel');
    assert.equal(dock.isPanelDocked('example.panel'), true);
    assert.equal(dock.getPanelMode('example.panel'), 'flyout');
    assert.equal(dock.dockedPanels.value.map(panel => panel.id).join(','), 'example.panel');

    // 槽位图标收起 flyout：面板进入 hidden，但仍在停靠列表里。
    dock.togglePanel('example.panel');
    assert.equal(dock.getPanelMode('example.panel'), 'hidden');
    assert.equal(dock.isPanelDocked('example.panel'), true);

    // 再次点击槽位图标：重新弹出。
    dock.togglePanel('example.panel');
    assert.equal(dock.getPanelMode('example.panel'), 'flyout');

    // 移出槽位：恢复浮动形态并保持可见。
    dock.undockPanel('example.panel');
    assert.equal(dock.isPanelDocked('example.panel'), false);
    assert.equal(dock.getPanelMode('example.panel'), 'float');
});

test('toggle panel opens a hidden panel and closes a visible one', () => {
    const storage = new Map();
    const { createPanelDock } = loadModule('packages/ui/src/composables/usePanelDock.ts', { vue: uiVue }, {
        window: {
            localStorage: {
                getItem: key => storage.get(key) ?? null,
                setItem: (key, value) => storage.set(key, value),
            }
        },
    });
    const dock = createPanelDock();

    // 宿主面板默认是浮动形态。
    assert.equal(dock.getPanelMode('property-panel'), 'float');
    dock.togglePanel('property-panel');
    assert.equal(dock.getPanelMode('property-panel'), 'hidden');
    dock.togglePanel('property-panel');
    assert.equal(dock.getPanelMode('property-panel'), 'float');
});

test('panel positions are persisted and legacy position keys are migrated', () => {
    const storage = new Map([
        ['leafer-flow-action-bar-position', JSON.stringify({ x: 120, y: 240 })],
    ]);
    const { createPanelDock } = loadModule('packages/ui/src/composables/usePanelDock.ts', { vue: uiVue }, {
        window: {
            localStorage: {
                getItem: key => storage.get(key) ?? null,
                setItem: (key, value) => storage.set(key, value),
            }
        },
    });
    const dock = createPanelDock();

    // 旧版本按面板单独存的坐标会被迁移进统一位置表。
    assert.deepEqual({ ...dock.getPanelPosition('action-bar') }, { x: 120, y: 240 });

    dock.setPanelPosition('event-log', { x: 10, y: 20 });
    assert.deepEqual({ ...dock.getPanelPosition('event-log') }, { x: 10, y: 20 });

    const reopened = createPanelDock();
    assert.deepEqual({ ...reopened.getPanelPosition('event-log') }, { x: 10, y: 20 });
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

    // 目录外的动作落到「其他」分组，不会静默消失。
    assert.equal(catalog.getShortcutCatalogEntry('unknown.action').group, '其他');
    assert.equal(catalog.sortShortcutGroups(['其他', '通用', '绘图工具']).join(','), '通用,绘图工具,其他');
});
