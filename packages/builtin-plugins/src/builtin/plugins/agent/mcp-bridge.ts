import type Editor from "@leafer-flow/core/editor";
import {
    MCP_MAX_MESSAGE_BYTES, isRecord, parseMcpBridgeRequest,
    type McpBridgeRequest, type McpBridgeResult, type McpToolDescriptor,
} from "@leafer-flow/mcp/protocol";
import { getAgentTools, validateToolArguments } from "./agent-tools";
import {
    validateUserAnswer, waitForUserAnswer,
    type UserAnswer, type UserQuestion,
} from "./agent-question";

/** 浏览器侧确认通道：把工具的影响预览交给 UI，等待用户作答。 */
export type McpConfirmHandler = (question: UserQuestion, signal: AbortSignal) => Promise<UserAnswer>;

export function getMcpToolDescriptors(allowWrite: boolean): McpToolDescriptor[] {
    return getAgentTools().flatMap((tool) => {
        if (!tool.mcp) return [];
        const readOnly = tool.mcp.readOnly === true;
        if (!allowWrite && !readOnly) return [];
        return [{
            name: tool.name,
            description: tool.description,
            readOnly,
            requiresIds: tool.mcp.requiresIds === true,
            inputSchema: {
                ...tool.parameters,
                required: [...new Set([...(tool.parameters.required ?? []), ...(tool.mcp.requiresIds === true ? ["ids"] : [])])],
                additionalProperties: false as const,
            },
        }];
    });
}

export async function executeMcpRequest(
    editor: Editor,
    request: McpBridgeRequest,
    allowWrite: boolean,
    signal: AbortSignal,
    confirm?: McpConfirmHandler,
): Promise<McpBridgeResult> {
    const result = (success: boolean, text: string): McpBridgeResult => ({ type: "result", id: request.id, success, result: text });
    try {
        signal.throwIfAborted();
        if (request.kind === "resource") {
            if (request.name === "document") return result(true, JSON.stringify(editor.document.snapshot()));
            if (request.name === "selection") {
                const tool = getAgentTools().find((candidate) => candidate.name === "get_selection_info")!;
                return result(true, await tool.execute(editor, {}));
            }
            throw new Error("未授权的 MCP 资源");
        }
        if (!getMcpToolDescriptors(allowWrite).some((tool) => tool.name === request.name)) throw new Error("此工具未获得当前浏览器会话的授权");
        const tool = getAgentTools().find((candidate) => candidate.name === request.name)!;
        validateToolArguments(tool, request.arguments);
        const descriptor = getMcpToolDescriptors(allowWrite).find((candidate) => candidate.name === tool.name);
        if (descriptor?.requiresIds && !Object.hasOwn(request.arguments, "ids")) throw new Error("MCP 修改必须显式指定目标文档 ids");
        // 破坏性工具必须在浏览器侧逐次确认；没有确认通道时拒绝执行（fail-closed），
        // 避免外部客户端凭一次性 allowWrite 授权绕过影响范围确认。
        if (tool.confirmation) {
            const question = tool.confirmation(editor, request.arguments);
            if (question) {
                if (!confirm) return result(false, "此操作需要用户在编辑器中确认，但当前连接未提供确认通道，未执行。");
                let answer: UserAnswer;
                try {
                    answer = validateUserAnswer(question, await waitForUserAnswer(question, confirm, signal));
                } catch (error) {
                    if (signal.aborted) throw error;
                    return result(false, `确认失败，未执行: ${error instanceof Error ? error.message : "未知错误"}`);
                }
                if (!answer.selected.includes(tool.confirmationAction ?? "继续执行")) {
                    return result(false, "用户已取消此操作，未执行。不要重试。");
                }
            }
        }
        const ownsTransaction = descriptor?.readOnly !== true && tool.transaction !== false;
        if (ownsTransaction) editor.beginTransaction();
        try {
            signal.throwIfAborted();
            return result(true, await tool.execute(editor, request.arguments));
        } finally {
            if (ownsTransaction) {
                if (signal.aborted) {
                    // 取消时回滚本次请求的部分修改；此前已完成的请求保留。
                    editor.rollbackTransaction?.();
                } else {
                    editor.endTransaction();
                    void editor.autoSave.flush();
                }
            }
        }
    } catch (error) {
        return result(false, signal.aborted ? "MCP 请求已取消，本次修改已回滚；请先查询文档确认最终状态。" : error instanceof Error ? error.message : "MCP 执行失败");
    }
}

export interface ConnectionOptions {
    port: number;
    token: string;
    allowWrite: boolean;
}

export class EditorMcpBridge {
    private socket?: WebSocket;
    private readonly requests = new Map<string, AbortController>();
    private queue: Promise<void> = Promise.resolve();
    private revision = 0;
    private connectedDocumentId?: string;
    private unsubscribe?: () => void;
    private connectionTimer?: ReturnType<typeof setTimeout>;

    constructor(
        private readonly editor: Editor,
        private readonly onStatus: (status: "disconnected" | "connecting" | "connected", error?: string, sessionId?: string) => void,
        private readonly confirm?: McpConfirmHandler,
    ) { }

    connect(options: ConnectionOptions): void {
        if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) throw new Error("请输入有效的本机端口");
        if (!/^[A-Za-z0-9_-]{32,128}$/.test(options.token)) throw new Error("本机令牌格式无效");
        this.disconnect();
        const revision = this.revision;
        const sessionId = crypto.randomUUID();
        this.connectedDocumentId = this.editor.document.snapshot().id;
        const documentId = this.connectedDocumentId;
        const socket = new WebSocket(`ws://127.0.0.1:${options.port}/mcp`, ["leafer-flow-mcp", `token.${options.token}`]);
        this.socket = socket;
        this.onStatus("connecting");
        this.connectionTimer = setTimeout(() => {
            if (this.socket === socket) { this.disconnect(); this.onStatus("disconnected", "MCP 连接超时，请确认本地服务和允许来源。"); }
        }, 8000);
        const finish = (error?: string) => {
            if (this.socket !== socket) return;
            this.disconnect();
            this.onStatus("disconnected", error);
        };
        socket.onopen = () => {
            socket.send(JSON.stringify({
                type: "hello", session: { id: sessionId, name: `Leafer Flow / ${documentId.slice(0, 8)}`, documentId },
                tools: getMcpToolDescriptors(options.allowWrite),
            }));
        };
        socket.onerror = () => finish("无法连接 MCP：请检查服务、来源白名单和本机令牌。");
        socket.onclose = () => finish("MCP 已断开。未确认结果的操作可能已执行，请先查询文档。");
        socket.onmessage = (event: MessageEvent) => {
            try {
                if (typeof event.data !== "string" || new TextEncoder().encode(event.data).length > MCP_MAX_MESSAGE_BYTES) throw new Error("MCP 消息过大或格式无效");
                const message: unknown = JSON.parse(event.data);
                if (isRecord(message) && message.type === "ready" && message.sessionId === sessionId) {
                    clearTimeout(this.connectionTimer);
                    this.connectionTimer = undefined;
                    this.onStatus("connected", undefined, sessionId);
                    return;
                }
                if (isRecord(message) && message.type === "cancel" && typeof message.id === "string") {
                    this.requests.get(message.id)?.abort();
                    return;
                }
                const request = parseMcpBridgeRequest(message);
                if (this.requests.has(request.id) || this.requests.size >= 16) {
                    // 拒绝单个请求，不关闭整条连接；解析失败仍走外层 catch 断开。
                    if (socket.readyState === WebSocket.OPEN) {
                        socket.send(JSON.stringify({
                            type: "result", id: request.id, success: false,
                            result: "MCP 请求重复或队列已满，请稍后重试；连接保持正常。",
                        }));
                    }
                    return;
                }
                const controller = new AbortController();
                this.requests.set(request.id, controller);
                this.queue = this.queue.then(async () => {
                    if (revision !== this.revision || this.socket !== socket) return;
                    if (this.editor.document.snapshot().id !== documentId) { finish("文档已切换，请重新授权 MCP 连接。"); return; }
                    let result = await executeMcpRequest(this.editor, request, options.allowWrite, controller.signal, this.confirm);
                    if (new TextEncoder().encode(JSON.stringify(result)).length > MCP_MAX_MESSAGE_BYTES) {
                        result = { type: "result", id: request.id, success: false, result: "结果超过 2 MiB，修改可能已经完成；请使用 search_elements 缩小查询，不要直接重试修改。" };
                    }
                    if (this.socket === socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(result));
                }).catch(() => finish("MCP 请求处理异常，连接已关闭，请查询文档确认结果。"))
                    .finally(() => { if (this.requests.get(request.id) === controller) this.requests.delete(request.id); });
            } catch {
                finish("MCP 收到无效请求，连接已关闭。");
            }
        };
        this.unsubscribe = this.editor.document.subscribe(() => {
            if (this.editor.document.snapshot().id !== this.connectedDocumentId) finish("文档已切换，请重新授权 MCP 连接。");
        });
    }

    disconnect(): void {
        this.revision++;
        clearTimeout(this.connectionTimer);
        this.connectionTimer = undefined;
        this.unsubscribe?.();
        this.unsubscribe = undefined;
        for (const controller of this.requests.values()) controller.abort();
        this.requests.clear();
        const socket = this.socket;
        this.socket = undefined;
        if (socket) {
            socket.onopen = socket.onmessage = socket.onclose = null;
            socket.onerror = () => undefined;
            socket.close();
        }
        this.onStatus("disconnected");
    }
}
