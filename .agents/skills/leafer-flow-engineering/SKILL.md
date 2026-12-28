---
name: leafer-flow-engineering
description: "Repository engineering skill for Leafer Flow. Use when refactoring the editor architecture, adding or changing tools, actions, serialization, history or autosave behavior, property panels, context menus, layer tree, or other Vue + TypeScript code in this specific repository. Covers repo-specific boundaries, validation order, high-risk modules, and preferred implementation patterns."
---

# Leafer Flow Engineering Skill

This skill captures repository-specific engineering guidance for the Leafer Flow workspace.

Use this skill when working on:

- tool registration or shape library changes
- action layer changes under `src/editor/action`
- editor core changes under `src/editor/core` or `src/editor/editor.ts`
- serialization, autosave, history, clipboard, group, or connector behavior
- Vue components that directly interact with the editor, such as `App.vue`, `EditorPanel.vue`, `ContextMenu.vue`, or layer tree components
- refactors intended to reduce coupling in this repository

Do not use this skill for generic LeaferJS code generation. For Leafer framework knowledge, use the existing `leafer-ai` skill.

## Current Architecture

- Tool metadata is canonical in `packages/core/src/tool-definitions.ts`; shape library and toolbar derive from it.
- Shape creation is defined in `packages/core/src/shape-creation.ts` and exported through `Editor.createShape()` and `Editor.createShapes()`.
- Graph nodes are `DocumentNode` values. Connectors are `DocumentEdge` values, inserted through `DocumentCommands.connectNodes()` or `insertEdge()`.
- Connector route type has two persisted levels: the document default (`document.settings.connectorRouteType`) and per-edge `data.routeType`; module variables in `drawing-settings` are fast runtime caches, not a second source of truth. Commands write document settings, `Editor` subscribes to document changes and syncs module caches on load/history/command changes, and only selected edges receive per-edge patches. The same ownership applies to `connectorPortGridStep` and `connectorFlowAnimation`; legacy localStorage is migration input only.
- Automatic connector endpoints use `chooseBestPortPair()` to score both sides across the 0.25 grid against path length, turn shape, obstacles and existing connector routes. Node mode runs joint scoring whenever either endpoint is auto: an explicit `side`/`percent` is a scoring constraint rather than a reason to skip scoring, and `linkPoint` remains authoritative. Mixed node/free-point mode also runs the same scorer with the free point represented as a degenerate side-constrained endpoint. Non-rectangular flow nodes (for example `decision`/diamond) constrain automatic ports to cardinal midpoints so arrows touch the real outline. Changing endpoint scoring requires a serializer round-trip check.
- Manual connector drawing keeps the port observed during preview as `TargetOption.preferred` so commit does not jump; endpoint dragging uses pointer page/doc coordinates end-to-end, and cancelling a draw removes the temporary element. `PointerEvent.getPagePoint()` is already page/doc space: do not run it through `pageToWorld()` before creating shapes or snapping; only `app.pick()` receives viewport/world space via `pageToWorld()`. Do not store viewport-space points in `ConnectorState` or leave the preview `opacity=0.7` on committed connectors. Snap distance is screen-space normalized by `tree.scaleX`, and non-rectangular port constraints scan descendants rather than only direct children. Picking and nearest snapping must recurse into container children: bind the deepest document node under the pointer, prefer deeper nodes on equal distance, and skip visual-only children.
- Batch node and edge insertion is atomic through `DocumentCommands.insertElements()`.
- Pointer and selection coordinate conversions live in `packages/core/src/utils/selection.ts` (`clientToPagePoint`, `worldToPagePoint`, `pageToWorldPoint`, `collectSelectableItems`). Never hand-roll `(point - tree.x) / scale` or probe Leafer coordinate APIs in UI composables, and never compare browser client coordinates against `getBounds("box", "world")`. Filter Leafer's `SimulateElement`/`skipJSON` helpers out of every selection list.
- `CommandRegistry.executeBatch()` (exposed as `batch.execute`) is the atomic batch entry: commands run sequentially in one history transaction, failure rolls back to the pre-batch snapshot and marks committed entries `reverted`, while a failed rollback reports `rollbackFailed` instead of claiming success. Agent/MCP keep per-tool transactions; `Editor.isInTransaction` prevents nested batches from rolling back an outer transaction.
- Agent tool arguments use document/page coordinates and must not be scaled by the current zoom; update `SYSTEM_PROMPT`, `agent-skills.ts` and tool descriptions together when coordinate or batch semantics change.
- Document mutations are projected through `LeaferDocumentAdapter`; do not manually rebuild or mutate renderer children as a substitute.
- Deletion must filter runtime ids against a document snapshot before calling `DocumentCommands.remove()`: `renderer.getId()` creates ids for unknown/internal elements, which otherwise produce fake successful deletes. Both selection-based `delete` and id-based `document.elements.delete` must clear `app.editor` selection after the transaction, and a zero-count delete must report failure instead of success.
- Every `document.*` command that accepts ids must resolve them through the shared boundary helper in `action/document-commands.ts`, with the correct scope (`any`, `node`, `edge`). Malformed, stale and wrong-type ids must never reach a document transaction; partial id lists keep only known ids.
- Editor initialization applies bounded zoom config (`min: 0.1`, `max: 8`) so wheel, toolbar zoom buttons and Agent zoom commands share one limit; callers may override these bounds explicitly.
- Programmatic connections (`connect_elements` / `DocumentCommands.connectNodes()`) must persist endpoints as `side: "auto"`, not document-time computed explicit ports. The runtime re-runs `chooseBestPortPair()` with rendered bounds, obstacles and existing connector routes; freezing a document-side choice skips that scoring and produces poor Agent-drawn graphs.
- Panel visibility and collapsed state are owned by `usePanelDock()` / `usePanelController()`; every panel renders through the shared `PanelShell` (floating card and right-rail flyout are the same component). Tool-related panels also share the same section rhythm (`space-y-3 p-3`, 11px section labels), while toolbar buttons activate tools rather than opening panels; panel switches come from the registry and `PanelDock`.
- Floating panels use the toolbar-like drag contract: the `PanelShell` header or its explicit grip starts a drag, free positioning by default, `clamp` only when the panel would leave the viewport, and `snap` only when explicitly requested. Dragging never changes panel `placement`; docking is an explicit button/command.
- Selection-aware panels derive state from `useSelectionInspector()` (for example `hasSingleConnector`); do not add another local `editor.on("select")` subscription in a panel component.
- The connector panel is a defaults/batch surface: show usage guidance and selection state, keep route/port-grid defaults in sync with document settings, gate per-connector waypoint actions on `hasSingleConnector`, and leave global commands such as `connectorsToFront` ungated. Animation controls appear only when their plugin commands are registered; speed commits on change rather than each input event.
- Panel shortcut labels live in `packages/core/src/core/shortcut-catalog.ts`; the shortcut panel derives its list from that catalog plus the live `shortcut-config` entries, so never hardcode a shortcut list inside a component.
- A command that opens or toggles a panel declares `panelId` on its `CommandContribution`; the event log uses it to offer a "locate" action back to that panel.
- Agent tools must derive shape enums from live tool catalog metadata and call document APIs with stable document IDs.

## Repository Facts

Use the live `list_tools` / `get_tool_details` tools or read `packages/builtin-plugins/src/builtin/plugins/agent/agent-tools.ts` for schemas and capabilities. Shape enums derive from `SHAPE_TOOLS`; never duplicate their count or names in documentation.

Use `list_skills` / `get_skill` for workflow guidance from `agent-skills.ts`. Keep this engineering skill focused on ownership, safety rules and validation rather than another static tool inventory.

- `src/editor/index.ts`
- `src/editor/shape-library.ts`

Preferred direction:

- define tool metadata once
- derive registration and UI library display data from that definition
- keep `src/editor/index.ts` as an initialization surface, not the canonical tool catalog

### 2. Separate command dispatch from Vue components

When changing user-triggered behavior:

- do not keep expanding direct imports of many `do-*.ts` functions inside Vue components
- prefer a dispatcher or command map boundary
- keep UI components focused on rendering, interaction collection, and feedback

If a change requires touching both component logic and action logic, ask whether the component is making a domain decision that belongs in `src/editor/action` or `src/editor/core`.

### 3. Keep side effects explicit and centralized

Repository-specific concern:

- many mutations currently require some combination of `history.save()`, `autoSave.save()`, connector-label syncing, or selection refresh

When editing mutation flows:

- identify all required side effects before changing logic
- do not update only the visual tree and forget persistence or connector synchronization
- if refactoring, move toward one explicit mutation-commit path rather than duplicating save logic again

Do not assume a mutation is complete just because the canvas updates.

### 4. Treat serialization as a contract

When touching document projection, clipboard logic, connector state, or custom data fields:

- keep document projection, file import/export, and autosave behavior aligned
- verify round-trip behavior for connector bindings and label runtime props

Treat the current document schema as the source of truth and keep save, load, projection, history and autosave behavior aligned with it.

### 5. Be careful with async action boundaries

`doLoad()` is file-input driven and effectively async.

When refactoring:

- do not hide async behavior behind unsafe sync casts
- keep call sites honest about asynchronous completion
- normalize action result handling when mixing sync and async commands

### 6. Reuse selection predicates

Selection-derived rules like these should not be reimplemented in multiple components:

- can group
- can ungroup
- contains connector
- contains group
- selected connector label target

If a UI affordance and an action both need the same selection rule, extract a shared predicate.

### 7. Prefer narrow refactors with immediate validation

When using repository tests:

- choose the smallest edit slice that changes one behavior at a time
- validate the touched slice immediately after the first substantive edit
- do not combine tool registration refactors, serialization changes, and UI rewrites in one step unless required

## Working Patterns

### Pattern: adding a new tool or shape

1. Find the current source of truth for the tool name and UI label.
2. Check whether the tool is defined in both registration and shape library metadata.
3. Prefer consolidating metadata instead of adding another duplicated entry.
4. Verify creation works from both toolbar/library paths if both exist.
5. For composite drawn shapes, never assign `Group.width`/`height` (Leafer scales children and shifts `Text`); use `setFlowBoxSize()` from `core/flow-node-shape.ts` and update child geometry in absolute group-local coordinates. Enable click-without-move creation via `DrawBase.applyDefaultSizeOnClick()`.

### Pattern: extending Agent conversation or protocol data

1. Keep three layers separate: `ConversationJournal` (display/persistence), `AgentTask` checkpoint (bounded goal/steps/IDs/anchor, never canvas copies), `ProtocolMessages` (assembled per request from static system + checkpoint + on-demand snapshot + full journal).
2. Do not append `getCanvasContext()` to every tool round; inject snapshots only on first request, external anchor changes, tool failure, or resume.
3. Do not impose task-level caps (tool call/round/history/token/timeout) or client-side retries; upstream timeout errors must degrade to an `interrupted` checkpoint with resume, not a generic "处理消息时出错".
4. Do not gate tools behind confirmation dialogs; rely on per-tool transactions and `undo`. Prefer sensible defaults over repeated `ask_user`, and keep `ask_user` alone when called.

### Pattern: editing a mutating action

1. Read the owning `do-*.ts` file and one nearby call site.
2. Identify required side effects: history, autosave, connector sync, selection update.
3. Make the smallest possible edit.
4. Validate with the cheapest behavior-scoped check available.

### Pattern: refactoring a Vue panel

1. Separate derived editor state from presentation state.
2. Reuse `useSelectionInspector()` for selection-derived enablement; keep panel-local listeners only for domain events the inspector does not own.
3. Keep the component thin if it is mostly reflecting editor state.
4. Match the shared tool-panel section rhythm instead of introducing panel-specific card styling.

### Pattern: serialization or connector changes

1. Inspect both save and load paths.
2. Inspect clipboard duplication logic if connector structures are involved.
3. Check label persistence and runtime restoration together.
4. For route defaults, verify the module default, document settings, and selected-edge patches agree with the visible text in `ConnectorPanel`.
5. Validate at least one round-trip path after changes.

### Pattern: adding or modifying an Agent tool

When modifying `packages/builtin-plugins/src/builtin/plugins/agent/agent-tools.ts`:

1. Add the tool to the `getAgentTools()` array with:
   - `name`: tool identifier (snake_case)
   - `description`: one-sentence LLM instruction in English or Chinese
   - `parameters`: JSON schema describing inputs
   - `execute`: implementation calling editor commands or applying changes

2. Update related workflow recipes in `agent-skills.ts`; update `SYSTEM_PROMPT` when the service needs a new behavioral rule.

3. If the tool creates or modifies shapes, verify:
   - use `editor.createShape()` or `editor.createShapes()` for nodes
   - use `editor.documentCommands.connectNodes()` for node-to-node connectors
   - use `DocumentCommands.insertElements()` for a mixed node/edge batch
   - use stable document IDs from `get_selection_info` / `search_elements`; never mutate renderer children directly
   - service transactions close in `finally` and never span a model request or user question
   - failures throw structured tool results instead of reporting success

4. Validate with `pnpm test`, plus `node --test --test-name-pattern="agent " scripts/agent.test.mjs scripts/agent-context.test.mjs` for Agent changes. For Vue changes, use `pnpm --filter @leafer-flow/builtin-plugins typecheck`.

**Common mistakes:**

- forgetting to add the tool to `SYSTEM_PROMPT` → LLM doesn't know to use it
- tool enum incomplete (shape_type enum mismatch with TOOL_NAME constants) → runtime error
- missing `beginTransaction()/endTransaction()` around an Agent mutation batch
- mixing browser client coordinates with `getBounds("box", "world")` under zoom (convert through `clientToPagePoint` first), or letting `SimulateElement` into a selection list
- leaving `LeaferDocumentAdapter.lastRendered` unchanged after a failed projection → rollback render is short-circuited by `previous === document` and the canvas stays half-cleared until refresh
- silently accepting translated or unknown parameter names instead of guiding schema-correct retries
- treating a plain text reply as proof of Function Calling support
- allowing a cancelled question or late answer to resume editing

## Test Ownership

- `scripts/document.test.mjs`：文档事务、节点图、形状工厂、投影、自动布局、剪贴板和资源引用
- `scripts/connector.test.mjs`：连线路由、端口、路径采样和 detour
- `scripts/panel.test.mjs`：Overlay 注册、Dock/Flyout/Floating 面板状态
- `scripts/resources.test.mjs`：资源、图片、媒体、文档包、二进制存储
- `scripts/editor.test.mjs`：插件生命周期、Editor 生命周期、Autosave、动画清理和页面初始化
- `scripts/agent.test.mjs`：Agent/MCP 工具协议、连接、批量创建、流式响应和画布执行
- `scripts/agent-context.test.mjs`：上下文压缩、对话恢复、文档 ID 核对和语义校验
- `scripts/agent-screenshot.test.mjs`：画布截图采集、像素采样与渲染态自校验
- `scripts/projection-recovery.test.mjs`：投影失败后的快照回滚重建与画布自愈
- `packages/mcp/test/mcp.test.mjs`：官方 MCP 协议、鉴权、会话和 stdio 入口

根 `pnpm test` 自动发现 `scripts/*.test.mjs` 和 `packages/mcp/test/*.test.mjs`，不要维护固定测试文件清单。新增测试放入对应所有权文件；新增独立领域时新增一个 `*.test.mjs`。

## Validation Order

Prefer this order after code changes:

1. reasoning from the local code path plus editor diagnostics
2. the narrowest behavior check for the touched slice, only when the change is risky or ambiguous
3. a targeted build or type check only when needed to disambiguate correctness
4. `pnpm run build` only when the user asks for it or when the change is broad enough that cheaper checks are not credible

For this repository, do not proactively add or run tests, builds, or other high-cost verification steps just by habit.

Escalate validation only when one of these is true:

- the user explicitly asks for testing, build verification, or stronger confidence
- the edit touches serialization, connector restoration, clipboard remapping, history, or autosave behavior
- the local reasoning path leaves material uncertainty that diagnostics alone cannot resolve

When inexpensive validation is enough, prefer:

- workspace diagnostics
- type or lint feedback on the touched file
- manual reasoning based on the owning code path

For manual verification, use these flows first:

- create shape from library drag-and-drop
- group and ungroup selected nodes
- copy and paste nodes with connectors and labels
- save, reload, and autosave restore
- connector selection and label sync after move/resize

## Refactor Priorities

When the user asks for maintainability work, prefer this order:

1. unify tool metadata
2. remove registration duplication in `src/editor/index.ts`
3. introduce an action dispatch boundary for Vue components
4. create minimum test seams around action/core modules only if later needed
5. centralize mutation side effects
6. split `EditorPanel.vue` state handling into reusable composables

## Anti-patterns For This Repository

Avoid these repository-specific mistakes:

- adding another duplicated tool definition instead of consolidating metadata
- making Vue components import even more low-level action functions
- updating connector visuals without checking persistence and restore paths
- letting a panel subscribe to editor selection on its own when `useSelectionInspector()` already exposes the predicate
- enabling viewport edge snapping by default or tying drag position to panel placement; users expect free positioning and explicit docking
- changing the default route only in the module setting or only in document settings, leaving the connector panel and new drawings out of sync
- changing `doLoad()` behavior while preserving a fake sync signature
- treating docs as authoritative when nearby code contradicts them
- adding test scaffolding or running broad verification for small local edits without user value
- broad refactors without a focused validation step between edits
- **Agent-specific**: duplicating tool definitions in a separate enum/toolMap instead of deriving the catalog and schemas
- **Agent-specific**: omitting `SYSTEM_PROMPT` update → LLM unaware of new capability
- **Agent-specific**: tool parameter schema mismatched with TypeScript `args` type → LLM call parsing fails
- **Agent-specific**: calling `editor.commands.execute()` without error handling → silent tool failure masks LLM confusion

## Response Strategy

When using this skill:

1. identify the owning layer first: UI, action, core, tool, or serialization
2. state one local hypothesis about where the behavior is controlled
3. prefer the smallest edit that improves the boundary or behavior
4. validate before widening scope
5. mention repository-specific risks if touching connectors, serialization, clipboard, or history

## Output Expectations

When giving advice or making changes in this repository:

- be concrete about file ownership
- reference the affected layer and side effects
- prefer implementation guidance that reduces duplication and coupling
- default to codebase-specific recommendations over generic frontend advice

---

## Runtime Catalog Reference

Do not maintain a static list of Agent tool names or shape counts in this skill.

When authoring or reviewing Agent capabilities:

1. inspect `packages/builtin-plugins/src/builtin/plugins/agent/agent-tools.ts` for registered tools and JSON schemas
2. inspect `packages/core/src/tool-definitions.ts` for shape and toolbar catalog metadata
3. derive `shape_type` values from `SHAPE_TOOLS` / live tool definitions
4. rely on the per-round live snapshot derived from `DocumentStore.snapshot()`; use `get_canvas_info`, `get_selection_info`, and `search_elements` only for on-demand details (truncated summaries, exact endpoints, or external-change notices)
5. use stable document IDs in later Agent turns; never rely on array positions or names as selectors
6. keep conversation history anchored by `documentId` and `revision` from tool results and refinement summaries; never cache canvas copies in the Agent layer
7. let long tasks run to completion without task-level caps or automatic compaction/refinement; preserve full tool results and `tool_call_id` pairing, and on upstream interruption guide the next turn with a checkpoint plus a resume hint based on the latest snapshot
8. for complex canvases, prefer breadth-first bounded snapshots plus `get_canvas_info` pagination (`offset_nodes` / `offset_edges`, `query` / `ids`, `related_node_ids`) and paginated `search_elements` over assuming the truncated snapshot shows the whole document
9. for rendered visual self-checks, use `screenshot_check` (`screenshot-check.ts`): keep PNG base64 out of tool results and chat history by emitting it through `onScreenshot`, and return only pixel ink ratio plus rendered-geometry issues with stable document IDs

The catalog is runtime-owned and may grow independently of this skill.
