import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, loadAgentTools, createAgentService } from './runtime-helpers.mjs';

const selection = loadModule('packages/core/src/utils/selection.ts');
const { checkRenderedCanvas, runScreenshotCheck } = loadModule(
  'packages/builtin-plugins/src/builtin/plugins/agent/screenshot-check.ts',
  { '@leafer-flow/core/utils/selection': selection },
);

function makeElement(id, x, y, width, height, extra = {}) {
  return {
    id,
    tag: 'Rect',
    visible: true,
    parent: null,
    children: [],
    getBounds: () => ({ x, y, width, height }),
    ...extra,
  };
}

function makeEditor(children, exportImpl, nodeIds, canvasBounds) {
  return {
    app: {
      canvas: canvasBounds ? { bounds: canvasBounds } : undefined,
      tree: {
        children,
        ...(exportImpl ? { export: exportImpl } : {}),
      },
    },
    document: {
      snapshot: () => ({ id: 'doc-shot' }),
      getNode: (id) => (!nodeIds || nodeIds.includes(id) ? { id } : undefined),
    },
    renderer: { getId: (element) => element.id },
  };
}

test('screenshot check reports empty canvas and invalid bounds', () => {
  const empty = checkRenderedCanvas(makeEditor([]));
  assert.equal(empty.checked, 0);
  assert.equal(empty.issues.map((issue) => issue.code).join(','), 'empty_canvas');
  assert.equal(empty.issues[0].severity, 'error');

  const broken = makeEditor([
    makeElement('bad', Number.NaN, 0, 100, 50),
    makeElement('far', 2_000_000, 0, 100, 50),
  ]);
  const result = checkRenderedCanvas(broken);
  assert.equal(result.checked, 0);
  assert.equal(result.issues.length, 2);
  assert.equal(result.issues.map((issue) => issue.code).join(','), 'invalid_bounds,empty_canvas');
  assert.equal(result.issues.find((issue) => issue.code === 'invalid_bounds').ids.join(','), 'bad,far');
});

test('screenshot check detects significant overlap but ignores containers and their children', () => {
  const parent = makeElement('group', 0, 0, 400, 400);
  const child = makeElement('child', 10, 10, 80, 40);
  parent.children.push(child);
  child.parent = parent;
  const separate = makeElement('separate', 500, 0, 80, 40);
  const overlapping = makeElement('overlap', 520, 10, 80, 40);
  const result = checkRenderedCanvas(makeEditor([parent, child, separate, overlapping]));
  assert.equal(result.checked, 4);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].code, 'overlap');
  assert.equal(result.issues[0].severity, 'error');
  assert.equal(result.issues[0].ids.join(','), 'separate,overlap');
  assert.match(result.issues[0].message, /重叠/);
});

test('screenshot check detects small node overlaps and ignores connector bounding boxes', () => {
  const a = makeElement('a', 0, 0, 100, 60);
  const b = makeElement('b', 20, 56, 100, 60); // 4px overlap ~ 6.7%
  const wire = makeElement('wire', 10, 10, 120, 120); // connector-like, no document node
  const result = checkRenderedCanvas(makeEditor([a, b, wire], undefined, ['a', 'b']));
  assert.equal(result.checked, 2, 'overlap checks cover document nodes only');
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].code, 'overlap');
  assert.equal(result.issues[0].severity, 'error');
  assert.equal(result.issues[0].ids.join(','), 'a,b');
});

test('screenshot check flags tight horizontal and vertical spacing as errors', () => {
  const horizontal = checkRenderedCanvas(makeEditor([
    makeElement('a', 0, 0, 100, 60),
    makeElement('b', 112, 0, 100, 60), // 12px horizontal gap
  ]));
  assert.equal(horizontal.issues.length, 1);
  assert.equal(horizontal.issues[0].code, 'tight_spacing');
  assert.equal(horizontal.issues[0].severity, 'error');
  assert.match(horizontal.issues[0].message, /横向间距仅 12px/);
  assert.match(horizontal.issues[0].suggestion, /fix_layout/);

  const vertical = checkRenderedCanvas(makeEditor([
    makeElement('a', 0, 0, 100, 60),
    makeElement('c', 0, 72, 100, 60), // 12px vertical gap
  ]));
  assert.equal(vertical.issues.length, 1);
  assert.equal(vertical.issues[0].code, 'tight_spacing');
  assert.match(vertical.issues[0].message, /纵向间距仅 12px/);
});

test('screenshot check captures viewport PNG, samples pixels and keeps base64 out of the report', async () => {
  const calls = [];
  let sampledPixels = 0;
  const editor = makeEditor([makeElement('a', 0, 0, 100, 60), makeElement('b', 200, 0, 100, 60)], async (_format, options) => {
    calls.push(options);
    options.onCanvas({
      pixelWidth: 200,
      pixelHeight: 100,
      context: {
        getImageData: (_x, y, w, h) => {
          sampledPixels += w * h;
          const data = new Uint8ClampedArray(w * h * 4).fill(255);
          if (y === 0) {
            for (let index = 0; index < Math.min(100, w); index++) {
              data[index * 4] = 10;
              data[index * 4 + 1] = 20;
              data[index * 4 + 2] = 30;
            }
          }
          return { data };
        },
      },
    });
    return { data: 'data:image/png;base64,AAAA', width: 200, height: 100 };
  });
  const { report, capture } = await runScreenshotCheck(editor);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].screenshot, true);
  assert.equal(calls[0].scale, 1);
  assert.equal(calls[0].pixelRatio, 2, 'exports crisp 2x pixels instead of a half-scale bitmap');
  assert.ok(sampledPixels < 200 * 100, 'downsamples instead of reading the full canvas');
  assert.equal(capture.dataUrl, 'data:image/png;base64,AAAA');
  assert.ok(capture.inkRatio > 0 && capture.inkRatio < 0.01);
  assert.equal(report.passed, true);
  assert.equal(report.errorCount, 0);
  assert.equal(report.screenshot.width, 200);
  assert.equal(report.screenshot.height, 100);
  assert.equal(JSON.stringify(report).includes('base64'), false);
});

test('screenshot check caps export pixel ratio on oversized viewports', async () => {
  const calls = [];
  const editor = makeEditor(
    [makeElement('a', 0, 0, 100, 60)],
    async (_format, options) => {
      calls.push(options);
      return 'data:image/png;base64,OK';
    },
    undefined,
    { width: 4000, height: 3000 },
  );
  await runScreenshotCheck(editor);
  assert.equal(calls[0].scale, 1);
  assert.ok(calls[0].pixelRatio >= 1 && calls[0].pixelRatio < 2);
  assert.ok(4000 * 3000 * calls[0].pixelRatio ** 2 <= 16_000_000 + 1);
});

test('screenshot check flags a visually blank screenshot', async () => {
  const editor = makeEditor([makeElement('a', 0, 0, 100, 60)], async (_format, options) => {
    options.onCanvas({
      pixelWidth: 100,
      pixelHeight: 100,
      context: { getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }) },
    });
    return 'data:image/png;base64,BLANK';
  });
  const { report } = await runScreenshotCheck(editor);
  assert.equal(report.passed, false);
  assert.equal(report.errorCount, 1);
  assert.equal(report.issues[0].code, 'blank_screenshot');
  assert.equal(report.screenshot.inkRatio, 0);
});

test('screenshot_check tool returns the report and emits the screenshot through tool context', async () => {
  const tool = loadAgentTools().getAgentTools().find((candidate) => candidate.name === 'screenshot_check');
  assert.ok(tool);
  assert.equal(tool.mcp.readOnly, true);
  const editor = makeEditor([makeElement('a', 0, 0, 100, 60)], async () => 'data:image/png;base64,OK');
  const captures = [];
  const raw = await tool.execute(editor, {}, { onScreenshot: (capture) => captures.push(capture) });
  const report = JSON.parse(raw);
  assert.equal(report.documentId, 'doc-shot');
  assert.equal(report.passed, true);
  assert.equal(report.checked, 1);
  assert.equal(report.screenshot.width, 0);
  assert.equal(captures.length, 1);
  assert.equal(captures[0].dataUrl, 'data:image/png;base64,OK');
  assert.equal(raw.includes('base64'), false);
});

test('agent service forwards onScreenshot callback to tool context', async () => {
  const service = createAgentService();
  const captures = [];
  service.requestChat = async () => ({
    content: '',
    toolCalls: [{ id: 'shot-1', type: 'function', function: { name: 'screenshot_check', arguments: '{}' } }],
  });
  const second = [];
  const original = service.requestChat;
  service.requestChat = async (...args) => {
    if (second.length) return { content: '已核对', toolCalls: [] };
    second.push(1);
    return original(...args);
  };
  service.executeToolCall = async (_call, context) => {
    context.onScreenshot?.({ dataUrl: 'data:image/png;base64,OK', width: 320, height: 180 });
    return { name: 'screenshot_check', arguments: {}, success: true, result: '{}' };
  };
  await service.processMessage('截图核对', { onScreenshot: (capture) => captures.push(capture) });
  assert.equal(captures.length, 1);
  assert.equal(captures[0].width, 320);
});
