import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, uiVue, createAgentService } from './runtime-helpers.mjs';

test('agent trims complete turns, repairs pending calls and compresses a valid transcript', async () => {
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
    return { content: 'summary', toolCalls: [] };
  };
  assert.equal((await service.compressHistory()).success, true);
  assert.equal(service.getHistory()[1].content, 'new');
});

test('agent panel salvages damaged history, backs it up and migrates legacy sessions per document', () => {
  const cases = [
    {
      name: 'partial',
      raw: JSON.stringify([
        { role: 'user', content: '可用问题' },
        { role: 'assistant', content: '可用回答' },
        { role: 'unknown', content: '损坏' },
      ]),
      count: 2,
      warning: /已恢复前 2 条/,
    },
    { name: 'total', raw: '{broken', count: 0, warning: null },
  ];
  for (const item of cases) {
    const service = createAgentService();
    const storage = new Map([['leafer-flow.plugin.agent.history.doc-1', item.raw]]);
    const { useAgentChat } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/useAgentChat.ts', {
      vue: { ...uiVue, onUnmounted() { } },
      './agent-config': { loadAgentConfig: () => ({ maxHistoryMessages: 20 }), isConfigValid: () => true },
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
    assert.equal(panel.historyCount.value, item.count, `${item.name}: salvaged count`);
    assert.equal(panel.hasRestoredHistory.value, item.count > 0);
    assert.ok(storage.has('leafer-flow.plugin.agent.history.doc-1.backup'), `${item.name}: original backed up`);
    if (item.warning) assert.match(panel.restoreWarning.value, item.warning);
    else assert.match(panel.error.value, /历史读取失败/);
  }

  const service = createAgentService();
  const storage = new Map([['leafer-flow.plugin.agent.history', JSON.stringify([
    { role: 'user', content: '旧会话' },
  ])]]);
  const { useAgentChat } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/useAgentChat.ts', {
    vue: { ...uiVue, onUnmounted() { } },
    './agent-config': { loadAgentConfig: () => ({ maxHistoryMessages: 20 }), isConfigValid: () => true },
    './agent-service': { AgentService: function AgentService() { return service; }, parseToolResult: content => service.parseToolResult(content) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, {
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem(key, value) { storage.set(key, value); },
      removeItem(key) { storage.delete(key); },
    },
  });
  const panel = useAgentChat({ document: { snapshot: () => ({ id: 'doc-2' }) } });
  assert.equal(panel.historyCount.value, 1);
  assert.ok(storage.has('leafer-flow.plugin.agent.history.doc-2'));
  assert.equal(storage.has('leafer-flow.plugin.agent.history'), false);
});

test('agent token estimator and local refinement keep decisions and unfinished work', () => {
  const module = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-service.ts', {
    './agent-config': { isConfigValid: () => true },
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

test('agent auto-refines over token budget and falls back locally when the model fails', async () => {
  const service = createAgentService();
  service.updateConfig({ maxHistoryMessages: 50, contextTokenBudget: 4000 });
  const longTurn = '详细历史需求'.repeat(700);
  service.restoreHistory([{ role: 'user', content: longTurn }]);
  let calls = 0;
  const prompts = [];
  service.requestChat = async (_config, messages) => {
    calls++;
    prompts.push(messages);
    if (calls === 1) {
      assert.match(messages[1].content, /详细历史需求/);
      throw new Error('模型暂不可用');
    }
    assert.ok(messages.some(message => message.content.includes('[上下文精炼]')));
    return { content: '继续完成', toolCalls: [] };
  };
  await service.processMessage('继续');
  assert.equal(calls, 2);
  assert.ok(prompts.every(messages => !messages[0].content.includes('核对上下文精炼')), '自动精炼不做语义自校验');
  const history = service.getHistory();
  assert.ok(history[0].content.startsWith('[上下文精炼]'));
  assert.match(history[0].content, /目标：[\s\S]*详细历史需求/);
  assert.equal(history.at(-1).content.includes('继续完成'), true);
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
  assert.equal(result.report.usedFallback, false);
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
