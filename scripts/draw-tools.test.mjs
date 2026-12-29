import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './runtime-helpers.mjs';

class StubElement {
  constructor(data = {}) {
    const { children, ...props } = data;
    Object.assign(this, props);
    this.children = [];
    this.widthSetCount = 0;
    this.heightSetCount = 0;
    this.widthValue = data.width;
    this.heightValue = data.height;
    if (children) this.add(children);
  }
  get width() { return this.widthValue; }
  set width(value) { this.widthSetCount++; this.widthValue = value; }
  get height() { return this.heightValue; }
  set height(value) { this.heightSetCount++; this.heightValue = value; }
  add(items) {
    for (const item of Array.isArray(items) ? items : [items]) {
      this.children.push(item);
      item.parent = this;
    }
  }
  remove() { this.parent = undefined; }
}

const leaferStub = {
  Group: StubElement,
  Rect: StubElement,
  Ellipse: StubElement,
  Path: StubElement,
  Text: StubElement,
  PointerEvent: { DOWN: 'pointer.down', MOVE: 'pointer.move', UP: 'pointer.up' },
};

const flowNodeShape = loadModule('packages/core/src/core/flow-node-shape.ts', { leafer: leaferStub });
const groupSelection = loadModule('packages/core/src/core/group-selection.ts', { leafer: leaferStub });
const drawBase = loadModule('packages/core/src/tools/draw-base.ts', { leafer: leaferStub });
const drawDeps = {
  leafer: leaferStub,
  './draw-base': drawBase,
  '../core/flow-node-shape': flowNodeShape,
  '../core/group-selection': groupSelection,
};

const tools = {
  rect: loadModule('packages/core/src/tools/draw-rect.ts', drawDeps),
  circle: loadModule('packages/core/src/tools/draw-circle.ts', drawDeps),
  diamond: loadModule('packages/core/src/tools/draw-diamond.ts', drawDeps),
  flow: loadModule('packages/core/src/tools/draw-flow-node.ts', drawDeps),
};

function bindHarness(ToolClass, options = {}) {
  const handlers = new Map();
  const app = {
    tree: { add() { } },
    editor: { target: undefined },
    on(type, handler) { handlers.set(type, handler); },
    off(type) { handlers.delete(type); },
  };
  const tool = new ToolClass(options);
  tool.init({ app });
  let result;
  tool.execute((value) => { result = value; });
  return {
    tool,
    handlers,
    down(x = 20, y = 30) {
      handlers.get('pointer.down')?.({ getPagePoint: () => ({ x, y }), shiftKey: false });
    },
    move(x, y, shiftKey = false) {
      handlers.get('pointer.move')?.({ getPagePoint: () => ({ x, y }), shiftKey });
    },
    up() { handlers.get('pointer.up')?.({}); return result; },
  };
}

const cases = [
  ['rect', tools.rect.DrawRect, {}],
  ['circle', tools.circle.DrawCircle, {}],
  ['diamond', tools.diamond.DrawDiamond, {}],
  ['flow', tools.flow.DrawFlowNode, { kind: 'process', label: '处理' }],
];

for (const [name, ToolClass, options] of cases) {
  test(`manual ${name} drawing keeps children unscaled and text aligned`, () => {
    const h = bindHarness(ToolClass, options);
    h.down(10, 20);
    h.move(210, 140);
    const { element } = h.up();
    assert.ok(element, `${name} should produce an element`);
    assert.equal(element.x, 10);
    assert.equal(element.y, 20);
    assert.equal(element.widthSetCount, 0, 'group.width must not trigger Leafer auto-layout scaling');
    assert.equal(element.heightSetCount, 0, 'group.height must not trigger Leafer auto-layout scaling');
    assert.equal(element.scaleX, undefined);
    assert.equal(element.scaleY, undefined);
    assert.deepEqual({ ...element[flowNodeShape.FLOW_BOX_SIZE_PROP] }, { width: 200, height: 120 });
    const [shape, text] = element.children;
    assert.equal(text.x, name === 'flow' ? 12 : 10);
    assert.equal(text.y, name === 'flow' ? 10 : 10);
    assert.equal(text.width, 200 - (name === 'flow' ? 24 : 20));
    assert.equal(text.height, 120 - (name === 'flow' ? 20 : 20));
    if (name !== 'diamond') assert.equal(shape.width, 200);
    assert.ok(text.visible);
  });

  test(`manual ${name} click without move creates a visible default-size shape`, () => {
    const h = bindHarness(ToolClass, options);
    h.down(50, 60);
    const { element } = h.up();
    assert.ok(element);
    assert.equal(element.widthSetCount, 0);
    const expected = name === 'circle' ? 96 : 120;
    assert.equal(element[flowNodeShape.FLOW_BOX_SIZE_PROP].width, expected);
    assert.equal(element.children[1].visible, true);
  });
}

test('continuous draw re-arms the drawing tool and Esc/V returns to select', async () => {
  const { useEditorCommands, setContinuousDrawEnabled } = loadModule(
    'packages/ui/src/composables/useEditorCommands.ts',
    {
      '../shortcuts': { useEditorShortcuts: () => ({ syncCurrentTool() { } }) },
      '@leafer-flow/core/constants': { TOOL_NAME: { DRAW_RECT: 'draw_rect', SELECT: 'select' } },
    },
    { queueMicrotask },
  );
  const executions = [];
  const logRef = { value: { addLog() { } } };
  const activeTool = { value: 'select' };
  const editor = { value: { isDisposed: false, execute(evt, cb) { executions.push(evt); this.callback = cb; } } };
  const commands = useEditorCommands({
    editor,
    logRef,
    activeTool,
    toolShortcuts: { value: {} },
    refreshEditorStats() { },
  });

  setContinuousDrawEnabled(true);
  commands.activateTool('draw_rect', 'select');
  editor.value.callback({ tool: 'draw_rect', action: 'success execute', next: null });
  assert.equal(activeTool.value, 'draw_rect', 'active tool stays armed for consecutive shapes');
  await Promise.resolve();
  assert.equal(executions.at(-1).command, 'draw_rect');
  assert.equal(executions.at(-1).pre, 'select');

  commands.handleTool({ command: 'select', pre: 'draw_rect' });
  assert.equal(activeTool.value, 'select', 'Esc/V switches back to select');

  setContinuousDrawEnabled(false);
  commands.activateTool('draw_rect', 'select');
  const before = executions.length;
  editor.value.callback({ tool: 'draw_rect', action: 'success execute', next: null });
  assert.equal(activeTool.value, 'select', 'disabled continuous draw returns to select');
  assert.equal(executions.length, before, 'disabled continuous draw does not re-arm');
});

test('document flow node wavy bottom stays inside declared height', () => {
  const shape = new StubElement();
  flowNodeShape.updateFlowNodeShape(shape, 'document', 132, 82);
  const yValues = shape.path.match(/-?\d+(?:\.\d+)?/g).map(Number).filter((_, index) => index % 2 === 1);
  assert.ok(Math.max(...yValues) <= 82, 'wave path does not exceed declared height');
  assert.ok(Math.max(...yValues) >= 70, 'wave remains visible near the bottom');
});
