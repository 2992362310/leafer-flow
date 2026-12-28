import test from 'node:test';
import assert from 'node:assert/strict';
import { agentConfigLimits, loadModule } from './runtime-helpers.mjs';

const taskModule = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-task.ts');
const {
  createAgentTask,
  recordTaskRound,
  recordToolResult,
  recordTaskStep,
  interruptTask,
  completeTask,
  formatTaskContext,
  serializeAgentTask,
  restoreAgentTask,
} = taskModule;

test('agent task checkpoint keeps anchors, completed IDs and failures without canvas copies', () => {
  let task = createAgentTask('绘制复杂流程图', { documentId: 'doc-1', revision: 3 });
  task = recordTaskStep(task, '创建节点');
  task = recordTaskRound(task);
  task = recordToolResult(task, 'call-1', {
    name: 'batch_create_shapes',
    arguments: {},
    success: true,
    result: JSON.stringify({ nodes: [{ id: 'node-7' }], edges: [{ id: 'edge-9' }] }),
    documentId: 'doc-1',
    revision: 4,
  });
  task = recordToolResult(task, 'call-2', {
    name: 'connect_elements',
    arguments: {},
    success: false,
    result: '目标不存在',
    documentId: 'doc-1',
    revision: 4,
  });
  task = interruptTask(task, '单次请求超时: single time out');

  assert.equal(task.status, 'interrupted');
  assert.equal(task.anchor.revision, 4);
  assert.equal(task.completedToolIds.join(','), 'call-1,call-2');
  assert.ok(task.keyEntityIds.includes('node-7'));
  assert.ok(task.keyEntityIds.includes('edge-9'));
  assert.equal(task.failedTools[0].name, 'connect_elements');

  const text = formatTaskContext(task);
  assert.match(text, /documentId=doc-1 revision=4/);
  assert.match(text, /单次请求超时/);
  assert.doesNotMatch(text, /"nodes"|"edges"/, 'checkpoint must not embed canvas data');

  const restored = restoreAgentTask(serializeAgentTask(task));
  assert.deepEqual(restored, task);
  assert.equal(restoreAgentTask('{bad json'), undefined);
  assert.equal(completeTask(task).status, 'completed');
});

test('agent task checkpoint and key IDs stay bounded on long tasks', () => {
  let task = createAgentTask('长任务', { documentId: 'doc-1', revision: 1 });
  for (let index = 0; index < 300; index++) {
    task = recordToolResult(task, `call-${index}`, {
      name: 'create_shape',
      arguments: {},
      success: true,
      result: JSON.stringify({ id: `node-${index}` }),
      revision: index + 2,
    });
  }
  assert.ok(task.keyEntityIds.length <= 40);
  assert.ok(task.completedToolIds.length <= 200);
  assert.ok(task.failedTools.length <= 8);
  assert.ok(formatTaskContext(task).length <= 1600);
});

function createServiceWithModel(model) {
  const { AgentService, isTimeoutError } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-service.ts', {
    './agent-config': { ...agentConfigLimits, isConfigValid: () => true },
    './agent-tools': { getAgentTools: () => [] },
    './agent-client': { requestChat: model },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, { AbortController, AbortSignal, structuredClone });
  const editor = {
    beginTransaction() { }, endTransaction() { }, rollbackTransaction() { return true; },
    autoSave: { async flush() { } },
    document: { id: 'doc-1', revision: 1, snapshot: () => ({ id: 'doc-1', nodes: [] }) },
    renderer: { render() { } },
  };
  const service = new AgentService(editor, { maxHistoryMessages: 40 });
  service.getCanvasContext = () => '[文档模型实时画布快照] {"nodes":[]}';
  return { service, isTimeoutError };
}

test('upstream "single time out" becomes an interrupted checkpoint and resumes without replaying old history', async () => {
  const requests = [];
  const { service, isTimeoutError } = createServiceWithModel(async (_config, messages) => {
    requests.push(messages);
    if (requests.length <= 2) throw new Error('single time out');
    return { content: '已补完剩余步骤', toolCalls: [] };
  });
  assert.equal(isTimeoutError(new Error('single time out')), true);
  assert.equal(isTimeoutError(new Error('TimeoutError: The operation timed out.')), true);
  assert.equal(isTimeoutError(new Error('投影失败')), false);

  const first = await service.processMessage('绘制复杂流程图');
  assert.equal(first.interrupted, true);
  assert.match(first.content, /任务已中断.*single time out/);
  assert.match(first.content, /从检查点继续/);
  const checkpoint = service.getTask();
  assert.equal(checkpoint.status, 'interrupted');
  assert.equal(checkpoint.anchor.documentId, 'doc-1');
  assert.equal(requests.length, 2, 'one compact retry after timeout');
  assert.match(requests[1][0].content, /重试降载/);
  assert.doesNotMatch(requests[1][0].content, /文档模型实时画布快照/);

  const beforeResume = requests.length;
  const resumed = await service.processMessage('从检查点继续');
  assert.match(resumed.content, /已补完剩余步骤/);
  assert.match(requests[beforeResume][0].content, /任务续跑/);
  assert.match(requests[beforeResume][0].content, /文档模型实时画布快照/);
  assert.equal(service.getTask().status, 'completed');
  assert.ok(requests[beforeResume].length < 6, 'resume does not replay the old transcript');
});

test('request timeout is configurable and stream idle timeout aborts stalled reads', () => {
  const client = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-client.ts', {
    './agent-config': { getApiEndpoint: () => 'https://example.test/chat/completions' },
    './agent-anthropic': {},
  }, { AbortController, AbortSignal, setTimeout, clearTimeout });

  assert.equal(client.getRequestTimeout(undefined), 180_000);
  assert.equal(client.getRequestTimeout({ requestTimeoutMs: 10_000 }), 30_000);
  assert.equal(client.getRequestTimeout({ requestTimeoutMs: 240_000 }), 240_000);
  assert.equal(client.getRequestTimeout({ requestTimeoutMs: 9_999_999 }), 600_000);

  const signal = client.createRequestSignal({ requestTimeoutMs: 120_000 }, new AbortController().signal);
  assert.ok(signal.signal instanceof AbortSignal);
  signal.touchStream();
  signal.releaseStream();

  let idleCallback;
  const stalledClient = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-client.ts', {
    './agent-config': { getApiEndpoint: () => 'https://example.test/chat/completions' },
    './agent-anthropic': {},
  }, {
    AbortController, AbortSignal,
    setTimeout(callback) { idleCallback = callback; return 1; },
    clearTimeout() { },
  });
  const request = stalledClient.createRequestSignal({}, new AbortController().signal);
  request.touchStream();
  idleCallback?.();
  assert.equal(request.signal.aborted, true);
  assert.match(String(request.signal.reason?.message ?? ''), /流式响应空闲超时/);
});
