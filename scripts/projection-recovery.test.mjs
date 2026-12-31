import test from 'node:test';
import assert from 'node:assert/strict';
import { createNodeProjection } from './runtime-helpers.mjs';

test('a failed projection rebuilds the previous canvas instead of leaving it permanently broken', () => {
  const { app, adapter, document, commands } = createNodeProjection();
  document.connect({ apply: (doc) => adapter.render(doc) });
  commands.insertNode({ id: 'keep', type: 'Rect', version: 1, data: { x: 10, y: 20, name: '正常节点' }, children: [] });
  const before = document.snapshot();
  assert.equal(app.tree.children.length, 1);
  assert.equal(app.tree.children[0].x, 10);

  // An Agent tool produces a node that breaks rendering; DocumentStore rolls back
  // by re-applying the previous snapshot, which must rebuild the cleared tree.
  const originalAdd = app.tree.add;
  app.tree.add = (child) => {
    if (child.name === 'BROKEN') throw new Error('投影渲染失败');
    return originalAdd.call(app.tree, child);
  };
  assert.throws(
    () => commands.insertNode({ id: 'bad', type: 'Rect', version: 1, data: { name: 'BROKEN' }, children: [] }),
    /投影渲染失败/,
  );
  app.tree.add = originalAdd;

  assert.equal(document.snapshot(), before, 'document state must stay on the last valid snapshot');
  assert.equal(app.tree.children.length, 1, 'canvas must be rebuilt from the previous snapshot');
  assert.equal(app.tree.children[0].x, 10);
  assert.equal(app.tree.children[0].name, '正常节点');

  // Subsequent edits must keep working without a page refresh.
  commands.insertNode({ id: 'after', type: 'Rect', version: 1, data: { x: 50, y: 60, name: '恢复后新增' }, children: [] });
  assert.equal(app.tree.children.length, 2);
});

test('failed incremental patch invalidates the rendered baseline and falls back to full rebuild', () => {
  const { app, adapter, document, commands } = createNodeProjection();
  document.connect({ apply: (doc) => adapter.render(doc) });
  commands.insertNode({ id: 'a', type: 'Rect', version: 1, data: { x: 1, name: 'A' }, children: [] });
  commands.insertNode({ id: 'b', type: 'Rect', version: 1, data: { x: 2, name: 'B' }, children: [] });

  const originalAdd = app.tree.add;
  app.tree.add = (child) => {
    if (child.name === 'BROKEN') throw new Error('增量投影失败');
    return originalAdd.call(app.tree, child);
  };
  assert.throws(
    () => commands.insertNode({ id: 'c', type: 'Rect', version: 1, data: { x: 3, name: 'BROKEN' }, children: [] }),
    /增量投影失败/,
  );
  app.tree.add = originalAdd;

  // Rollback render must not be short-circuited by a stale baseline.
  adapter.render(document.snapshot());
  assert.equal(app.tree.children.length, 2);
  assert.ok(app.tree.children.some((child) => child.name === 'A'));
  assert.ok(app.tree.children.some((child) => child.name === 'B'));
});

test('interaction commits invalidate keyed maps so later patches never duplicate runtime ids', () => {
  const { app, adapter, document, commands } = createNodeProjection();
  document.connect({ apply: (doc) => adapter.render(doc) });
  commands.insertNode({ id: 'a', type: 'Rect', version: 1, data: { x: 1, name: 'A' }, children: [] });
  commands.insertNode({ id: 'b', type: 'Rect', version: 1, data: { x: 2, name: 'B' }, children: [] });
  // keyedPatch has now cached maps for the {a, b} document.

  // Simulate a canvas interaction that adds a runtime node 'c' and commits it back
  // into the document (the path Editor.commitInteraction uses before every tool).
  const modelC = { id: 'c', type: 'Rect', version: 1, data: { x: 3, name: 'C' }, children: [] };
  const View = Object.getPrototypeOf(app.tree).constructor;
  const viewC = new View({ tag: 'Group', x: 3, name: 'C' });
  app.tree.add(viewC);
  adapter.ids.set(viewC, 'c');
  adapter.rememberNode(modelC, viewC);
  document.replace(adapter.readInteraction(document.snapshot()), 'interaction', 'Canvas interaction');
  assert.deepEqual([...document.snapshot().nodes.map((node) => node.id)], ['a', 'b', 'c']);

  // A subsequent Agent command must patch {a, b, c} -> {a, b, c, d} without
  // re-adding an already rendered runtime node as a duplicate.
  commands.insertNode({ id: 'd', type: 'Rect', version: 1, data: { x: 4, name: 'D' }, children: [] });
  const readBack = adapter.readInteraction(document.snapshot());
  assert.deepEqual([...readBack.nodes.map((node) => node.id)], ['a', 'b', 'c', 'd']);
  assert.doesNotThrow(() => document.replace(readBack, 'interaction', 'Canvas interaction'));
});

test('a full rebuild invalidates keyed maps before the next incremental patch', () => {
  const { app, adapter, document, commands } = createNodeProjection();
  document.connect({ apply: (doc) => adapter.render(doc) });
  commands.insertNode({ id: 'a', type: 'Rect', version: 1, data: { x: 1, name: 'A' }, children: [] });
  commands.insertNode({ id: 'b', type: 'Rect', version: 1, data: { x: 2, name: 'B' }, children: [] });
  assert.equal(app.tree.children.length, 2);

  // Force a full rebuild through renderFull (as a non-keyable change would).
  const snapshot = document.snapshot();
  adapter.renderFull(snapshot);
  assert.equal(adapter.lastKeyedMaps, undefined);

  commands.insertNode({ id: 'c', type: 'Rect', version: 1, data: { x: 3, name: 'C' }, children: [] });
  assert.equal(app.tree.children.length, 3);
  assert.deepEqual([...app.tree.children.map((child) => adapter.getId(child))], ['a', 'b', 'c']);
  assert.doesNotThrow(() => document.replace(adapter.readInteraction(document.snapshot()), 'interaction', 'Canvas interaction'));
});

test('deleting connected elements invalidates cached connector routing', () => {
  const { app, adapter, document, commands, routing } = createNodeProjection();
  document.connect({ apply: (doc) => adapter.render(doc) });
  commands.insertNode({ id: 'a', type: 'Rect', version: 1, data: { x: 0, y: 0, width: 100, height: 60 }, children: [] });
  commands.insertNode({ id: 'b', type: 'Rect', version: 1, data: { x: 200, y: 0, width: 100, height: 60 }, children: [] });
  commands.connectNodes('a', 'b', {});
  const before = routing.invalidations;
  const beforeCancels = routing.cancelledUpdates ?? 0;
  const beforeEmphasisClears = routing.emphasisClears ?? 0;
  app.editor.list = [...app.tree.children];
  app.editor.hoverTarget = app.tree.children[0];
  commands.remove(['a']);
  assert.equal(app.editor.list.length, 0, ' delete releases Leafer selection before destroying runtimes');
  assert.equal(app.editor.hoverTarget, undefined, ' delete clears stale hover target');
  assert.ok((routing.cancelledUpdates ?? 0) > beforeCancels, ' delete cancels queued connector updates');
  assert.ok((routing.emphasisClears ?? 0) > beforeEmphasisClears, ' delete restores runtime opacity before rebuild');
  assert.ok(routing.invalidations > before, ' delete drops cached routing data');
  assert.equal(app.tree.children.length, 1);
  assert.equal(document.snapshot().edges.length, 0);
  const afterDelete = routing.invalidations;
  adapter.renderFull(document.snapshot());
  assert.ok(routing.invalidations > afterDelete, ' full rebuild also drops cached routing data');
});

test('document index tracks its committed root across patches and rebuilds', () => {
  const { document, commands } = createNodeProjection();
  assert.equal(document.index.documentRoot, document.snapshot());
  commands.insertNode({ id: 'a', type: 'Rect', version: 1, data: { x: 1, name: 'A' }, children: [] });
  assert.equal(document.index.documentRoot, document.snapshot());
  assert.deepEqual([...document.index.getNodeMap().keys()], ['a']);
  document.replace(document.snapshot(), 'history', 'Reload');
  assert.equal(document.index.documentRoot, document.snapshot());
});
