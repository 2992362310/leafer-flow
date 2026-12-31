import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, builtinRequire, createHistory, createDocumentRuntime, createNodeProjection } from './runtime-helpers.mjs';

const { clone } = loadModule('packages/core/src/document/persistent.ts');

test('element commands move selected roots once and respect locked ancestors', () => {
  const { document, commands } = createDocumentRuntime();
  commands.insertNode({
    id: 'group', type: 'Group', version: 1, data: { x: 10, y: 20 }, children: [
      { id: 'child', type: 'Rect', version: 1, data: { x: 3, y: 4 }, children: [] },
    ]
  });
  commands.insertNode({ id: 'locked', type: 'Rect', version: 1, data: { locked: true, x: 2 }, children: [] });
  assert.equal(commands.moveElements(['child', 'group', 'group', 'locked'], 5, -2), 1);
  assert.equal(document.getNode('group').data.x, 15);
  assert.equal(document.getNode('child').data.x, 3);
  assert.equal(document.getNode('locked').data.x, 2);
  commands.setElementState(['group'], { locked: true });
  const revision = document.revision;
  assert.equal(commands.moveElements(['child'], 1, 1), 0);
  assert.equal(document.revision, revision);
  assert.throws(() => commands.moveElements(['child'], Infinity, 1), /finite/);
  assert.equal(commands.unlockAll(), 2);
  assert.equal(commands.moveElements(['child'], 1, 1), 1);
});

test('element commands move floating endpoints and label offsets without changing node bindings', () => {
  const { document, commands } = createDocumentRuntime();
  commands.insertNode({ id: 'node', type: 'Rect', version: 1, data: {}, children: [] });
  commands.insertEdge({ id: 'edge', parentId: null, from: { nodeId: 'node', port: {} }, to: { x: 10, y: 20 }, data: { waypoints: [{ x: 5, y: 6 }] } });
  commands.insertNode({ id: 'label', type: 'Text', version: 1, data: {}, children: [], label: { edgeId: 'edge', offsetX: 2, offsetY: 3 } });
  assert.equal(commands.moveElements(['edge'], 3, 4), 1);
  const edge = document.snapshot().edges[0];
  assert.equal(edge.from.nodeId, 'node');
  assert.equal(edge.to.x, 13);
  assert.equal(edge.data.waypoints[0].y, 10);
  assert.equal(commands.moveElements(['label'], -1, 2), 1);
  assert.equal(document.getNode('label').label.offsetX, 1);
  assert.equal(document.getNode('label').label.offsetY, 5);
});

test('element commands preserve relative order across nodes and edges and skip no-op history', () => {
  const { document, commands } = createDocumentRuntime();
  for (const id of ['a', 'b', 'c']) commands.insertNode({ id, type: 'Rect', version: 1, data: {}, children: [] });
  commands.insertEdge({ id: 'edge', parentId: null, from: { x: 0, y: 0 }, to: { x: 10, y: 10 }, data: {} });
  const order = () => [...document.snapshot().nodes, ...document.snapshot().edges]
    .sort((left, right) => (left.data.zIndex ?? 0) - (right.data.zIndex ?? 0)).map(item => item.id).join(',');
  assert.equal(commands.reorderElements(['b', 'a'], 'bringForward'), 2);
  assert.equal(order(), 'c,a,b,edge');
  commands.reorderElements(['b', 'a'], 'sendToBack');
  assert.equal(order(), 'a,b,c,edge');
  commands.reorderElements(['edge', 'a'], 'bringToFront');
  assert.equal(order(), 'b,c,a,edge');
  const revision = document.revision;
  assert.equal(commands.reorderElements(['edge'], 'bringToFront'), 0);
  assert.equal(document.revision, revision);
  commands.setElementState(['a', 'edge'], { visible: false, locked: true });
  assert.equal(document.getNode('a').data.visible, false);
  assert.equal(document.snapshot().edges[0].data.locked, true);
});

test('auto layout calculates positions from document edges without mutating its input', () => {
  const { document, commands } = createDocumentRuntime();
  commands.insertNode({ id: 'start', type: 'Rect', version: 1, data: { x: 0, y: 0, width: 80, height: 40 }, children: [] });
  commands.insertNode({ id: 'end', type: 'Rect', version: 1, data: { x: 10, y: 10, width: 80, height: 40 }, children: [] });
  commands.insertEdge({ id: 'edge', parentId: null, from: { nodeId: 'start', port: {} }, to: { nodeId: 'end', port: {} }, data: {} });
  const input = document.snapshot();
  const layout = loadModule('packages/builtin-plugins/src/builtin/plugins/auto-layout/layout-engine.ts', {
    dagre: builtinRequire('dagre'),
  });
  const result = layout.autoLayout(input, ['start', 'end'], { marginX: 0, marginY: 0 });
  assert.equal(result.success, true);
  assert.equal(result.movedCount >= 1, true);
  assert.equal(result.positions.start.y < result.positions.end.y, true);
  assert.equal(document.snapshot().nodes[1].data.y, 10);
  assert.equal(layout.autoLayout(input, ['missing']).success, false);
  const locked = structuredClone(input);
  locked.nodes.forEach(node => { node.data.locked = true; });
  assert.match(layout.autoLayout(locked, ['start', 'end']).message, /锁定/);
  const rendered = layout.autoLayout(input, ['start', 'end'], {
    marginX: 0,
    marginY: 0,
    rankSep: 0,
    nodeSep: 0,
    boundsProvider: id => ({ width: 80, height: id === 'start' ? 160 : 40 }),
  });
  assert.equal(rendered.success, true);
  assert.ok(rendered.positions.end.y - rendered.positions.start.y >= 160, 'rendered bounds drive dagre spacing');
});

test('template flow graphs become one document transaction with mapped endpoints, labels and settings', () => {
  const { document, commands } = createDocumentRuntime();
  const graph = {
    nodes: [
      { id: 'template:start', kind: 'startEnd', text: 'Start', x: 10, y: 20, width: 100, height: 50 },
      { id: 'template:task', kind: 'process', text: 'Task', x: 180, y: 20, width: 120, height: 60, style: { fill: '#abcdef', stroke: '#123456', strokeWidth: 3 } },
    ],
    edges: [{ id: 'template:edge', from: 'template:start', to: 'template:task', fromSide: 'right', toSide: 'left', label: 'Next', routeType: 'bezier' }],
  };
  const revision = document.revision;
  const inserted = commands.insertFlowGraph(graph, _kind => ({ fill: '#fff', stroke: '#000', strokeWidth: 2 }), { connectorRouteType: 'bezier' });
  const snapshot = clone(document.snapshot());
  assert.equal(document.revision, revision + 1);
  assert.equal(inserted.nodeIds.length, 2);
  assert.equal(inserted.edgeCount, 1);
  assert.equal(inserted.labelCount, 1);
  assert.equal(snapshot.nodes[1].data.style.fill, '#abcdef');
  assert.equal(snapshot.edges[0].from.nodeId, inserted.nodeIds[0]);
  assert.equal(snapshot.edges[0].to.nodeId, inserted.nodeIds[1]);
  assert.equal(snapshot.nodes[2].label.edgeId, snapshot.edges[0].id);
  assert.equal(snapshot.settings.connectorRouteType, 'bezier');
});

test('element commands place nodes and edges within declared containers and reject cycles atomically', () => {
  const { document, commands } = createDocumentRuntime();
  commands.insertNode({ id: 'group', type: 'Group', version: 1, data: {}, children: [] });
  commands.insertNode({ id: 'node', type: 'Rect', version: 1, data: { x: 10, y: 20 }, children: [] });
  commands.insertEdge({ id: 'edge', parentId: null, from: { x: 0, y: 0 }, to: { x: 10, y: 10 }, data: {} });
  assert.equal(commands.placeElement('node', 'group', 'inside'), true);
  assert.equal(document.getNode('group').children[0].id, 'node');
  assert.equal(document.getNode('node').data.x, 10);
  commands.placeElement('edge', 'node', 'before');
  assert.equal(document.snapshot().edges[0].parentId, 'group');
  assert.equal(document.snapshot().edges[0].data.zIndex < document.getNode('node').data.zIndex, true);
  const revision = document.revision;
  assert.throws(() => commands.placeElement('group', 'node', 'before'), /descendant/);
  assert.throws(() => commands.placeElement('node', 'node', 'after'), /itself/);
  assert.throws(() => commands.placeElement('edge', 'node', 'inside'), /does not accept/);
  assert.equal(document.revision, revision);
  commands.placeElement('node', 'group', 'after');
  assert.equal(document.getNode('group').children.length, 0);
  assert.equal(document.snapshot().nodes.some(node => node.id === 'node'), true);
});

test('node types apply defaults and reject invalid creation without changing the document', () => {
  const { document, nodeTypes, commands } = createDocumentRuntime();
  const contribution = {
    type: 'example.card', version: 3, label: 'Card', pluginId: 'example', defaults: { title: 'Untitled', width: 120 },
    validate(data) { if (typeof data.title !== 'string') throw new Error('Invalid title'); },
    render: () => ({ tag: 'Group' }),
  };
  let changes = 0;
  nodeTypes.subscribe(() => changes++);
  const release = nodeTypes.register(contribution);
  const id = commands.createNode('example.card', { title: 'Created' });
  assert.equal(document.getNode(id).version, 3);
  assert.equal(document.getNode(id).data.width, 120);
  assert.equal(document.getNode(id).data.title, 'Created');
  const revision = document.revision;
  assert.throws(() => commands.createNode('example.card', { title: 12 }), /Invalid title/);
  assert.equal(document.revision, revision);
  assert.throws(() => nodeTypes.register(contribution), /already registered/);
  assert.equal(nodeTypes.get('example.card', 1), undefined);
  nodeTypes.unregisterByPlugin('example');
  assert.equal(changes, 2);
  nodeTypes.register(contribution);
  release();
  assert.equal(nodeTypes.get('example.card'), contribution);
  const stop = nodeTypes.subscribe(() => {
    if (nodeTypes.get('example.failed')) throw new Error('Renderer rejected type');
  });
  assert.throws(() => nodeTypes.register({ ...contribution, type: 'example.failed' }), /Renderer rejected type/);
  assert.equal(nodeTypes.get('example.failed'), undefined);
  stop();
});

test('semantic shape and edge factories derive document elements from tool definitions', () => {
  let sequence = 0;
  const toolDefinitions = [
    { tool: 'draw_rect', label: '矩形', registration: { type: 'class', toolKind: 'rect' } },
    { tool: 'draw_circle', label: '圆形', registration: { type: 'class', toolKind: 'circle' } },
    { tool: 'draw_diamond', label: '菱形', registration: { type: 'class', toolKind: 'diamond' } },
    { tool: 'draw_arrow', label: '连接线', registration: { type: 'class', toolKind: 'arrow' } },
    { tool: 'flow_process', label: '处理', registration: { type: 'flow-node', kind: 'process', fill: '#eff6ff', stroke: '#2563eb' } },
  ];
  const shapeCreation = loadModule('packages/core/src/shape-creation.ts', {
    './constants': { TOOL_NAME: { DRAW_ARROW: 'draw_arrow' } },
    './document/model': {},
    './core/builtin-node-types': { FLOW_NODE_DOCUMENT_TYPE: 'leafer-flow.flow-node', SWIMLANE_DOCUMENT_TYPE: 'Swimlane' },
    './tools/draw-curved-text': {
      CURVED_TEXT_DOCUMENT_TYPE: 'CurvedText', CURVED_TEXT_TEXT_ATTR: 'curvedText',
      CURVED_TEXT_CURVATURE_ATTR: 'curvedTextCurvature', CURVED_TEXT_FILL_ATTR: 'curvedTextFill',
      CURVED_TEXT_FONT_SIZE_ATTR: 'curvedTextFontSize', CURVED_TEXT_FONT_WEIGHT_ATTR: 'curvedTextFontWeight',
      CURVED_TEXT_LETTER_SPACING_ATTR: 'curvedTextLetterSpacing',
    },
    './core/swimlane-shape': {
      SWIMLANE_DIRECTION_ATTR: 'swimlaneDirection', SWIMLANE_HEADER_SIZE_ATTR: 'swimlaneHeaderSize',
      SWIMLANE_LANE_COUNT_ATTR: 'swimlaneLaneCount', SWIMLANE_DEFAULT_HEADER_SIZE: 32,
      SWIMLANE_DEFAULT_LANES: 3,
    },
    './tool-definitions': { toolDefinitions },
  }, { crypto: { randomUUID: () => `shape-${++sequence}` } });

  const rect = shapeCreation.createDocumentShape({ tool: 'draw_rect', x: 10, y: 20, width: 120, height: 80 });
  const circle = shapeCreation.createDocumentShape({ tool: 'draw_circle', x: 140, y: 20, width: 96, height: 96 });
  const diamond = shapeCreation.createDocumentShape({ tool: 'draw_diamond', x: 250, y: 20, width: 112, height: 82 });
  const flow = shapeCreation.createDocumentShape({ tool: 'flow_process', x: 380, y: 20, width: 132, height: 72 });
  const arrow = shapeCreation.createDocumentConnector({ tool: 'draw_arrow', x: 100, y: 100, width: 180, height: 120 });

  assert.equal(rect.type, 'Group');
  assert.equal(rect.children[0].type, 'Rect');
  assert.equal(circle.children[0].type, 'Ellipse');
  assert.equal(diamond.children[0].type, 'Path');
  assert.equal(flow.type, 'leafer-flow.flow-node');
  assert.equal(shapeCreation.createDocumentShape({ tool: 'draw_arrow', x: 1, y: 1, width: 10, height: 10 }), null);
  assert.equal(arrow.from.x, 100);
  assert.equal(arrow.from.y, 100);
  assert.equal(arrow.to.x, 280);
  assert.equal(arrow.to.y, 220);
  assert.equal(arrow.data.endArrow, 'arrow');
});

test('batch node insertion and node connectors use atomic document commands', () => {
  const { document, commands } = createDocumentRuntime();
  const before = document.revision;
  const inserted = commands.insertElements([
    { id: 'batch-a', type: 'Rect', version: 1, data: { x: 0, y: 0, width: 100, height: 60 }, children: [] },
    { id: 'batch-b', type: 'Ellipse', version: 1, data: { x: 200, y: 0, width: 100, height: 60 }, children: [] },
  ], [{
    id: 'batch-edge', parentId: null,
    from: { x: 100, y: 30 }, to: { x: 200, y: 30 },
    data: { routeType: 'orthogonal', endArrow: 'arrow' },
  }]);
  assert.equal(document.revision, before + 1);
  assert.deepEqual(inserted.nodes.map((item) => item.id), ['batch-a', 'batch-b']);
  assert.deepEqual(inserted.edges.map((item) => item.id), ['batch-edge']);
  assert.equal(document.snapshot().edges.some((edge) => edge.id === 'batch-edge'), true);
  const edgeId = commands.connectNodes('batch-a', 'batch-b', { routeType: 'straight' });
  assert.equal(document.snapshot().edges.some((edge) => edge.id === edgeId), true);
  assert.throws(() => commands.connectNodes('batch-a', 'batch-a'), /itself/);
  assert.throws(() => commands.connectNodes('batch-a', 'missing'), /Unknown document node/);
});

test('resetConnectorPorts restores only targeted connectors to auto endpoints', () => {
  const { document, commands } = createDocumentRuntime();
  for (const [id, x] of [['a', 0], ['b', 200], ['c', 400], ['d', 600]]) {
    commands.insertNode({
      id, type: 'Rect', version: 1,
      data: { x, y: 0, width: 100, height: 60 }, children: [],
    });
  }
  const autoEdge = commands.connectNodes('a', 'b');
  const explicitEdge = commands.insertEdge({
    id: 'explicit-edge',
    parentId: null,
    from: { nodeId: 'c', port: { side: 'bottom', percent: 0.25 } },
    to: { nodeId: 'd', port: { side: 'top', percent: 0.75 } },
    data: { routeType: 'orthogonal', endArrow: 'arrow' },
  });

  const count = commands.resetConnectorPorts([explicitEdge]);
  assert.equal(count, 1);
  const edges = document.snapshot().edges;
  const reset = edges.find(edge => edge.id === explicitEdge);
  assert.equal(reset.from.port.side, 'auto');
  assert.equal(reset.to.port.side, 'auto');
  assert.equal(edges.find(edge => edge.id === autoEdge).from.port.side, 'auto');
});

test('element state projects to custom nodes and survives connector interaction readback', () => {
  const { document, adapter } = createNodeProjection();
  const snapshot = clone(document.snapshot());
  snapshot.nodes = [{ id: 'custom', type: 'example.unknown', version: 2, data: { visible: false, locked: true, zIndex: 5 }, children: [] }];
  snapshot.edges = [{ id: 'edge', parentId: null, from: { x: 1, y: 2 }, to: { x: 10, y: 20 }, data: { visible: false, locked: true, zIndex: 6 } }];
  adapter.render(snapshot);
  assert.equal(adapter.getNode('custom').visible, false);
  assert.equal(adapter.getNode('custom').locked, true);
  assert.equal(adapter.getNode('custom').zIndex, 5);
  assert.equal(adapter.getNode('edge').locked, true);
  const roundTrip = adapter.readInteraction(snapshot);
  assert.equal(roundTrip.edges[0].data.visible, false);
  assert.equal(roundTrip.edges[0].data.locked, true);
  assert.equal(roundTrip.edges[0].data.zIndex, 6);
});

test('document grouping and ungrouping preserve positions, order and nested connector geometry', () => {
  const { document, commands } = createDocumentRuntime();
  commands.insertNode({ id: 'a', type: 'Rect', version: 1, data: { x: 100, y: 80, width: 40, height: 30, zIndex: 0 }, children: [] });
  commands.insertNode({ id: 'b', type: 'Rect', version: 1, data: { x: 220, y: 160, width: 60, height: 40, zIndex: 1 }, children: [] });
  commands.insertEdge({ id: 'wire', parentId: null, from: { nodeId: 'a', port: {} }, to: { nodeId: 'b', port: {} }, data: { waypoints: [{ x: 180, y: 120 }] } });
  const grouped = commands.groupElements(['a', 'b']);
  const group = document.getNode(grouped.id);
  assert.equal(group.type, 'Group');
  assert.equal(group.data.x, 100);
  assert.equal(group.children[0].data.x, 0);
  assert.equal(group.children[1].data.x, 120);
  assert.equal(document.snapshot().edges[0].parentId, grouped.id);
  assert.equal(document.snapshot().edges[0].data.waypoints[0].x, 80);
  const ungrouped = commands.ungroupElements([grouped.id]);
  assert.equal(ungrouped.ids.length, 2);
  assert.equal(document.getNode('a').data.x, 100);
  assert.equal(document.getNode('b').data.y, 160);
  assert.equal(document.snapshot().edges[0].parentId, null);
  assert.equal(document.snapshot().edges[0].data.waypoints[0].x, 180);
});

test('document clipboard remaps nested ids, connector bindings, labels and retained assets', async () => {
  const { document, commands, resources, clipboard } = createDocumentRuntime();
  const asset = await resources.prepare(new Blob(['copy image'], { type: 'image/png' }));
  commands.insertNode({
    id: 'group', type: 'Group', version: 1, data: { x: 10, y: 20 }, children: [
      { id: 'image', type: 'Image', version: 1, data: { assetId: asset.id, x: 0, y: 0 }, children: [] },
      { id: 'target', type: 'Rect', version: 1, data: { x: 100, y: 50 }, children: [] },
      { id: 'label', type: 'Text', version: 1, data: { text: 'bind' }, children: [] },
    ]
  }, undefined, [asset]);
  document.transact('Add edge and label binding', draft => {
    draft.edges.push({ id: 'edge', parentId: 'group', from: { nodeId: 'image', port: {} }, to: { nodeId: 'target', port: {} }, data: {} });
    draft.nodes[0].children.find(node => node.id === 'label').label = { edgeId: 'edge', offsetX: 3, offsetY: 4 };
  });
  assert.equal(clipboard.copy(['group']), 5);
  commands.cutElements(['group']);
  assert.equal(document.snapshot().nodes.length, 0);
  const pasted = clipboard.paste();
  assert.equal(pasted.length, 1);
  const clone = document.getNode(pasted[0]);
  assert.notEqual(clone.id, 'group');
  const copiedImage = clone.children.find(node => node.type === 'Image');
  const copiedTarget = clone.children.find(node => node.type === 'Rect');
  const copiedLabel = clone.children.find(node => node.type === 'Text');
  const copiedEdge = document.snapshot().edges[0];
  assert.equal(copiedImage.data.assetId, asset.id);
  assert.equal(copiedEdge.parentId, clone.id);
  assert.equal(copiedEdge.from.nodeId, copiedImage.id);
  assert.equal(copiedEdge.to.nodeId, copiedTarget.id);
  assert.equal(copiedLabel.label.edgeId, copiedEdge.id);
  assert.ok(resources.resolve(asset.id).startsWith('blob:'));
});

test('format painter reads and applies document styles instead of mutating Leafer nodes', () => {
  const { document, commands, nodeTypes, resources, clipboard } = createDocumentRuntime();
  commands.insertNode({
    id: 'source', type: 'Group', version: 1, data: {}, children: [
      { id: 'source-shape', type: 'Rect', version: 1, data: { fill: '#abcdef', stroke: '#111111', strokeWidth: 3 }, children: [] },
      { id: 'source-text', type: 'Text', version: 1, data: { text: 'Source', fontSize: 16, fontWeight: 'bold', fill: '#222222' }, children: [] },
    ]
  });
  commands.insertNode({
    id: 'target', type: 'Group', version: 1, data: {}, children: [
      { id: 'target-shape', type: 'Rect', version: 1, data: { fill: '#ffffff', stroke: '#000000' }, children: [] },
      { id: 'target-text', type: 'Text', version: 1, data: { text: 'Target', fontSize: 12 }, children: [] },
    ]
  });
  const runtime = new Map([['source', {}], ['target', {}]]);
  const editor = {
    app: { editor: { list: [] } },
    document,
    renderer: { getId: value => value === runtime.get('source') ? 'source' : 'target' },
    documentCommands: commands,
  };
  const painter = loadModule('packages/core/src/action/do-format-painter.ts', {
    '../document/model': {},
    '../editor': {},
    '../core/builtin-node-types': { FLOW_NODE_DOCUMENT_TYPE: 'leafer-flow.flow-node' },
    './do-delete': loadModule('packages/core/src/action/do-delete.ts'),
  });
  editor.app.editor.list = [runtime.get('source')];
  assert.equal(painter.doFormatPainterCopy(editor).success, true);
  editor.app.editor.list = [runtime.get('target')];
  assert.equal(painter.doFormatPainterApply(editor).success, true);
  assert.equal(document.getNode('target-shape').data.fill, '#abcdef');
  assert.equal(document.getNode('target-shape').data.stroke, '#111111');
  assert.equal(document.getNode('target-text').data.text, 'Target');
  assert.equal(document.getNode('target-text').data.fontSize, 16);
});

test('connector labels and waypoints are document data and undo as operations', () => {
  const { document, commands } = createDocumentRuntime();
  const { HistoryManager } = loadModule('packages/core/src/core/history.ts');
  const history = new HistoryManager(document);
  commands.insertNode({ id: 'from', type: 'Rect', version: 1, data: { x: 10, y: 20, width: 40, height: 20 }, children: [] });
  commands.insertNode({ id: 'to', type: 'Rect', version: 1, data: { x: 100, y: 60, width: 30, height: 20 }, children: [] });
  commands.insertEdge({ id: 'edge', parentId: null, from: { nodeId: 'from', port: { side: 'right', percent: 0.5 } }, to: { nodeId: 'to', port: { side: 'left', percent: 0.5 } }, data: {} });
  const labelId = commands.addConnectorLabel('edge');
  assert.equal(document.getNode(labelId).label.edgeId, 'edge');
  assert.equal(document.getNode(labelId).data.x, 57);
  assert.equal(commands.addConnectorLabel('edge'), labelId);
  assert.equal(document.snapshot().nodes.length, 3);
  commands.addConnectorWaypoint('edge', { x: 60, y: 45 });
  assert.equal(document.snapshot().edges[0].data.waypoints[0].x, 60);
  commands.removeConnectorWaypoints('edge');
  assert.equal(document.snapshot().edges[0].data.waypoints, undefined);
  history.undo();
  assert.equal(document.snapshot().edges[0].data.waypoints[0].x, 60);
  history.undo();
  assert.equal(document.snapshot().edges[0].data.waypoints, undefined);
  assert.equal(document.getNode(labelId).label.edgeId, 'edge');
});

test('node projection preserves unknown node data and logical children through placeholder interactions', () => {
  const { document, adapter } = createNodeProjection();
  const snapshot = clone(document.snapshot());
  snapshot.nodes = [{
    id: 'custom', type: 'example.unknown', version: 4,
    data: { x: 12, y: 18, metadata: { retained: true }, title: 'Original' },
    children: [{ id: 'nested', type: 'Rect', version: 1, data: { width: 10, height: 12 }, children: [] }],
  }];
  adapter.render(snapshot);
  const view = adapter.getNode('custom');
  assert.equal(view.tag, 'Group');
  assert.equal(view.children.length, 3);
  assert.equal(adapter.getId(view.children[0]), 'custom');
  assert.equal(adapter.getId(view.children[2]), 'nested');
  assert.equal(JSON.stringify(adapter.readInteraction(snapshot).nodes), JSON.stringify(snapshot.nodes));
  view.x = 35;
  const moved = adapter.readInteraction(snapshot);
  assert.equal(moved.nodes[0].data.x, 35);
  adapter.acceptInteraction(moved);
  view.x = 12;
  const returned = adapter.readInteraction(moved);
  assert.equal(returned.nodes[0].data.x, 12);
  assert.equal(returned.nodes[0].data.title, 'Original');
  assert.equal(returned.nodes[0].children.length, 1);
});

test('editor-internal simulate elements are neither rendered nor persisted as document nodes', () => {
  const { document, adapter, app } = createNodeProjection();
  const snapshot = clone(document.snapshot());
  snapshot.nodes = [
    { id: 'rect', type: 'Rect', version: 1, data: { x: 0, y: 0, width: 40, height: 30 }, children: [] },
  ];
  snapshot.edges = [];
  adapter.render(snapshot);
  assert.ok(adapter.getNode('rect'));

  const SimulateView = adapter.getNode('rect').constructor;
  const helper = new SimulateView({ tag: 'SimulateElement', x: 0, y: 0, width: 400, height: 300 });
  app.tree.add(helper);
  const readback = adapter.readInteraction(snapshot);
  assert.ok(readback.nodes.some(node => node.id === 'rect'), 'real elements survive readback');
  assert.equal(
    readback.nodes.some(node => node.type === 'SimulateElement'),
    false,
    'editor helper must never become a document node',
  );
});

test('projection patches transform and style edits in place and rebuilds on type changes', () => {
  const { adapter } = createNodeProjection();
  const assets = {};
  const settings = {};
  const makeDoc = (x, extra = {}, type = 'Rect') => ({
    schema: 'leafer-flow.document', version: 6, id: 'doc',
    nodes: [{ id: 'rect', type, version: 1, data: { x, y: 0, width: 40, height: 30, ...extra }, children: [] }],
    edges: [], assets, settings,
  });
  adapter.render(makeDoc(0));
  const original = adapter.getNode('rect');
  assert.ok(original);

  // 仅 transform 变化：就地 patch，runtime 对象身份保持不变。
  adapter.render(makeDoc(12));
  assert.equal(adapter.getNode('rect'), original, 'unchanged node runtime is reused');
  assert.equal(original.x, 12, 'transform applied in place');

  // 普通可视数据变化：按 id patch，不重建节点。
  adapter.render(makeDoc(12, { fill: 'red' }));
  assert.equal(adapter.getNode('rect'), original, 'style change patches the same runtime');
  assert.equal(original.fill, 'red', 'style applied in place');
  const snapshot = makeDoc(12, { fill: 'red' });
  assert.equal(adapter.readInteraction(snapshot).nodes[0].data.fill, 'red', 'readback keeps patched model');

  // 类型变化无法就地复用视觉结构，回退全量重建。
  const rebuiltBefore = adapter.getNode('rect');
  adapter.render(makeDoc(12, { fill: 'red' }, 'Ellipse'));
  assert.notEqual(adapter.getNode('rect'), rebuiltBefore, 'type change forces full rebuild');
});

test('keyed render adds, removes and reorders nodes without rebuilding survivors', () => {
  const { adapter, app } = createNodeProjection();
  const assets = {};
  const settings = {};
  const node = (id, x = 0) => ({ id, type: 'Rect', version: 1, data: { x, y: 0, width: 20, height: 10 }, children: [] });
  const makeDoc = (nodes) => ({
    schema: 'leafer-flow.document', version: 6, id: 'doc',
    nodes, edges: [], assets, settings,
  });
  adapter.render(makeDoc([node('a'), node('b', 30)]));
  const a = adapter.getNode('a');
  const b = adapter.getNode('b');

  adapter.render(makeDoc([node('a'), node('b', 30), node('c', 60)]));
  assert.equal(adapter.getNode('a'), a, 'existing node survives insert');
  assert.equal(adapter.getNode('b'), b, 'existing node survives insert');
  assert.ok(adapter.getNode('c'), 'added node is rendered');

  adapter.render(makeDoc([node('c', 60), node('a'), node('b', 30)]));
  assert.equal(adapter.getNode('a'), a, 'existing node survives reorder');
  assert.deepEqual(app.tree.children.map(child => adapter.getId(child)), ['c', 'a', 'b']);

  adapter.render(makeDoc([node('a'), node('b', 30)]));
  assert.notEqual(adapter.getNode('a'), a, 'deletion rebuilds deterministically instead of incremental patching');
  assert.equal(adapter.getNode('c'), undefined, 'deleted node is detached');
  assert.deepEqual(app.tree.children.map(child => adapter.getId(child)), ['a', 'b']);
});

test('keyed render adds, updates and removes connectors in place', () => {
  const { adapter } = createNodeProjection();
  const assets = {};
  const settings = {};
  const nodes = [
    { id: 'from', type: 'Rect', version: 1, data: { x: 0, y: 0, width: 20, height: 10 }, children: [] },
    { id: 'to', type: 'Rect', version: 1, data: { x: 80, y: 0, width: 20, height: 10 }, children: [] },
  ];
  const edge = (data = {}) => ({
    id: 'edge', parentId: null,
    from: { nodeId: 'from', port: { side: 'right', percent: 0.5 } },
    to: { nodeId: 'to', port: { side: 'left', percent: 0.5 } },
    data,
  });
  const makeDoc = (edges) => ({
    schema: 'leafer-flow.document', version: 6, id: 'doc',
    nodes, edges, assets, settings,
  });
  adapter.render(makeDoc([]));
  const from = adapter.getNode('from');
  adapter.render(makeDoc([edge()]));
  const connector = adapter.getNode('edge');
  assert.ok(connector, 'new connector is rendered');
  assert.equal(adapter.getNode('from'), from, 'node survives connector insert');
  const state = connector.getState();
  assert.equal(state.mode, 'node', 'document endpoints stay bound to nodes');
  assert.equal(state.fromId, from.innerId, 'from endpoint resolves to the runtime node');
  assert.equal(state.toId, adapter.getNode('to').innerId, 'to endpoint resolves to the runtime node');
  const roundTrip = adapter.readInteraction(makeDoc([edge()]));
  assert.equal(roundTrip.edges[0].from.nodeId, 'from', 'node endpoint survives interaction readback');
  assert.equal(roundTrip.edges[0].from.port.side, 'right');
  assert.equal(roundTrip.edges[0].from.port.percent, 0.5);
  assert.equal(roundTrip.edges[0].to.nodeId, 'to', 'node endpoint survives interaction readback');
  assert.equal(roundTrip.edges[0].to.port.side, 'left');
  assert.equal(roundTrip.edges[0].to.port.percent, 0.5);

  adapter.render(makeDoc([edge({ locked: true, waypoints: [{ x: 40, y: 5 }] })]));
  assert.equal(adapter.getNode('edge'), connector, 'connector state update preserves identity');
  assert.equal(connector.locked, true);
  assert.ok(connector.invalidated > 0, 'connector route is invalidated');
  assert.equal(connector.getState().mode, 'node', 'node bindings survive state updates');

  adapter.render(makeDoc([]));
  assert.equal(adapter.getNode('edge'), undefined, 'deleted connector is detached');
});

test('mixed connector endpoints keep the bound node and free point through readback', () => {
  const { adapter } = createNodeProjection();
  const document = {
    schema: 'leafer-flow.document', version: 6, id: 'doc',
    nodes: [
      { id: 'from', type: 'Rect', version: 1, data: { x: 0, y: 0, width: 20, height: 10 }, children: [] },
    ],
    edges: [{
      id: 'edge', parentId: null,
      from: { nodeId: 'from', port: { side: 'right', percent: 0.5 } },
      to: { x: 200, y: 30 },
      data: {},
    }],
    assets: {},
    settings: {},
  };
  adapter.render(document);
  const connector = adapter.getNode('edge');
  const state = connector.getState();
  assert.equal(state.mode, 'mixed', 'one node and one point stay mixed');
  assert.equal(state.fromId, adapter.getNode('from').innerId, 'bound endpoint resolves to the runtime node');
  assert.deepEqual(state.toPoint, document.edges[0].to, 'free endpoint keeps its coordinates');
  const roundTrip = adapter.readInteraction(document);
  assert.equal(roundTrip.edges[0].from.nodeId, 'from', 'bound endpoint survives readback');
  assert.equal(roundTrip.edges[0].from.port.side, 'right');
  assert.equal(roundTrip.edges[0].from.port.percent, 0.5);
  assert.equal(roundTrip.edges[0].to.x, 200, 'free endpoint survives readback');
  assert.equal(roundTrip.edges[0].to.y, 30);
});

test('document transactions validate references and discard failed edits', () => {
  const { document, commands } = createDocumentRuntime();
  commands.insertNode({ id: 'node', type: 'Rect', version: 1, data: { fill: 'red' }, children: [] });
  const revision = document.revision;
  const copy = clone(document.snapshot());
  copy.nodes[0].data.fill = 'blue';
  assert.equal(document.snapshot().nodes[0].data.fill, 'red');
  assert.throws(() => document.transact('invalid', draft => {
    draft.nodes[0].data.fill = 'blue';
    draft.edges.push({ id: 'edge', parentId: null, from: { nodeId: 'missing', port: {} }, to: { x: 1, y: 1 }, data: {} });
  }), /Missing endpoint/);
  assert.equal(document.revision, revision);
  assert.equal(document.snapshot().nodes[0].data.fill, 'red');
  assert.throws(() => document.replace({ schema: 'leafer-flow.document', version: 1 }, 'load', 'old format'), /Unsupported document/);
  assert.throws(() => document.transact('async', async () => { }), /must be synchronous/);
});

test('document removal cascades through descendants, edges and labels', () => {
  const { document, commands } = createDocumentRuntime();
  commands.insertNode({
    id: 'group', type: 'Group', version: 1, data: {}, children: [
      { id: 'child', type: 'Rect', version: 1, data: {}, children: [] },
    ]
  });
  commands.insertEdge({ id: 'edge', parentId: null, from: { nodeId: 'child', port: {} }, to: { x: 1, y: 1 }, data: {} });
  commands.insertNode({ id: 'label', type: 'Text', version: 1, data: { text: 'label' }, children: [], label: { edgeId: 'edge', offsetX: 0, offsetY: 0 } });
  const count = commands.remove(['group']);
  assert.equal(count, 4, ' parent, descendant, edge and label are all counted once');
  assert.equal(document.snapshot().nodes.length, 0);
  assert.equal(document.snapshot().edges.length, 0);
});

test('document history observes commits, restores settings and resets on load', () => {
  const { document, commands } = createDocumentRuntime();
  const { HistoryManager } = loadModule('packages/core/src/core/history.ts');
  const history = new HistoryManager(document);
  commands.insertNode({ id: 'node', type: 'Rect', version: 1, data: {}, children: [] });
  commands.updateSettings({ route: 'bezier' });
  assert.equal(history.undoCount, 3);
  history.undo();
  assert.equal(document.snapshot().settings.route, undefined);
  history.redo();
  assert.equal(document.snapshot().settings.route, 'bezier');
  const loaded = clone(document.snapshot());
  loaded.id = 'another-document';
  document.replace(loaded, 'load', 'Open document');
  assert.equal(history.undoCount, 1);
  assert.equal(history.canUndo, false);
});

test('history records style, text, nested data and subpixel changes', () => {
  const state = createHistory([{ tag: 'Group', x: 0, children: [{ text: 'before', fill: 'red' }] }]);
  state.update(draft => { draft[0].children[0].fill = 'blue'; });
  state.history.save();
  state.update(draft => { draft[0].children[0].text = 'after'; });
  state.history.save();
  state.update(draft => { draft[0].x = 0.1; });
  state.history.save();
  assert.equal(state.history.undoCount, 4);
  state.history.save();
  assert.equal(state.history.undoCount, 4);
  state.history.undo();
  assert.equal(state.children[0].x, 0);
  state.history.undo();
  assert.equal(state.children[0].children[0].text, 'before');
  state.history.undo();
  assert.equal(state.children[0].children[0].fill, 'red');
  state.history.redo();
  assert.equal(state.children[0].children[0].fill, 'blue');
});

test('history stores shared roots and skips unchanged ones', () => {
  const state = createHistory([{ x: 0 }]);
  const first = state.children;
  state.history.save();
  assert.equal(state.history.undoCount, 1);

  state.update(draft => { draft[0].x = 1; });
  const second = state.children;
  assert.notEqual(second, first, 'changed root is a new shared reference');
  state.history.save();
  assert.equal(state.history.undoCount, 2);

  state.history.save();
  assert.equal(state.history.undoCount, 2, 'same root is not stored twice');
  assert.equal(state.history.undo(), true);
  assert.equal(state.children, first, 'undo adopts the previous root by reference');
  state.history.save();
  assert.equal(state.history.undoCount, 1, 'restored root does not add an entry');
});

test('nested history batches commit once', () => {
  const state = createHistory([{ x: 0 }]);
  state.history.beginTransaction();
  state.history.beginTransaction();
  state.update(draft => { draft[0].x = 1; });
  state.history.save();
  state.history.endTransaction();
  assert.equal(state.history.undoCount, 1);
  state.history.endTransaction();
  assert.equal(state.history.undoCount, 2);
});

test('cancelled history batch rolls back to the pre-transaction snapshot', () => {
  const state = createHistory([{ x: 0 }]);
  state.history.beginTransaction();
  state.history.beginTransaction();
  state.update(draft => { draft[0].x = 5; });
  state.history.save();
  assert.equal(state.children[0].x, 5);
  assert.equal(state.history.rollbackTransaction(), true);
  assert.equal(state.history.undoCount, 1, 'rollback does not create a history entry');
  assert.equal(state.children[0].x, 0, 'document restored to pre-transaction state');
  assert.equal(state.history.rollbackTransaction(), false, 'no-op once depth is zero');
});

test('flow container validates layout settings and nests children', () => {
  const { document, nodeTypes, commands } = createDocumentRuntime();
  const flow = nodeTypes.get('Flow', 1);
  assert.ok(flow, 'flow container node type is registered');
  assert.equal(flow.acceptsChildren, true);
  assert.throws(() => flow.validate({ width: 10, height: 10, flow: 'z' }), /x or y/);
  assert.throws(() => flow.validate({ width: -1, height: 10 }), /positive/);
  flow.validate({ width: 10, height: 10, flow: 'x' });
  const rendered = flow.render({
    id: 'flow-1', type: 'Flow', version: 1,
    data: { width: 220, height: 160, flow: 'x', gap: 8 }, children: [],
  });
  assert.equal(rendered.tag, 'Flow');
  assert.equal(rendered.flow, 'x');
  assert.equal(rendered.gap, 8);
  assert.equal(rendered.padding, 16, 'layout defaults fill sparse data');
  const containerId = commands.insertNode({
    id: 'container-1', type: 'Flow', version: 1, data: { width: 220, height: 160 }, children: [],
  });
  commands.insertNode({
    id: 'child-1', type: 'Rect', version: 1, data: { width: 40, height: 40 }, children: [],
  }, containerId);
  const snapshot = clone(document.snapshot());
  const container = snapshot.nodes.find(node => node.id === 'container-1');
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].id, 'child-1');
  assert.throws(() => commands.insertNode({
    id: 'child-2', type: 'Rect', version: 1, data: { width: 1, height: 1 }, children: [],
  }, 'child-1'), /does not accept children/);
});

test('curved text and swimlane are first-class container nodes', () => {
  const { nodeTypes, commands, document } = createDocumentRuntime();

  const curved = nodeTypes.get('CurvedText', 1);
  assert.ok(curved, 'curved text node type is registered');
  assert.equal(curved.acceptsChildren, false);
  curved.validate({ text: '标题', width: 200, height: 80, curvature: 0.6 });
  const curvedRender = curved.render({
    id: 'curved-1', type: 'CurvedText', version: 1,
    data: { text: '标题', width: 200, height: 80, curvature: 0.6 }, children: [],
  });
  assert.equal(curvedRender.tag, 'CurvedText');
  assert.equal(curvedRender.curvedText, '标题');

  const swimlane = nodeTypes.get('Swimlane', 1);
  assert.ok(swimlane, 'swimlane node type is registered');
  assert.equal(swimlane.acceptsChildren, true);
  swimlane.validate({ width: 540, height: 320, swimlaneDirection: 'x', swimlaneHeaderSize: 32, swimlaneLaneCount: 3 });
  assert.throws(() => swimlane.validate({ width: 540, height: 320, swimlaneDirection: 'diagonal' }), /x or y/);

  const swimlaneId = commands.insertNode({
    id: 'swimlane-1', type: 'Swimlane', version: 1,
    data: { width: 540, height: 320, swimlaneDirection: 'x', swimlaneHeaderSize: 32, swimlaneLaneCount: 3 },
    children: [],
  });
  commands.insertNode({
    id: 'lane-child', type: 'Rect', version: 1, data: { width: 80, height: 40 }, children: [],
  }, swimlaneId);
  assert.equal(document.getNode(swimlaneId).children[0].id, 'lane-child');
});

test('document index stays consistent across edits, reparenting, undo and queries', () => {
  const { document, commands } = createDocumentRuntime();
  const { HistoryManager } = loadModule('packages/core/src/core/history.ts');
  const history = new HistoryManager(document);
  commands.insertNode({ id: 'g', type: 'Group', version: 1, data: { name: '审批分组' }, children: [] });
  commands.insertNode({ id: 'a', type: 'Task', version: 1, data: { kind: 'approve', text: '审批节点' }, children: [] });
  commands.insertNode({ id: 'b', type: 'Task', version: 1, data: { kind: 'submit', text: '提交申请' }, children: [] });
  commands.insertEdge({ id: 'e', parentId: null, from: { nodeId: 'a', port: {} }, to: { nodeId: 'b', port: {} }, data: {} });
  const index = document.index;
  assert.equal(index.getNode('a')?.parentId, null);
  assert.deepEqual([...index.getNode('a').path], [1]);
  assert.equal(index.getEdge('e')?.id, 'e');
  assert.deepEqual([...index.getEdgeIdsForNode('a')], ['e']);
  assert.deepEqual([...index.getEdgeIdsForNode('b')], ['e']);
  assert.equal(index.getEdgesForNodes(['b']).length, 1);
  assert.equal(index.queryNodes({ query: '审批' }).total, 2);
  assert.equal(index.queryNodes({ query: '审批节点' }).nodes[0].node.id, 'a');
  assert.equal(index.queryNodes({ kind: 'approve' }).total, 1);
  assert.equal(index.queryNodes({ ids: ['b', 'a'] }).nodes.map(item => item.node.id).join(','), 'a,b');
  assert.equal(index.getOverview().kinds.approve, 1);
  assert.equal(index.getOverview().labels.size, 0);

  commands.placeElement('a', 'g', 'inside');
  assert.equal(index.getNode('a')?.parentId, 'g');
  assert.deepEqual([...index.getNode('a').path], [0, 0]);
  assert.equal(document.getNode('a')?.data.text, '审批节点');
  assert.equal(index.queryNodes({ query: '审批' }).total, 2);

  commands.updateNode('a', { text: '财务复核' });
  assert.equal(index.queryNodes({ query: '审批' }).total, 1);
  assert.equal(index.queryNodes({ query: '复核' }).nodes[0].node.id, 'a');
  assert.equal(index.getNode('a')?.node, document.getNode('a'));

  const revision = document.revision;
  history.undo();
  assert.equal(document.revision, revision + 1);
  assert.equal(index.getNode('a')?.node, document.getNode('a'));
  assert.equal(index.queryNodes({ query: '审批节点' }).total, 1);
  assert.equal(index.getOverview().edgeCount, 1);
});

test('compact document ids are short, unique and backward-compatible with UUIDs', () => {
  const { createDocumentId } = loadModule('packages/core/src/document/ids.ts', {}, { crypto });
  const { document } = createDocumentRuntime();
  const ids = new Set();
  for (let i = 0; i < 500; i++) {
    const id = createDocumentId(i % 3 === 0 ? 'e' : 'n');
    assert.match(id, /^[ne][0-9a-z]{10}$/);
    ids.add(id);
  }
  assert.equal(ids.size, 500);
  assert.match(document.snapshot().id, /^d[0-9a-z]{10}$/);
  const legacy = {
    ...document.snapshot(),
    id: '541c59a7-611e-46f1-b4ac-7a945fdc68a1',
    nodes: [{ id: '541c59a7-611e-46f1-b4ac-7a945fdc68a2', type: 'Rect', version: 1, data: { x: 1 }, children: [] }],
  };
  assert.doesNotThrow(() => document.replace(legacy, 'load', 'Legacy UUID document'), ' existing UUID documents stay valid');
});

test('connector endpoint and label offset delta commands update only those fields', () => {
  const { document, commands } = createDocumentRuntime();
  commands.insertElements(
    [
      { id: 'n1', type: 'Rect', version: 1, data: { x: 0, y: 0, width: 100, height: 60 }, children: [] },
      { id: 'n2', type: 'Rect', version: 1, data: { x: 200, y: 0, width: 100, height: 60 }, children: [] },
    ],
    [{ id: 'e1', parentId: null, from: { nodeId: 'n1', port: {} }, to: { nodeId: 'n2', port: {} }, data: {} }],
  );
  const labelId = commands.addConnectorLabel('e1');
  commands.updateConnectorEndpoints('e1', {
    from: { nodeId: 'n1', port: { side: 'bottom', percent: 0.5 } },
    to: { nodeId: 'n2', port: { side: 'top', percent: 0.5 } },
    waypoints: [{ x: 50, y: 100 }],
  });
  commands.updateConnectorLabelOffset(labelId, 12, -8);
  const edge = document.getEdge('e1');
  assert.equal(JSON.stringify(edge.from), JSON.stringify({ nodeId: 'n1', port: { side: 'bottom', percent: 0.5 } }));
  assert.equal(JSON.stringify(edge.to), JSON.stringify({ nodeId: 'n2', port: { side: 'top', percent: 0.5 } }));
  assert.equal(JSON.stringify(edge.data.waypoints), JSON.stringify([{ x: 50, y: 100 }]));
  assert.equal(JSON.stringify(document.getNode(labelId).label), JSON.stringify({ edgeId: 'e1', offsetX: 12, offsetY: -8 }));
});
