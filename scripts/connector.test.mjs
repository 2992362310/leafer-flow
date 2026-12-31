import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, createDocumentRuntime } from './runtime-helpers.mjs';

test('connector orthogonal routing avoids obstacles and keeps a clearance margin', () => {
  const { routeAroundObstacles, intersectsBounds } = loadModule('packages/core/src/core/connector-routing.ts');
  const obstacles = [
    { x: 70, y: -30, width: 40, height: 60 },
    { x: 150, y: -60, width: 40, height: 90 },
  ];
  const points = routeAroundObstacles({ x: 0, y: 0 }, { x: 260, y: 0 }, obstacles);
  assert.ok(points && points.length > 2);
  const box = obstacles[0];
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1];
    const b = points[index];
    assert.ok(a.x === b.x || a.y === b.y, ` segment ${index} is axis aligned`);
    assert.ok(obstacles.every(bounds => !intersectsBounds(a, b, bounds)), ` segment ${index} misses every obstacle`);
    // 距离每个轴对齐段到障碍物的距离必须 >= 默认留白（20），绕行不贴着障碍边。
    const dx = Math.max(Math.min(a.x, b.x) - right, box.x - Math.max(a.x, b.x), 0);
    const dy = Math.max(Math.min(a.y, b.y) - bottom, box.y - Math.max(a.y, b.y), 0);
    assert.ok(Math.hypot(dx, dy) >= 20 - 1e-6, ` segment ${index} keeps clearance (got ${Math.hypot(dx, dy)})`);
  }
  assert.ok(
    routeAroundObstacles({ x: 80, y: 0 }, { x: 260, y: 0 }, obstacles),
    ' an endpoint overlapping an obstacle can still escape',
  );
});

test('auto port anchoring follows the target and allows sharing one connection point', () => {
  const routing = loadModule('packages/core/src/core/connector-routing.ts');
  const { chooseAutoPort } = loadModule('packages/core/src/core/connector-ports.ts', {
    './connector-routing': routing,
  });
  const bounds = { x: 0, y: 0, width: 100, height: 100 };
  const first = chooseAutoPort(bounds, { x: 200, y: 90 });
  assert.equal(first.side, 'right');
  assert.ok(first.percent > 0.6, ' anchor follows the target position');
  const second = chooseAutoPort(bounds, { x: 200, y: 90 });
  const third = chooseAutoPort(bounds, { x: 200, y: 90 });
  assert.deepEqual(second, first, ' connectors may share the same connection point');
  assert.deepEqual(third, first, ' no forced anchor back-off');
  // Nearby targets snap to the same coarse-grid anchor so parallel
  // connectors share points and routes stay aligned.
  const nearA = chooseAutoPort(bounds, { x: 200, y: 30 });
  const nearB = chooseAutoPort(bounds, { x: 200, y: 45 });
  const nearC = chooseAutoPort(bounds, { x: 200, y: 58 });
  assert.equal(nearA.percent, 0.25);
  assert.equal(nearB.percent, 0.5);
  assert.equal(nearC.percent, 0.5);
  assert.deepEqual(nearB, nearC, ' nearby targets share one connection point');
});

test('best port pair scores both endpoints and avoids a blocked corridor', () => {
  const routing = loadModule('packages/core/src/core/connector-routing.ts');
  const { chooseBestPortPair } = loadModule('packages/core/src/core/connector-ports.ts', {
    './connector-routing': routing,
  });
  const from = { x: 0, y: 0, width: 100, height: 60 };
  const to = { x: 400, y: 0, width: 100, height: 60 };
  const ports = chooseBestPortPair(from, to);
  assert.equal(ports.from.side, 'right');
  assert.equal(ports.to.side, 'left');
  assert.ok([0.25, 0.5, 0.75].includes(ports.from.percent));
  assert.ok([0.25, 0.5, 0.75].includes(ports.to.percent));

  const blocked = chooseBestPortPair(from, to, {
    obstacles: [{ x: 160, y: 10, width: 40, height: 60 }],
  });
  assert.ok(
    !(blocked.from.side === 'right' && blocked.to.side === 'left'),
    ' an obstacle moves at least one endpoint off the blocked corridor',
  );
});

test('explicit ports stay constrained while the auto endpoint joins global scoring', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0, 100, 100);
  const to = makeNode('to', 300, 300, 100, 100);
  app.tree.add([from, to]);

  const connector = new Connector(app, {
    from,
    to,
    opt1: { side: 'bottom', percent: 0.75 },
    opt2: { side: 'auto', percent: 0.5 },
    getNodeId: node => node.innerId,
  });
  app.tree.add(connector);
  const points = connector.getPoints();

  assert.equal(points.from.y, 100, ' explicit bottom port is preserved');
  assert.equal(points.to.y, 300, ' auto endpoint moves to the matching top side');
});

test('mixed connectors score the free point with the bound node', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0, 100, 100);
  const blocker = makeNode('blocker', 110, -40, 50, 320);
  app.tree.add([from, blocker]);

  const connector = new Connector(app, {
    fromPoint: { x: 0, y: 0 },
    toPoint: { x: 0, y: 0 },
    getNodeId: node => node.innerId,
  });
  connector.switchToMixedMode({ fromNode: from, toPoint: { x: 350, y: 350 } });
  app.tree.add(connector);
  const points = connector.getPoints();

  assert.equal(points.from.y, 100, ' obstacle makes the bottom port optimal');
  assert.equal(points.to.x, 350, ' free endpoint keeps its x coordinate');
  assert.equal(points.to.y, 350, ' free endpoint keeps its y coordinate');
});

test('auto connector endpoints recompute the best side when a bound node moves', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0);
  const to = makeNode('to', 400, 0, 100, 60);
  app.tree.add([from, to]);

  const connector = new Connector(app, { from, to, getNodeId: node => node.innerId });
  app.tree.add(connector);
  const initial = connector.getPoints();
  assert.ok(initial.from.x > 90, ' starts on the facing right edge');
  assert.ok(initial.to.x < 410, ' ends on the facing left edge');

  to.x = -400;
  to.y = 0;
  to.bounds = { x: -400, y: 0, width: 100, height: 60 };
  connector.invalidate();
  const moved = connector.getPoints();
  assert.ok(moved.from.x < 10, ' left edge becomes optimal after the node moves left');
  assert.ok(moved.to.x > -310, ' target uses its right edge');
});

test('decision nodes snap endpoints to the real diamond vertices', () => {
  const { app, connector: { Connector, getAutoPortForNode }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0);
  const diamond = makeNode('diamond', 400, 0, 200, 100);
  diamond.add({ __flowShapeKind: 'decision' });
  app.tree.add([from, diamond]);

  const port = getAutoPortForNode(diamond, { x: 0, y: 50 });
  assert.equal(port.side, 'left');
  assert.equal(port.percent, 0.5);

  const connector = new Connector(app, { from, to: diamond, getNodeId: node => node.innerId });
  app.tree.add(connector);
  const points = connector.getPoints();
  assert.equal(points.to.x, 400);
  assert.equal(points.to.y, 50);
});

test('connector path samplers generate dense arcs and splines', () => {
  const paths = loadModule('packages/core/src/core/connector-paths.ts');
  const quadratic = paths.sampleQuadratic({ x: 0, y: 0 }, { x: 50, y: 100 }, { x: 100, y: 0 }, 8);
  assert.equal(quadratic.length, 9);
  assert.ok(quadratic[0].x === 0 && quadratic[0].y === 0);
  assert.ok(quadratic.at(-1).x === 100 && quadratic.at(-1).y === 0);

  const spline = paths.sampleCatmullRom([{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }], 4);
  assert.equal(spline.length, 9);
  assert.ok(spline[0].x === 0 && spline[0].y === 0);
  assert.ok(spline.at(-1).x === 100 && spline.at(-1).y === 0);

  const control = paths.arcControlPoint({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: -1 });
  assert.ok(control.y < 0, ' arc bulges toward the outgoing port');
});

test('route crossing detection works for diagonal and orthogonal segments', () => {
  const routing = loadModule('packages/core/src/core/connector-routing.ts');
  const box = { x: 90, y: -10, width: 20, height: 20 };
  assert.equal(routing.segmentCrossesBounds({ x: 0, y: 0 }, { x: 200, y: 0 }, box), true);
  // Diagonal y = x/2 passes through y 45..55 while inside the box's x span.
  assert.equal(routing.segmentCrossesBounds({ x: 0, y: 0 }, { x: 200, y: 100 }, { x: 90, y: 40, width: 20, height: 20 }), true, ' diagonal segments count');
  assert.equal(routing.segmentCrossesBounds({ x: 0, y: 60 }, { x: 200, y: 60 }, box), false, ' passing under does not count');
  assert.equal(routing.segmentCrossesBounds({ x: 0, y: 0 }, { x: 80, y: 0 }, box), false, ' stops before the box');
  assert.equal(routing.routeCrossesObstacles([{ x: 0, y: 0 }, { x: 200, y: 0 }], [box]), true);
  assert.equal(routing.routeCrossesObstacles([{ x: 0, y: 60 }, { x: 200, y: 60 }], [box]), false);
  assert.equal(routing.routeCrossesObstacles([], [box]), false);
});

test('routing prefers a longer lane over crossing an existing connector route', () => {
  const routing = loadModule('packages/core/src/core/connector-routing.ts');
  const obstacles = [{ x: 180, y: -40, width: 40, height: 80 }];
  const avoid = [{ x: 150, y: -50 }, { x: 260, y: -50 }];
  const points = routing.routeAroundObstacles(
    { x: 0, y: 0 },
    { x: 400, y: 0 },
    obstacles,
    { avoidRoutes: [avoid] },
  );
  assert.ok(points && points.length > 2);
  // The short lane climbs between x 150..260 and would cross the avoid route;
  // with the raised crossing cost the route must swing outside that corridor.
  const crosses = (a, b, c, d) => {
    const horizontal = a.y === b.y;
    if (horizontal === (c.y === d.y)) return false;
    const hStart = horizontal ? a : c;
    const hEnd = horizontal ? b : d;
    const vStart = horizontal ? c : a;
    const vEnd = horizontal ? d : b;
    return vStart.x > Math.min(hStart.x, hEnd.x) && vStart.x < Math.max(hStart.x, hEnd.x)
      && hStart.y > Math.min(vStart.y, vEnd.y) && hStart.y < Math.max(vStart.y, vEnd.y);
  };
  for (let index = 1; index < points.length; index++) {
    assert.equal(crosses(points[index - 1], points[index], avoid[0], avoid[1]), false, ` segment ${index} does not cross the avoid route`);
  }
});

test('detour budget is progressive and inflateBounds pads a rect', () => {
  const routing = loadModule('packages/core/src/core/connector-routing.ts');
  assert.equal(routing.detourBudgetFactor(120), 1.6, ' short links stay near-direct');
  assert.equal(routing.detourBudgetFactor(400), 3, ' mid links get a moderate budget');
  assert.equal(routing.detourBudgetFactor(1200), 4.5, ' long links may swing wide');
  const padded = routing.inflateBounds({ x: 10, y: 20, width: 30, height: 40 }, 5);
  assert.deepEqual([padded.x, padded.y, padded.width, padded.height], [5, 15, 40, 50]);
});

test('avoidRoutes penalizes crossings with both horizontal and vertical existing routes', () => {
  const { routeAroundObstacles } = loadModule('packages/core/src/core/connector-routing.ts');
  const obstacles = [{ x: 180, y: -40, width: 40, height: 80 }];
  const plain = routeAroundObstacles({ x: 0, y: 0 }, { x: 400, y: 0 }, obstacles);
  assert.ok(plain && plain.some((point) => point.y < 0), ' default detour climbs above the obstacle');

  const horizontalAvoid = [[{ x: -100, y: -50 }, { x: 500, y: -50 }]];
  const aroundHorizontal = routeAroundObstacles({ x: 0, y: 0 }, { x: 400, y: 0 }, obstacles, { avoidRoutes: horizontalAvoid });
  assert.ok(aroundHorizontal && aroundHorizontal.every((point) => point.y >= 0), ' horizontal avoid route pushes the detour below');

  const verticalObstacles = [{ x: -40, y: 180, width: 80, height: 40 }];
  const verticalPlain = routeAroundObstacles({ x: 0, y: 0 }, { x: 0, y: 400 }, verticalObstacles);
  assert.ok(verticalPlain && verticalPlain.some((point) => point.x < 0), ' default vertical detour swings left');
  const verticalAvoid = [[{ x: -50, y: -100 }, { x: -50, y: 500 }]];
  const aroundVertical = routeAroundObstacles({ x: 0, y: 0 }, { x: 0, y: 400 }, verticalObstacles, { avoidRoutes: verticalAvoid });
  assert.ok(aroundVertical && aroundVertical.every((point) => point.x >= 0), ' vertical avoid route pushes the detour right');
});

test('port direction constraints suppress backward-exit loops in dense clusters', () => {
  const { routeAroundObstacles, intersectsBounds } = loadModule('packages/core/src/core/connector-routing.ts');
  const start = { x: 100, y: 100 };
  const end = { x: 220, y: 100 };
  const obstacles = [{ x: 140, y: 85, width: 20, height: 30 }];
  const loose = routeAroundObstacles(start, end, obstacles);
  assert.ok(loose && loose[1].x === start.x && loose[1].y !== start.y, ' without constraints A* exits sideways instead of along the right-facing port');

  const constrained = routeAroundObstacles(start, end, obstacles, {
    startDirection: { x: 1, y: 0 },
    endDirection: { x: 1, y: 0 },
  });
  assert.ok(constrained && constrained.length > 2, ' constrained A* finds a real forward detour');
  assert.ok(constrained[1].x > start.x && constrained[1].y === start.y, ' first segment exits along the right-facing port');
  assert.ok(constrained.at(-2).x < end.x && constrained.at(-2).y === end.y, ' last segment arrives along the left-facing target port');
  for (let index = 1; index < constrained.length; index++) {
    assert.ok(!intersectsBounds(constrained[index - 1], constrained[index], obstacles[0]), ` segment ${index} clears the obstacle`);
  }
});

test('dense routing keeps obstacle-edge lanes available after grid thinning', () => {
  const { routeAroundObstacles, intersectsBounds } = loadModule('packages/core/src/core/connector-routing.ts');
  const obstacles = [];
  for (let row = 0; row < 10; row++) {
    for (let column = 0; column < 8; column++) {
      obstacles.push({ x: 90 + column * 55, y: -120 + row * 26, width: 20, height: 8 });
    }
  }
  const points = routeAroundObstacles({ x: 0, y: 0 }, { x: 620, y: 0 }, obstacles, { maxGridNodes: 400 });
  assert.ok(points && points.length > 2, ' a dense obstacle field still has a route');
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1];
    const b = points[index];
    assert.ok(a.x === b.x || a.y === b.y, ` segment ${index} is axis aligned`);
    assert.ok(obstacles.every(bounds => !intersectsBounds(a, b, bounds)), ` segment ${index} clears every obstacle`);
  }
});

function createConnectorRuntime(options = {}) {
  const frames = [];
  let currentApp;
  class StubUI {
    constructor(props = {}) {
      this.parent = undefined;
      this.children = [];
      this.handlers = new Map();
      this.visible = true;
      this.hittable = true;
      this.editable = true;
      Object.assign(this, props);
      if (!Array.isArray(this.children)) this.children = [];
      for (const child of this.children) child.parent = this;
    }
    add(items) {
      for (const item of Array.isArray(items) ? items : [items]) {
        item.parent = this;
        item.app = currentApp;
        this.children.push(item);
      }
      return this;
    }
    on(name, handler) {
      const handlers = this.handlers.get(name) ?? [];
      handlers.push(handler);
      this.handlers.set(name, handlers);
      return this;
    }
    off(name, handler) {
      const handlers = this.handlers.get(name) ?? [];
      this.handlers.set(name, handlers.filter(item => item !== handler));
      return this;
    }
    emit(name, event = {}) {
      for (const handler of [...(this.handlers.get(name) ?? [])]) handler(event);
      return this;
    }
    getBounds() { return this.bounds; }
    getLocalPoint(point) { return { ...point }; }
    getWorldPointByLocal(point) { return { ...point }; }
    destroy() {
      this.destroyed = true;
      if (this.parent) this.parent.children = this.parent.children.filter(item => item !== this);
    }
  }
  class StubRect extends StubUI { }
  class StubPath extends StubUI { }
  class StubLinker extends StubUI {
    constructor(props = {}) {
      super(props);
      this['__'] = { path: [] };
    }
    __updatePath() {
      const resolve = (spec) => {
        if (!spec) return { x: 0, y: 0 };
        if (typeof spec.x === 'number' && typeof spec.y === 'number') return { x: spec.x, y: spec.y };
        const bounds = spec.id?.getBounds?.();
        if (bounds && spec.point) {
          const px = spec.point.type === 'percent' ? bounds.x + (spec.point.x ?? 0) * bounds.width : spec.point.x;
          const py = spec.point.type === 'percent' ? bounds.y + (spec.point.y ?? 0) * bounds.height : spec.point.y;
          return { x: px + (spec.offset?.x ?? 0), y: py + (spec.offset?.y ?? 0) };
        }
        return { x: 0, y: 0 };
      };
      const start = resolve(this.startPoint);
      const path = [1, start.x, start.y];
      for (const point of this.points ?? []) path.push(2, point.x, point.y);
      const end = resolve(this.endPoint);
      if (this.endPoint) path.push(2, end.x, end.y);
      this['__'].path = path;
    }
  }

  const app = {
    tree: new StubUI({ name: 'tree' }),
    editor: { list: [] },
    pick: () => undefined,
  };
  currentApp = app;
  app.tree.app = app;
  app.tree.getWorldPointByPage = (point) => ({
    x: point.x * (app.tree.scaleX || 1) + (app.tree.x || 0),
    y: point.y * (app.tree.scaleY || app.tree.scaleX || 1) + (app.tree.y || 0),
  });
  app.tree.getPagePoint = (point) => ({
    x: (point.x - (app.tree.x || 0)) / (app.tree.scaleX || 1),
    y: (point.y - (app.tree.y || 0)) / (app.tree.scaleY || app.tree.scaleX || 1),
  });

  const routing = loadModule('packages/core/src/core/connector-routing.ts');
  const modules = {
    routing,
    ports: loadModule('packages/core/src/core/connector-ports.ts', {
      './connector-routing': routing,
    }),
    paths: loadModule('packages/core/src/core/connector-paths.ts'),
  };
  const connector = loadModule('packages/core/src/core/connector.ts', {
    leafer: { Group: StubUI, Path: StubPath, Rect: StubRect },
    '@leafer-in/linker': { Linker: StubLinker },
    './flow-node-shape': { FLOW_BOX_SIZE_PROP: '__flowBoxSize', FLOW_SHAPE_KIND_PROP: '__flowShapeKind', getFlowShapeKind: shape => shape?.["__flowShapeKind"] },
    './connector-ports': modules.ports,
    './connector-routing': modules.routing,
    './connector-paths': modules.paths,
    '../utils/selection': loadModule('packages/core/src/utils/selection.ts'),
  }, { requestAnimationFrame: callback => options.deferredFrames ? frames.push(callback) : callback(), structuredClone });

  const makeNode = (id, x, y, width = 100, height = 100) => new StubUI({
    id,
    innerId: id,
    name: id,
    x,
    y,
    width,
    height,
    bounds: { x, y, width, height },
  });

  return { app, connector, StubUI, makeNode, frames };
}

test('connector state roundtrips and crossing dashes do not pollute document state', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0);
  const to = makeNode('to', 300, 0);
  app.tree.add([from, to]);

  const connector = new Connector(app, {
    from,
    to,
    dashPattern: [8, 6],
    getNodeId: node => node.innerId,
  });
  app.tree.add(connector);

  connector.routeCrossing = true;
  connector.wire.dashPattern = [6, 4];
  assert.equal(JSON.stringify(connector.getState().dashPattern), '[8,6]', ' temporary crossing dash stays out of state');

  const state = connector.getState();
  connector.setState({
    ...state,
    routeType: 'bezier',
    dashPattern: [2, 2],
    waypoints: [{ x: 200, y: 60 }],
  }, id => (id === 'from' ? from : to));

  const restored = connector.getState();
  assert.equal(restored.routeType, 'bezier');
  assert.equal(JSON.stringify(restored.dashPattern), '[2,2]');
  assert.equal(JSON.stringify(restored.waypoints), '[{"x":200,"y":60}]');
});

test('connector hit area is stroke-only so large detours do not steal node clicks', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0);
  const to = makeNode('to', 600, 600);
  app.tree.scaleX = 0.2;
  app.tree.add([from, to]);

  const connector = new Connector(app, {
    from,
    to,
    waypoints: [{ x: 0, y: 600 }, { x: 600, y: 600 }],
    getNodeId: node => node.innerId,
  });
  app.tree.add(connector);

  assert.equal(connector.hitArea.fill, undefined, ' hit area must not fill the enclosed route polygon');
  assert.equal(connector.hitArea.hitFill, 'none');
  assert.equal(connector.hitArea.hitStroke, 'all');
  assert.ok(connector.hitArea.strokeWidth >= 60, ' widens the stroke band at low zoom so wires remain clickable');
  assert.equal(JSON.stringify(connector.hitArea.path), JSON.stringify(connector.wire['__'].path));
});

test('applying document connector settings restores the workbench route type', async () => {
  const drawingSettings = loadModule('packages/core/src/core/drawing-settings.ts');
  const connectorRouting = loadModule('packages/core/src/core/connector-routing.ts');
  const connectorPorts = loadModule('packages/core/src/core/connector-ports.ts', {
    './connector-routing': connectorRouting,
  });
  const workbench = loadModule('packages/core/src/core/connector-workbench-settings.ts', {
    './drawing-settings': drawingSettings,
    './connector-ports': connectorPorts,
  }, { localStorage: { getItem: () => null } });

  await workbench.applyConnectorWorkbenchSettings({
    commands: { has: () => false, execute() { } },
  }, { connectorRouteType: 'bezier' });

  assert.equal(workbench.getConnectorWorkbenchSettings().connectorRouteType, 'bezier');
});

test('document settings take precedence over cached workbench settings', () => {
  const drawingSettings = loadModule('packages/core/src/core/drawing-settings.ts');
  const connectorRouting = loadModule('packages/core/src/core/connector-routing.ts');
  const connectorPorts = loadModule('packages/core/src/core/connector-ports.ts', {
    './connector-routing': connectorRouting,
  });
  const workbench = loadModule('packages/core/src/core/connector-workbench-settings.ts', {
    './drawing-settings': drawingSettings,
    './connector-ports': connectorPorts,
  }, { localStorage: { getItem: () => null } });
  const editor = {
    document: {
      snapshot: () => ({
        settings: {
          connectorRouteType: 'arc',
          connectorPortGridStep: 0.1,
          connectorFlowAnimation: { enabled: true, speed: 2, scope: 'selected', direction: 'reverse' },
        },
      }),
    },
  };

  const settings = workbench.getConnectorWorkbenchSettings(editor);
  assert.equal(settings.connectorRouteType, 'arc');
  assert.equal(settings.connectorPortGridStep, 0.1);
  assert.equal(settings.connectorFlowAnimation.enabled, true);
  assert.equal(settings.connectorFlowAnimation.direction, 'reverse');

  workbench.syncConnectorWorkbenchModules(settings);
  assert.equal(drawingSettings.getConnectorRouteType(), 'arc');
  assert.equal(connectorPorts.getConnectorPortGridStep(), 0.1);
});

test('dragging an endpoint to a node keeps the port as a preferred hint and excludes connector handles from obstacles', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0);
  const to = makeNode('to', 300, 0);
  const third = makeNode('third', 600, 0);
  app.tree.add([from, to, third]);

  const connector = new Connector(app, { from, to, getNodeId: node => node.innerId });
  app.tree.add(connector);
  connector.setWaypoints([{ x: 150, y: 40 }]);
  const obstacleXs = connector.getRoutingObstacles(connector.getSharedRoutingData()).map(bounds => bounds.x);
  assert.equal(JSON.stringify(obstacleXs), '[600]', ' only the third node is an obstacle; connector handles are skipped');

  connector.updateDraggedEndpoint('to', { x: 650, y: 80 });
  const state = connector.getState();
  assert.equal(state.toId, 'third');
  assert.equal(state.opt2.side, 'auto');
  assert.equal(state.opt2.preferred.side, 'bottom');
});

test('endpoint drag keeps page coordinates for snapping and converts only for picking', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  app.tree.scaleX = 2;
  app.tree.scaleY = 2;
  app.tree.x = 10;
  app.tree.y = 20;
  app.tree.getWorldPointByPage = point => ({
    x: point.x * app.tree.scaleX + app.tree.x,
    y: point.y * app.tree.scaleY + app.tree.y,
  });
  const from = makeNode('from', 0, 0);
  const to = makeNode('to', 300, 0);
  const third = makeNode('third', 600, 0);
  app.tree.add([from, to, third]);

  const connector = new Connector(app, { from, to, getNodeId: node => node.innerId });
  app.tree.add(connector);

  let pickedPoint;
  app.pick = point => {
    pickedPoint = point;
    return undefined;
  };
  connector.updateDraggedEndpoint('to', { x: 650, y: 80 });
  assert.deepEqual(
    pickedPoint,
    { x: 1310, y: 180 },
    ' only app.pick sees viewport-space coordinates',
  );
  const state = connector.getState();
  assert.equal(state.toId, 'third', ' page point is used directly for node snapping');
  assert.equal(state.opt2.preferred.side, 'bottom');
});

test('endpoint snapping prefers nested nodes inside containers', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0);
  const container = makeNode('container', 500, 0, 300, 200);
  const child = makeNode('nested', 600, 40, 80, 40);
  container.add(child);
  app.tree.add([from, container]);

  const connector = new Connector(app, { from, to: container, getNodeId: node => node.innerId });
  app.tree.add(connector);

  app.pick = () => ({ target: child });
  connector.updateDraggedEndpoint('to', { x: 620, y: 55 });
  assert.equal(connector.getState().toId, 'nested', ' direct hit binds the nested node');

  app.pick = () => undefined;
  connector.updateDraggedEndpoint('to', { x: 630, y: 60 });
  assert.equal(connector.getState().toId, 'nested', ' nearby snap binds the nested node');
});

test('routing obstacle lookup queries nearby cells and keeps oversized nodes', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0);
  const to = makeNode('to', 300, 0);
  const near = makeNode('near', 150, 20, 40, 40);
  const far = makeNode('far', 5000, 0, 40, 40);
  const oversized = makeNode('oversized', 3000, -1000, 8000, 2000);
  app.tree.add([from, to, near, far, oversized]);

  const connector = new Connector(app, { from, to, getNodeId: node => node.innerId });
  app.tree.add(connector);
  const data = connector.getSharedRoutingData();

  const localXs = connector.getRoutingObstacles(data, { x: 100, y: -40, width: 200, height: 120 })
    .map(bounds => bounds.x);
  assert.ok(localXs.includes(150), 'nearby obstacle is indexed');
  assert.equal(localXs.includes(5000), false, 'distant obstacle is excluded from the corridor');
  assert.ok(localXs.includes(3000), 'oversized obstacle is always considered');

  const allXs = connector.getRoutingObstacles(data).map(bounds => bounds.x);
  assert.ok(allXs.includes(5000), 'unbounded lookup still sees every obstacle');
});

test('waypoint handles follow selection, commit on drag end, and drop degenerate points', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0);
  const to = makeNode('to', 300, 0);
  app.tree.add([from, to]);

  let commits = 0;
  const connector = new Connector(app, {
    from,
    to,
    onEndpointEditEnd: () => { commits++; },
    getNodeId: node => node.innerId,
  });
  app.tree.add(connector);

  connector.setEndpointHandlesVisible(true);
  connector.setWaypoints([{ x: 150, y: 40 }, { x: 200, y: 60 }]);
  assert.equal(connector.waypointHandles.length, 2);
  assert.ok(connector.waypointHandles.every(handle => handle.visible && handle.hittable));

  const handle = connector.waypointHandles[0];
  const handleRadius = handle.width / 2;
  handle.emit('drag', { target: { x: 150 - handleRadius, y: 160 - handleRadius } });
  const dragged = connector.getWaypoints()[0];
  assert.equal(dragged.x, 150);
  assert.equal(dragged.y, 160);
  handle.emit('drag.end');
  assert.equal(commits, 1);

  connector.setWaypoints([{ x: 150, y: 40 }, { x: 200, y: 40.5 }, { x: 250, y: 40 }]);
  assert.equal(connector.getWaypoints().length, 2, ' collinear waypoints are removed');
});

test('connectors nested in groups can be found from their labels', () => {
  const { app, connector: { Connector }, StubUI } = createConnectorRuntime();
  const labels = loadModule('packages/core/src/core/connector-labels.ts', {
    './connector': { Connector },
    './connector-paths': loadModule('packages/core/src/core/connector-paths.ts'),
  });

  const connector = new Connector(app, { fromPoint: { x: 0, y: 0 }, toPoint: { x: 100, y: 0 } });
  connector.innerId = 'edge-1';
  const label = new StubUI({ name: '连接线标签', __connectorLabelFor: 'edge-1' });
  const group = new StubUI({ name: 'group' });
  app.tree.add(group);
  group.add([connector, label]);

  assert.equal(labels.findSelectedConnector([label], app), connector);
});

test('programmatic connections stay auto so the runtime can score the best ports', () => {
  const { document, commands } = createDocumentRuntime();
  commands.insertNode({
    id: 'a', type: 'Rect', version: 1,
    data: { x: 0, y: 0, width: 100, height: 60 }, children: [],
  });
  commands.insertNode({
    id: 'b', type: 'Rect', version: 1,
    data: { x: 400, y: 100, width: 100, height: 60 }, children: [],
  });

  const edgeId = commands.connectNodes('a', 'b');
  const edge = document.snapshot().edges.find(item => item.id === edgeId);
  assert.equal(edge.from.port.side, 'auto', ' document-time endpoints must not be frozen');
  assert.equal(edge.to.port.side, 'auto', ' runtime re-scores against rendered bounds and existing routes');
});

test('connector destroy detaches endpoint listeners and suppresses late updates', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0);
  const to = makeNode('to', 300, 0);
  app.tree.add([from, to]);

  const connector = new Connector(app, { from, to, getNodeId: node => node.innerId });
  app.tree.add(connector);
  const moveHandlers = (from.handlers.get('move') || []).length;
  assert.ok(moveHandlers > 0, 'endpoint listener is bound while connector is alive');

  connector.destroy();
  assert.equal(connector.destroyed, true);
  assert.equal((from.handlers.get('move') || []).length, 0, 'endpoint listener removed on destroy');
  assert.equal((to.handlers.get('move') || []).length, 0, 'endpoint listener removed on destroy');

  // A late update on a destroyed connector must be a no-op (no throw, no state churn).
  connector.invalidate();
  assert.equal(connector.destroyed, true);
});

test('multiple endpoint drag updates coalesce into one animation frame', () => {
  const { app, connector: { Connector }, makeNode, frames } = createConnectorRuntime({ deferredFrames: true });
  const from = makeNode('from', 0, 0);
  const to = makeNode('to', 300, 0);
  app.tree.add([from, to]);
  const first = new Connector(app, { from, to, getNodeId: node => node.innerId });
  const second = new Connector(app, { from, to, getNodeId: node => node.innerId });
  app.tree.add([first, second]);

  from.emit('drag');
  to.emit('drag');
  from.emit('move');
  assert.equal(frames.length, 1, 'all connectors share a single scheduled frame');
  frames.shift()();
  assert.equal(frames.length, 0);
  assert.ok(first.getRoutePoints().length >= 2);
  assert.ok(second.getRoutePoints().length >= 2);
});

test('pageToWorld follows the tree transform', () => {
  const { app, connector: { pageToWorld } } = createConnectorRuntime();
  const tree = app.tree;
  tree.scaleX = 0.7;
  tree.scaleY = 0.7;
  tree.x = 192;
  tree.y = 120;
  const world = pageToWorld(app, { x: 290, y: 255 });
  assert.ok(Math.abs(world.x - 395) < 1e-6);
  assert.ok(Math.abs(world.y - 298.5) < 1e-6);
  assert.equal(JSON.stringify(pageToWorld(undefined, { x: 1, y: 2 })), JSON.stringify({ x: 0, y: 0 }));
});

test('manual connector drawing picks nodes at the pointer after canvas zoom', () => {
  const { app, connector: connectorModule, makeNode } = createConnectorRuntime();
  const { DrawBase } = loadModule('packages/core/src/tools/draw-base.ts', {
    leafer: { PointerEvent: { DOWN: 'down', MOVE: 'move', UP: 'up' } },
    '../core/connector': connectorModule,
  });
  const { DrawArrow } = loadModule('packages/core/src/tools/draw-arrow.ts', {
    leafer: { PointerEvent: { DOWN: 'down', MOVE: 'move', UP: 'up' } },
    '../core/connector': connectorModule,
    '../core/drawing-settings': { getConnectorRouteType: () => 'orthogonal' },
    '../core/whiteboard-palette': { WHITEBOARD: { connectorStroke: '#94a3b8', connectorStrokeWidth: 1.5 } },
    './draw-base': { DrawBase },
  });

  app.tree.scaleX = 2;
  app.tree.scaleY = 2;
  app.tree.x = 100;
  app.tree.y = 50;
  app.tree.getWorldPointByPage = point => ({
    x: point.x * app.tree.scaleX + app.tree.x,
    y: point.y * app.tree.scaleY + app.tree.y,
  });
  const editor = {
    app,
    editor: { list: [], target: undefined },
    document: { snapshot: () => ({ settings: { connectorRouteType: 'orthogonal' } }) },
  };
  app.editor = editor.editor;
  app.on = () => {};
  app.off = () => {};

  const from = makeNode('from', 0, 0);
  const to = makeNode('to', 300, 0);
  for (const node of [from, to]) {
    const docBounds = node.bounds;
    node.getBounds = (_type, relative) => relative === 'world'
      ? {
        x: docBounds.x * 2 + 100,
        y: docBounds.y * 2 + 50,
        width: docBounds.width * 2,
        height: docBounds.height * 2,
      }
      : docBounds;
  }
  app.tree.add([from, to]);
  let pickedPoint;
  app.pick = point => {
    pickedPoint = point;
    for (const node of [from, to]) {
      const bounds = node.getBounds('box', 'world');
      if (
        point.x >= bounds.x && point.x <= bounds.x + bounds.width
        && point.y >= bounds.y && point.y <= bounds.y + bounds.height
      ) {
        return { target: node };
      }
    }
    return undefined;
  };

  const arrow = new DrawArrow();
  arrow.init(editor);
  arrow.onDown({ getPagePoint: () => ({ x: 20, y: 20 }) });
  assert.deepEqual(pickedPoint, { x: 140, y: 90 }, ' pick receives the viewport point');
  const connector = arrow.element;

  arrow.onUp({ getPagePoint: () => ({ x: 340, y: 20 }), altKey: false });
  assert.equal(connector.getState().fromId, 'from', ' pointer-down hits the node under the cursor');
  assert.equal(connector.getState().toId, 'to', ' pointer-up hits the target after zoom');
});

test('facing stacked nodes connect at their centers instead of an off-center grid point', () => {
  const { app, connector: { Connector }, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0, 200, 60);
  const to = makeNode('to', 0, 90, 200, 60);
  app.tree.add([from, to]);
  const connector = new Connector(app, { from, to, getNodeId: node => node.innerId });
  const endpoints = connector.resolveEndpoints();
  assert.equal(endpoints.from.side, 'bottom');
  assert.equal(endpoints.to.side, 'top');
  assert.equal(endpoints.from.percent, 0.5);
  assert.equal(endpoints.to.percent, 0.5);
  assert.equal(endpoints.from.linkPoint.x, 100);
  assert.equal(endpoints.to.linkPoint.x, 100);
});

test('endpoint internal children do not block the direct connector corridor', () => {
  const { app, connector: { Connector }, StubUI, makeNode } = createConnectorRuntime();
  const from = makeNode('from', 0, 0, 200, 60);
  const to = makeNode('to', 0, 90, 200, 60);
  // Text / render children sit up to the box edges; inflated by the obstacle
  // margin they would otherwise push the connector out to the right side.
  from.add(new StubUI({ name: 'text', bounds: { x: 10, y: 10, width: 180, height: 50 } }));
  to.add(new StubUI({ name: 'text', bounds: { x: 10, y: 90, width: 180, height: 50 } }));
  app.tree.add([from, to]);
  const connector = new Connector(app, { from, to, padding: 0, getNodeId: node => node.innerId });
  const endpoints = connector.resolveEndpoints();
  assert.equal(endpoints.from.side, 'bottom');
  assert.equal(endpoints.to.side, 'top');
  assert.equal(endpoints.from.linkPoint.x, 100);
  assert.equal(endpoints.to.linkPoint.x, 100);
});

test('A* shifts to a parallel channel lane instead of overlapping an existing wire', () => {
  const { routeAroundObstacles, countRouteConflicts } = loadModule('packages/core/src/core/connector-routing.ts');
  const existing = [{ x: 100, y: 0 }, { x: 500, y: 0 }];
  const candidate = routeAroundObstacles(
    { x: 100, y: 0 },
    { x: 500, y: 0 },
    [],
    { avoidRoutes: [existing] },
  );
  assert.ok(candidate && candidate.length >= 2);
  assert.equal(countRouteConflicts([existing, candidate]), 0, ' no crossing or collinear overlap');
});

test('shared port trunks are allowed while mid-route overlaps are still avoided', () => {
  const { countRouteConflicts } = loadModule('packages/core/src/core/connector-routing.ts');
  const shared = [
    [{ x: 100, y: 30 }, { x: 128, y: 30 }, { x: 128, y: 200 }],
    [{ x: 100, y: 30 }, { x: 128, y: 30 }, { x: 200, y: 30 }, { x: 200, y: 200 }],
  ];
  assert.equal(countRouteConflicts(shared), 0, ' overlapping trunk near the shared port is not a conflict');
  const middle = [
    [{ x: 100, y: 30 }, { x: 300, y: 30 }],
    [{ x: 100, y: 30 }, { x: 300, y: 30 }],
  ];
  assert.ok(countRouteConflicts(middle) > 0, ' long mid-route overlap still counts');
});

test('connectors in one routing batch pick source ports by target direction', () => {
  const { countRouteConflicts } = loadModule('packages/core/src/core/connector-routing.ts');
  const { app, connector: { Connector, syncConnectors }, makeNode } = createConnectorRuntime();
  const a = makeNode('a', 0, 0, 100, 60);
  const b = makeNode('b', 300, 0, 100, 60);
  const c = makeNode('c', 300, 120, 100, 60);
  app.tree.add([a, b, c]);
  const c1 = new Connector(app, { from: a, to: b, getNodeId: node => node.innerId });
  const c2 = new Connector(app, { from: a, to: c, getNodeId: node => node.innerId });
  app.tree.add([c1, c2]);
  syncConnectors(app);
  const e1 = c1.getLastEndpoints();
  const e2 = c2.getLastEndpoints();
  assert.ok(e1 && e2);
  assert.equal(e1.from.side, 'right');
  assert.equal(e2.from.side, 'right');
  assert.ok(e1.from.percent <= e2.from.percent, ' source ports follow each target direction');
});

test('refineConnectorRoutes stays bounded on large canvases', () => {
  const { countRouteConflicts } = loadModule('packages/core/src/core/connector-routing.ts');
  const { app, connector: { Connector, refineConnectorRoutes }, makeNode } = createConnectorRuntime();
  const tl = makeNode('tl', 0, 0, 100, 60);
  const tr = makeNode('tr', 300, 0, 100, 60);
  const bl = makeNode('bl', 0, 260, 100, 60);
  const br = makeNode('br', 300, 260, 100, 60);
  app.tree.add([tl, tr, bl, br]);
  const first = new Connector(app, { from: tl, to: br, getNodeId: node => node.innerId });
  const second = new Connector(app, { from: tr, to: bl, getNodeId: node => node.innerId });
  app.tree.add([first, second]);
  const count = refineConnectorRoutes(app, { affectedNodes: [tl, tr, bl, br] });
  assert.equal(count, 2);
  assert.equal(refineConnectorRoutes(app, { maxConnectors: 1 }), 0, ' global reflow is capped');
});

test('connectors route around a closely spaced middle element instead of crossing it', () => {
  const { routeCrossesObstacles } = loadModule('packages/core/src/core/connector-routing.ts');
  const { app, connector: { Connector, syncConnectors }, makeNode } = createConnectorRuntime();
  // MIN_NODE_GAP = 28: the port escape padding must not land on the neighbor.
  const a = makeNode('a', 0, 0, 100, 60);
  const b = makeNode('b', 128, 0, 100, 60);
  const c = makeNode('c', 256, 0, 100, 60);
  app.tree.add([a, b, c]);
  const connector = new Connector(app, { from: a, to: c, getNodeId: node => node.innerId });
  app.tree.add([connector]);
  syncConnectors(app);
  const endpoints = connector.getLastEndpoints();
  assert.ok(endpoints && endpoints.from.paddingPoint.x < b.bounds.x, ' port escape stays outside the neighbor');
  const points = connector.getRoutePoints();
  assert.ok(!routeCrossesObstacles(points, [b.bounds]), ' route avoids the middle element');
  assert.equal(connector.isCrossingObstacles(), false, ' no crossing dash marker');
});

test('staggered dense nodes relax port normals before crossing an element', () => {
  const { routeCrossesObstacles } = loadModule('packages/core/src/core/connector-routing.ts');
  const { app, connector: { Connector, syncConnectors }, makeNode } = createConnectorRuntime();
  const a = makeNode('a', 0, 0, 100, 60);
  const b = makeNode('b', 128, 20, 100, 60);
  const c = makeNode('c', 256, 0, 100, 60);
  app.tree.add([a, b, c]);
  const connector = new Connector(app, { from: a, to: c, getNodeId: node => node.innerId });
  app.tree.add([connector]);
  syncConnectors(app);
  assert.ok(!routeCrossesObstacles(connector.getRoutePoints(), [b.bounds]), ' route avoids the staggered middle element');
  assert.equal(connector.isCrossingObstacles(), false, ' no crossing dash marker');
});

test('destroying a node and its connector clears cached routing obstacles and ghost wires', () => {
  const { app, connector: { Connector, syncConnectors }, makeNode } = createConnectorRuntime();
  const a = makeNode('a', 0, 0, 100, 60);
  const b = makeNode('b', 200, 0, 100, 60);
  const c = makeNode('c', 400, 0, 100, 60);
  app.tree.add([a, b, c]);
  const ab = new Connector(app, { from: a, to: b, getNodeId: node => node.innerId });
  const bc = new Connector(app, { from: b, to: c, getNodeId: node => node.innerId });
  app.tree.add([ab, bc]);
  syncConnectors(app);
  assert.equal(JSON.stringify(bc.getSharedRoutingData().nodes.map(entry => entry.node.id)), '["a","b","c"]');
  assert.equal(bc.getSharedRoutingData().routes.length, 2);

  b.destroy();
  ab.destroy();
  const shared = bc.getSharedRoutingData();
  assert.equal(JSON.stringify(shared.nodes.map(entry => entry.node.id)), '["a","c"]', ' deleted node is no longer a routing obstacle');
  assert.equal(shared.routes.length, 1, ' deleted connector is no longer a ghost wire to avoid');
});

test('dynamic emphasis highlights the connected lineage and keeps connectors quiet by default', () => {
  const emphasis = loadModule('packages/core/src/core/connector-emphasis.ts', {
    './connector': { Connector: function Connector() { } },
  });
  const edges = [
    { id: 'e1', from: { nodeId: 'a' }, to: { nodeId: 'b' } },
    { id: 'e2', from: { nodeId: 'b' }, to: { nodeId: 'c' } },
    { id: 'e3', from: { nodeId: 'c' }, to: { nodeId: 'd' } },
  ];
  const byNode = new Map([
    ['a', ['e1']], ['b', ['e1', 'e2']], ['c', ['e2', 'e3']], ['d', ['e3']],
  ]);
  const index = {
    getEdgeIdsForNode: id => byNode.get(id) ?? [],
    getEdge: id => edges.find(edge => edge.id === id),
  };
  const makeElement = id => ({ id, tag: id === 'internal' ? 'SimulateElement' : 'Rect', opacity: 1, children: [] });
  const app = { tree: { children: ['a', 'b', 'c', 'd', 'e1', 'e2', 'e3', 'internal'].map(makeElement) } };
  const renderer = { getId: element => element.id };
  const byId = id => app.tree.children.find(element => element.id === id);

  assert.deepEqual([...emphasis.computeLineage(index, 'b', 1).nodes].sort(), ['a', 'b', 'c']);
  assert.deepEqual([...emphasis.computeLineage(index, 'b', 1).edges].sort(), ['e1', 'e2']);

  emphasis.applyConnectorEmphasis(app, renderer, index, { focusId: 'b', maxDepth: 1 });
  assert.equal(byId('internal').opacity, 1, ' internal Leafer editor helpers are never faded');
  assert.equal(byId('a').opacity, 1);
  assert.equal(byId('e1').opacity, emphasis.EMPHASIS_OPACITY.focusConnector);
  assert.equal(byId('d').opacity, emphasis.EMPHASIS_OPACITY.unfocusedNode);
  assert.equal(byId('e3').opacity, emphasis.EMPHASIS_OPACITY.unfocusedConnector);

  emphasis.applyConnectorEmphasis(app, renderer, index, {});
  assert.equal(byId('a').opacity, 1);
  assert.equal(byId('e1').opacity, emphasis.EMPHASIS_OPACITY.idleConnector);
  assert.equal(byId('e3').opacity, emphasis.EMPHASIS_OPACITY.idleConnector);

  emphasis.applyConnectorEmphasis(app, renderer, index, { mode: 'all' });
  assert.equal(byId('e3').opacity, 1);
});

test('emphasis unions lineages of multiple selected elements', () => {
  const emphasis = loadModule('packages/core/src/core/connector-emphasis.ts', {
    './connector': { Connector: function Connector() { } },
  });
  const edges = [
    { id: 'e1', from: { nodeId: 'a' }, to: { nodeId: 'b' } },
    { id: 'e2', from: { nodeId: 'b' }, to: { nodeId: 'c' } },
    { id: 'e3', from: { nodeId: 'c' }, to: { nodeId: 'd' } },
  ];
  const byNode = new Map([
    ['a', ['e1']], ['b', ['e1', 'e2']], ['c', ['e2', 'e3']], ['d', ['e3']],
  ]);
  const index = {
    getEdgeIdsForNode: id => byNode.get(id) ?? [],
    getEdge: id => edges.find(edge => edge.id === id),
  };
  const makeElement = id => ({ id, tag: 'Rect', opacity: 1, children: [] });
  const app = { tree: { children: ['a', 'b', 'c', 'd', 'e1', 'e2', 'e3'].map(makeElement) } };
  const renderer = { getId: element => element.id };
  const byId = id => app.tree.children.find(element => element.id === id);

  const lineage = emphasis.computeLineage(index, ['a', 'd'], 2);
  assert.deepEqual([...lineage.nodes].sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual([...lineage.edges].sort(), ['e1', 'e2', 'e3']);

  emphasis.applyConnectorEmphasis(app, renderer, index, { focusIds: ['a', 'd'], maxDepth: 2 });
  for (const id of ['a', 'b', 'c', 'd']) {
    assert.equal(byId(id).opacity, emphasis.EMPHASIS_OPACITY.focusNode, `${id} stays highlighted`);
  }
  for (const id of ['e1', 'e2', 'e3']) {
    assert.equal(byId(id).opacity, emphasis.EMPHASIS_OPACITY.focusConnector, `${id} stays highlighted`);
  }
});

test('connector sync version stays idle across stable frames until topology changes', () => {
  const { app, connector } = createConnectorRuntime();
  assert.equal(connector.hasPendingConnectorSync(), true);
  connector.syncConnectors(app);
  assert.equal(connector.hasPendingConnectorSync(), false, ' a completed sync settles the dirty version');
  connector.invalidateConnectorRouting(app);
  assert.equal(connector.hasPendingConnectorSync(), true, ' topology change marks routing dirty again');
  connector.syncConnectors(app);
  assert.equal(connector.hasPendingConnectorSync(), false);
});

test('emphasis applies only to document runtimes and accent-strokes focused lineage wires', () => {
  const emphasis = loadModule('packages/core/src/core/connector-emphasis.ts', {
    './connector': { Connector: function Connector() { } },
    './whiteboard-palette': { WHITEBOARD: { accent: '#4f46e5', connectorStrokeWidth: 1.5 } },
    '../utils/selection': { isInternalEditorElement: node => node.tag === 'SimulateElement' },
  });
  const whiteboard = loadModule('packages/core/src/core/whiteboard-palette.ts');
  const edges = [
    { id: 'e1', from: { nodeId: 'a' }, to: { nodeId: 'b' } },
    { id: 'e2', from: { nodeId: 'c' }, to: { nodeId: 'd' } },
  ];
  const index = {
    getEdgeIdsForNode: id => (id === 'a' || id === 'b' ? ['e1'] : id === 'c' || id === 'd' ? ['e2'] : []),
    getEdge: id => edges.find(edge => edge.id === id),
    getNode: id => (id === 'label-e1' ? { node: { label: { edgeId: 'e1' } } } : undefined),
  };
  const makeNode = (id, extras = {}) => ({ id, tag: 'Group', opacity: 1, children: [{ id: `${id}-visual`, opacity: 1, strokeWidth: 1.9 }], ...extras });
  const makeConnector = id => ({
    id, tag: 'Connector', opacity: 1, children: [],
    wire: { stroke: '#1f1d1a', strokeWidth: 1.25 },
  });
  const a = makeNode('a');
  const b = makeNode('b');
  const c = makeNode('c');
  const e1 = makeConnector('e1');
  const e2 = makeConnector('e2');
  const label = makeNode('label-e1');
  const app = { tree: { children: [a, b, c, e1, e2, label] } };
  const renderer = {
    getId: element => element.id,
    getDocumentChildren: element => element.documentChildren ?? [],
  };
  const byId = id => app.tree.children.find(element => element.id === id);

  emphasis.applyConnectorEmphasis(app, renderer, index, { focusId: 'a' });
  assert.equal(a.opacity, 1, ' focused node stays solid');
  assert.equal(a.children[0].opacity, 1, ' visual sub-elements never inherit a second opacity factor');
  assert.equal(c.opacity, emphasis.EMPHASIS_OPACITY.unfocusedNode, ' unrelated node fades');
  assert.equal(c.children[0].opacity, 1, ' visual sub-elements of faded nodes stay at authored opacity');
  assert.equal(e1.opacity, emphasis.EMPHASIS_OPACITY.focusConnector);
  assert.equal(e1.wire.stroke, whiteboard.WHITEBOARD.accent, ' focused wire switches to accent ink');
  assert.equal(e1.wire.strokeWidth, emphasis.FOCUS_CONNECTOR_STROKE_WIDTH ?? 2.25);
  assert.equal(e2.opacity, emphasis.EMPHASIS_OPACITY.unfocusedConnector);
  assert.equal(e2.wire.stroke, '#1f1d1a', ' unfocused wire keeps its authored stroke');
  assert.equal(label.opacity, emphasis.EMPHASIS_OPACITY.focusNode, ' connector label follows its edge lineage');

  emphasis.clearConnectorEmphasis(app);
  assert.equal(c.opacity, 1, ' clear restores authored opacity');
  assert.equal(e1.wire.stroke, '#1f1d1a', ' clear restores authored wire stroke');
  assert.equal(e1.wire.strokeWidth, 1.25, ' clear restores authored wire width');

  assert.deepEqual([...emphasis.computeLineage(index, 'e1').nodes].sort(), ['a', 'b'], ' hovering a connector highlights both endpoints');
  assert.deepEqual([...emphasis.computeLineage(index, 'e1').edges], ['e1']);
  assert.deepEqual([...emphasis.computeLineage(index, 'label-e1').edges], ['e1'], ' selecting a connector label focuses its wire');
});

test('modern tokens give cards elevation and quiet slate connectors', () => {
  const { WHITEBOARD } = loadModule('packages/core/src/core/whiteboard-palette.ts');
  assert.ok(WHITEBOARD.nodeShadow && WHITEBOARD.nodeShadow.blur >= 8,
    ' cards carry layered elevation instead of heavy outlines');
  assert.equal(WHITEBOARD.paper, '#ffffff', ' cards use cool white surface');
  assert.equal(WHITEBOARD.connectorStroke, '#94a3b8', ' connectors stay quiet slate');
  assert.equal(WHITEBOARD.accent, '#4f46e5', ' indigo is the single modern accent');
  assert.ok(WHITEBOARD.cornerRadius >= 10, ' cards use generous modern rounding');
});
