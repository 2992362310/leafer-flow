import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './runtime-helpers.mjs';

test('connector orthogonal routing avoids multiple obstacles and handles blocked endpoints', () => {
  const { routeAroundObstacles, intersectsBounds } = loadModule('packages/core/src/core/connector-routing.ts');
  const obstacles = [
    { x: 70, y: -30, width: 40, height: 60 },
    { x: 150, y: -60, width: 40, height: 90 },
  ];
  const points = routeAroundObstacles({ x: 0, y: 0 }, { x: 260, y: 0 }, obstacles);
  assert.ok(points && points.length > 2);
  for (let index = 1; index < points.length; index++) {
    assert.ok(points[index - 1].x === points[index].x || points[index - 1].y === points[index].y);
    assert.ok(obstacles.every(bounds => !intersectsBounds(points[index - 1], points[index], bounds)));
  }
  assert.ok(
    routeAroundObstacles({ x: 80, y: 0 }, { x: 260, y: 0 }, obstacles),
    ' an endpoint overlapping an obstacle can still escape',
  );
});

test('auto port anchoring follows the target and allows sharing one connection point', () => {
  const { chooseAutoPort } = loadModule('packages/core/src/core/connector-ports.ts');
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
