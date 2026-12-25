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
