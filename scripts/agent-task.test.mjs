import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './runtime-helpers.mjs';

const taskModule = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-task.ts');
const {
  createAgentTask,
  recordTaskRound,
  recordToolResult,
  interruptTask,
  completeTask,
  formatTaskContext,
  serializeAgentTask,
  restoreAgentTask,
} = taskModule;

test('agent task checkpoint keeps anchors, completed IDs and failures without canvas copies', () => {
  let task = createAgentTask('绘制复杂流程图', { documentId: 'doc-1', revision: 3 });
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
    './agent-config': { isConfigValid: () => true },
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
  const service = new AgentService(editor, {});
  service.getCanvasContext = () => '[文档模型实时画布快照] {"nodes":[]}';
  return { service, isTimeoutError };
}

test('upstream "single time out" becomes an interrupted checkpoint and resumes with the latest snapshot', async () => {
  const requests = [];
  const { service, isTimeoutError } = createServiceWithModel(async (_config, messages) => {
    requests.push(messages);
    if (requests.length === 1) throw new Error('single time out');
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
  assert.equal(requests.length, 1, 'no client-side compact retry on upstream timeout');

  const resumed = await service.processMessage('从检查点继续');
  assert.match(resumed.content, /已补完剩余步骤/);
  assert.match(requests[1][0].content, /任务续跑/);
  assert.match(requests[1][0].content, /文档模型实时画布快照/);
  assert.equal(service.getTask().status, 'completed');
});

test('client requests abort only on the caller signal', async () => {
  const controller = new AbortController();
  let observedSignal;
  const fetchClient = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-client.ts', {
    './agent-config': { getApiEndpoint: () => 'https://example.test/chat/completions', isAnthropicEndpoint: () => false },
    './agent-anthropic': {},
  }, {
    AbortController, AbortSignal,
    fetch: async (_url, init) => {
      observedSignal = init.signal;
      const error = new Error('aborted');
      controller.abort(error);
      throw error;
    },
  });
  await assert.rejects(
    fetchClient.requestChat({ apiUrl: 'https://example.test/chat/completions', apiKey: '', model: 'm' },
      [{ role: 'user', content: 'hi' }], { signal: controller.signal }),
    /aborted/,
  );
  assert.equal(observedSignal, controller.signal, 'fetch uses only the caller cancellation signal');
});

test('edit tools execute without confirmation gates and ask_user is uncapped but must stay solo', async () => {
  const tools = [
    {
      name: 'delete_elements',
      category: 'edit',
      description: 'delete',
      parameters: { type: 'object', properties: {} },
      execute: () => 'deleted',
    },
    {
      name: 'clear_canvas',
      category: 'canvas',
      description: 'clear',
      parameters: { type: 'object', properties: {} },
      execute: () => 'cleared',
    },
    {
      name: 'ask_user',
      category: 'interaction',
      description: 'ask',
      parameters: { type: 'object', properties: {} },
      execute: async (_editor, args, context) => {
        const answer = await context.askUser({ question: args.question, options: ['横向', '纵向'], multiple: false });
        return JSON.stringify(answer);
      },
    },
    { name: 'finish', category: 'edit', description: 'finish', parameters: { type: 'object', properties: {} }, execute: () => 'ok' },
  ];
  const { service } = loadAndCreateService(tools);
  const questions = [];
  let step = 0;
  const toolCall = (id, name, args = '{}') => ({ id, type: 'function', function: { name, arguments: args } });
  const batches = () => [
    [toolCall('d', 'delete_elements')],
    [toolCall('c1', 'clear_canvas'), toolCall('c2', 'clear_canvas')],
    [toolCall('q1', 'ask_user', JSON.stringify({ question: '方向一？' }))],
    [toolCall('q2', 'ask_user', JSON.stringify({ question: '方向二？' }))],
    [toolCall('bad', 'ask_user', JSON.stringify({ question: '批量？' })), toolCall('bad2', 'finish')],
    [toolCall('done', 'finish')],
  ][step++];
  service.requestChat = async () => {
    const batch = batches();
    if (!batch) return { content: '完成', toolCalls: [] };
    return { content: '', toolCalls: batch };
  };
  const response = await service.processMessage('整理画布并清空重建', {
    onQuestion: async (question) => {
      questions.push(question.question);
      return { selected: [question.options[0]], text: '' };
    },
  });
  assert.deepEqual(questions, ['方向一？', '方向二？'], 'no cap on ask_user per turn');
  assert.equal(response.toolCalls.find((call) => call.name === 'delete_elements').success, true);
  assert.equal(response.toolCalls.filter((call) => call.name === 'clear_canvas').every((call) => call.success), true);
  assert.equal(response.toolCalls.filter((call) => call.name === 'ask_user' && call.success).length, 2);
  assert.match(response.toolCalls.find((call) => call.name === 'ask_user' && !call.success).result, /ask_user 必须单独调用/);
});

function loadAndCreateService(tools) {
  const { AgentService } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-service.ts', {
    './agent-config': { isConfigValid: () => true },
    './agent-tools': { getAgentTools: () => tools, validateToolArguments() { } },
    './agent-client': { requestChat: (...args) => service.requestChat(...args) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, { AbortController, AbortSignal, structuredClone });
  const service = new AgentService({
    beginTransaction() { }, endTransaction() { }, autoSave: { async flush() { } },
  }, {});
  service.getCanvasContext = () => '';
  return { service };
}
