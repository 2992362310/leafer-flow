import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, uiVue, createOverlayRegistry } from './runtime-helpers.mjs';

test('overlay registration accepts plugin ids and release handles cannot remove replacements', () => {
    const registry = createOverlayRegistry();
    let changes = 0;
    const unsubscribe = registry.subscribe(() => changes++);
    const panel = { id: 'example.custom-panel', label: 'Custom panel', component: {}, visibilityMode: 'open-prop', pluginId: 'example' };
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
