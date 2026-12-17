import { DocumentStore } from "../document/document-store";
import type { EditorDocument } from "../document/model";
import type { ResourceService } from "../document/resources";

export interface HistoryEntry {
  index: number;
  hash: string;
  label: string;
  revision: number;
}

interface HistorySnapshot {
  data: EditorDocument;
  hash: string;
  label: string;
  revision: number;
}

const DEFAULT_LABEL = "编辑操作";

/**
 * 由文档 JSON 计算一个短摘要，用于变更检测。历史条目不再保留整份 JSON 字符串，
 * 避免每条快照额外占用约一份文档体积的内存。
 */
function documentHash(json: string): string {
  // FNV-1a 64 位（两个 32 位半字），对文档 JSON 足够低的碰撞率。
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    const code = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code >>> 8), 0x01000193) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export class HistoryManager {
  private undoStack: HistorySnapshot[] = [];
  private redoStack: HistorySnapshot[] = [];
  private lastSavedHash = "";
  private lastSavedRevision?: number;
  private limit = 30;
  private isExecuting = false;
  private transactionDepth = 0;
  private transactionStart?: EditorDocument;
  private pendingLabel = DEFAULT_LABEL;
  private pendingRevision = 0;
  private listeners = new Set<() => void>();

  private unsubscribe: () => void;
  private releaseResources?: () => void;

  constructor(private document: DocumentStore, resources?: ResourceService) {
    this.releaseResources = resources?.protect(() => [...this.undoStack, ...this.redoStack].flatMap((entry) => Object.keys(entry.data.assets)));
    this.unsubscribe = document.subscribe((change) => {
      if (change.origin === "history") return;
      if (change.origin === "load") {
        this.undoStack = [];
        this.redoStack = [];
        this.lastSavedHash = "";
        this.lastSavedRevision = undefined;
      }
      this.pendingLabel = change.label || DEFAULT_LABEL;
      this.pendingRevision = change.revision;
      // DocumentStore 只在内容真正变化时递增 revision；同 revision 的重复通知无需重新快照。
      if (typeof change.revision === "number" && change.revision === this.lastSavedRevision) return;
      this.save();
    });
    this.save();
  }

  /** Subscribe to history changes (undo/redo/jump/new snapshot). */
  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    this.listeners.forEach((listener) => listener());
  }

  private syncRevision() {
    const revision = this.document.revision;
    if (typeof revision === "number") this.lastSavedRevision = revision;
  }

  public save() {
    if (this.isExecuting) return;
    if (this.transactionDepth > 0) return; // 事务期间延迟保存

    const revision = this.document.revision;
    if (typeof revision === "number" && revision === this.lastSavedRevision) return;

    const data = this.document.snapshot();
    const hash = documentHash(JSON.stringify(data));
    if (typeof revision === "number") this.lastSavedRevision = revision;

    if (hash === this.lastSavedHash) return;

    this.undoStack.push({ data, hash, label: this.pendingLabel, revision: this.pendingRevision });
    this.pendingLabel = DEFAULT_LABEL;
    this.lastSavedHash = hash;

    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }

    this.redoStack = [];
    this.notify();
  }

  public undo() {
    if (this.undoStack.length < 2) return false;

    this.isExecuting = true;
    try {
      const prev = this.undoStack[this.undoStack.length - 2];
      this.document.replace(prev.data, "history", "Undo");
      this.redoStack.push(this.undoStack.pop()!);
      this.lastSavedHash = prev.hash;
      this.syncRevision();
      this.notify();
      return true;
    } finally {
      this.isExecuting = false;
    }
  }

  public redo() {
    if (this.redoStack.length === 0) return false;

    this.isExecuting = true;
    try {
      const next = this.redoStack[this.redoStack.length - 1];
      this.document.replace(next.data, "history", "Redo");
      this.redoStack.pop();
      this.undoStack.push(next);
      this.lastSavedHash = next.hash;
      this.syncRevision();
      this.notify();
      return true;
    } finally {
      this.isExecuting = false;
    }
  }

  public get canUndo() {
    return this.undoStack.length > 1;
  }

  public get canRedo() {
    return this.redoStack.length > 0;
  }

  public get undoCount() {
    return this.undoStack.length;
  }

  public get redoCount() {
    return this.redoStack.length;
  }

  /** 获取历史条目列表，用于 UI 展示 */
  public getEntries(): HistoryEntry[] {
    const entries: HistoryEntry[] = [];
    this.undoStack.forEach((item, i) => {
      entries.push({ index: i, hash: item.hash, label: item.label, revision: item.revision });
    });
    return entries;
  }

  /** 跳转到指定历史状态（通过撤销/重做到达） */
  public jumpTo(targetIndex: number): boolean {
    if (targetIndex < 0 || targetIndex >= this.undoStack.length) return false;
    if (targetIndex === this.undoStack.length - 1) return true; // 已经在目标位置

    this.isExecuting = true;
    try {
      const target = this.undoStack[targetIndex];
      this.document.replace(target.data, "history", "Jump to history");
      while (this.undoStack.length - 1 > targetIndex) {
        this.redoStack.push(this.undoStack.pop()!);
      }
      this.lastSavedHash = target.hash;
      this.syncRevision();
      this.notify();
      return true;
    } finally {
      this.isExecuting = false;
    }
  }

  /** 开始事务：事务期间的 save() 调用会被延迟到 endTransaction() */
  public beginTransaction() {
    if (this.transactionDepth === 0) {
      // 仅在最外层事务开始时记录快照，供异常/取消时回滚。
      this.transactionStart = this.document.snapshot();
    }
    this.transactionDepth++;
  }

  /** 结束事务：提交一次 save() */
  public endTransaction() {
    if (this.transactionDepth > 0) {
      this.transactionDepth--;
      if (this.transactionDepth === 0) {
        this.transactionStart = undefined;
        this.save();
      }
    }
  }

  /**
   * 取消事务：把文档恢复到事务开始前的快照，且不产生历史条目。
   * 用于工具调用被中止/超时的场景，避免留下半成品修改。
   */
  public rollbackTransaction(): boolean {
    if (this.transactionDepth === 0) return false;
    // 取消要一次性撤销整个事务（含嵌套层），而不是只退一层。
    const snapshot = this.transactionStart;
    this.transactionDepth = 0;
    this.transactionStart = undefined;
    if (!snapshot) return true;
    this.isExecuting = true;
    try {
      this.document.replace(snapshot, "history", "Rollback");
      this.lastSavedHash = documentHash(JSON.stringify(snapshot));
      this.syncRevision();
      this.notify();
    } finally {
      this.isExecuting = false;
    }
    return true;
  }

  dispose() {
    this.releaseResources?.();
    this.unsubscribe();
    this.listeners.clear();
    this.undoStack = [];
    this.redoStack = [];
  }
}
