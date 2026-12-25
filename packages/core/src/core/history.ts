import { DocumentStore } from "../document/document-store";
import type { EditorDocument } from "../document/model";
import type { ResourceService } from "../document/resources";

export interface HistoryEntry {
  index: number;
  label: string;
  revision: number;
}

interface HistorySnapshot {
  data: EditorDocument;
  label: string;
  revision: number;
}

const DEFAULT_LABEL = "编辑操作";

export class HistoryManager {
  private undoStack: HistorySnapshot[] = [];
  private redoStack: HistorySnapshot[] = [];
  private lastSavedRoot?: EditorDocument;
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
      if (typeof change.revision === "number" && change.revision === this.lastSavedRevision) return;
      if (change.origin === "load") {
        this.undoStack = [];
        this.redoStack = [];
        this.lastSavedRoot = undefined;
        this.lastSavedRevision = undefined;
      }
      this.pendingLabel = change.label || DEFAULT_LABEL;
      this.pendingRevision = change.revision;
      this.save();
    });
    this.save();
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    this.listeners.forEach((listener) => listener());
  }

  private restore(data: EditorDocument, origin: "history", label: string) {
    const store = this.document as DocumentStore & { adopt?: (doc: EditorDocument, o: "history", l: string) => boolean };
    if (store.adopt) store.adopt(data, origin, label);
    else store.replace(data, origin, label);
    this.lastSavedRoot = this.document.snapshot();
    this.lastSavedRevision = this.document.revision;
  }

  public save() {
    if (this.isExecuting) return;
    if (this.transactionDepth > 0) return;

    const root = this.document.snapshot();
    if (root === this.lastSavedRoot) return;

    this.undoStack.push({ data: root, label: this.pendingLabel, revision: this.pendingRevision });
    this.pendingLabel = DEFAULT_LABEL;
    this.lastSavedRoot = root;
    this.lastSavedRevision = this.document.revision;

    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
    this.notify();
  }

  public undo() {
    if (this.undoStack.length < 2) return false;

    this.isExecuting = true;
    try {
      const prev = this.undoStack[this.undoStack.length - 2];
      this.restore(prev.data, "history", "Undo");
      this.redoStack.push(this.undoStack.pop()!);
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
      this.restore(next.data, "history", "Redo");
      this.redoStack.pop();
      this.undoStack.push(next);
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

  public getEntries(): HistoryEntry[] {
    return this.undoStack.map((item, index) => ({
      index,
      label: item.label,
      revision: item.revision,
    }));
  }

  public jumpTo(targetIndex: number): boolean {
    if (targetIndex < 0 || targetIndex >= this.undoStack.length) return false;
    if (targetIndex === this.undoStack.length - 1) return true;

    this.isExecuting = true;
    try {
      const target = this.undoStack[targetIndex];
      this.restore(target.data, "history", "Jump to history");
      while (this.undoStack.length - 1 > targetIndex) {
        this.redoStack.push(this.undoStack.pop()!);
      }
      this.notify();
      return true;
    } finally {
      this.isExecuting = false;
    }
  }

  public get isInTransaction(): boolean {
    return this.transactionDepth > 0;
  }

  public beginTransaction() {
    if (this.transactionDepth === 0) this.transactionStart = this.document.snapshot();
    this.transactionDepth++;
  }

  public endTransaction() {
    if (this.transactionDepth > 0) {
      this.transactionDepth--;
      if (this.transactionDepth === 0) {
        this.transactionStart = undefined;
        this.save();
      }
    }
  }

  public rollbackTransaction(): boolean {
    if (this.transactionDepth === 0) return false;
    const snapshot = this.transactionStart;
    this.transactionDepth = 0;
    this.transactionStart = undefined;
    if (!snapshot) return true;
    this.isExecuting = true;
    try {
      this.restore(snapshot, "history", "Rollback");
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
