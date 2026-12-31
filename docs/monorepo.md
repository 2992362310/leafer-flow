# Monorepo 开发指南

## 目录与职责

| 目录                                            | 职责                                                        |
| ----------------------------------------------- | ----------------------------------------------------------- |
| `apps/web/src/editor/index.ts`                  | 创建编辑器、装配插件和宿主面板                              |
| `apps/web/src/editor/builtin-plugins.ts`        | 内置插件实例与应用权限策略注入                              |
| `apps/web/src/editor/plugins/market/`           | 插件启用状态、购买权限和市场服务                            |
| `packages/core/src/`                            | 编辑器运行时、基础绘图实现、actions、registry、数据保存恢复 |
| `packages/ui/src/`                              | 通用组件、面板、composables、命令和可见性上下文             |
| `packages/builtin-plugins/src/builtin/plugins/` | 内置功能插件、命令和工具注册                                |
| `packages/builtin-plugins/src/templates/`       | 模板定义及插入逻辑                                          |
| `packages/mcp/src/`                             | Node.js MCP stdio 服务、本机 WebSocket 桥接及共享消息契约   |

`core` 不允许导入 Vue 运行时或界面组件。现有面板协议仍使用 Vue `Component` 类型，后续有非 Vue 宿主需求时再抽离协议适配层。

## 日常开发

```sh
pnpm install
pnpm dev
pnpm build
pnpm check:boundaries
pnpm lint
pnpm typecheck
pnpm --filter @leafer-flow/ui typecheck
pnpm --filter @leafer-flow/builtin-plugins add some-library
```

内部依赖使用 `workspace:*`；本地源码由 Vite 直接消费，不需要逐包构建。当前包均为私有包，没有 npm 发布流程。生产产物为 `apps/web/dist`，根目录命令与迁移前保持一致。

`@leafer-flow/mcp` 是 Node.js 服务例外：运行前执行 `pnpm mcp:build`，客户端直接以 `node packages/mcp/dist/index.js` 启动编译产物。浏览器仅依赖其 `@leafer-flow/mcp/protocol` 无运行时依赖入口，不得引入 SDK、Node 或 WebSocket 服务代码。

`pnpm lint` 是只读检查，自动修复单独使用 `pnpm lint:fix`；不再用 lint 命令冒充格式化工具。部署流程在构建前运行包边界、lint 和完整类型检查。

## pnpm 配置约定

- Vue、Leafer 等跨包共享依赖在根目录 `pnpm-workspace.yaml` 的 `catalog` 中维护版本，各包通过 `catalog:` 引用。升级共享依赖时修改 catalog，再执行 `pnpm install`。
- `catalogMode: prefer` 让新增依赖优先使用匹配的 catalog 版本，未匹配的依赖仍可单独声明；`catalogPrune` 自动移除未使用的目录项。
- `verifyDepsBeforeRun: error` 禁止运行脚本时自动安装依赖。拉取清单或锁文件变更后，先执行 `pnpm install`。
- `disallowWorkspaceCycles` 在安装阶段拒绝 workspace 依赖环；`failIfNoMatch` 让拼错包名的 `--filter` 命令直接失败。
- `hoist: false` 保持严格依赖布局。第三方 Leafer 包在运行时入口和公开类型声明中遗漏的依赖由精确版本的 `packageExtensions` 补齐；升级相关包时应同时核对这两类入口。
- 依赖安装脚本使用 `allowBuilds` 逐包审批，目前仅允许 less；不要恢复已移除的 `onlyBuiltDependencies`。
- `minimumReleaseAgeExcludePrune` 自动清理不再出现在锁文件中的发布冷却例外，仍保留当前使用的精确版本例外。本次未额外启用严格 Node 或发布冷却策略。

## 依赖兼容性

2026-10-26 已将有新版的 Vue、Vue Router、Vite、Tailwind、DaisyUI、Marked、Less 和相关开发工具升级至查询时的最新稳定版。其余直接依赖已是最新稳定版，内部包继续使用 `workspace:*`。

TypeScript 暂留 6.x 最新版 6.0.3：最新 `vue-tsc 3.3.13` 仍依赖 TypeScript 旧编译器 API，与 TypeScript 7.0.2 不兼容；仓库包边界脚本也使用该 API。后续升级 TypeScript 7 时应同时验证 Vue 类型工具和 `pnpm check:boundaries`，不能只以生产构建成功作为兼容依据。

## 新增插件或工具

1. 在内置插件目录新增功能文件夹，使用引擎导出的插件、工具或命令协议。
2. 在 `activate(ctx)` 中向 registry 注册贡献。工具栏、图形库和面板继续从 registry 派生。
3. 在 `packages/builtin-plugins/src/builtin/plugins/index.ts` 的工厂清单中加入插件。
4. 插件专属 Vue 面板放在该插件目录；通用面板基础设施从 `ui` 复用。
5. 修改画布数据时沿用统一 mutation 提交机制，验证撤销、保存与恢复等受影响行为。

节点扩展的完整参考实现见 [task-node 插件](../packages/builtin-plugins/src/builtin/plugins/task-node/index.ts)：它展示节点校验与渲染、命令、属性字段、`DocumentCommands` 写入，以及通过 `ctx.onDispose` 释放注册。新增节点优先沿用该模式，不在插件中直接修改 Leafer 树或文档事务。

基础绘图实现目前保留在引擎的 `tools/`；具体工具贡献和启用策略归插件包。单个功能不需要单独创建 workspace 包，独立发布或复用时再拆。

复合绘制工具（`draw-rect` / `draw-circle` / `draw-diamond` / `draw-flow-node`）只更新 `Group` 的 `x/y` 与子元素几何，并通过 `setFlowBoxSize()` 写入 `__flowBoxSize` 供连线端点读取；**不要给 `Group` 设置 `width`/`height`**，否则 Leafer 的 `Group` 自动布局会缩放全部子元素，造成文本偏移与图形被缩放。点击无拖动时由 `DrawBase.applyDefaultSizeOnClick()` 应用默认尺寸。图形库提供「连续绘制」开关（默认开启），`useEditorCommands.executeCallback` 在单次绘制完成后重新激活当前工具，按 `Esc` / `V` 返回选择工具；`Editor.runTool` 切回选择模式时会清除强制光标。

### AI Agent

内置 Agent 位于 `packages/builtin-plugins/src/builtin/plugins/agent/`：`agent-tools.ts` 是工具名称、分类、Schema 与执行逻辑的唯一来源；`agent-client.ts` 负责 HTTP、SSE 与取消（不设客户端超时）；`agent-service.ts` 编排对话及工具调用；`agent-task.ts` 维护任务检查点状态机；`useAgentChat.ts` 管理界面状态和持久化。Vue 面板只负责布局与交互。

连接工具只接受文档 ID，查询不暴露内部渲染子元素。工具失败统一抛错，由服务转为结构化结果。对话与任务数据分三层：`ConversationJournal`（`AgentService.history`，展示与持久化时间线）、`AgentTask`（`agent-task.ts`，按 `document.id` 持久化的目标/已完成 ID/失败记录/锚点检查点，绝不存画布副本）和 `ProtocolMessages`（每次请求由 `buildProtocolMessages()` 从静态 system、紧凑任务检查点、按需快照与完整对话临时组装，不持久化）。每个工具独立记录撤销，事务不得跨模型请求。投影渲染失败时 `LeaferDocumentAdapter` 必须作废 `lastRendered` 基准，让 `DocumentStore` 的上一快照回滚与 `Editor.commitInteraction` 的恢复渲染能够全量重建，避免画布半清空且后续渲染被短路；`AgentService` 异常出口也会重新渲染当前文档快照。修改后优先运行 `pnpm test` 和插件包类型检查。

画布内容的唯一真相是 `DocumentStore`；对话历史与任务检查点按 `document.id` 隔离持久化，只保存意图、决策、工具事实与文档锚点，不保存画布副本。画布快照只在首轮、外部变更、工具失败或续跑时按需从 `snapshot()` 派生注入，不再每轮重发 24 节点 / 32 连线；工具结果在执行后记录同一锚点，任务检查点保留最后一次同步锚点。画布相对上次对话锚点发生外部变化时注入轻量提示，模型按需调用 `get_canvas_info` / `search_elements`，不再逐轮强制复查。`buildProtocolMessages()` 固定静态 system 前缀（提示词 + 精炼摘要），把检查点、快照与提示统一后置以利于前缀缓存；wire 工具 Schema 省略重复的形状枚举与空结构字段（本地校验仍按完整枚举执行）；`compactWireMessages()` 仅在网络请求中折叠超过阈值的大体积只读查询结果与旧轮次大体积 `tool_calls.arguments`（最近两轮工具调用保持原样），保留 `tool_call_id` 与锚点，持久化历史始终保留完整结果。`getContextUsage()` 度量当前实际组装的请求体积，不随历史轮次累加膨胀。工具参数中的坐标一律是 `DocumentStore` 的文档逻辑坐标，与视图缩放和平移无关。

`AutoSave` 对超过 1500 节点的文档按 256 个节点一片预编码并让出事件循环（未改动子树仍由 `jsonCache` 按引用复用），避免万级文档保存时一次同步 `JSON.stringify` 长时间阻塞主线程；按 `revision` 去重、失败重试与销毁时落盘语义不变。

命令集合通过 `CommandRegistry.executeBatch()`（及 `batch.execute` 命令）提供原子批处理：按序执行、失败回滚到批前快照并汇总逐条结果与 `rolledBack` / `rollbackFailed` 状态；Agent/MCP 仍保持「每工具独立事务、已提交工具不跨模型请求回滚」，`Editor.isInTransaction` 保证嵌套批处理不会破坏外层事务。

浮动 `PanelShell` 默认按内容自适应高度；内容区使用 `container-type: size` 的面板（如 AI 助手）需通过 `sizing.floatHeight` 提供确定高度（折叠态自动忽略），否则容器查询会让正文高度塌成 0。

`agent-tools.ts` 另提供只读 `screenshot_check`：由 `screenshot-check.ts` 调用 `tree.export("png", { screenshot: true, scale: 1, pixelRatio })` 按视口 1:1 尺寸、2 倍像素密度截取可见视口（超大视口按 1600 万像素上限自动降低 `pixelRatio`，兼顾清晰度与内存），用 `onCanvas` 先降采样到至多 96×96 再采样像素判断空白截图（离屏画布不可用时退化为逐行条带读取），并基于 `collectSelectableItems()` 的渲染包围盒检查重叠、近距（`< 20px` 报 `tight_spacing` error）与异常坐标；截图通过 `onScreenshot` 回调交给面板预览/下载，不把 base64 写入工具结果或对话历史。面板预览支持点击缩略图或「放大」打开灯箱（滚轮缩放 0.5–4 倍、拖拽平移、Esc 关闭、保留下载按钮）。

除模型显式调用外，`AgentService` 仅在回合中创建/移动了节点时，将受影响文档 ID 交给 `fix_layout` 作局部布局护栏：先按文档坐标筛出目标及邻近节点（上限 240 个候选）再调用 `getBounds`，配合 `findLayoutConflicts` 的 x 轴扫描剪枝，无冲突时直接 no-op，不触发 `updateNodes`；涉及连线创建或端点移动的回合，再对受影响节点关联的连线调用 `refineConnectorRoutes()` 做局部路由整理，最后 `VIEW_FIT`。对话区用 `stickToBottom` 跟随最新内容（用户上滚才暂停，新消息/续跑/精炼恢复），截图预览改为输入框底部的缩略入口，点击打开灯箱，不占用对话视口。

`Connector.hitArea` 只做描边命中（`hitFill: "none"`、`hitStroke: "all"`），避免开放折线被 `isPointInPath` 隐式闭合后让大跨度绕行连线围成的整片区域抢走节点点击；命中带宽按 `tree.scaleX` 反向补偿以保持约 12px 屏幕宽度并封顶 240 文档单位。`useSelectionMarquee` 用 `document.index.getEdge()` 排除连线，使其包围盒不阻塞框选起点也不混入框选结果。

动态脉络以选区为主焦点（`Editor.applyConnectorEmphasisNow()` 把全部选中 ID 交给 `computeLineage()` 求并集，连线标签解析到所属边），未选中时由 `app.pointer.move` 解析悬停文档 ID 作预览；选中优先于悬停，避免点击后高亮被鼠标移动打断。画布在 `INIT_CONFIG` 中默认启用 `wheel.zoomMode: true`（`zoomSpeed: 0.12`、`delta: {x:20,y:20}`）与 `move.holdSpaceKey / holdMiddleKey: true`，滚轮直接缩放、空格/中键拖拽平移；`useSelectionMarquee` 在空格按住时跳过框选以免抢占平移手势。

绘图质量由 `@leafer-flow/core/core/layout-rules` 统一提供阈值与纯函数：`MIN_NODE_GAP = 28`、`TIGHT_GAP_THRESHOLD = 20`、`OVERLAP_RATIO_THRESHOLD = 0.05`、`estimateNodeSize()` / `estimateTextLines()`、`findLayoutConflicts()`、`resolveLayoutConflicts()` 与 `computeLayeredLayout()`。Agent 侧新增 `fix_layout`（按真实渲染尺寸一键推开重叠/近距节点，单事务 `updateNodes` 并重置相关连线端口）与 `create_flowchart`（只传语义 `nodes: { key, text, shape }` 与 `edges: { from, to }`，内部按图形库默认尺寸估算文本换行、分层布局并消解重叠，返回 key→文档 ID 映射），让绘图质量由工具保证而非仅靠提示词约束。`SYSTEM_PROMPT` 与 `create_flowchart` / `layout_diagram` 技能已改为以这两个工具为主路径。

删除与所有文档命令共用单向链路：`DocumentStore.transact()` 不再挂 `beforeTransaction` 隐式回读，命令直接 `produce` → 增量校验 → 索引 patch → `renderer.render()`（`keyedPatch` / `transformPatch` 增量投影）。高频交互按 delta 提交：`Editor.saveAfterTransform()` 收集选中元素的 transform 与连线标签偏移，调用 `updateNodes` / `updateConnectorLabelOffset` 后再执行 `nestSelectedElement()`；连线端点拖完由 `onEndpointEditEnd(connector)` 触发 `updateConnectorEndpoints()`。仅低频的绘图工具结束与 Agent 回合末保留 `Editor.commitInteraction()` 全量回读作为兜底。文档/节点/连线 ID 由 `document/ids.ts` 生成 11 字符紧凑格式（`d/n/e` + 10 位 base36），旧 UUID 文档保持兼容；`agent-service.ts` 的 `extractDocumentIds()` 同时识别两种格式。

`DocumentStore` 持有不进持久化 JSON 与历史的派生 `DocumentIndex`（`document-index.ts`），随每次 `commit` 沿结构性共享的变更路径增量维护：`byId`、父子深度与索引路径、双向边邻接 `edgesByNode`、文字/name/kind 的二元组倒排索引及概览统计，同时按需缓存 `nodeMap` / `parentMap` / `depthMap` / `edgeMap`。`commit` 先按索引做增量校验 `validateDocumentChange()`（只校验变更节点/边与全局 ID、端点、标签、资源引用，replace/adopt 仍全量校验），再同步索引并投影；投影失败时重建上一版索引。`getNode` / `getEdge` / `getNodePath` 与 Agent 的 `get_canvas_info` / `search_elements` / `getTargetIds` 均改为查索引，避免万级节点全树扫描；无索引的测试桩件保留 BFS 兜底。`LeaferDocumentAdapter.keyedPatch()` 复用索引缓存与上一轮 maps，不再每次重建全量节点/边索引。

复杂画布下按需快照由 `buildIntentCanvasSnapshot()` 通过倒排索引收集全量候选，按用户指令、选区和任务关键 ID 打分，选出相关节点及其祖先链与关联连线（上限 24 节点 / 32 连线，无命中时回退广度优先），并按意图做字段投影（纯文本/样式任务省略 `width/height`，连线端点只保留 `side/percent`）；快照附带 `snapshotMode` / `lookupHint` / `relatedNodeIds`，intent 模式不再给出与 BFS 偏移不等价的 `nextOffsetNodes`。`get_canvas_info` 提供 `offset_nodes` / `offset_edges` 分页（返回 `nextOffsetNodes` / `nextOffsetEdges`）、`query` / `ids` 过滤与 `related_node_ids` 关联连线查询，`search_elements` 支持省略关键词分页与 `kind` 过滤。`agent-skills.ts` 的 `large_canvas` 技能指导模型先读结构概览再分页/过滤定位，避免凭截断快照推断全貌。

决策策略以「准确、高效、完整」为目标：提示词与 `agent-skills.ts` 要求次要歧义按合理默认直接执行并在结论中说明假设，只有无法推断的关键业务信息才调用 `ask_user`（必须单独调用，不设每轮次数上限）；`agent-tools.ts` 与 `mcp-bridge.ts` 不设任何工具确认闸门，写入操作依靠每工具独立事务与 `undo` 回退。只读查询与自省工具标记 `transaction: false`，不开启历史事务，避免产生无意义的撤销条目；同一批中连续的只读调用并发执行，写入类仍串行以保持事务与撤销顺序。仅结构/几何类写入在回合结束后触发取消选区与 `VIEW_FIT`，纯文本编辑与查询不重置视口。派生索引按结构性共享的变更路径增量维护，单节点文本与摘要字段按节点引用缓存。同文档连续对话继承上一轮检查点的关键文档 ID，模板插入返回新建节点 ID 供后续修改与连接使用。

Agent 不设任务级上限：无工具调用次数、轮次、历史消息数、token 预算或请求超时限制，持久化历史保留全部工具结果（仅线上请求折叠大体积只读查询）；`AgentConfig` 只保留模型连接与画布锁定设置（旧配置中的上限字段加载时忽略）。`AgentConfig` 只保留 `apiUrl`、`apiKey`、`model`（以及 `rememberApiKey`、`lockCanvasDuringRun`），不内置厂商预设、协议开关、温度或任何默认模型；`apiUrl` 为 OpenAI 兼容 Chat Completions 端点，请求只发送 `model`、`messages`、`stream` 与 `tools`（默认不发送 `tool_choice`，仅探测时指定 `"required"`），并兼容工具参数对象化与缺失 `type` 的响应；省略 `/chat/completions` 的根路径或 `/vN` 基础地址由 `getApiEndpoint()` 自动补全，设置面板显示实际请求地址。旧版按 `provider` 拼接端点的本地配置在加载时自动迁移为完整端点。明文 http 可用于本机或可信内网代理（UI 提示密钥泄露风险），本机回环服务可免密钥；HTTPS 需填写 API Key。连接失败时给出具体校验或网络/CORS 诊断，工具调用探测在代理不支持 `tool_choice: "required"` 时回退 `"auto"`。用户可随时取消，当前工具事务会回滚、已完成工具保留；遇到上游 `single time out` 等超时错误时写入 `AgentTask` 检查点（`interrupted`），发送「继续」或点击面板「从检查点继续」时附带检查点、最新按需快照与续跑提示接着做。手动精炼 `refineHistory()` 需显式触发：只在 user 轮次边界切分（保证 `tool_call`/`tool` 配对完整），保留最近 1 个完整轮次，旧段体积不足 800 tokens 时不调用模型；摘要要求逐字保留文档 ID、用户决策与 `ask_user` 回答、失败/取消操作和待完成事项，模型失败时回退确定性本地摘要，并始终做 ID 全覆盖、失败记录与配对完整性校验；语义自检默认关闭、按需开启。精炼摘要由 `buildProtocolMessages()` 统一注入 system，OpenAI 与 Anthropic 路径位置一致；长轮次内不再自动精炼，也不再降载重试。

### MCP

`packages/mcp/src/bridge.ts` 管理回环 WebSocket 鉴权、会话目录和显式取消；`server.ts` 使用官方 SDK 发布工具与资源；`index.ts` 负责 stdio 和本机令牌文件。`protocol.ts` 是浏览器与服务共享的动态工具描述符和消息契约。MCP 不设握手超时、请求超时、并发请求上限或会话数量上限，仅保留协议帧大小上限与鉴权校验。

Agent 插件中的 `mcp-bridge.ts` 从现有工具定义派生 Schema、只读注解和必需文档 ID 字段，并执行统一文档命令；`McpConnection.vue` 只收集连接授权。形状枚举来自当前 `toolDefinitions`，创建走 `createShape/createShapes`，连线走 `DocumentEdge/connectNodes`；自动端点由 `chooseBestPortPair()` 按完整路径择优，显式锚点仍由文档端口配置决定。默认只读，写入需显式授权，目标会话必须指定，文字/样式修改必须提供文档 ID。文档切换和插件卸载清理连接及排队请求；已完成操作不因取消或断线回滚。排队写入的自动保存 flush 会合并为一次，断开时立即落盘。

针对性验证：先 `pnpm mcp:build`，再运行根 `pnpm test`；浏览器执行器测试位于 `scripts/agent.test.mjs`，MCP 协议与桥接测试位于 `packages/mcp/test/mcp.test.mjs`。NodeNext 的 `.js` 源导入允许解析到同名 `.ts`；包边界检查仍禁止越包私有路径。

## 视觉令牌

画布与界面分层：画布元素由 `@leafer-flow/core/core/whiteboard-palette`（`WHITEBOARD`）统一为现代产品图风格——冷灰点阵底 `#f5f7fa`、节点冷白卡片 `#ffffff`、细石板灰描边 `#cbd5e1`（1.25px）、分层落影与 10px 圆角、深墨标题 `#111827` / 次级 `#64748b`、安静的浅灰蓝连线 `#94a3b8`（1.5px），仅保留单一靛蓝强调色 `#4f46e5` 与浅底 `#eef2ff` 用于起止节点、聚焦脉络与显式重点；`families` 保留 8 个语义键但统一收敛为冷白/浅灰卡片（`terracotta` 用靛蓝浅底），`warmNodeStyle()` 将旧 Tailwind 配色统一折叠到 `neutral`，连线默认统一浅灰蓝，优先用结构、线宽与虚线区分分支；默认走简单正交路径，仅在真实穿入元素时做一次有界 A* 绕障，视觉层次由 `connector-emphasis.ts` 的动态脉络高亮承担（只作用于文档运行时，常态浅化连线、hover/选中以靛蓝描边点亮上下游脉络并淡化其余），可在连接线面板切到「全部显示」。删除统一经 `deleteDocumentElements()`：先释放选区/悬停/强调透明度，再由 `DocumentCommands.remove()` 单次提交，投影层对删除一律走 `renderFull()` 并取消排队连线更新、清空路由缓存。界面由 `apps/web/src/assets/main.css` 的 `warmboard` DaisyUI 主题承载：冷白/石板灰工作台色阶、深墨主按钮、靛蓝强调与现代语义色、`--depth: 1` 分层落影与 0.5–0.75rem 圆角，面板标题栏带微渐变与靛蓝图标。画布容器 `.leafer-canvas-surface` 为单一冷灰细点阵底（20px 间距、1px 细点），内置 `canvas-dot-matrix` 插件默认关闭以免叠加两套斑点（`getEnabledPluginIds()` 一次性清除旧 profile 的自动启用项，可在插件市场手动开启）。新增节点类型、模板、样式预设或连线色板时优先取 `WHITEBOARD` 令牌；只影响默认样式与新建元素，已有文档里的显式颜色不变。

## 宿主策略与界面

应用通过 `createBuiltinPlugins({ canUseTemplateAction })` 注入模板使用权限；插件不导入市场服务。不传策略的宿主默认允许模板使用。Web 应用显式传入原有购买策略。

默认属性面板和宿主面板由应用调用 `registerDefaultPropertyPanels`、`registerHostPanels` 注册。市场面板组件作为参数传入，通用界面包不依赖应用页面。

字段面板注册只保存字段描述；`PropertyPanelHost` 在没有自定义组件时使用 `SchemaPropertyPanel` 渲染。

### 面板协议

所有面板共用一套外壳与状态机，新增面板不再自带标题栏、拖拽或显隐逻辑。

面板状态是**两个正交维度**，不再是一个含混的枚举：

| 维度     | 取值                          | 说明                                                     |
| -------- | ----------------------------- | -------------------------------------------------------- |
| 位置     | `float` / `rail` / `closed`   | 浮动卡片、右侧固定栏、不在画面上（入口在操作工具和右侧栏未打开区） |
| 展开度   | 展开 / 收起                   | 浮动态收起=隐藏正文（可再收窄）；栏内收起=只留一个图标       |

由这两个维度派生出渲染模式 `PanelMode`：`float`（浮动态）、`flyout`（栏内展开）、`hidden`（不渲染）。

| 层                | 入口                                                                        | 职责                                                             |
| ----------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 注册              | `editor.panels.register({ id, label, icon, component })`                    | 面板元数据唯一来源，停靠栏图标与「操作工具 → 面板」入口都从这里取   |
| 状态机            | `usePanelDock()`                                                            | 位置、展开度、栏内顺序、折叠与位置持久化                          |
| 控制器            | `usePanelController(panelId)`                                               | 面板侧唯一 API：`placement` / `isFloat` / `isFlyout` / `isCollapsed` |
| 外壳              | `PanelShell`                                                                | 同一个组件渲染浮动卡片与栏内弹出，标题栏动作随位置切换            |
| 内容              | 面板组件的默认插槽                                                          | 只写一份 body，浮动与弹出共用；标题微调走 `#title` / `#subtitle`，业务按钮走 `#actions` |
| 尺寸              | `PanelShell.sizing`                                                         | 统一配置 `flyoutWidth` / `floatWidth` / `floatMaxHeight` / `flyoutMaxHeight` / `fillFlyoutHeight` / `snapHeight` |
| 拖拽              | `PanelShell.boundary` + `useDraggable`                                      | 浮动面板通过独立把手拖动；默认 `clamp` 只防出界，不自动吸顶，`free` / `snap` 按需显式选择 |

**操作工具 `action-bar` 是主面板**：默认停在 `rail` 且展开，在栏内时永远排第一位。它和其他面板一样可以折叠、收起、移出槽位（变成浮动卡片）甚至关闭——"主面板"只表达默认位置与排序偏好，不限制用户操作。

注册型面板由 `PanelHost` 在注册后即挂载；收起或关闭时由各面板内部的 `PanelShell` 停止渲染，但不销毁组件状态。基础面板同样常驻挂载，显隐统一由 `PanelShell` 决定。

常见迁移路径：

- 浮动态：`折叠`（正文收起）、`收起到右侧栏`（转 `rail` 并可只留图标）；`closable` 面板还可直接关闭。
- 栏内展开态：`收起`（只合上弹窗，图标留在栏里）、`移出槽位`（转 `float` 并保持展开）；`closable` 面板还可直接关闭。
- 关闭（`closed`）只由显式 `closePanel` 或 `closable` 标题栏按钮触发；右侧栏「未打开」区和操作工具「面板」页签都通过 `openPanel` 恢复浮动。

动作语义：`open` 打开（栏内展开 flyout，`closed`/`float` 恢复浮动）、`close` 关闭、`toggle` 在可见与不可见之间切换、`dock` 收纳进右侧栏（`open: true` 展开 flyout，`open: false` 只留图标）、`undock` 移出槽位恢复浮动。

浮动面板的拖动参考工具栏：标题栏和左侧把手都可以拖动，松手后停在用户放下的位置。边界策略只有显式配置为 `snap` 时才吸附视口边缘；默认 `clamp` 仅在越界时拉回可见范围，`free` 完全不修正。折叠态默认收成 176px 窄条，点击标题区即可展开；右侧栏停靠仍然只能通过显式按钮触发，拖拽不会隐式改变 `placement`。

**入口收敛在操作工具里**：`EditorActionBar` 的「面板」页签由 `usePanelDock().availablePanels` 派生，任何注册过的面板（含插件面板）都会自动出现，不需要手写按钮。右侧栏同时列出已固定面板与未打开面板；未打开面板与操作工具入口都走 `openPanel`，不会因入口不同而得到不同 placement。

存储键：`leafer-flow-panel-placement`（位置）、`leafer-flow-panel-rail-order`（栏内顺序）、`leafer-flow-panel-expanded`（栏内展开）、`leafer-flow-panel-collapsed`（浮动折叠）、`leafer-flow-panel-positions`（浮动坐标）。旧版本的 `leafer-flow-docked-panels`、`leafer-flow-hidden-float-panels` 和按面板分散的坐标键会在首次启动时迁移。

### 连线中心

`connector-panel` 是默认值与批量操作面板，不承载绘制入口：工具栏「连接线」只激活工具。面板顶部说明用法，线型与端点网格是文档级默认；`setConnectorRouteType`、`setConnectorPortGridStep` 命令只写 `document.settings`，Editor 的文档订阅再回灌绘图模块缓存，并以 `leafer-flow:connector-port-grid-changed` 事件同步 UI。加载、撤销/重做与自动恢复走同一条回灌路径。选择态一律来自 `useSelectionInspector()`：中间点操作要求单选连线，动画「仅选中」要求至少一条选中连线；`connectorsToFront` 是全局命令，不受单选态限制。流动动画区只在插件注册对应命令时显示，未启用时显示空状态；动画开关/速度/范围/方向同样属于 `document.settings.connectorFlowAnimation`，旧插件 localStorage 只做一次性迁移读取。

连线运行时几何由 `packages/core/src/core/connector.ts` + `connector-ports.ts` + `connector-routing.ts` 计算：文档只保存 `auto` 端点，运行时按 `chooseBestPortPair()` 对 4 侧 × 0.25 网格候选打分（先用包围盒预过滤障碍，再对 top 候选计算已有连线交叉，并对同一节点已被占用的端口给 `sharedPorts` 软加成，使扇出连线共用端点形成主干后再分叉），默认折线碰障碍（含 8px 贴边探测）或与已有连线发生交叉/共线重叠（`routeConflictsWith`）时进入 `routeAroundObstacles()` 的稀疏网格方向状态 A*；起止段受端口法线约束（在 `relax` 中检查首步邻居，避免密集场景从端口倒退绕出小圈），clearance 按 8/20/32 从小到大尝试，并按 `detourBudgetFactor` 限制绕行倍率。A* 的 grid 与类型化缓冲区按尺寸池化复用，障碍与已有连线通过共享路由上下文的空间索引按走廊过滤，同帧多条连线的 `scheduleUpdate` 合并为一次 rAF 与一次 `beginRoutingBatch` 快照；`notifyConnectorGeometryUpdated()` 会即时把新路径与端口写回共享路由快照，后续连线能看到同批刚确定的路径而非批开始时的旧快照。穿越/重叠已有连线的代价按水平/垂直线段正确计入 `avoidV`/`avoidH` 与 `overlapH`/`overlapV`（重叠代价按长度加权），端口附近 32px 的共线重叠视为共享主干段不罚，并从已有线段 ±16px 生成并行通道车道供 A* 换位；无法避让时以虚线标记。`refineConnectorRoutes()` 供 Agent 回合收尾对本轮受影响连线做有上限（默认 64 条、2 轮）的局部冲突整理，按短连线优先顺序重算并以 `countRouteConflicts` 择优保留，不做万级画布全局重排。`create_flowchart` 按来源节点自动分配 6 色连线板（`CONNECTOR_STROKE_PALETTE`），`connect_elements` / `set_style` 支持 `stroke` 与 `dash_pattern`，用于区分重叠或交叉的连线。`routeAroundObstacles()` 按 `buildRouteGrid()`（稀疏轴与并行车道）、`markRouteCosts()`（障碍/交叉/重叠类型化代价）、`searchRoute()`（端口法线约束 A*）三段组织；`Connector.update()` 的自动绕障与 `resolveEndpoints()` 的端点打分分别抽到 `computeAutoRoute()` / `choosePorts()`，样式同步收敛到 `syncStyle()`，折线中点与严格交叉判定复用 `connector-paths.ts` 的 `polylineMidpoint` 和 `connector-routing.ts` 的 `strictlyCross`。

坐标换算统一收敛在 `packages/core/src/utils/selection.ts`：`clientToPagePoint` / `worldToPagePoint` / `pageToWorldPoint` 是唯一入口，禁止在 UI 或插件中手写 `(point - tree.x) / scale`，也不要把浏览器 client 坐标直接与 `getBounds("box", "world")` 比较。绘制工具统一使用 page/doc 坐标：`PointerEvent.getPagePoint()` 已是该坐标系，不要再次转成 viewport/world；只有 `app.pick()` 需要经 `pageToWorld()` 得到 viewport 坐标。节点边界与选区命中统一相对 `app.tree` 在 page 空间获取，并经 `collectSelectableItems()` 过滤 Leafer 的 `SimulateElement` 内部辅助元素；吸附距离按 `tree.scaleX` 从屏幕距离换算，因此缩放和平移后仍能按鼠标位置命中目标。


## 跨包接口

- 包内使用相对导入，跨包使用 `@leafer-flow/*` 名称。
- 禁止 `../../另一个包`、`@leafer-flow/某包/src/...` 和包反向导入应用。
- 使用稳定的语义入口，不依赖其他包的内部组件文件名或目录层级。
- 仅在确有跨包消费者时添加新模块导出，普通内部模块无需增加 `exports`。
- 引擎协议只传递图标名称，内置图标数据与渲染留在 `ui`。
- Tailwind 在 Web 样式入口显式扫描整个 `packages`，新增组件使用现有样式约定即可。

`pnpm check:boundaries` 会检查重复包名、导出目标、本地导入目标（包括 Web 的 `@/` 别名）、未声明依赖、相对导入越界、私有模块导入、包依赖环、引擎的 Vue 运行时导入，以及 core 外绕过 `DocumentCommands`、Editor 手势提交或 Leafer 适配器直接写入。迁移文件后删除无人使用的旧实现，不保留不完整的旧 workspace 或失效副本。

## Vue UI 公共入口

| 入口                          | 职责                                     |
| ----------------------------- | ---------------------------------------- |
| `@leafer-flow/ui`             | 常用 UI 组件、默认属性面板与宿主面板装配 |
| `@leafer-flow/ui/components`  | 对外通用组件的命名导出                   |
| `@leafer-flow/ui/composables` | 对外交互与状态组合函数                   |
| `@leafer-flow/ui/context`     | 命令、面板可见性及注入上下文             |
| `@leafer-flow/ui/icons`       | 图标数据与内置名称类型                   |

```ts
import { EditorPanel, LayerPanel, PanelShell, ViewControls } from "@leafer-flow/ui";
import { usePanelDock, usePanelController } from "@leafer-flow/ui/composables";
```

属性表单、图层条目和面板内容属于包内细节，不再逐文件暴露。面板外壳统一为 `PanelShell`，业务面板不自行实现标题栏、拖拽与显隐。

通用 UI 不依赖应用路由：`EditorActionBar` 发出 `openPluginMarket` / `openTemplateMarket` 事件，Web 页面决定执行面板命令还是跳转市场页面。页面组件只组合 UI、状态和应用策略；内部模块直接从 `lib` 导入，页面出口只导出页面视图，避免循环引用。

## 源码索引

协议、工具参数和模板结构以代码为准，不再维护重复的静态 API 清单。

| 内容                 | 入口                                                                                                           |
| -------------------- | -------------------------------------------------------------------------------------------------------------- |
| 插件协议             | [plugin.ts](../packages/core/src/api/plugin.ts)                                                                |
| 插件生命周期         | [plugin-manager.ts](../packages/core/src/core/plugin-manager.ts)                                               |
| 内置插件清单         | [plugins/index.ts](../packages/builtin-plugins/src/builtin/plugins/index.ts)                                   |
| 插件市场与启停       | [plugin-market-service.ts](../apps/web/src/editor/plugins/market/plugin-market-service.ts)                     |
| Agent 工具定义与自省 | [agent-tools.ts](../packages/builtin-plugins/src/builtin/plugins/agent/agent-tools.ts)                         |
| 模板查询             | [registry.ts](../packages/builtin-plugins/src/builtin/templates/registry.ts)                                   |
| 模板定义             | [defs.ts](../packages/builtin-plugins/src/templates/defs.ts)                                                   |
| 文档模型与校验       | [model.ts](../packages/core/src/document/model.ts)                                                             |
| 图标定义与渲染       | [icons/index.ts](../packages/ui/src/assets/icons/index.ts)、[Icon.vue](../packages/ui/src/components/Icon.vue) |

## 高风险改动验收

资源使用 v6 元数据契约：`DocumentAsset` 只保存内容 ID、MIME 和字节数，原始文件由 `BinaryAssetStore` 持久化，`ResourceService` 维护运行时 Blob URL。自动恢复先预热资源，再同步投影；关闭编辑器释放 URL，不删除已持久化文件。撤销栈和剪贴板保护资源，显式清理不得移除它们引用的字节。

`.leafer` 为 ZIP 容器，`document.json` 必须位于首项，资源存于 `assets/<content-id>`。导入校验清单大小、资源总量、重复项、文件大小及内容哈希，只接受本程序写出的无压缩资源条目。PNG/SVG/PDF 仍为静态导出。媒体使用 `MediaController` 管理进度、错误和生命周期，不向文档写回播放时间。

涉及连接线、序列化、剪贴板或历史时，按受影响范围验证以下流程，不以构建成功代替行为验证：

- 新建连接线并添加标签，移动节点及拖动标签后位置保持正确。
- 复制、粘贴带标签连接线，确认节点绑定、标签关联和元素标识未串到原对象。
- 编组、取消编组及撤销、重做后，元素位置和图层结构正确。
- 保存、重新加载与自动恢复后，连接线绑定、标签偏移、自定义数据和文档设置保持。
- 插入模板后，布局与连线策略生效，且能撤销、保存与恢复。
- 移动节点或加入遮挡后，自动端点会按完整路径重新择优；显式 `side`/`percent` 作为约束参与联合打分，`linkPoint` 不被改写；mixed 节点/自由点端点同样联合打分。端点拖拽与手动绘制命中容器内子节点时直接绑定该子节点，最近吸附递归扫描嵌套节点。菱形等非矩形节点收敛到四向中点。
- Agent 的 `connect_elements` / `DocumentCommands.connectNodes()` 落盘为 `auto` 端点，运行时基于真实渲染边界、障碍物和已有连线重新打分，不把文档层的一次性端口固化成显式端口；已有连线可用 `optimize_connectors` 只重算选中的连线。`create_shape` / `batch_create_shapes` 省略宽高时取 `toolDefinitions` 的图形库默认尺寸（`flow_document` 132×82 等），批量间距按真实尺寸再加 30/28px；`screenshot_check` 只比较文档节点包围盒，重叠达到 5% 即报 `error`，要求 Agent 修复全部重叠后复查。

## 验证状态

重复面板和注册代码已清理。包边界、lint 错误检查和完整类型检查纳入部署门禁。Lint 中的既有警告不阻止部署；涉及连接线、保存恢复或历史的改动仍需按上面的流程验证行为，不能仅依赖静态检查。

仓库文档分工：根目录 README 说明使用方式，本指南说明开发与维护，CHANGELOG 保存变更历史。阶段报告、重复的功能快照和过时 API 清单不再单独维护，历史内容可从 Git 查看。
