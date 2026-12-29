import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, uiVue, createAgentService } from './runtime-helpers.mjs';

test('agent repairs pending calls and refines a valid transcript without trimming', async () => {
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
  assert.equal(history.length, 7, 'restoreHistory keeps the full transcript and repairs the pending call');
  assert.equal(history.at(-1).role, 'tool');
  assert.match(history.at(-1).content, /操作已中断/);
  history[0].content = 'changed';
  assert.equal(service.getHistory()[0].content, 'old', 'getHistory returns a clone');
  service.restoreHistory([
    { role: 'user', content: 'old ' + '历史内容'.repeat(300) }, { role: 'assistant', content: 'old done' },
    { role: 'user', content: 'middle ' + '中间内容'.repeat(300) }, { role: 'assistant', content: 'middle done' },
    { role: 'user', content: 'new' }, { role: 'assistant', content: 'new done' },
  ]);
  service.requestChat = async (_config, messages, options) => {
    assert.equal(options.tools, undefined);
    assert.equal(messages.length, 2);
    assert.equal(messages[1].role, 'user');
    return { content: JSON.stringify({ goals: ['继续处理'], decisions: ['保留新会话'], entities: [], pending: [], failures: [], notes: [] }), toolCalls: [] };
  };
  assert.equal((await service.refineContext()).success, true);
  assert.match(service.getHistory()[0].content, /^\[上下文精炼\]/);
  assert.equal(service.getHistory()[1].content, 'middle ' + '中间内容'.repeat(300), 'the most recent complete turn stays untouched');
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
    './agent-config': { loadAgentConfig: () => ({}), isConfigValid: () => true },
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
    './agent-config': { isConfigValid: () => true },
    './agent-tools': { getAgentTools: () => [], validateToolArguments() { } },
    './agent-client': { requestChat: async () => ({ content: '', toolCalls: [] }) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  });
  assert.ok(module.estimateTokens('中文') > module.estimateTokens('a'));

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

test('agent never auto-refines and falls back to a local digest when refinement fails', async () => {
  const service = createAgentService();
  const longTurn = '详细历史需求'.repeat(700);
  service.restoreHistory([{ role: 'user', content: longTurn }]);
  let calls = 0;
  service.requestChat = async () => {
    calls++;
    return { content: '完成', toolCalls: [] };
  };
  await service.processMessage('继续');
  assert.equal(calls, 1);
  assert.equal(service.getHistory().some(message => message.content.includes('[上下文精炼]')), false);
  service.restoreHistory([
    { role: 'user', content: longTurn }, { role: 'assistant', content: '旧回答' },
    { role: 'user', content: '中间 ' + longTurn }, { role: 'assistant', content: '中间回答' },
    { role: 'user', content: '新需求' }, { role: 'assistant', content: '新回答' },
  ]);
  service.requestChat = async () => { throw new Error('模型暂不可用'); };
  const result = await service.refineContext();
  assert.equal(result.success, true);
  assert.equal(result.report.fallback, true);
  assert.match(result.message, /本地规则摘要/);
  assert.match(result.summary, /^\[上下文精炼\]/);
  assert.match(result.summary, /详细历史需求/);
});

test('agent refinement verifies document IDs and reports what survived', async () => {
  const service = createAgentService();
  const id = '11111111-1111-4111-8111-111111111111';
  service.restoreHistory([
    { role: 'user', content: '创建节点 ' + '历史内容'.repeat(300) },
    { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'create_shape', arguments: JSON.stringify({ ids: [id] }) } }] },
    { role: 'tool', tool_call_id: 'a', content: JSON.stringify({ name: 'create_shape', arguments: {}, success: true, result: `节点 ${id} 已创建` }) },
    { role: 'assistant', content: '已创建' },
    { role: 'user', content: '中间 ' + '中间内容'.repeat(300) },
    { role: 'assistant', content: '中间回答' },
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
  assert.equal(result.report.pairingIntact, true);
  assert.ok(result.report.savedTokens > 0);
  assert.equal(result.report.pendingCount, 1);
  assert.match(result.summary, new RegExp(`补充ID：${id}`));
  assert.equal(result.report.verification, undefined, 'semantic verification is opt-in');
  assert.deepEqual([...service.getLastRefinement().missingIds], [id]);
});

test('agent manual refinement checks semantics only when explicitly requested', async () => {
  const service = createAgentService();
  service.restoreHistory([
    { role: 'user', content: '画一个审批流程，先不要创建节点 ' + '历史内容'.repeat(300) },
    { role: 'assistant', content: '已确认走右侧分支' },
    { role: 'user', content: '中间 ' + '中间内容'.repeat(300) },
    { role: 'assistant', content: '中间回答' },
    { role: 'user', content: '继续' },
    { role: 'assistant', content: '最近回答' },
  ]);
  const prompts = [];
  let call = 0;
  service.requestChat = async (_config, messages) => {
    prompts.push(messages);
    call++;
    if (call === 1 || call === 3) {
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
  const fast = await service.refineContext();
  assert.equal(call, 1, 'default refinement performs deterministic checks only');
  assert.equal(fast.report.verification, undefined);
  assert.ok(fast.summary.startsWith('[上下文精炼]'));

  // Restore the original transcript so verification runs on the same old segment.
  service.restoreHistory([
    { role: 'user', content: '画一个审批流程，先不要创建节点 ' + '历史内容'.repeat(300) },
    { role: 'assistant', content: '已确认走右侧分支' },
    { role: 'user', content: '中间 ' + '中间内容'.repeat(300) },
    { role: 'assistant', content: '中间回答' },
    { role: 'user', content: '继续' },
    { role: 'assistant', content: '最近回答' },
  ]);
  call = 0;
  const checked = await service.refineContext({ verify: true });
  assert.equal(call, 2, 'explicit verification triggers a second model request');
  assert.equal(checked.report.verification.status, 'issues');
  assert.deepEqual([...checked.report.verification.issues], ['原文说先不要创建节点，摘要写成了已创建 node-1']);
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
    './agent-config': { isConfigValid: () => true },
    './agent-tools': { getAgentTools: () => tools, validateToolArguments() { } },
    './agent-client': { requestChat: (...args) => requestChat(...args) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, { AbortController, AbortSignal, structuredClone, TextDecoder });
  return { module, service: new module.AgentService(editor, {}) };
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

test('agent context usage measures the assembled request without cumulative round inflation', () => {
  const document = { id: 'doc-42', revision: 1, snapshot: () => ({ id: 'doc-42', nodes: [] }) };
  const { service, module } = createAnchoredAgentService(document);
  const canvasContext = '画布上下文内容'.repeat(40);
  service.getCanvasContext = () => '';
  const baseline = service.getContextUsage();
  service.getCanvasContext = () => canvasContext;
  const usage = service.getContextUsage();
  const usageAgain = service.getContextUsage();
  assert.equal(usageAgain.tokens, usage.tokens, 'repeated calls must not inflate request size');
  assert.equal(usage.tokens - baseline.tokens, module.estimateTokens(canvasContext));
});

test('agent long complex-canvas turns keep executing with no tool-call or round caps', async () => {
  const requests = [];
  const service = createAgentService();
  service.getCanvasContext = () => '画布节点摘要'.repeat(600);
  const TOTAL_ROUNDS = 40;
  service.requestChat = async (_config, messages) => {
    const system = messages[0].content;
    requests.push({ system, count: messages.length });
    if (requests.length > TOTAL_ROUNDS) return { content: '全部完成', toolCalls: [] };
    return {
      content: '',
      toolCalls: [{ id: `call-${requests.length}`, type: 'function', function: { name: 'test', arguments: '{}' } }],
    };
  };
  service.executeToolCall = async () => ({ name: 'test', arguments: {}, success: true, result: 'ok' });
  const response = await service.processMessage('处理复杂画布');
  assert.equal(response.content, '全部完成');
  assert.equal(response.toolCalls.length, TOTAL_ROUNDS, 'no safety cap stopped the long task');
  assert.equal(requests.length, TOTAL_ROUNDS + 1);
  assert.match(response.content, /全部完成/);
  assert.equal(requests.slice(1).filter((request) => request.system.includes('画布节点摘要')).length, 0,
    'snapshot is injected once, not on every round');
  assert.equal(requests.at(-1).count, requests[0].count + TOTAL_ROUNDS * 2,
    'full journal is sent on every request without a window cap');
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
    { role: 'user', content: '创建节点 ' + '历史内容'.repeat(300) },
    { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'create_shape', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a', content: JSON.stringify({ name: 'create_shape', arguments: {}, success: true, result: 'ok', documentId: 'doc-42', revision: 9 }) },
    { role: 'assistant', content: '已创建' },
    { role: 'user', content: '中间 ' + '中间内容'.repeat(300) },
    { role: 'assistant', content: '中间回答' },
    { role: 'user', content: '继续' },
    { role: 'assistant', content: '好的' },
  ]);
  const result = await service.refineContext();
  assert.equal(result.success, true);
  assert.match(result.summary, /同步锚点：documentId=doc-42 revision=9/);
});

test('agent refinement preserves all document IDs and failed tools deterministically', async () => {
  const service = createAgentService();
  const ids = Array.from({ length: 18 }, (_, index) => `11111111-1111-4111-8111-${String(index + 1).padStart(12, '0')}`);
  service.restoreHistory([
    { role: 'user', content: '批量编辑 ' + '历史内容'.repeat(300) },
    { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'set_style', arguments: '{}' } }, { id: 'b', type: 'function', function: { name: 'delete_elements', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a', content: JSON.stringify({ name: 'set_style', arguments: {}, success: true, result: `已更新 ${ids.join('、')}` }) },
    { role: 'tool', tool_call_id: 'b', content: JSON.stringify({ name: 'delete_elements', arguments: {}, success: false, result: '目标不存在' }) },
    { role: 'assistant', content: '部分完成' },
    { role: 'user', content: '中间 ' + '中间内容'.repeat(300) },
    { role: 'assistant', content: '中间回答' },
    { role: 'user', content: '继续' },
    { role: 'assistant', content: '最近回答' },
  ]);
  service.requestChat = async () => ({
    content: JSON.stringify({ goals: ['批量编辑'], decisions: [], entities: [], pending: [], failures: [], notes: [] }),
    toolCalls: [],
  });
  const result = await service.refineContext();
  assert.equal(result.success, true);
  assert.equal(result.report.pairingIntact, true);
  assert.equal(result.report.documentIds.length, 18);
  for (const id of ids) assert.ok(result.summary.includes(id), `document ID ${id} must survive`);
  assert.match(result.summary, /失败记录：delete_elements/);
});

test('agent refinement skips small old segments without calling the model', async () => {
  const service = createAgentService();
  service.restoreHistory([
    { role: 'user', content: '一' }, { role: 'assistant', content: '答一' },
    { role: 'user', content: '二' }, { role: 'assistant', content: '答二' },
    { role: 'user', content: '三' }, { role: 'assistant', content: '答三' },
  ]);
  let calls = 0;
  service.requestChat = async () => { calls++; return { content: '{}', toolCalls: [] }; };
  const result = await service.refineContext();
  assert.equal(calls, 0);
  assert.equal(result.success, true);
  assert.match(result.message, /体积较小/);
  assert.equal(service.getHistory().some(message => message.content.includes('[上下文精炼]')), false);
});

test('agent refinement summary reaches the OpenAI request in the system message', async () => {
  const service = createAgentService();
  const longTurn = '历史内容'.repeat(300);
  service.restoreHistory([
    { role: 'user', content: longTurn }, { role: 'assistant', content: '旧回答' },
    { role: 'user', content: '中间 ' + longTurn }, { role: 'assistant', content: '中间回答' },
    { role: 'user', content: '继续' }, { role: 'assistant', content: '最近回答' },
  ]);
  service.requestChat = async () => ({
    content: JSON.stringify({ goals: ['保留目标'], decisions: ['走右侧分支'], entities: [], pending: [], failures: [], notes: [] }),
    toolCalls: [],
  });
  const refined = await service.refineContext();
  assert.equal(refined.success, true);

  const prompts = [];
  service.requestChat = async (_config, messages) => {
    prompts.push(messages);
    return { content: '完成', toolCalls: [] };
  };
  await service.processMessage('下一条指令');
  const system = prompts[0][0].content;
  assert.equal(prompts[0][0].role, 'system');
  assert.match(system, /\[上下文精炼\]/);
  assert.match(system, /走右侧分支/);
  assert.equal(prompts[0].some(message => message.role === 'system' && message.content.startsWith('[上下文精炼]')), false,
    'summary is injected into the system message, not left as an in-journal system message');

  const { loadAgentClient } = await import('./runtime-helpers.mjs');
  let wireSystem = '';
  const { requestChat } = loadAgentClient({
    AbortSignal, TextDecoder,
    fetch: async (_url, init) => {
      wireSystem = JSON.parse(init.body).messages[0].content;
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
    },
  });
  await requestChat({ apiUrl: 'https://api-inference.modelscope.cn/v1/chat/completions', apiKey: 'k', model: 'm' },
    prompts[0], { signal: new AbortController().signal });
  assert.match(wireSystem, /\[上下文精炼\]/);
  assert.match(wireSystem, /走右侧分支/);
});
