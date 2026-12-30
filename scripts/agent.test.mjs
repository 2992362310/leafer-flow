import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, uiVue, loadAgentTools, loadMcpBrowser, createAgentService, loadAgentClient, createDocumentRuntime, withTimeout } from './runtime-helpers.mjs';

test('MCP browser derives granted tools and target requirements from Agent metadata', async () => {
  const { getMcpToolDescriptors, executeMcpRequest } = loadMcpBrowser();
  const readOnly = getMcpToolDescriptors(false);
  const writable = getMcpToolDescriptors(true);
  const { getAgentTools } = loadAgentTools();
  const declared = getAgentTools().filter(tool => tool.mcp);
  assert.equal(readOnly.map(tool => tool.name).sort().join(','), declared
    .filter(tool => tool.mcp.readOnly)
    .map(tool => tool.name).sort().join(','));
  assert.equal(writable.map(tool => tool.name).sort().join(','), declared
    .map(tool => tool.name).sort().join(','));
  assert.ok(writable.every(tool => typeof tool.readOnly === 'boolean'));
  assert.ok(readOnly.every(tool => tool.readOnly === true));
  assert.ok(writable.find(tool => tool.name === 'set_style').inputSchema.required.includes('ids'));
  assert.ok(writable.find(tool => tool.name === 'modify_text').inputSchema.required.includes('ids'));
  assert.ok(writable.find(tool => tool.name === 'delete_elements').inputSchema.required.includes('ids'));
  assert.ok(writable.find(tool => tool.name === 'select_elements').inputSchema.required.includes('ids'));
  assert.ok(readOnly.find(tool => tool.name === 'select_elements').readOnly === true);
  const createShape = writable.find(tool => tool.name === 'create_shape');
  assert.ok(createShape.inputSchema.properties.shape_type.enum.includes('rect'));
  assert.ok(createShape.inputSchema.properties.shape_type.enum.includes('flow_process'));
  assert.equal(getMcpToolDescriptors(true).some(tool => tool.name === 'clear_canvas'), false);
  let depth = 0;
  let mutations = 0;
  const editor = {
    app: { tree: { children: [], scaleX: 1 }, editor: { list: [] } },
    document: { snapshot: () => ({ id: 'document', nodes: [], edges: [] }) },
    beginTransaction() { depth++; }, endTransaction() { depth--; }, rollbackTransaction() { depth--; return true; },
    autoSave: { async flush() { } },
    createShape() { mutations++; return {}; },
    createShapes(specs) { mutations += specs.length; return specs.map((_, index) => ({ index })); },
    renderer: { getId: (element) => element?.index === undefined ? `created-${mutations}` : `created-${element.index}` },
  };
  const request = (name, args = {}) => ({ type: 'request', id: 'request', kind: 'tool', name, arguments: args });
  const signal = new AbortController().signal;
  assert.equal((await executeMcpRequest(editor, request('create_shape', { shape_type: 'rect' }), false, signal)).success, false);
  assert.equal((await executeMcpRequest(editor, request('clear_canvas'), true, signal)).success, false);
  assert.equal((await executeMcpRequest(editor, request('modify_text', { text: 'wrong target' }), true, signal)).success, false);
  assert.equal((await executeMcpRequest(editor, request('batch_create_shapes', { shape_type: 'rect', count: -1 }), true, signal)).success, false);
  assert.equal(mutations, 0);
  const created = await executeMcpRequest(editor, request('batch_create_shapes', { shape_type: 'rect', count: 2 }), true, signal);
  assert.equal(created.success, true);
  assert.equal(mutations, 2);
  assert.equal(depth, 0);
  const cancelled = new AbortController(); cancelled.abort();
  assert.equal((await executeMcpRequest(editor, request('create_shape', { shape_type: 'rect' }), true, cancelled.signal)).success, false);
  assert.equal(mutations, 2);
  const document = await executeMcpRequest(editor, { ...request('document'), kind: 'resource' }, false, signal);
  assert.equal(JSON.parse(document.result).id, 'document');
});

// 这个用例等待由桥接回调驱动的 promise，一旦桩件不满足条件就会永久挂起。
// withTimeout 用一个非 unref 的定时器占住事件循环，失败只落在本用例内，
// 不会像 node:test 的 timeout 选项那样让后续用例被整体取消。
test('MCP browser closes on document changes and discards queued edits after disconnect', async () => {
  let socket;
  class FakeSocket {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor() { socket = this; }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; }
  }
  let documentId = 'original';
  let listener;
  let depth = 0;
  let mutations = 0;
  let release;
  let started;
  const began = new Promise(resolve => { started = resolve; });
  const { EditorMcpBridge } = loadMcpBrowser({ WebSocket: FakeSocket }, {
    getAgentTools: () => [{
      name: 'create_shape', description: 'test', parameters: { type: 'object', properties: {} },
      // MCP 授权检查依赖 tool.mcp 标记，缺了它 execute 根本不会被调用。
      mcp: {},
      execute: async () => { mutations++; started(); await new Promise(resolve => { release = resolve; }); return 'created'; },
    }], validateToolArguments() { },
  });
  const statuses = [];
  const bridge = new EditorMcpBridge({
    document: { snapshot: () => ({ id: documentId }), subscribe(callback) { listener = callback; return () => { listener = undefined; }; } },
    beginTransaction() { depth++; }, endTransaction() { depth--; }, rollbackTransaction() { depth--; return true; },
    autoSave: { async flush() { } },
  }, (...status) => statuses.push(status));
  bridge.connect({ port: 4318, token: 'mcp-test-token-not-a-real-secret-123456', allowWrite: true });
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ type: 'ready', sessionId: socket.sent[0].session.id }) });
  assert.equal(statuses.at(-1)[0], 'connected');
  for (const id of ['first', 'second']) socket.onmessage({ data: JSON.stringify({ type: 'request', id, kind: 'tool', name: 'create_shape', arguments: {} }) });
  await withTimeout(began, 15000, 'MCP 工具执行');
  documentId = 'another'; listener();
  assert.equal(statuses.at(-1)[0], 'disconnected');
  assert.equal(listener, undefined);
  release(); await withTimeout(bridge.queue, 15000, 'MCP 请求队列');
  assert.equal(mutations, 1);
  assert.equal(depth, 0);
  assert.equal(socket.sent.filter(message => message.type === 'result').length, 0);
});

test('MCP destructive tools execute directly under write grant and unauthorized tools stay blocked', async () => {
  const { executeMcpRequest } = loadMcpBrowser();
  let deleted = 0;
  const editor = {
    app: { tree: { children: [] }, editor: { list: [] } },
    document: {
      snapshot: () => ({
        id: 'document',
        nodes: [{ id: 'node-1', type: 'Rect', data: {}, children: [] }],
        edges: [],
      }),
      getNode: (id) => ({ id, type: 'Rect', data: {}, children: [] }),
    },
    beginTransaction() { }, endTransaction() { }, rollbackTransaction() { return true; },
    autoSave: { async flush() { } },
    commands: { async execute(_name, payload) { deleted += payload.ids.length; return { success: true, message: 'ok' }; } },
  };
  const request = (name, args = {}) => ({ type: 'request', id: 'request', kind: 'tool', name, arguments: args });
  const signal = new AbortController().signal;

  const blocked = await executeMcpRequest(editor, request('delete_elements', { ids: ['node-1'] }), false, signal);
  assert.equal(blocked.success, false);
  assert.match(blocked.result, /授权/);
  assert.equal(deleted, 0);

  const executed = await executeMcpRequest(editor, request('delete_elements', { ids: ['node-1'] }), true, signal);
  assert.equal(executed.success, true);
  assert.equal(deleted, 1);
});

test('agent stream flushes final SSE data and rejects truncated or invalid responses', async () => {
  for (const [body, valid] of [
    ['data:{"choices":[{"delta":{"content":"ok"}}]}\r\n\r\ndata:[DONE]', true],
    ['data: {"choices":[{"delta":{"content":"partial"}}]}\n', false],
    ['data: invalid\ndata: [DONE]\n', false],
  ]) {
    let signal;
    const { requestChat } = loadAgentClient({ AbortSignal, TextDecoder, fetch: async (_url, init) => { signal = init.signal; return new Response(body); } });
    const response = requestChat({}, [], { signal: new AbortController().signal, onToken() { } });
    if (valid) assert.equal((await response).content, 'ok');
    else await assert.rejects(response);
    assert.ok(signal instanceof AbortSignal);
  }
});

test('agent capability probe requires a real schema-compliant tool call without editing the canvas', async () => {
  for (const [toolCalls, valid] of [
    [[], false],
    [[{ id: 'probe', type: 'function', function: { name: 'verify_tool_call', arguments: '{}' } }], true],
    [[{ id: 'probe', type: 'function', function: { name: 'other', arguments: '{}' } }], false],
    [[{ id: 'probe', type: 'function', function: { name: 'verify_tool_call', arguments: '{' } }], false],
    [[{ id: 'probe', type: 'function', function: { name: 'verify_tool_call', arguments: '{"unexpected":1}' } }], false],
  ]) {
    const { testToolCalling } = loadAgentClient({
      AbortSignal, fetch: async (_url, init) => {
        const request = JSON.parse(init.body);
        assert.equal(request.tool_choice, 'required');
        assert.equal(request.stream, false);
        assert.equal(request.tools.length, 1);
        assert.equal(request.tools[0].function.name, 'verify_tool_call');
        return Response.json({ choices: [{ message: { content: '[工具执行] 成功', tool_calls: toolCalls } }] });
      }
    });
    const probe = testToolCalling({}, new AbortController().signal);
    if (valid) await probe;
    else await assert.rejects(probe);
  }
});

test('agent capability probe falls back to auto when a proxy rejects required tool_choice', async () => {
  const choices = [];
  const { testToolCalling } = loadAgentClient({
    AbortSignal, fetch: async (_url, init) => {
      const request = JSON.parse(init.body);
      choices.push(request.tool_choice);
      if (request.tool_choice === 'required') {
        return Response.json({ error: { message: "Unsupported tool_choice: 'required'" } }, { status: 400 });
      }
      return Response.json({ choices: [{ message: { tool_calls: [{ id: 'probe', type: 'function', function: { name: 'verify_tool_call', arguments: '{}' } }] } }] });
    }
  });
  await testToolCalling({ apiUrl: 'https://proxy.test/v1/chat/completions', apiKey: 'k', model: 'm' }, new AbortController().signal);
  assert.deepEqual(choices, ['required', undefined]);
});

test('agent HTTP errors explain rate limits, auth and missing endpoints', async () => {
  const config = { apiUrl: 'https://api-inference.modelscope.cn/v1/chat/completions', apiKey: 'k', model: 'm' };
  const { requestChat } = loadAgentClient({
    AbortSignal, console, fetch: async () => Response.json(
      { error: { code: 'Throttling.ServiceOverloaded', message: 'Too many requests' } },
      { status: 429, headers: { 'retry-after': '12', 'x-ratelimit-limit': '60' } },
    ),
  });
  await assert.rejects(
    requestChat(config, [], { signal: new AbortController().signal }),
    /API 请求失败 \(429\).*限流.*retry-after: 12.*x-ratelimit-limit: 60.*Throttling\.ServiceOverloaded/,
  );
  const { formatApiError } = loadAgentClient({ AbortSignal });
  assert.match(formatApiError(401, 'unauthorized'), /API Key 无效/);
  assert.match(formatApiError(404, 'not found'), /端点不存在/);
  assert.equal(formatApiError(500, 'x'.repeat(600)).length < 400, true);
});

test('agent network and CORS failures explain endpoint and diagnostics', async () => {
  const config = { apiUrl: 'https://proxy.test/v1/chat/completions', apiKey: 'k', model: 'm' };
  const { requestChat } = loadAgentClient({
    AbortSignal, fetch: async () => { throw new TypeError('Failed to fetch'); }
  });
  await assert.rejects(
    requestChat(config, [], { signal: new AbortController().signal }),
    /无法连接 API 地址 https:\/\/proxy\.test\/v1\/chat\/completions.*CORS/,
  );
});

test('agent OpenAI request omits default tool_choice and normalizes compatible tool calls', async () => {
  let sent;
  const { requestChat } = loadAgentClient({
    AbortSignal, fetch: async (url, init) => {
      sent = { url, headers: init.headers, body: JSON.parse(init.body) };
      return Response.json({
        choices: [{
          finish_reason: 'tool_calls',
          message: {
            content: '查询画布',
            tool_calls: [{ id: 'next', function: { name: 'get_canvas_info', arguments: {} } }],
          },
        }],
      });
    }
  });
  const reply = await requestChat({ apiUrl: 'https://api-inference.modelscope.cn/v1/chat/completions', apiKey: 'ms-token', model: 'deepseek-ai/Model' }, [
    { role: 'system', content: 'system' }, { role: 'user', content: 'question' },
  ], { signal: new AbortController().signal, tools: [{ type: 'function', function: { name: 'get_canvas_info', description: 'test', parameters: { type: 'object', properties: {} } } }] });
  assert.equal(sent.url, 'https://api-inference.modelscope.cn/v1/chat/completions');
  assert.equal(sent.headers.Authorization, 'Bearer ms-token');
  assert.equal(sent.body.stream, false);
  assert.equal('tool_choice' in sent.body, false);
  assert.equal(reply.content, '查询画布');
  assert.equal(reply.toolCalls[0].type, 'function');
  assert.equal(reply.toolCalls[0].function.arguments, '{}');
  assert.equal(reply.toolCalls[0].function.name, 'get_canvas_info');
});

test('agent cancellation prevents late tool execution and rejects concurrent operations', async () => {
  const service = createAgentService();
  let resolve;
  let executed = 0;
  service.requestChat = () => new Promise(done => { resolve = done; });
  service.executeToolCall = async () => { executed++; };
  const pending = service.processMessage('first');
  assert.throws(() => service.clearHistory());
  await assert.rejects(service.processMessage('second'));
  service.cancel();
  resolve({ content: '', toolCalls: [{ id: 'a', type: 'function', function: { name: 'test', arguments: '{}' } }] });
  await pending;
  assert.equal(executed, 0);
  assert.equal(service.getHistory().some(message => message.content === 'second'), false);
  service.clearHistory();
  assert.equal(service.getHistory().length, 0);
});

test('agent rejects mixed question and mutation batches before any tool executes', async () => {
  const service = createAgentService({}, loadAgentTools());
  let executions = 0;
  let requests = 0;
  service.executeToolCall = async () => { executions++; };
  service.requestChat = async () => ++requests === 1 ? {
    content: '', toolCalls: ['delete', 'ask_user'].map(name => ({
      id: name, type: 'function', function: { name, arguments: '{}' },
    }))
  } : { content: '请先确认', toolCalls: [] };
  const response = await service.processMessage('删除？');
  assert.equal(executions, 0);
  assert.equal(response.toolCalls.length, 2);
  assert.ok(response.toolCalls.every(result => !result.success));
});

test('agent panel checkpoints an in-flight turn and restores it after interruption', async () => {
  const service = createAgentService();
  const config = {};
  service.updateConfig(config);
  let release;
  service.requestChat = async (_config, messages) => {
    assert.ok(messages.some(message => message.content === 'previous question'));
    await new Promise(resolve => { release = resolve; });
    return { content: 'new answer', toolCalls: [] };
  };
  const storage = new Map([['leafer-flow.plugin.agent.history', JSON.stringify([
    { role: 'user', content: 'previous question' }, { role: 'assistant', content: 'previous answer' },
  ])]]);
  let writes = 0;
  const { useAgentChat } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/useAgentChat.ts', {
    vue: { ...uiVue, onUnmounted() { } },
    './agent-config': { loadAgentConfig: () => config, isConfigValid: () => true },
    './agent-service': { AgentService: function AgentService() { return service; }, parseToolResult: content => service.parseToolResult(content) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, {
    localStorage: {
      getItem: key => storage.get(key),
      setItem(key, value) {
        if (key.startsWith('leafer-flow.plugin.agent.history')) writes++;
        storage.set(key, value);
      },
      removeItem(key) { storage.delete(key); },
    },
  });
  const panel = useAgentChat({});
  assert.equal(panel.historyCount.value, 2);
  assert.equal(panel.hasRestoredHistory.value, true);
  panel.inputMessage.value = 'new question';
  const pending = panel.send();
  await uiVue.nextTick();
  panel.clear();
  await panel.refine();
  assert.equal(panel.messages.value.length, 4);
  assert.equal(writes, 1);
  assert.deepEqual(JSON.parse(storage.get('leafer-flow.plugin.agent.history')).at(-1), {
    role: 'user', content: 'new question',
  });
  release();
  await pending;
  assert.equal(panel.historyCount.value, 4);
  assert.ok(writes >= 2);
  const saved = JSON.parse(storage.get('leafer-flow.plugin.agent.history'));
  assert.ok(saved.at(-1).content.endsWith('new answer'));
  assert.match(saved.at(-1).content, /未执行画布操作/);
  assert.match(panel.error.value, /未执行画布操作/);
  assert.equal(panel.messages.value.at(-1).isStreaming, undefined);
  assert.equal(panel.shouldRefine.value, false, 'short conversations do not prompt for refinement');
  panel.clear();
  assert.equal(panel.historyCount.value, 0);
  assert.equal(panel.hasRestoredHistory.value, false);
});

test('agent wire request folds bulky read-only results while the journal keeps full results', async () => {
  const service = createAgentService();
  const bigResult = '画布节点信息'.repeat(200);
  const call = { id: 'call-1', type: 'function', function: { name: 'get_canvas_info', arguments: '{}' } };
  service.restoreHistory([
    { role: 'user', content: '查询画布' },
    { role: 'assistant', content: '', tool_calls: [call] },
    { role: 'tool', tool_call_id: 'call-1', content: JSON.stringify({ name: 'get_canvas_info', arguments: {}, success: true, documentId: 'doc-1', revision: 7, result: bigResult }) },
  ]);
  let wire;
  service.requestChat = async (_config, messages) => {
    wire = messages;
    return { content: '完成', toolCalls: [] };
  };
  await service.processMessage('继续');
  const folded = wire.find(message => message.role === 'tool' && message.tool_call_id === 'call-1');
  assert.match(folded.content, /get_canvas_info 查询结果已折叠/);
  assert.match(folded.content, /"documentId":"doc-1"/);
  assert.equal(folded.content.includes(bigResult), false);
  assert.equal(service.getHistory().some(message => message.role === 'tool' && message.content.includes(bigResult)), true);
});

test('agent panel can resend a message directly from history', async () => {
  const config = { apiUrl: 'https://proxy.test/v1/chat/completions', apiKey: 'k', model: 'm' };
  const received = [];
  const service = {
    getHistory: () => received.map(content => ({ role: 'user', content })),
    restoreHistory() { },
    clearHistory() { received.length = 0; },
    getLastRefinement: () => null,
    restoreTask: () => undefined,
    cancel() { },
    updateConfig() { },
    async processMessage(text) {
      received.push(text);
      return { content: 'ok', toolCalls: [] };
    },
  };
  const { useAgentChat } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/useAgentChat.ts', {
    vue: { ...uiVue, onUnmounted() { } },
    './agent-config': { loadAgentConfig: () => config, isConfigValid: () => true, saveAgentConfig() { } },
    './agent-service': { AgentService: function AgentService() { return service; }, parseToolResult: () => ({}) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, {
    localStorage: { getItem: () => null, setItem() { }, removeItem() { } },
  });
  const panel = useAgentChat({});
  await panel.send('重新发送的内容');
  assert.equal(panel.inputMessage.value, '');
  assert.deepEqual(received, ['重新发送的内容']);
  assert.equal(panel.messages.value[0].content, '重新发送的内容');
});

test('agent panel validates answers, settles once and clears pending questions on cancel', async () => {
  for (const cancel of [false, true]) {
    const service = createAgentService({}, loadAgentTools());
    let questionOpened;
    const opened = new Promise(resolve => { questionOpened = resolve; });
    const execute = service.executeToolCall.bind(service);
    service.executeToolCall = async (...args) => {
      const result = execute(...args);
      await Promise.resolve();
      questionOpened();
      return result;
    };
    let requests = 0;
    service.requestChat = async () => ++requests === 1 ? {
      content: '', toolCalls: [{
        id: 'question', type: 'function', function: { name: 'ask_user', arguments: JSON.stringify({ question: '方向？', options: ['横向', '纵向'] }) },
      }]
    } : { content: '已确认', toolCalls: [] };
    let writes = 0;
    let saved;
    const { useAgentChat } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/useAgentChat.ts', {
      vue: { ...uiVue, onUnmounted() { } },
      './agent-config': { loadAgentConfig: () => ({}), isConfigValid: () => true },
      './agent-service': { AgentService: function AgentService() { return service; }, parseToolResult: content => service.parseToolResult(content) },
      './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
    }, { localStorage: { getItem: () => null, setItem(_key, value) { writes++; saved = JSON.parse(value); } } });
    const panel = useAgentChat({});
    panel.inputMessage.value = '创建流程';
    const pending = panel.send();
    await opened;
    assert.equal(panel.pendingQuestion.value.question, '方向？');
    assert.equal(panel.isBusy.value, true);
    assert.ok(writes >= 1);
    assert.equal(saved[0].role, 'user');
    panel.answerQuestion({ selected: ['非法选项'], text: '' });
    assert.ok(panel.pendingQuestion.value);
    assert.ok(panel.error.value);
    if (cancel) panel.cancel();
    else {
      panel.answerQuestion({ selected: ['纵向'], text: '分支在右侧' });
      panel.answerQuestion({ selected: ['横向'], text: '' });
    }
    await pending;
    assert.equal(panel.pendingQuestion.value, undefined);
    assert.equal(panel.isBusy.value, false);
    assert.ok(writes > 1);
    assert.equal(saved[0].role, 'user');
    assert.equal(requests, cancel ? 1 : 2);
    const toolResult = JSON.parse(saved.find(message => message.role === 'tool').content);
    assert.equal(toolResult.success, !cancel);
    if (!cancel) assert.equal(JSON.parse(toolResult.result).selected[0], '纵向');
  }
});

test('agent executes destructive tools inside a single history transaction without asking', async () => {
  let depth = 0;
  let mutations = 0;
  let questions = 0;
  let requests = 0;
  const tool = {
    name: 'clear_canvas',
    category: 'canvas',
    description: 'clear',
    parameters: { type: 'object', properties: {} },
    execute() { assert.equal(depth, 1); mutations++; return 'cleared'; },
  };
  const service = createAgentService({}, {
    getAgentTools: () => [tool],
    validateToolArguments() { },
  });
  service.editor = {
    beginTransaction() { depth++; },
    endTransaction() { depth--; },
    autoSave: { async flush() { } },
  };
  service.requestChat = async () => ++requests === 1 ? {
    content: '',
    toolCalls: [{ id: 'clear', type: 'function', function: { name: 'clear_canvas', arguments: '{}' } }],
  } : { content: '完成', toolCalls: [] };

  const response = await service.processMessage('清空画布', {
    onQuestion: async () => { questions++; return { selected: [], text: '' }; },
  });
  assert.equal(questions, 0);
  assert.equal(mutations, 1);
  assert.equal(response.toolCalls[0].success, true);
  assert.equal(depth, 0);
});

test('agent media insertion uses local file actions without extra confirmation', async () => {
  const actionNames = { INSERT_IMAGE: 'insertImage', INSERT_VIDEO: 'insertVideo', INSERT_AUDIO: 'insertAudio' };
  const tools = loadAgentTools(actionNames).getAgentTools();
  for (const [name, action] of [
    ['insert_image', 'insertImage'],
    ['insert_video', 'insertVideo'],
    ['insert_audio', 'insertAudio'],
  ]) {
    const tool = tools.find(candidate => candidate.name === name);
    assert.ok(tool);
    assert.equal(tool.transaction, false);
    assert.equal(tool.confirmation, undefined);
    let executed;
    await tool.execute({ commands: { async execute(command) { executed = command; return { success: true, message: '已插入' }; } } }, {});
    assert.equal(executed, action);
  }
});

test('agent drawing guidance inspects context and does not default to templates', async () => {
  const service = createAgentService();
  let systemPrompt = '';
  service.requestChat = async (_config, messages) => {
    systemPrompt = messages[0].content;
    return { content: '请确认业务步骤', toolCalls: [] };
  };
  const response = await service.processMessage('画流程图');
  assert.doesNotMatch(response.content, /^处理消息时出错/);
  assert.match(systemPrompt, /画布真相只有一份/);
  assert.match(systemPrompt, /按需附带带 documentId\/revision 的快照/);
  assert.match(systemPrompt, /不要为了“了解画布”或“复查刚做的操作”重复调用 get_canvas_info/);
  assert.match(systemPrompt, /只修复差异，不重复已成功的工具/);
  assert.match(systemPrompt, /模板不是默认方式/);
  assert.match(systemPrompt, /create_flowchart/);
  assert.match(systemPrompt, /fix_layout/);
  assert.doesNotMatch(systemPrompt, /流程图优先使用 insert_template/);
  const { getAgentSkills } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-skills.ts');
  const workflow = getAgentSkills().find(skill => skill.name === 'create_flowchart');
  assert.match(workflow.steps.join('\n'), /默认按用户的实际内容定制流程/);
  assert.doesNotMatch(getAgentSkills().map(skill => skill.steps.join('\n')).join('\n'), /优先.*模板|优先 insert_template/);
  const template = loadAgentTools().getAgentTools().find(tool => tool.name === 'insert_template');
  assert.match(template.description, /不能代替定制绘制/);
});

test('agent allows more than ten tool calls and returns the model summary', async () => {
  const service = createAgentService();
  let requests = 0;
  service.executeToolCall = async call => ({ name: call.function.name, arguments: {}, success: true, result: 'ok' });
  service.requestChat = async () => ++requests === 1 ? {
    content: '', toolCalls: Array.from({ length: 12 }, (_, index) => ({
      id: `tool-${index}`, type: 'function', function: { name: 'test', arguments: '{}' },
    })),
  } : { content: '完成', toolCalls: [] };
  const reply = await service.processMessage('many calls');
  assert.equal(reply.toolCalls.length, 12);
  assert.ok(reply.toolCalls.every(result => result.success));
  assert.equal(reply.content, '完成');
  assert.equal(reply.warning, undefined);
});

test('agent keeps executing past forty tool rounds without a hard cap', async () => {
  const service = createAgentService();
  let requests = 0;
  service.executeToolCall = async call => ({ name: call.function.name, arguments: {}, success: true, result: 'ok' });
  service.requestChat = async () => ++requests <= 45
    ? { content: '', toolCalls: [{ id: `tool-${requests}`, type: 'function', function: { name: 'test', arguments: '{}' } }] }
    : { content: '全部完成', toolCalls: [] };
  const reply = await service.processMessage('many rounds');
  assert.equal(requests, 46);
  assert.equal(reply.toolCalls.length, 45);
  assert.equal(reply.warning, undefined);
  assert.equal(reply.content, '全部完成');
  assert.equal(service.getTask().status, 'completed');
});

test('agent distinguishes model claims from real tool execution and preserves failures', async () => {
  const service = createAgentService();
  service.requestChat = async () => ({ content: '[工具执行] 成功', toolCalls: [] });
  const unexecuted = await service.processMessage('create a shape');
  assert.match(unexecuted.content, /^本轮未调用编辑器工具/);
  assert.match(unexecuted.warning, /未执行画布操作/);
  assert.equal(unexecuted.toolCalls.length, 0);
  let requests = 0;
  service.requestChat = async () => ++requests === 1
    ? { content: '', toolCalls: [{ id: 'a', type: 'function', function: { name: 'missing', arguments: '{}' } }] }
    : { content: '全部完成', toolCalls: [] };
  const failed = await service.processMessage('try again');
  assert.match(failed.content, /^本轮有 1 次工具调用失败/);
  assert.equal(failed.toolCalls[0].success, false);
  assert.equal(service.getHistory().at(-1).content, failed.content);
});

test('agent batch creation executes one atomic createShapes call on success and failure', () => {
  const tool = loadAgentTools().getAgentTools().find(candidate => candidate.name === 'batch_create_shapes');
  for (const fail of [false, true]) {
    let depth = 1;
    let batchCalls = 0;
    const execute = () => tool.execute({
      beginTransaction() { depth++; },
      endTransaction() { depth--; },
      createShapes(specs) {
        batchCalls++;
        if (fail) throw new Error('failed');
        return specs.map((_, index) => ({ index }));
      },
      renderer: { getId: (element) => `created-${element.index}` },
    }, { shape_type: 'rect', count: 2 });
    if (fail) assert.throws(execute);
    else execute();
    assert.equal(depth, 1);
    assert.equal(batchCalls, 1);
  }
});

test('agent catalog shares shape enums and exposes categories from the actual tools', () => {
  const { getAgentTools } = loadAgentTools();
  const tools = getAgentTools();
  assert.equal(getAgentTools(), tools);
  const single = tools.find(tool => tool.name === 'create_shape');
  const batch = tools.find(tool => tool.name === 'batch_create_shapes');
  assert.equal(JSON.stringify(single.parameters.properties.shape_type.enum), JSON.stringify(batch.parameters.properties.shape_type.enum));
  const listing = JSON.parse(tools.find(tool => tool.name === 'list_tools').execute({}, { category: 'edit' }));
  assert.ok(listing.some(tool => tool.name === 'delete'));
  assert.ok(listing.every(tool => tool.category === 'edit'));
  assert.equal(new Set(tools.map(tool => tool.name)).size, tools.length);
  const details = JSON.parse(tools.find(tool => tool.name === 'get_tool_details').execute({}, { tool_name: 'modify_text' }));
  assert.equal(details.category, 'text');
  assert.ok(details.parameters.properties.ids);
  const clearDetails = JSON.parse(tools.find(tool => tool.name === 'get_tool_details').execute({}, { tool_name: 'clear_canvas' }));
  assert.equal(clearDetails.name, 'clear_canvas');
  assert.equal(clearDetails.requires_confirmation, undefined);
  const mediaDetails = JSON.parse(tools.find(tool => tool.name === 'get_tool_details').execute({}, { tool_name: 'insert_image' }));
  assert.equal(mediaDetails.name, 'insert_image');
  const skills = JSON.parse(tools.find(tool => tool.name === 'list_skills').execute({}, {}));
  assert.equal(skills.length, 8);
  assert.ok(skills.some(entry => entry.name === 'large_canvas'));
  const skill = JSON.parse(tools.find(tool => tool.name === 'get_skill').execute({}, { name: 'create_flowchart' }));
  assert.ok(skill.tools.includes('batch_create_shapes'));
  assert.ok(skill.steps.length > 0);
  assert.throws(() => tools.find(tool => tool.name === 'get_skill').execute({}, { name: 'missing' }));
});

test('agent validates tool arguments and rejects failed commands', async () => {
  const { getAgentTools, validateToolArguments } = loadAgentTools();
  const tools = getAgentTools();
  const batch = tools.find(tool => tool.name === 'batch_create_shapes');
  for (const args of [{ count: 2 }, { shape_type: 'rect', count: 1.5 }, { shape_type: 'rect', count: 21 }, { shape_type: 'missing', count: 2 }]) {
    assert.throws(() => validateToolArguments(batch, args));
  }
  validateToolArguments(batch, { shape_type: 'rect', count: 2, columns: 0 });
  assert.throws(() => validateToolArguments(batch, { shape_type: 'rect', count: 2, 制: 1 }), /允许参数:.*shape_type/);
  assert.throws(() => validateToolArguments(batch, { shape_type: 'rect', count: 2, toString: 'invalid' }), /未知参数/);
  assert.throws(() => validateToolArguments(batch, { shape_type: 'rect', count: 2, width: 0 }), /数值参数/);
  await assert.rejects(tools.find(tool => tool.name === 'delete').execute({
    commands: { execute: async () => ({ success: false, message: 'not selected' }) },
  }, {}));
});

test('agent resolves only stable document ids and rejects names or indices', () => {
  const tools = loadAgentTools().getAgentTools();
  const connect = tools.find(tool => tool.name === 'connect_elements');
  const edges = [];
  const editor = {
    document: { getNode: id => ['node-a', 'node-b'].includes(id) ? { id } : undefined },
    documentCommands: {
      connectNodes: (from, to) => {
        const edge = {
          id: `edge-${edges.length + 1}`,
          parentId: null,
          from: { nodeId: from, port: { side: 'auto', percent: 0.5 } },
          to: { nodeId: to, port: { side: 'auto', percent: 0.5 } },
          data: { routeType: 'orthogonal', endArrow: 'arrow' },
        };
        edges.push(edge);
        return edge.id;
      },
    },
    renderer: {
      getNode: id => ['node-a', 'node-b'].includes(id)
        ? { getBounds: () => ({ x: id === 'node-a' ? 0 : 200, y: 0, width: 120, height: 72 }) }
        : undefined
    },
  };
  assert.throws(() => connect.execute(editor, { from: '1', to: 'node-b' }));
  assert.throws(() => connect.execute(editor, { from: 'node-a', to: 'node-a' }));
  connect.execute(editor, { from: 'node-a', to: 'node-b' });
  assert.equal(edges[0].from.nodeId, 'node-a');
  assert.equal(edges[0].to.nodeId, 'node-b');
});

test('agent uses dynamic connector ports and rejects overlapping nodes', () => {
  const connect = loadAgentTools().getAgentTools().find(tool => tool.name === 'connect_elements');
  for (const [x, y] of [
    [300, 0], [-300, 0], [0, 300], [0, -300],
  ]) {
    const edges = [];
    const editor = {
      document: { getNode: id => ({ id }) },
      documentCommands: {
        connectNodes: (from, to) => {
          const edge = {
            id: `edge-${edges.length + 1}`,
            parentId: null,
            from: { nodeId: from, port: { side: 'auto', percent: 0.5 } },
            to: { nodeId: to, port: { side: 'auto', percent: 0.5 } },
            data: { routeType: 'orthogonal', endArrow: 'arrow' },
          };
          edges.push(edge);
          return edge.id;
        },
      },
      renderer: {
        getNode: id => id === 'from' || id === 'to' ? {
          getBounds(type, relative) {
            assert.equal(type, 'box');
            assert.equal(relative, 'page');
            return { x: id === 'from' ? 0 : x, y: id === 'from' ? 0 : y, width: 120, height: 72 };
          },
        } : undefined
      },
    };
    connect.execute(editor, { from: 'from', to: 'to' });
    assert.equal(edges[0].from.port.side, 'auto');
    assert.equal(edges[0].to.port.side, 'auto');
    editor.renderer.getNode = () => ({ getBounds: () => ({ x: 0, y: 0, width: 120, height: 72 }) });
    assert.throws(() => connect.execute(editor, { from: 'from', to: 'to' }), /重叠/);
    assert.equal(edges.length, 1);
  }
});

test('agent connects with the document default connector route', () => {
  const connect = loadAgentTools().getAgentTools().find(tool => tool.name === 'connect_elements');
  const routes = [];
  const editor = {
    document: {
      getNode: id => id === 'from' || id === 'to' ? { id } : undefined,
      snapshot: () => ({ settings: { connectorRouteType: 'bezier' } }),
    },
    documentCommands: {
      connectNodes: (from, to, options) => {
        routes.push(options?.routeType);
        return 'edge-1';
      },
    },
    renderer: {
      getNode: id => ({
        getBounds: () => ({ x: id === 'from' ? 0 : 240, y: 0, width: 120, height: 72 }),
      }),
    },
  };
  const result = JSON.parse(connect.execute(editor, { from: 'from', to: 'to' }));
  assert.deepEqual(routes, ['bezier']);
  assert.equal(result.routeType, 'bezier');
});

test('agent optimize_connectors resets only connector targets', async () => {
  const tools = loadAgentTools().getAgentTools();
  const optimize = tools.find(tool => tool.name === 'optimize_connectors');
  assert.ok(optimize);
  const calls = [];
  const editor = {
    app: { editor: { list: [{ __id: 'edge-1' }, { __id: 'node-1' }] } },
    document: {
      snapshot: () => ({ nodes: [], edges: [{ id: 'edge-1' }, { id: 'edge-2' }] }),
      getNode: id => id === 'node-1' ? { id } : undefined,
    },
    renderer: { getId: node => node['__id'] },
    commands: {
      async execute(name, payload) {
        calls.push({ name, payload });
        return { success: true, message: '已重算 1 条连线的端点' };
      },
    },
  };

  assert.equal(await optimize.execute(editor, {}), '已重算 1 条连线的端点');
  assert.equal(calls[0].name, 'document.connectors.resetPorts');
  assert.equal(JSON.stringify(calls[0].payload), '{"ids":["edge-1"]}');

  await optimize.execute(editor, { ids: ['edge-2'] });
  assert.equal(JSON.stringify(calls[1].payload), '{"ids":["edge-2"]}');
  await assert.rejects(optimize.execute(editor, { ids: ['node-1'] }), /非连接线/);
  assert.equal(calls.length, 2);
});

test('agent configuration keeps only URL/Key/Model and ignores legacy fields', () => {
  let stored;
  let sessionKey;
  const configModule = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-config.ts', {}, {
    URL, localStorage: { getItem: () => stored, setItem(_key, value) { stored = value; } },
    sessionStorage: {
      getItem: () => sessionKey ?? null,
      setItem(_key, value) { sessionKey = value; },
      removeItem() { sessionKey = undefined; },
    },
  });
  const config = {
    apiUrl: 'https://api.openai.com/v1/chat/completions', apiKey: 'example',
    model: 'user-supplied-model', rememberApiKey: true, lockCanvasDuringRun: true,
  };
  assert.equal(configModule.isConfigValid(config), true);
  assert.equal(configModule.AGENT_PROVIDERS, undefined);
  assert.equal(configModule.loadAgentConfig().apiUrl, '');
  assert.equal(configModule.loadAgentConfig().model, '');
  assert.equal(configModule.isConfigValid({ ...config, model: '' }), false);
  // 基础地址（如 ModelScope / OpenAI /v1）自动补全 Chat Completions 路径。
  assert.equal(configModule.getApiEndpoint({ ...config, apiUrl: 'https://api-inference.modelscope.cn/v1' }), 'https://api-inference.modelscope.cn/v1/chat/completions');
  assert.equal(configModule.getApiEndpoint({ ...config, apiUrl: 'https://api.openai.com/' }), 'https://api.openai.com/chat/completions');
  assert.equal(configModule.getApiEndpoint({ ...config, apiUrl: 'https://proxy.test/v2/chat/completions?api-version=1' }), 'https://proxy.test/v2/chat/completions?api-version=1');
  assert.equal(configModule.isAnthropicEndpoint, undefined);
  configModule.saveAgentConfig(config);
  assert.equal(configModule.loadAgentConfig().apiKey, 'example');
  assert.equal(JSON.parse(stored).apiKey, 'example');
  assert.equal(sessionKey, undefined);
  configModule.saveAgentConfig({ ...config, rememberApiKey: false });
  assert.equal(configModule.loadAgentConfig().apiKey, 'example');
  assert.equal(sessionKey, 'example');
  assert.equal(JSON.parse(stored).apiKey, '');
  stored = JSON.stringify({ ...config, rememberApiKey: false, apiKey: 'stored-key' });
  sessionKey = 'current-session-key';
  assert.equal(configModule.loadAgentConfig().apiKey, 'current-session-key');
  assert.equal(sessionKey, 'current-session-key');
  sessionKey = undefined;
  stored = JSON.stringify({ ...config, rememberApiKey: false, apiKey: 'stored-key' });
  assert.equal(configModule.loadAgentConfig().apiKey, '');
  assert.equal(JSON.parse(stored).apiKey, 'stored-key');
  assert.equal(configModule.isConfigValid({ ...config, apiUrl: 'javascript:example' }), false);
  // 明文 http 允许本机或可信内网代理，非本机回环地址给出安全提示；本机服务可免密钥。
  assert.equal(configModule.isConfigValid({ ...config, apiUrl: 'http://example.test/v1/chat/completions' }), true);
  assert.equal(configModule.isInsecureEndpoint({ ...config, apiUrl: 'http://example.test/v1/chat/completions' }), true);
  assert.equal(configModule.isInsecureEndpoint({ ...config, apiUrl: 'http://127.0.0.1:11434/v1/chat/completions' }), false);
  assert.equal(configModule.isConfigValid({ ...config, apiUrl: 'http://127.0.0.1:11434/v1/chat/completions', apiKey: '' }), true);
  assert.equal(configModule.isConfigValid({ ...config, apiUrl: 'http://[::1]:11434/v1/chat/completions', apiKey: '' }), true);
  assert.equal(configModule.isConfigValid({ ...config, apiUrl: 'https://example.test/v1/chat/completions' }), true);
  assert.match(configModule.getConfigError({ ...config, model: '' }), /模型 ID/);
  assert.match(configModule.getConfigError({ ...config, apiUrl: 'not-a-url' }), /完整端点/);
  assert.match(configModule.getConfigError({ ...config, apiKey: '' }), /API Key/);
  assert.equal(configModule.getConfigError({ ...config, apiUrl: 'http://127.0.0.1:11434/v1/chat/completions', apiKey: '' }), undefined);
  // 新配置默认不在 localStorage 持久化密钥。
  stored = undefined;
  sessionKey = undefined;
  assert.equal(configModule.loadAgentConfig().rememberApiKey, false);
  // 旧配置中的厂商、温度与上限字段被忽略，不再持久化或限制任务。
  const legacyKeys = ['provider', 'temperature', 'maxToolCalls', 'maxToolRounds', 'maxHistoryMessages', 'contextTokenBudget', 'requestTimeoutMs', 'decisionMode'];
  stored = JSON.stringify({ ...config, provider: 'openai', temperature: 0.7, maxToolCalls: 240, maxToolRounds: 90, maxHistoryMessages: 50, contextTokenBudget: 99999, requestTimeoutMs: 1000, decisionMode: 'confirm' });
  const legacy = configModule.loadAgentConfig();
  for (const key of legacyKeys) assert.equal(legacy[key], undefined);
  configModule.saveAgentConfig(config);
  for (const key of legacyKeys) assert.equal(JSON.parse(stored)[key], undefined);
  stored = undefined;
  stored = JSON.stringify({ ...config, lockCanvasDuringRun: undefined });
  assert.equal(configModule.loadAgentConfig().lockCanvasDuringRun, true);
  stored = JSON.stringify({ ...config, lockCanvasDuringRun: false });
  assert.equal(configModule.loadAgentConfig().lockCanvasDuringRun, false);
  stored = JSON.stringify({ apiKey: 'old-format' });
  sessionKey = undefined;
  assert.equal(configModule.loadAgentConfig().apiKey, '');
  // 旧版按 provider 拼接基础地址的配置在加载时迁移为完整端点。
  stored = JSON.stringify({ provider: 'openai', apiUrl: 'https://api.openai.com/v1/', apiKey: 'k', model: 'm', rememberApiKey: true });
  assert.equal(configModule.loadAgentConfig().apiUrl, 'https://api.openai.com/v1/chat/completions');
  stored = JSON.stringify({ provider: 'anthropic', apiUrl: 'https://api.anthropic.com/v1', apiKey: 'k', model: 'm', rememberApiKey: true });
  assert.equal(configModule.loadAgentConfig().apiUrl, 'https://api.anthropic.com/v1/chat/completions');
  stored = JSON.stringify({ provider: 'custom', apiUrl: 'https://proxy.test/v1/chat/completions', apiKey: 'k', model: 'm', rememberApiKey: true });
  assert.equal(configModule.loadAgentConfig().apiUrl, 'https://proxy.test/v1/chat/completions');
});

test('agent intent snapshot prioritizes nodes mentioned in the user instruction', () => {
  const { buildIntentCanvasSnapshot } = loadAgentTools();
  const nodes = Array.from({ length: 30 }, (_, index) => ({
    id: `filler-${index}`, type: 'Task', version: 1,
    data: { x: index * 140, y: 0, width: 120, height: 72, text: `普通步骤 ${index}` }, children: [],
  }));
  nodes.push({
    id: 'approval-id', type: 'Task', version: 1,
    data: { x: 5000, y: 0, width: 120, height: 72, text: '审批节点' }, children: [],
  });
  const document = {
    id: 'doc-intent', nodes,
    edges: [{
      id: 'edge-approval', parentId: null,
      from: { nodeId: 'filler-29', port: { side: 'right', percent: 0.5 } },
      to: { nodeId: 'approval-id', port: { side: 'left', percent: 0.5 } },
      data: { routeType: 'orthogonal' },
    }],
  };
  const editor = {
    document: { snapshot: () => document },
    app: { tree: { scaleX: 1 }, editor: { list: [] } },
    renderer: { getId: element => element.id },
  };
  const snapshot = JSON.parse(buildIntentCanvasSnapshot(editor, '把审批节点改成橙色'));
  assert.equal(snapshot.nodeCount, 31);
  assert.ok(snapshot.nodes.some(node => node.id === 'approval-id'));
  assert.equal(snapshot.edges.length, 1);
  assert.equal(snapshot.edges[0].id, 'edge-approval');
  assert.equal(snapshot.truncated, true);
  const generic = JSON.parse(buildIntentCanvasSnapshot(editor, '重新梳理画布元素'));
  assert.equal(generic.nodes.length, 24);
  assert.equal(generic.truncated, true);
});

test('agent canvas info returns bounded logical nodes, text, connections and truncation metadata', () => {
  const tool = loadAgentTools().getAgentTools().find(candidate => candidate.name === 'get_canvas_info');
  const document = {
    nodes: [
      { id: 'start-id', type: 'Task', version: 1, data: { x: 10, y: 20, width: 120, height: 72, text: 'Start' }, children: [] },
      {
        id: 'end-id', type: 'Task', version: 1, data: { x: 300, y: 20, width: 120, height: 72 }, children: [
          { id: 'end-text', type: 'Text', version: 1, data: { text: 'Finish' }, children: [] },
        ]
      },
    ],
    edges: [{
      id: 'edge-id', parentId: null,
      from: { nodeId: 'start-id', port: { side: 'right', percent: 0.5 } },
      to: { nodeId: 'end-id', port: { side: 'left', percent: 0.5 } },
      data: { routeType: 'orthogonal' },
    }],
  };
  const editor = {
    document: { snapshot: () => document },
    app: { tree: { children: [{}, {}], scaleX: 1.25 }, editor: { list: [] } },
    renderer: { getId: element => element.id },
  };
  const summary = JSON.parse(tool.execute(editor, {}));
  assert.equal(summary.nodeCount, 3);
  assert.equal(summary.edgeCount, 1);
  assert.equal(summary.zoomPercent, 125);
  assert.equal(summary.nodes.find(node => node.id === 'end-id').text, 'Finish');
  assert.equal(summary.edges[0].from.nodeId, 'start-id');
  assert.equal(summary.edges[0].to.port.side, 'left');
  assert.equal(summary.truncated, false);

  document.nodes = Array.from({ length: 130 }, (_, index) => ({
    id: `node-${index}`, type: 'Task', version: 1, data: { x: index, y: 0 }, children: [],
  }));
  const large = JSON.parse(tool.execute(editor, {}));
  assert.equal(large.nodeCount, 130);
  assert.equal(large.nodes.length, 80);
  assert.equal(large.truncated, true);
  assert.equal(large.nextOffsetNodes, 80);
});

test('agent canvas info paginates and filters complex canvases without losing structure', () => {
  const tool = loadAgentTools().getAgentTools().find(candidate => candidate.name === 'get_canvas_info');
  const container = {
    id: 'group-1', type: 'Group', version: 1, data: { name: '阶段一', x: 0, y: 0 }, children: [
      { id: 'child-1', type: 'Task', version: 1, data: { kind: 'flow_process', text: '审批', x: 10, y: 10 }, children: [] },
      { id: 'child-2', type: 'Task', version: 1, data: { kind: 'flow_decision', text: '驳回', x: 10, y: 100 }, children: [] },
    ],
  };
  const root = {
    id: 'root-1', type: 'Task', version: 1, data: { kind: 'flow_process', text: '开始', x: 200, y: 0 }, children: [],
  };
  const makeEdge = (id, from, to) => ({ id, parentId: null, from: { nodeId: from }, to: { nodeId: to }, data: {} });
  const document = {
    nodes: [container, root],
    edges: [makeEdge('e-1', 'root-1', 'child-1'), makeEdge('e-2', 'child-1', 'child-2'), makeEdge('e-3', 'root-1', 'child-2')],
    settings: { connectorRouteType: 'orthogonal' },
  };
  const editor = {
    document: { snapshot: () => document },
    app: { tree: { scaleX: 1 }, editor: { list: [] } },
    renderer: { getId: element => element.id },
  };
  const first = JSON.parse(tool.execute(editor, { max_nodes: 2, max_edges: 1 }));
  assert.equal(first.nodeCount, 4);
  assert.deepEqual(first.nodes.map(node => node.id), ['group-1', 'root-1']);
  assert.equal(first.nodes[0].childCount, undefined);
  assert.equal(first.groups.length, 1);
  assert.equal(first.groups[0].id, 'group-1');
  assert.equal(first.groups[0].childCount, 2);
  assert.equal(first.nodeKinds.flow_process, 2);
  assert.equal(first.nodeKinds.flow_decision, 1);
  assert.equal(first.nextOffsetNodes, 2);
  assert.equal(first.nextOffsetEdges, 1);
  assert.equal(first.truncated, true);

  const second = JSON.parse(tool.execute(editor, { max_nodes: 2, offset_nodes: 2 }));
  assert.deepEqual(second.nodes.map(node => node.id), ['child-1', 'child-2']);
  assert.equal(second.nodes[0].parentId, 'group-1');
  assert.equal(second.nextOffsetNodes, undefined);

  const filtered = JSON.parse(tool.execute(editor, { query: '审批', max_nodes: 10 }));
  assert.equal(filtered.nodeCount, 1);
  assert.equal(filtered.nodes[0].id, 'child-1');

  const exact = JSON.parse(tool.execute(editor, { ids: ['root-1', 'child-2'] }));
  assert.deepEqual(exact.nodes.map(node => node.id), ['root-1', 'child-2']);

  const related = JSON.parse(tool.execute(editor, { related_node_ids: ['child-2'] }));
  assert.equal(related.matchedEdgeCount, 2);
  assert.deepEqual(related.edges.map(edge => edge.id), ['e-2', 'e-3']);
  const relatedPage = JSON.parse(tool.execute(editor, { related_node_ids: ['child-2'], max_edges: 1, offset_edges: 1 }));
  assert.deepEqual(relatedPage.edges.map(edge => edge.id), ['e-3']);
  assert.equal(relatedPage.nextOffsetEdges, undefined);
});

test('get_canvas_info clamps oversized page limits instead of failing tool validation', () => {
  const { getAgentTools, validateToolArguments } = loadAgentTools();
  const tool = getAgentTools().find(candidate => candidate.name === 'get_canvas_info');
  validateToolArguments(tool, { max_nodes: 100, max_edges: 500 });
  assert.throws(() => validateToolArguments(tool, { max_nodes: '100' }), /数值参数/);

  const nodes = Array.from({ length: 120 }, (_, index) => ({
    id: `node-${index}`, type: 'Task', version: 1, data: { text: `步骤 ${index}` }, children: [],
  }));
  const editor = {
    document: { snapshot: () => ({ nodes, edges: [], settings: {} }) },
    app: { tree: { scaleX: 1 }, editor: { list: [] } },
    renderer: { getId: element => element.id },
  };
  const result = JSON.parse(tool.execute(editor, { max_nodes: 100, max_edges: 500 }));
  assert.equal(result.nodes.length, 80);
  assert.equal(result.nextOffsetNodes, 80);
});

test('agent search paginates large canvases and filters by kind', () => {
  const search = loadAgentTools().getAgentTools().find(candidate => candidate.name === 'search_elements');
  const nodes = Array.from({ length: 150 }, (_, index) => ({
    id: `node-${index}`, type: 'Task', version: 1,
    data: { kind: index % 2 ? 'flow_decision' : 'flow_process', text: `步骤 ${index}` },
    children: [],
  }));
  const editor = { document: { snapshot: () => ({ nodes, edges: [] }) } };
  const first = JSON.parse(search.execute(editor, { limit: 100 }));
  assert.equal(first.total, 150);
  assert.equal(first.matches.length, 100);
  assert.equal(first.truncated, true);
  assert.equal(first.nextOffset, 100);
  const rest = JSON.parse(search.execute(editor, { offset: 100, limit: 100 }));
  assert.equal(rest.matches.length, 50);
  assert.equal(rest.truncated, false);
  assert.equal(rest.matches[0].id, 'node-100');
  const decisions = JSON.parse(search.execute(editor, { kind: 'flow_decision', limit: 5 }));
  assert.equal(decisions.total, 75);
  assert.equal(decisions.matches[0].id, 'node-1');
  assert.equal(decisions.nextOffset, 5);
});

test('agent search returns document ids and style/text tools target them without changing selection', async () => {
  const tools = loadAgentTools().getAgentTools();
  const nodes = [{ id: '123-node', type: 'Task', data: { text: 'Approval', x: 50 }, children: [] }];
  const calls = [];
  const editor = {
    document: { snapshot: () => ({ nodes, edges: [] }), getNode: id => nodes.find(node => node.id === id) },
    app: { editor: { list: [] } },
    commands: { async execute(name, payload) { calls.push({ name, payload }); return { success: true }; } },
  };
  const result = JSON.parse(tools.find(tool => tool.name === 'search_elements').execute(editor, { query: 'approval' }));
  assert.equal(result.matches[0].id, '123-node');
  await tools.find(tool => tool.name === 'set_style').execute(editor, { ids: ['123-node'], fill: 'red' });
  await tools.find(tool => tool.name === 'modify_text').execute(editor, { ids: ['123-node'], text: 'Done' });
  assert.equal(JSON.stringify(calls[0].payload), JSON.stringify({ ids: ['123-node'], patch: { fill: 'red' } }));
  assert.equal(calls[1].payload.patch.text, 'Done');
  assert.equal(editor.app.editor.list.length, 0);
  assert.throws(() => tools.find(tool => tool.name === 'set_style').execute(editor, { ids: ['missing'], fill: 'red' }));
  assert.equal(calls.length, 2);
});

test('agent selects and deletes stable document ids including a single connector', async () => {
  const tools = loadAgentTools().getAgentTools();
  const nodes = [
    { id: 'node-1', type: 'Task', data: { text: 'Approval', x: 10 }, children: [] },
    { id: 'edge-label', type: 'Text', data: { text: 'Next' }, children: [], label: { edgeId: 'edge-1' } },
  ];
  const edges = [{ id: 'edge-1', from: { nodeId: 'node-1', port: {} }, to: { x: 200, y: 40 }, data: {} }];
  const runtime = { 'node-1': { name: 'node' }, 'edge-1': { name: 'connector' } };
  let selected = [];
  const calls = [];
  const editor = {
    app: { editor: { list: [], select(items) { selected = items; } } },
    document: {
      snapshot: () => ({ nodes, edges }),
      getNode: id => nodes.find(node => node.id === id),
    },
    renderer: { getNode: id => runtime[id] },
    commands: {
      async execute(name, payload) {
        calls.push({ name, payload });
        return { success: true, message: 'Deleted 2 elements' };
      },
    },
  };

  const selectTool = tools.find(tool => tool.name === 'select_elements');
  const selectedResult = JSON.parse(selectTool.execute(editor, { ids: ['node-1', 'edge-1'] }));
  assert.equal(selectedResult.count, 2);
  assert.equal(JSON.stringify(selectedResult.selectedIds), '["node-1","edge-1"]');
  assert.equal(JSON.stringify(selected.map(item => item.name)), '["node","connector"]');
  assert.throws(() => selectTool.execute(editor, { ids: ['missing'] }), /目标不存在/);

  const deleteTool = tools.find(tool => tool.name === 'delete_elements');
  assert.equal(deleteTool.confirmation, undefined);
  assert.equal(await deleteTool.execute(editor, { ids: ['node-1', 'edge-1'] }), 'Deleted 2 elements');
  assert.equal(calls[0].name, 'document.elements.delete');
  assert.equal(JSON.stringify(calls[0].payload), '{"ids":["node-1","edge-1"]}');
  await assert.rejects(deleteTool.execute(editor, { ids: ['missing'] }), /目标不存在/);
  assert.equal(calls.length, 1);
});

test('agent passes parsed tool arguments straight to execution', async () => {
  let executedArguments;
  const tool = {
    name: 'delete_elements',
    category: 'interaction',
    description: 'delete',
    parameters: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } } },
    execute: (_editor, args) => { executedArguments = args; return 'deleted'; },
    transaction: false,
  };
  const service = createAgentService({}, {
    getAgentTools: () => [tool],
    validateToolArguments() { },
  });
  service.editor = { app: { editor: { list: [] } } };
  let requests = 0;
  service.requestChat = async () => ++requests === 1 ? {
    content: '',
    toolCalls: [{
      id: 'delete-1', type: 'function',
      function: { name: 'delete_elements', arguments: '{"ids":["edge-1"]}' },
    }],
  } : { content: '完成', toolCalls: [] };

  const response = await service.processMessage('删除这条连线');
  assert.equal(response.toolCalls[0].success, true);
  assert.equal(JSON.stringify(executedArguments), '{"ids":["edge-1"]}');
});

test('agent clears selection and fits the view after a drawing turn', async () => {
  const toolRuns = [];
  const adjustments = [];
  const toolModule = {
    getAgentTools: () => [{
      name: 'create_shape',
      description: 'create',
      category: 'shape',
      parameters: { type: 'object', properties: {} },
      execute: () => { toolRuns.push('create'); return JSON.stringify({ ok: true }); },
    }],
    validateToolArguments() { },
  };
  const service = createAgentService({ setTimeout }, toolModule);
  service.editor = {
    beginTransaction() { },
    endTransaction() { },
    commitInteraction() { },
    document: { snapshot: () => ({ nodes: [{ id: 'created' }] }) },
    app: { editor: { cancel: () => adjustments.push('cancel') } },
    commands: { execute: (id) => adjustments.push(id) },
  };
  service.requestChat = async () => ({
    content: '',
    toolCalls: [{ id: 't1', type: 'function', function: { name: 'create_shape', arguments: '{}' } }],
  });
  // 第二轮请求返回纯文本，结束回合。
  let round = 0;
  const originalRequest = service.requestChat;
  service.requestChat = async (...args) => {
    round++;
    if (round === 1) return originalRequest(...args);
    return { content: '画好了', toolCalls: [] };
  };
  await service.processMessage('画一个节点');
  assert.deepEqual(toolRuns, ['create']);
  assert.deepEqual(adjustments, [], ' adjustment waits for the next frame');
  const waitFor = (predicate, timeout) => new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate() || Date.now() - started >= timeout) {
        clearInterval(timer);
        resolve();
      }
    }, 10);
  });
  await waitFor(() => adjustments.length === 2, 1000);
  assert.deepEqual(adjustments, ['cancel', 'viewFit']);

  // 只聊天不画图：不应触发适应。
  const chatOnly = createAgentService({}, toolModule);
  chatOnly.editor = {
    beginTransaction() { }, endTransaction() { },
    app: { editor: { cancel: () => adjustments.push('cancel-should-not-run') } },
    commands: { execute: (id) => adjustments.push(id) },
  };
  chatOnly.requestChat = async () => ({ content: '你好', toolCalls: [] });
  await chatOnly.processMessage('你好');
  await waitFor(() => adjustments.length > 2, 100);
  assert.equal(adjustments.length, 2, ' chat-only turns must not adjust the view');
});

test('agent read-only and text-only tools skip transactions and post-turn view resets', async () => {
  const catalog = loadAgentTools().getAgentTools();
  for (const name of ['get_canvas_info', 'get_selection_info', 'screenshot_check', 'search_elements', 'list_skills', 'get_skill', 'list_tools', 'get_tool_details', 'zoom_fit', 'ask_user']) {
    assert.equal(catalog.find(tool => tool.name === name).transaction, false, `${name} must not open a history transaction`);
  }
  const toolModule = {
    getAgentTools: () => [
      {
        name: 'get_canvas_info', description: '', category: 'canvas',
        mcp: { readOnly: true }, parameters: { type: 'object', properties: {} },
        execute: () => '{}',
      },
      {
        name: 'modify_text', description: '', category: 'text',
        parameters: { type: 'object', properties: {} },
        execute: () => 'ok',
      },
    ],
    validateToolArguments() { },
  };
  const events = [];
  const service = createAgentService({}, toolModule);
  service.editor = {
    beginTransaction() { events.push('begin'); },
    endTransaction() { events.push('end'); },
    commitInteraction() { events.push('commitInteraction'); },
    app: { editor: { cancel: () => events.push('cancel') } },
    document: { snapshot: () => ({ id: 'doc-1', nodes: [{ id: 'n1' }] }) },
    commands: { execute: (id) => events.push(id) },
  };
  let calls = 0;
  service.requestChat = async () => ++calls === 1
    ? { content: '', toolCalls: [{ id: 'q1', type: 'function', function: { name: 'get_canvas_info', arguments: '{}' } }] }
    : { content: '完成', toolCalls: [] };
  await service.processMessage('查看画布');
  assert.deepEqual(events, [], 'read-only queries must not hold a history transaction or fit the view');

  events.length = 0;
  let textCalls = 0;
  service.requestChat = async () => ++textCalls === 1
    ? { content: '', toolCalls: [{ id: 't1', type: 'function', function: { name: 'modify_text', arguments: '{}' } }] }
    : { content: '完成', toolCalls: [] };
  await service.processMessage('改文字');
  assert.deepEqual(events, ['begin', 'end'], 'text edits commit via transaction without resetting the viewport');
});

test('MCP bridge coalesces autoSave flush across queued writes', async () => {
  let socket;
  class FakeSocket {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor() { socket = this; }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; }
  }
  let flushes = 0;
  const { EditorMcpBridge } = loadMcpBrowser({ WebSocket: FakeSocket }, {
    getAgentTools: () => [{
      name: 'create_shape', description: 'test', mcp: {},
      parameters: { type: 'object', properties: {} },
      execute: () => 'created',
    }], validateToolArguments() { },
  });
  const bridge = new EditorMcpBridge({
    document: { snapshot: () => ({ id: 'doc-1' }), subscribe: () => () => { } },
    beginTransaction() { }, endTransaction() { }, rollbackTransaction() { return true; },
    autoSave: { async flush() { flushes++; } },
  }, () => { });
  bridge.connect({ port: 4318, token: 'mcp-test-token-not-a-real-secret-123456', allowWrite: true });
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ type: 'ready', sessionId: socket.sent[0].session.id }) });
  for (const id of ['a', 'b']) {
    socket.onmessage({ data: JSON.stringify({ type: 'request', id, kind: 'tool', name: 'create_shape', arguments: {} }) });
  }
  await bridge.queue;
  assert.equal(flushes, 0, 'flush is deferred while write requests are queued');
  bridge.disconnect();
  assert.equal(flushes, 1, 'one flush persists all queued writes');
});

test('agent closes its history batch on success and after a long multi-round turn', async () => {
  for (const [mode, rounds] of [['standard', 1], ['stream', 12]]) {
    const { AgentService } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-service.ts', {
      './agent-config': { isConfigValid: () => true },
      './agent-tools': { getAgentTools: () => [] },
      './agent-client': { requestChat: () => response() },
      './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
    }, { AbortController, structuredClone });
    let depth = 0;
    let endings = 0;
    let requests = 0;
    const editor = {
      beginTransaction() { depth++; },
      endTransaction() { depth--; endings++; },
      autoSave: { async flush() { } },
    };
    const service = new AgentService(editor, {});
    service.getCanvasContext = () => '';
    service.executeToolCall = async () => ({ name: 'test', arguments: {}, success: true, result: 'ok' });
    const toolCalls = [{ id: 'tool-1', type: 'function', function: { name: 'test', arguments: '{}' } }];
    function response() {
      assert.equal(depth, 0, 'network requests must not hold history transactions');
      requests++;
      return requests <= rounds ? { content: '', toolCalls } : { content: 'done', toolCalls: [] };
    }
    await service.processMessage('test', mode === 'stream' ? { onToken() { } } : {});
    assert.equal(depth, 0);
    assert.equal(endings, rounds);
    assert.equal(requests, rounds + 1);
    const history = service.getHistory();
    for (const [index, message] of history.entries()) {
      for (const call of message.tool_calls ?? []) {
        assert.ok(history.slice(index + 1).some(result => result.role === 'tool' && result.tool_call_id === call.id));
      }
    }
  }
});

test('agent recovers canvas projection when a turn throws unexpectedly', async () => {
  const rendered = [];
  const { AgentService } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-service.ts', {
    './agent-config': { isConfigValid: () => true },
    './agent-tools': { getAgentTools: () => [] },
    './agent-client': { requestChat: async () => ({ content: '', toolCalls: [{ id: 't', type: 'function', function: { name: 'broken', arguments: '{}' } }] }) },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, { AbortController, structuredClone });
  const snapshot = { id: 'doc-recover', nodes: [] };
  const editor = {
    beginTransaction() { }, endTransaction() { }, rollbackTransaction() { return true; },
    autoSave: { async flush() { } },
    document: { snapshot: () => snapshot },
    renderer: { render: (doc) => rendered.push(doc) },
  };
  const service = new AgentService(editor, {});
  service.getCanvasContext = () => '';
  service.executeToolCall = async () => { throw new Error('投影失败'); };
  const reply = await service.processMessage('修复画布');
  assert.match(reply.content, /处理消息时出错/);
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0], snapshot);
  assert.equal(editor.isInTransaction, undefined);
});

test('agent long tasks keep full tool results and resume with a hint without caps', async () => {
  const toolCalls = [{ id: 'tool-long', type: 'function', function: { name: 'test', arguments: '{}' } }];
  const prompts = [];
  let refineRequests = 0;
  let longTurn = false;
  let longTurnRequests = 0;
  const { AgentService } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-service.ts', {
    './agent-config': { isConfigValid: () => true },
    './agent-tools': { getAgentTools: () => [] },
    './agent-client': {
      requestChat: async (_config, messages) => {
        const system = messages[0].content;
        prompts.push(system);
        if (system.includes('把旧对话精炼成结构化上下文')) {
          refineRequests++;
          return { content: JSON.stringify({ goals: ['完成长任务'], decisions: [], entities: ['node-1'], pending: ['剩余步骤'], failures: [], notes: [] }), toolCalls: [] };
        }
        if (!longTurn) return { content: '已了解任务', toolCalls: [] };
        if (++longTurnRequests > 25) throw new Error('single time out');
        return { content: '', toolCalls };
      },
    },
    './agent-question': loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-question.ts'),
  }, { AbortController, structuredClone });
  const service = new AgentService({ beginTransaction() { }, endTransaction() { }, autoSave: { async flush() { } } }, {});
  service.getCanvasContext = () => '';
  service.executeToolCall = async () => ({ name: 'test', arguments: {}, success: true, result: 'x'.repeat(1000) });
  await service.processMessage('先确认需求');
  longTurn = true;
  const reply = await service.processMessage('执行长任务');
  assert.match(reply.content, /任务已中断.*single time out/);
  assert.equal(refineRequests, 0, 'no automatic in-turn refinement requests');
  const checkpoint = service.getTask();
  assert.equal(checkpoint.status, 'interrupted');
  assert.equal(checkpoint.toolCount, 25);
  const history = service.getHistory();
  const toolMessages = history.filter(message => message.role === 'tool');
  assert.equal(JSON.parse(toolMessages[0].content).result, 'x'.repeat(1000), 'tool results are not truncated');
  for (const [index, message] of history.entries()) {
    for (const call of message.tool_calls ?? []) {
      assert.ok(history.slice(index + 1).some(result => result.role === 'tool' && result.tool_call_id === call.id));
    }
  }
  longTurn = false;
  const promptCount = prompts.length;
  const resumed = await service.processMessage('继续');
  assert.equal(resumed.toolCalls.length, 0);
  assert.ok(prompts[promptCount].includes('[任务续跑]'));
  assert.equal(service.getHistory().some(message => message.content.includes('[任务续跑]')), false);
});

test('agent insert_template reports created document IDs for follow-up edits', async () => {
  const { getAgentTools } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-tools.ts', {
    './screenshot-check': {},
    '@leafer-flow/core/constants': { ACTION_NAME: {} },
    '@leafer-flow/core/tool-definitions': { toolDefinitions: [] },
    '@leafer-flow/core/core/drawing-settings': { getConnectorRouteType: () => 'orthogonal' },
    '../../../templates/defs': {
      getTemplateStyle: () => ({}),
      templateMap: { demo: () => ({ graph: { nodes: [], edges: [] } }) },
    },
    '../../../templates/insert': {
      insertTemplateFlow: () => ({ nodeIds: ['node-template-1', 'node-template-2'], edgeCount: 1, labelCount: 0 }),
    },
    '../../templates/registry': { TemplateRegistry: { isValidKind: kind => kind === 'demo' } },
    './agent-skills': { getAgentSkills: () => [] },
    './agent-question': { validateUserAnswer: () => true },
  }, { crypto });
  const tool = getAgentTools().find(candidate => candidate.name === 'insert_template');
  const result = JSON.parse(await tool.execute({}, { template_type: 'demo' }));
  assert.deepEqual([...result.nodeIds], ['node-template-1', 'node-template-2']);
  assert.equal(result.edgeCount, 1);
  assert.equal(result.labelCount, 0);
});

test('agent checkpoint carries key document IDs across turns on the same document', () => {
  const { createAgentTask, recordToolResult } = loadModule('packages/builtin-plugins/src/builtin/plugins/agent/agent-task.ts');
  const first = createAgentTask('画流程', { documentId: 'doc-1', revision: 3 });
  const updated = recordToolResult(first, 'call-1', {
    name: 'insert_template', arguments: {}, success: true,
    documentId: 'doc-1', revision: 4,
    result: JSON.stringify({ nodeIds: ['node-template-1', 'node-template-2'], edgeCount: 1 }),
  });
  const second = createAgentTask('把节点改成橙色', { documentId: 'doc-1', revision: 4 }, updated);
  assert.deepEqual([...second.keyEntityIds], ['node-template-1', 'node-template-2']);
  const otherDocument = createAgentTask('另一张画布', { documentId: 'doc-2' }, updated);
  assert.deepEqual([...otherDocument.keyEntityIds], []);
});

test('agent runs consecutive read-only tool calls concurrently', async () => {
  const service = createAgentService({}, loadAgentTools());
  let active = 0;
  let maxActive = 0;
  service.executeToolCall = async (call) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 10));
    active--;
    return { name: call.function.name, arguments: {}, success: true, result: 'ok' };
  };
  let round = 0;
  service.requestChat = async () => ++round === 1 ? {
    content: '',
    toolCalls: [
      { id: 'read-1', type: 'function', function: { name: 'get_canvas_info', arguments: '{}' } },
      { id: 'read-2', type: 'function', function: { name: 'list_skills', arguments: '{}' } },
    ],
  } : { content: '完成', toolCalls: [] };
  const reply = await service.processMessage('查询画布与技能');
  assert.equal(maxActive, 2);
  assert.equal(reply.toolCalls.length, 2);
  assert.ok(reply.toolCalls.every(result => result.success));
});

test('agent wire schema omits duplicate shape enum while local validation keeps it', async () => {
  const service = createAgentService({}, loadAgentTools());
  let wireTools;
  service.requestChat = async (_config, _messages, options) => {
    wireTools = options.tools;
    return { content: '完成', toolCalls: [] };
  };
  await service.processMessage('画一个矩形');
  const batch = wireTools.find(tool => tool.function.name === 'batch_create_shapes');
  const single = wireTools.find(tool => tool.function.name === 'create_shape');
  assert.equal(batch.function.parameters.properties.shape_type.enum, undefined);
  assert.ok(single.function.parameters.properties.shape_type.enum.length > 40);
  const { getAgentTools, validateToolArguments } = loadAgentTools();
  assert.throws(
    () => validateToolArguments(getAgentTools().find(tool => tool.name === 'batch_create_shapes'), { shape_type: 'not-a-shape', count: 1 }),
    /不支持的参数值/,
  );
});

test('agent wire request folds older bulky tool call arguments without duplicate folded result arguments', async () => {
  const service = createAgentService({}, loadAgentTools());
  const bigText = '文本'.repeat(700);
  const bigArgs = JSON.stringify({ shape_type: 'rect', count: 1, start_x: 100, texts: [bigText] });
  const bulkQuery = '画布信息'.repeat(200);
  service.restoreHistory([
    { role: 'user', content: '开始' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'batch_create_shapes', arguments: bigArgs } }] },
    { role: 'tool', tool_call_id: 'c1', content: JSON.stringify({ name: 'batch_create_shapes', arguments: { shape_type: 'rect', count: 1 }, success: true, documentId: 'doc-1', revision: 2, result: 'ok' }) },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'get_canvas_info', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c2', content: JSON.stringify({ name: 'get_canvas_info', arguments: {}, success: true, documentId: 'doc-1', revision: 2, result: bulkQuery }) },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c3', type: 'function', function: { name: 'get_selection_info', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c3', content: JSON.stringify({ name: 'get_selection_info', arguments: {}, success: true, documentId: 'doc-1', revision: 2, result: '{}' }) },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c4', type: 'function', function: { name: 'list_skills', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c4', content: JSON.stringify({ name: 'list_skills', arguments: {}, success: true, documentId: 'doc-1', revision: 2, result: '[]' }) },
  ]);
  let wire;
  service.requestChat = async (_config, messages) => {
    wire = messages;
    return { content: '完成', toolCalls: [] };
  };
  await service.processMessage('继续');
  const olderCall = wire.find(message => message.role === 'assistant' && message.tool_calls?.some(call => call.id === 'c1'));
  const foldedArguments = JSON.parse(olderCall.tool_calls[0].function.arguments);
  assert.equal(foldedArguments.folded, true);
  assert.equal(foldedArguments.shape_type, 'rect');
  assert.equal(foldedArguments.texts, undefined);
  const foldedResult = JSON.parse(wire.find(message => message.role === 'tool' && message.tool_call_id === 'c2').content);
  assert.deepEqual(foldedResult.arguments, {});
  assert.match(foldedResult.result, /get_canvas_info 查询结果已折叠/);
  assert.equal(service.getHistory().some(message => JSON.stringify(message).includes(bigText)), true);
});

test('agent node index resolves nested nodes through structurally shared subtrees', () => {
  const tool = loadAgentTools().getAgentTools().find(candidate => candidate.name === 'get_canvas_info');
  const sharedChildren = [
    { id: 'nested-text', type: 'Text', version: 1, data: { text: '保留文本' }, children: [] },
  ];
  const group = { id: 'group-1', type: 'Group', version: 1, data: { name: '分组' }, children: sharedChildren };
  let document = { id: 'doc-index', nodes: [group], edges: [] };
  const editor = {
    document: { snapshot: () => document },
    app: { tree: { children: [], scaleX: 1 }, editor: { list: [] } },
    renderer: { getId: element => element.id },
  };
  const first = JSON.parse(tool.execute(editor, { ids: ['nested-text'] }));
  assert.equal(first.nodes.length, 1);
  assert.equal(first.nodes[0].id, 'nested-text');
  document = {
    id: 'doc-index',
    nodes: [group, { id: 'added-node', type: 'Task', version: 1, data: { text: '新增' }, children: [] }],
    edges: [],
  };
  const second = JSON.parse(tool.execute(editor, { ids: ['nested-text', 'added-node'] }));
  assert.equal(second.nodes.length, 2);
  assert.ok(second.nodes.some(node => node.id === 'nested-text'));
  assert.ok(second.nodes.some(node => node.id === 'added-node'));
});

test('agent intent snapshot finds targets beyond the first 80 nodes via the document index', () => {
  const { buildIntentCanvasSnapshot } = loadAgentTools();
  const { document, commands } = createDocumentRuntime();
  for (let index = 0; index < 120; index++) {
    commands.insertNode({ id: `filler-${index}`, type: 'Task', version: 1, data: { x: index * 140, y: 0, width: 120, height: 72, text: `普通步骤 ${index}` }, children: [] });
  }
  commands.insertNode({ id: 'approval-late', type: 'Task', version: 1, data: { x: 9000, y: 0, width: 120, height: 72, text: '审批节点' }, children: [] });
  commands.insertEdge({ id: 'edge-late', parentId: null, from: { nodeId: 'filler-119', port: { side: 'right', percent: 0.5, extra: 'ignored' } }, to: { nodeId: 'approval-late', port: { side: 'left', percent: 0.5 } }, data: {} });
  const editor = {
    document,
    app: { tree: { scaleX: 1 }, editor: { list: [] } },
    renderer: { getId: element => element.id },
  };
  const snapshot = JSON.parse(buildIntentCanvasSnapshot(editor, '把审批节点改成橙色'));
  assert.equal(snapshot.nodeCount, 121);
  assert.equal(snapshot.snapshotMode, 'intent');
  assert.ok(snapshot.nodes.some(node => node.id === 'approval-late'));
  assert.equal(snapshot.nextOffsetNodes, undefined);
  assert.match(snapshot.lookupHint, /search_elements/);
  assert.equal(snapshot.edges[0].id, 'edge-late');
  assert.equal(snapshot.edges[0].from.extra, undefined);
  assert.equal(snapshot.edges[0].from.side, 'right');
  assert.equal(snapshot.nodes.find(node => node.id === 'approval-late').width, undefined, 'text/style intent omits geometry size');
  const layout = JSON.parse(buildIntentCanvasSnapshot(editor, '重新排列审批节点的位置'));
  assert.ok(layout.nodes.some(node => node.id === 'approval-late' && node.width === 120));
  const generic = JSON.parse(buildIntentCanvasSnapshot(editor, '查看画布'));
  assert.equal(generic.snapshotMode, 'bfs');
  assert.equal(generic.nodes.length, 24);
  assert.equal(generic.nextOffsetNodes, 24);
});

test('agent canvas tools use the document index for keyword, id and adjacency queries', () => {
  const tools = loadAgentTools().getAgentTools();
  const { document, commands } = createDocumentRuntime();
  commands.insertNode({ id: 'n1', type: 'Task', version: 1, data: { kind: 'approve', text: '审批' }, children: [] });
  commands.insertNode({ id: 'n2', type: 'Task', version: 1, data: { kind: 'submit', text: '提交' }, children: [] });
  commands.insertEdge({ id: 'e1', parentId: null, from: { nodeId: 'n1', port: {} }, to: { nodeId: 'n2', port: {} }, data: {} });
  const editor = {
    document,
    app: { tree: { children: [], scaleX: 1 }, editor: { list: [] } },
    renderer: { getId: element => element.id },
  };
  const info = tools.find(tool => tool.name === 'get_canvas_info');
  const search = tools.find(tool => tool.name === 'search_elements');
  const byQuery = JSON.parse(info.execute(editor, { query: '审批' }));
  assert.equal(byQuery.nodes.length, 1);
  assert.equal(byQuery.nodes[0].id, 'n1');
  const byKind = JSON.parse(search.execute(editor, { kind: 'submit' }));
  assert.equal(byKind.total, 1);
  assert.equal(byKind.matches[0].id, 'n2');
  const related = JSON.parse(info.execute(editor, { related_node_ids: ['n1'] }));
  assert.equal(related.edges.length, 1);
  assert.equal(related.edges[0].id, 'e1');
});

test('shape creation tools use per-shape library defaults and non-overlapping spacing', () => {
  const tools = loadAgentTools().getAgentTools();
  const single = [];
  const batch = [];
  const editor = {
    createShape(spec) { single.push(spec); return { id: 'created' }; },
    createShapes(specs) { batch.push(...specs); return specs.map((spec, index) => ({ id: `created-${index}` })); },
    renderer: { getId: element => element.id },
  };
  const create = tools.find(tool => tool.name === 'create_shape');
  const batchCreate = tools.find(tool => tool.name === 'batch_create_shapes');
  create.execute(editor, { shape_type: 'flow_document', text: '文档' });
  assert.equal(single[0].width, 132);
  assert.equal(single[0].height, 82);
  const result = JSON.parse(batchCreate.execute(editor, { shape_type: 'flow_document', count: 2, columns: 1 }));
  assert.equal(result.layout.spacing_y, 110);
  assert.equal(batch[0].y, 100);
  assert.equal(batch[1].y, 210);
  assert.equal(batch[0].height, 82);
});

test('layout rules estimate text height, detect conflicts and relax positions', () => {
  const rules = loadModule('packages/core/src/core/layout-rules.ts');
  const short = rules.estimateNodeSize({ width: 132, height: 72, text: '开始' });
  const long = rules.estimateNodeSize({ width: 132, height: 72, text: '审核是否通过，需要较长文本换行显示' });
  assert.equal(short.height, 72);
  assert.ok(long.height > short.height);
  const boxes = [
    { id: 'a', x: 0, y: 0, width: 120, height: 60 },
    { id: 'b', x: 100, y: 10, width: 120, height: 60 },
  ];
  assert.equal(rules.findLayoutConflicts(boxes, 28).length, 1);
  const relaxed = rules.resolveLayoutConflicts(boxes, 28);
  assert.equal(rules.findLayoutConflicts(boxes.map((box) => ({ ...box, ...relaxed.get(box.id) })), 28).length, 0);
  const layered = rules.computeLayeredLayout(
    [{ id: 'a', width: 120, height: 60 }, { id: 'b', width: 120, height: 60 }, { id: 'c', width: 120, height: 60 }],
    [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
    { direction: 'TB', gap: 40 },
  );
  assert.ok(layered.get('b').y >= layered.get('a').y + 60 + 40);
  assert.ok(layered.get('c').y >= layered.get('b').y + 60 + 40);
});

test('create_flowchart builds layered nodes and connectors from semantic keys without coordinates', () => {
  const { getAgentTools, validateToolArguments } = loadAgentTools();
  const createFlowchart = getAgentTools().find(tool => tool.name === 'create_flowchart');
  const specs = [];
  const edges = [];
  const editor = {
    document: { snapshot: () => ({ settings: {} }) },
    createShapes(items) {
      specs.push(...items);
      return items.map((_, index) => ({ id: `node-${index}` }));
    },
    renderer: { getId: element => element.id },
    documentCommands: {
      connectNodes(from, to, options) {
        edges.push({ from, to, options });
        return `edge-${edges.length}`;
      },
    },
  };
  const args = {
    nodes: [
      { key: 'start', text: '开始', shape: 'flow_start_end' },
      { key: 'check', text: '审核是否通过，需要较长文本换行显示', shape: 'flow_decision' },
      { key: 'end', text: '结束', shape: 'flow_start_end' },
    ],
    edges: [{ from: 'start', to: 'check' }, { from: 'check', to: 'end' }],
    direction: 'TB',
  };
  validateToolArguments(createFlowchart, args);
  assert.throws(() => validateToolArguments(createFlowchart, { ...args, nodes: [{ key: 'a', unknown: 1 }] }), /未知参数/);
  assert.throws(() => validateToolArguments(createFlowchart, { ...args, nodes: [{ text: 'missing key' }] }), /缺少参数/);
  const result = JSON.parse(createFlowchart.execute(editor, args));
  assert.deepEqual(result.nodeIds, { start: 'node-0', check: 'node-1', end: 'node-2' });
  assert.deepEqual(result.edgeIds, ['edge-1', 'edge-2']);
  assert.deepEqual(edges.map((edge) => `${edge.from}->${edge.to}`), ['node-0->node-1', 'node-1->node-2']);
  assert.equal(edges[0].options.routeType, 'orthogonal');
  assert.ok(edges[0].options.stroke && edges[1].options.stroke, ' connectors receive stroke colors');
  assert.notEqual(edges[0].options.stroke, edges[1].options.stroke, ' different sources get distinct colors');
  assert.equal(specs.length, 3);
  assert.ok(specs[1].height > specs[0].height, 'long text expands the node height');
  const { findLayoutConflicts } = loadModule('packages/core/src/core/layout-rules.ts');
  assert.equal(findLayoutConflicts(specs.map((spec, index) => ({ id: `node-${index}`, ...spec })), 28).length, 0);
  assert.throws(() => createFlowchart.execute(editor, { ...args, edges: [{ from: 'start', to: 'missing' }] }), /key 不存在/);
  assert.throws(() => createFlowchart.execute(editor, { ...args, nodes: [{ key: 'a' }, { key: 'a' }] }), /key 不能重复/);
});

test('fix_layout resolves overlaps and tight spacing in one transaction and resets connector ports', () => {
  const { getAgentTools } = loadAgentTools();
  const fixLayout = getAgentTools().find(tool => tool.name === 'fix_layout');
  const patches = [];
  const reset = [];
  const nodes = [
    { id: 'a', type: 'Group', version: 1, data: { x: 0, y: 0, width: 120, height: 60 }, children: [] },
    { id: 'b', type: 'Group', version: 1, data: { x: 110, y: 0, width: 120, height: 60 }, children: [] },
    { id: 'c', type: 'Group', version: 1, data: { x: 0, y: 70, width: 120, height: 60 }, children: [] },
  ];
  const editor = {
    document: {
      snapshot: () => ({
        nodes,
        edges: [{ id: 'e1', from: { nodeId: 'a', port: { side: 'auto', percent: 0.5 } }, to: { nodeId: 'b', port: { side: 'auto', percent: 0.5 } } }],
      }),
    },
    renderer: { getNode: () => undefined },
    documentCommands: {
      updateNodes(next) {
        patches.push(next);
        for (const node of nodes) Object.assign(node.data, next[node.id] ?? {});
      },
      resetConnectorPorts(ids) { reset.push(ids); return ids.length; },
    },
  };
  const result = JSON.parse(fixLayout.execute(editor, {}));
  assert.equal(patches.length, 1);
  assert.equal(result.movedCount, Object.keys(patches[0]).length);
  assert.deepEqual(reset, [['e1']]);
  const { findLayoutConflicts } = loadModule('packages/core/src/core/layout-rules.ts');
  const updated = nodes.map((node) => ({ id: node.id, x: node.data.x, y: node.data.y, ...(patches[0][node.id] ?? {}), width: node.data.width, height: node.data.height }));
  assert.equal(findLayoutConflicts(updated, 28).length, 0);
  const clean = JSON.parse(fixLayout.execute(editor, {}));
  assert.equal(clean.movedCount, 0);
});

test('agent turns that create geometry automatically enforce node spacing without relying on the model', async () => {
  const service = createAgentService({}, loadAgentTools());
  const nodes = [
    { id: 'a', data: { x: 0, y: 0, width: 120, height: 60 }, children: [] },
    { id: 'b', data: { x: 100, y: 0, width: 120, height: 60 }, children: [] },
  ];
  const patches = [];
  const commands = [];
  service.editor = {
    beginTransaction() { }, endTransaction() { }, rollbackTransaction() { return true; },
    autoSave: { async flush() { } },
    document: { snapshot: () => ({ nodes, edges: [], settings: {} }) },
    documentCommands: {
      updateNodes(next) {
        patches.push(next);
        for (const node of nodes) Object.assign(node.data, next[node.id] ?? {});
      },
    },
    renderer: { getNode: () => undefined },
    commands: { execute(id) { commands.push(id); return { success: true }; } },
    commitInteraction() { },
  };
  service.executeToolCall = async (call) => ({
    name: call.function.name,
    arguments: {},
    success: true,
    result: JSON.stringify({ message: '已创建', ids: ['b'] }),
  });
  let round = 0;
  service.requestChat = async () => ++round === 1
    ? { content: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'batch_create_shapes', arguments: '{}' } }] }
    : { content: '完成', toolCalls: [] };
  await service.processMessage('画两个节点');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(patches.length, 1);
  assert.ok(patches[0].b.x >= 148, 'overlapping node was pushed apart automatically');
  assert.ok(commands.includes('viewFit'));
});

test('fix_layout scopes rendered measurements to nearby nodes on large canvases', () => {
  const { getAgentTools } = loadAgentTools();
  const fixLayout = getAgentTools().find(tool => tool.name === 'fix_layout');
  const nodes = [{ id: 'target', data: { x: 0, y: 0, width: 120, height: 60 }, children: [] }];
  for (let index = 0; index < 3000; index++) {
    nodes.push({ id: `far-${index}`, data: { x: 1000 + index * 200, y: 0, width: 120, height: 60 }, children: [] });
  }
  let getBoundsCalls = 0;
  let updates = 0;
  const editor = {
    document: { snapshot: () => ({ nodes, edges: [] }) },
    renderer: {
      getNode: () => ({
        getBounds: () => {
          getBoundsCalls++;
          return { x: 0, y: 0, width: 120, height: 60 };
        },
      }),
    },
    documentCommands: { updateNodes() { updates++; } },
  };
  const result = JSON.parse(fixLayout.execute(editor, { ids: ['target'] }));
  assert.equal(result.movedCount, 0);
  assert.equal(updates, 0);
  assert.ok(getBoundsCalls < 10, `only nearby nodes are measured (got ${getBoundsCalls})`);

  const rules = loadModule('packages/core/src/core/layout-rules.ts');
  const boxes = nodes.map((node, index) => ({ id: node.id, x: index * 200, y: 0, width: 120, height: 60 }));
  assert.equal(rules.findLayoutConflicts(boxes, 28).length, 0);
});

test('agents can style connectors by source and dash pattern to distinguish overlapping wires', async () => {
  const { getAgentTools, validateToolArguments } = loadAgentTools();
  const tools = getAgentTools();
  const createFlowchart = tools.find(tool => tool.name === 'create_flowchart');
  const connectElements = tools.find(tool => tool.name === 'connect_elements');
  const setStyle = tools.find(tool => tool.name === 'set_style');
  const edges = [];
  const editor = {
    app: { editor: { list: [] } },
    document: {
      snapshot: () => ({ settings: {}, nodes: [], edges: [{ id: 'edge-1' }] }),
      getNode: id => (id.startsWith('node-') ? { id } : undefined),
    },
    createShapes: (items) => items.map((_, index) => ({ id: `node-${index}` })),
    renderer: {
      getId: element => element.id,
      getNode: id => ({
        getBounds: () => ({ x: id === 'node-0' ? 0 : 300, y: id === 'node-3' ? 200 : 0, width: 100, height: 60 }),
      }),
    },
    documentCommands: {
      connectNodes(from, to, options) {
        edges.push({ from, to, options });
        return `edge-${edges.length}`;
      },
    },
    commands: {
      async execute(id, payload) {
        assert.equal(id, 'document.presentation.update');
        return { success: true, message: payload.patch.dash_pattern ? 'dashed' : 'plain' };
      },
    },
  };
  const args = {
    nodes: [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }],
    edges: [
      { from: 'a', to: 'b' },
      { from: 'a', to: 'c' },
      { from: 'b', to: 'd' },
    ],
  };
  createFlowchart.execute(editor, args);
  assert.equal(edges[0].options.stroke, edges[1].options.stroke, ' fan-out from one source shares a color');
  assert.notEqual(edges[0].options.stroke, edges[2].options.stroke, ' different branches differ in color');

  const connectArgs = { from: 'node-0', to: 'node-3', stroke: '#f43f5e', dash_pattern: [8, 6] };
  validateToolArguments(connectElements, connectArgs);
  connectElements.execute(editor, connectArgs);
  assert.equal(edges[3].options.stroke, '#f43f5e');
  assert.deepEqual(edges[3].options.dashPattern, [8, 6]);

  const styleArgs = { ids: ['edge-1'], dash_pattern: [4, 4], stroke: '#10b981' };
  validateToolArguments(setStyle, styleArgs);
  assert.equal(await setStyle.execute(editor, styleArgs), 'dashed');
});

test('agent refines local connector routes after a connector turn', async () => {
  const refineCalls = [];
  const connectorModule = {
    refineConnectorRoutes: (app, options) => {
      refineCalls.push({ app, options });
      return 2;
    },
  };
  const service = createAgentService({ setTimeout }, {
    getAgentTools: () => [{
      name: 'connect_elements',
      category: 'canvas',
      parameters: { type: 'object', properties: {} },
    }],
  }, connectorModule);
  const nodeA = { id: 'a' };
  const nodeB = { id: 'b' };
  const app = { editor: { cancel() { } } };
  service.editor = {
    beginTransaction() { }, endTransaction() { },
    autoSave: { async flush() { } },
    document: { snapshot: () => ({ nodes: [nodeA, nodeB], edges: [] }) },
    renderer: { getNode: (id) => (id === 'a' ? nodeA : id === 'b' ? nodeB : undefined) },
    app,
    commands: { execute() { } },
    commitInteraction() { },
  };
  service.executeToolCall = async (call) => ({
    name: call.function.name,
    arguments: call.function.arguments,
    success: true,
    result: JSON.stringify({ edgeId: 'e1' }),
  });
  let round = 0;
  service.requestChat = async () => ++round === 1
    ? { content: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'connect_elements', arguments: '{"from":"a","to":"b"}' } }] }
    : { content: '已连接', toolCalls: [] };
  await service.processMessage('连接 a 和 b');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(refineCalls.length, 1, 'connector turn triggers one bounded local refinement');
  assert.equal(refineCalls[0].app, app);
  assert.equal(refineCalls[0].options.affectedNodes.length, 2);
});

test('history id extraction recognizes compact ids and ignores ordinary words', () => {
  const { extractDocumentIds } = createAgentService();
  const ids = extractDocumentIds([{
    role: 'tool',
    content: JSON.stringify({ node: 'n7k2m9x4q1b', edge: 'e0a1b2c3d4e', word: 'development', legacy: '541c59a7-611e-46f1-b4ac-7a945fdc68a1' }),
  }]);
  assert.deepEqual([...ids].sort(), ['541c59a7-611e-46f1-b4ac-7a945fdc68a1', 'e0a1b2c3d4e', 'n7k2m9x4q1b']);
});
