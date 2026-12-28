import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, uiVue, createAgentService, agentConfigLimits } from './runtime-helpers.mjs';

test('agent trims complete turns, repairs pending calls and refines a valid transcript', async () => {
  const service = createAgentService();
  const call = { id: 'a', type: 'function', function: { name: 'test', arguments: '{}' } };
  service.restoreHistory([
    { role: 'user', content: 'old' },
    { role: 'assistant', content: '', tool_calls: [call] },
    { role: 'tool', content: JSON.stringify({ name: 'test', arguments: {}, success: true, result: 'ok' }), tool_call_id: 'a' },
    { role: 'assistant', content: 'old done' },
    { role: 'user', content: 'new' },
    { role: 'assistant', content: '', tool_calls: [call] },
  ]);
  const history = service.getHistory();
  assert.match(history[0].content, /\[上下文精炼\][\s\S]*目标：old/);
  assert.equal(history[1].content, 'new');
  assert.equal(history.at(-1).role, 'tool');
  history[0].content = 'changed';
  assert.match(service.getHistory()[0].content, /\[上下文精炼\]/);
  assert.equal(service.getHistory()[1].content, 'new');
  service.restoreHistory([
    { role: 'user', content: 'old' }, { role: 'assistant', content: 'old done' },
    { role: 'user', content: 'new' }, { role: 'assistant', content: 'new done' },
  ]);
  service.requestChat = async (_config, messages, options) => {
    assert.equal(options.tools, undefined);
    assert.equal(messages.length, 2);
    assert.equal(messages[1].role, 'user');
    return { content: JSON.stringify({ goals: ['继续处理'], decisions: ['保留新会话'], entities: [], pending: [], failures: [], notes: [] }), toolCalls: [] };
  };
  assert.equal((await service.refineContext()).success, true);
  assert.equal(service.getHistory()[1].content, 'new');
});

test('agent panel restores the current per-document history format', () => {
  const service = createAgentService();
  const raw = JSON.stringify([
    { role: 'user', content: '可用问题' },
    { role: 'assistant', content: '可用回答' },
  ]);
  const storage = new Map([['leafer-flow.plugin.agent.history.doc-1', raw]]);
  const { useAgentChat } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/useAgentChat.ts', {
    vue: { ...uiVue, onUnmounted() { } },
    './agent-config': { ...agentConfigLimits, loadAgentConfig: () => ({ maxHistoryMessages: 20 }), isConfigValid: () => true },
    './agent-service': { AgentService: function AgentService() { return service; }, parseToolResult: content => service.parseToolResult(content) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, {
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem(key, value) { storage.set(key, value); },
      removeItem(key) { storage.delete(key); },
    },
  });
  const panel = useAgentChat({ document: { snapshot: () => ({ id: 'doc-1' }) } });
  assert.equal(panel.historyCount.value, 2);
  assert.equal(panel.hasRestoredHistory.value, true);
  assert.equal(panel.error.value, '');
});

test('agent token estimator and local refinement keep decisions and unfinished work', () => {
  const module = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-service.ts', {
    './agent-config': { ...agentConfigLimits, isConfigValid: () => true },
    './agent-tools': { getAgentTools: () => [], validateToolArguments() { } },
    './agent-client': { requestChat: async () => ({ content: '', toolCalls: [] }) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  });
  assert.ok(module.estimateTokens('中文') > module.estimateTokens('a'));
  assert.equal(module.getContextTokenBudget({}), 12000);
  assert.equal(module.getContextTokenBudget({ contextTokenBudget: 8000 }), 8000);
  assert.equal(module.getContextTokenBudget({ contextTokenBudget: 10 }), 12000);

  const digest = module.buildLocalStructuredDigest([
    { role: 'user', content: '画一个审批流程' },
    { role: 'assistant', content: '已确认走右侧分支' },
    { role: 'assistant', content: '连接尚未完成，需要继续核对' },
    { role: 'tool', tool_call_id: 'a', content: JSON.stringify({ name: 'create_shape', arguments: {}, success: true, result: '节点 node-1 已创建' }) },
    { role: 'tool', tool_call_id: 'b', content: JSON.stringify({ name: 'connect_elements', arguments: {}, success: false, result: '目标不存在' }) },
  ]);
  assert.match(digest, /目标：[\s\S]*画一个审批流程/);
  assert.match(digest, /已确认：[\s\S]*右侧分支/);
  assert.match(digest, /待完成：[\s\S]*连接尚未完成/);
  assert.match(digest, /画布对象：[\s\S]*node-1/);
  assert.match(digest, /失败\/取消：[\s\S]*目标不存在/);
});

test('agent auto-refinement fails explicitly when the model is unavailable', async () => {
  const service = createAgentService();
  service.updateConfig({ maxHistoryMessages: 50, contextTokenBudget: 4000 });
  const longTurn = '详细历史需求'.repeat(700);
  service.restoreHistory([{ role: 'user', content: longTurn }]);
  let calls = 0;
  const prompts = [];
  service.requestChat = async (_config, messages) => {
    calls++;
    prompts.push(messages);
    assert.match(messages[1].content, /详细历史需求/);
    throw new Error('模型暂不可用');
  };
  await service.processMessage('继续');
  assert.equal(calls, 1);
  assert.ok(prompts.every(messages => !messages[0].content.includes('核对上下文精炼')), '自动精炼不做语义自校验');
  const history = service.getHistory();
  assert.equal(history.some(message => message.content.includes('[上下文精炼]')), false);
});

test('agent refinement verifies document IDs and reports what survived', async () => {
  const service = createAgentService();
  const id = '11111111-1111-4111-8111-111111111111';
  service.restoreHistory([
    { role: 'user', content: '创建节点' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'create_shape', arguments: JSON.stringify({ ids: [id] }) } }] },
    { role: 'tool', tool_call_id: 'a', content: JSON.stringify({ name: 'create_shape', arguments: {}, success: true, result: `节点 ${id} 已创建` }) },
    { role: 'assistant', content: '已创建' },
    { role: 'user', content: '继续' },
    { role: 'assistant', content: '最近回答' },
  ]);
  service.requestChat = async () => ({
    content: JSON.stringify({
      goals: ['创建节点'], decisions: [], entities: [], pending: ['继续核对'], failures: [], notes: [],
    }),
    toolCalls: [],
  });
  const result = await service.refineContext();
  assert.ok(result.report);
  assert.deepEqual([...result.report.documentIds], [id]);
  assert.deepEqual([...result.report.missingIds], [id]);
  assert.equal(result.report.verified, false);
  assert.equal(result.report.pendingCount, 1);
  assert.match(result.summary, new RegExp(`补充ID：${id}`));
  assert.deepEqual([...service.getLastRefinement().missingIds], [id]);
});

test('agent manual refinement self-checks semantics and surfaces concrete discrepancies', async () => {
  const service = createAgentService();
  service.restoreHistory([
    { role: 'user', content: '画一个审批流程，先不要创建节点' },
    { role: 'assistant', content: '已确认走右侧分支' },
    { role: 'user', content: '继续' },
    { role: 'assistant', content: '最近回答' },
  ]);
  const prompts = [];
  let call = 0;
  service.requestChat = async (_config, messages) => {
    prompts.push(messages);
    call++;
    if (call === 1) {
      return {
        content: JSON.stringify({
          goals: ['画审批流程'], decisions: ['走右侧分支'], entities: ['node-1'],
          pending: [], failures: [], notes: [],
        }),
        toolCalls: [],
      };
    }
    assert.match(messages[0].content, /核对上下文精炼/);
    assert.match(messages[1].content, /"refined"/);
    assert.match(messages[1].content, /node-1/);
    return {
      content: JSON.stringify({ accurate: false, issues: ['原文说先不要创建节点，摘要写成了已创建 node-1'] }),
      toolCalls: [],
    };
  };
  const result = await service.refineContext();
  assert.equal(call, 2);
  assert.equal(result.success, true);
  assert.equal(result.report.verification.status, 'issues');
  assert.deepEqual([...result.report.verification.issues], ['原文说先不要创建节点，摘要写成了已创建 node-1']);
  assert.deepEqual([...service.getLastRefinement().verification.issues], ['原文说先不要创建节点，摘要写成了已创建 node-1']);
  assert.ok(result.summary.startsWith('[上下文精炼]'));
});

function createAnchoredAgentService(document, tools = [], requestChat = async () => ({ content: '完成', toolCalls: [] })) {
  const editor = {
    document,
    app: { tree: { children: [], scaleX: 1 }, editor: { list: [] } },
    beginTransaction() { },
    endTransaction() { },
    autoSave: { async flush() { } },
  };
  const module = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-service.ts', {
    './agent-config': { ...agentConfigLimits, isConfigValid: () => true },
    './agent-tools': { getAgentTools: () => tools, validateToolArguments() { } },
    './agent-client': { requestChat: (...args) => requestChat(...args) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, { AbortController, AbortSignal, structuredClone, TextDecoder });
  return { module, service: new module.AgentService(editor, { maxHistoryMessages: 20 }) };
}

test('agent tool results and injected snapshots carry document anchors without canvas copies', async () => {
  const document = { id: 'doc-42', revision: 3, snapshot: () => ({ id: 'doc-42', nodes: [] }) };
  const prompts = [];
  let requests = 0;
  const { service, module } = createAnchoredAgentService(document, [{
    name: 'create_shape',
    description: '',
    parameters: { type: 'object', properties: {} },
    category: 'shape',
    execute() { document.revision++; return '已创建节点'; },
  }], async (_config, messages) => {
    prompts.push(messages[0].content);
    return ++requests === 1
      ? { content: '', toolCalls: [{ id: 't1', type: 'function', function: { name: 'create_shape', arguments: '{}' } }] }
      : { content: '完成', toolCalls: [] };
  });

  assert.match(service.getCanvasContext(), /documentId=doc-42 revision=3/);
  const response = await service.processMessage('创建节点');
  assert.equal(response.content, '完成');
  assert.equal(response.toolCalls.length, 1);
  assert.equal(response.toolCalls[0].documentId, 'doc-42');
  assert.equal(response.toolCalls[0].revision, 4);
  const toolMessage = service.getHistory().find(message => message.role === 'tool');
  assert.deepEqual(module.parseToolResult(toolMessage.content), response.toolCalls[0]);
  assert.match(prompts[0], /documentId=doc-42 revision=3/);
  assert.match(prompts[1], /documentId=doc-42 revision=4/);
  assert.doesNotMatch(prompts[1], /\[画布状态已变化\]/);
});

test('agent notices external canvas changes once and flags document switches', async () => {
  const document = { id: 'doc-42', revision: 4, snapshot: () => ({ id: document.id, nodes: [] }) };
  const prompts = [];
  let requests = 0;
  const { service } = createAnchoredAgentService(document, [{
    name: 'get_selection_info',
    description: '',
    parameters: { type: 'object', properties: {} },
    category: 'edit',
    execute() { return '无选中'; },
  }], async (_config, messages) => {
    prompts.push(messages[0].content);
    return ++requests === 1
      ? { content: '', toolCalls: [{ id: 't1', type: 'function', function: { name: 'get_selection_info', arguments: '{}' } }] }
      : { content: '完成', toolCalls: [] };
  });

  service.restoreHistory([
    { role: 'user', content: '上次请求' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'old', type: 'function', function: { name: 'create_shape', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'old', content: JSON.stringify({ name: 'create_shape', arguments: {}, success: true, result: 'ok', documentId: 'doc-42', revision: 4 }) },
  ]);
  document.revision = 7;
  await service.processMessage('继续调整');
  assert.match(prompts[0], /\[画布状态已变化\]/);
  assert.match(prompts[0], /revision=7/);
  assert.doesNotMatch(prompts[1], /\[画布状态已变化\]/);

  document.id = 'doc-99';
  await service.processMessage('再看一下');
  assert.match(prompts[2], /当前文档已切换/);
});

test('agent context usage measures the bounded assembled request, not cumulative rounds', () => {
  const document = { id: 'doc-42', revision: 1, snapshot: () => ({ id: 'doc-42', nodes: [] }) };
  const { service, module } = createAnchoredAgentService(document);
  const canvasContext = '画布上下文内容'.repeat(40);
  service.getCanvasContext = () => canvasContext;
  service.getCanvasContext = () => '';
  const baseline = service.getContextUsage();
  service.getCanvasContext = () => canvasContext;
  const usage = service.getContextUsage();
  service.requestRounds = 4;
  const rounds = service.getContextUsage();
  assert.equal(rounds.tokens, usage.tokens, 'repeated rounds must not inflate request size');
  assert.equal(usage.tokens - baseline.tokens, module.estimateTokens(canvasContext));
});

test('agent long complex-canvas turns keep protocol requests bounded without redundant refinement', async () => {
  const requests = [];
  let refineCalls = 0;
  const service = createAgentService();
  service.updateConfig({ ...service.config, contextTokenBudget: 12000, maxToolCalls: 12, maxToolRounds: 12 });
  service.getCanvasContext = () => '画布节点摘要'.repeat(600);
  service.requestChat = async (_config, messages) => {
    const system = messages[0].content;
    requests.push({ system, count: messages.length });
    if (system.includes('把旧对话精炼成结构化上下文')) {
      refineCalls++;
      return { content: '{}', toolCalls: [] };
    }
    return {
      content: '',
      toolCalls: [{ id: `call-${requests.length}`, type: 'function', function: { name: 'test', arguments: '{}' } }],
    };
  };
  service.executeToolCall = async () => ({ name: 'test', arguments: {}, success: true, result: 'ok' });
  await service.processMessage('处理复杂画布');
  assert.equal(refineCalls, 0, 'bounded protocol assembly removes the need for in-turn refinement');
  assert.equal(requests.length, 12);
  assert.ok(requests.every((request) => request.count <= 20), `protocol history stays bounded: ${requests.map((request) => request.count).join(',')}`);
  assert.equal(new Set(requests.slice(-4).map((request) => request.count)).size, 1, 'request size stops growing across rounds');
  assert.equal(requests.slice(1).filter((request) => request.system.includes('画布节点摘要')).length, 0,
    'snapshot is injected once, not on every round');
});

test('agent refinement preserves the last document anchor in its summary', async () => {
  const document = { id: 'doc-42', revision: 9, snapshot: () => ({ id: 'doc-42', nodes: [] }) };
  let requests = 0;
  const { service } = createAnchoredAgentService(document, [], async () => {
    return ++requests === 1
      ? { content: JSON.stringify({ goals: ['继续'], decisions: [], entities: [], pending: [], failures: [], notes: [] }), toolCalls: [] }
      : { content: JSON.stringify({ accurate: true, issues: [] }), toolCalls: [] };
  });
  service.restoreHistory([
    { role: 'user', content: '创建节点' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'create_shape', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a', content: JSON.stringify({ name: 'create_shape', arguments: {}, success: true, result: 'ok', documentId: 'doc-42', revision: 9 }) },
    { role: 'assistant', content: '已创建' },
    { role: 'user', content: '继续' },
    { role: 'assistant', content: '好的' },
  ]);
  const result = await service.refineContext();
  assert.equal(result.success, true);
  assert.match(result.summary, /同步锚点：documentId=doc-42 revision=9/);
});
