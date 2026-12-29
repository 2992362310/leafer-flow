import { DocumentIndex } from "./document-index";
import { createDocument, validateDocument, validateDocumentChange, type DocumentEdge, type DocumentNode, type EditorDocument } from "./model";
import { clone, produce } from "./persistent";

export type DocumentChangeOrigin = "command" | "interaction" | "load" | "history";
export interface DocumentChange {
    origin: DocumentChangeOrigin;
    label: string;
    revision: number;
}

export interface DocumentProjection {
  /** 投影方必须把 document 当作只读：commit 直接传入即将成为新 state 的对象，不再额外克隆。 */
  apply(document: EditorDocument, origin: DocumentChangeOrigin): void;
}

export class DocumentStore {
    private state: EditorDocument;
    private listeners = new Set<(change: DocumentChange) => void>();
    private editing = false;
    private revisionValue = 0;
    private projection?: DocumentProjection;
    private beforeTransaction?: () => void;
    private indexValue: DocumentIndex;

    constructor(initial: EditorDocument = createDocument()) {
        validateDocument(initial);
        this.state = clone(initial);
        this.indexValue = new DocumentIndex(this.state);
    }

    get revision() { return this.revisionValue; }

    /** Derived lookup index; never serialized into the document or history. */
    get index() { return this.indexValue; }

    /** Shared immutable root. Callers must never mutate it. */
    snapshot(): EditorDocument {
        return this.state;
    }

    getNode(id: string): DocumentNode | undefined {
        return this.indexValue.getNode(id)?.node;
    }

    /** Read a single edge by id without snapshotting the whole document. */
    getEdge(id: string): DocumentEdge | undefined {
        return this.indexValue.getEdge(id);
    }

    /**
     * Child-index path to a node in the shared snapshot. Maintained by the
     * incremental index so commands reach a node by indexed hops without
     * scanning the tree on every new root.
     */
    getNodePath(id: string): number[] | undefined {
        return this.indexValue.getNode(id)?.path;
    }

    connect(projection: DocumentProjection) {
        if (this.projection) throw new Error("Document already has a projection");
        this.projection = projection;
        return () => { if (this.projection === projection) this.projection = undefined; };
    }

    setBeforeTransaction(callback: () => void) {
        this.beforeTransaction = callback;
    }

    subscribe(listener: (change: DocumentChange) => void) {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    transact(label: string, edit: (draft: EditorDocument) => void): boolean {
        if (this.editing) throw new Error("Nested document transactions are not allowed");
        this.beforeTransaction?.();
        this.editing = true;
        try {
            return this.commit(produce(this.state, edit), "command", label, false);
        } finally {
            this.editing = false;
        }
    }

    replace(document: unknown, origin: DocumentChangeOrigin, label: string): boolean {
        if (this.editing) throw new Error("Cannot replace a document inside a transaction");
        validateDocument(document);
        return this.commit(clone(document), origin, label, true);
    }

    /** Adopt a trusted shared root without cloning it. */
    adopt(document: EditorDocument, origin: DocumentChangeOrigin, label: string): boolean {
        if (this.editing) throw new Error("Cannot replace a document inside a transaction");
        return this.commit(document, origin, label, true);
    }

    private commit(next: EditorDocument, origin: DocumentChangeOrigin, label: string, trusted: boolean): boolean {
        // 持久化内核保证未变更的 state 复用同一引用；同一棵树无需校验或投影。
        if (next === this.state) return false;
        const previous = this.state;
        if (!trusted) validateDocumentChange(previous, next, this.indexValue);
        // Patch the derived index before projecting so the renderer can reuse
        // its cached maps; on projection failure restore the previous index.
        this.indexValue.patch(previous, next, trusted);
        try {
            this.projection?.apply(next, origin);
        } catch (error) {
            this.indexValue.rebuild(previous);
            try {
                this.projection?.apply(previous, "history");
            } catch (rollbackError) {
                throw new AggregateError([error, rollbackError], "Document projection and rollback failed");
            }
            throw error;
        }
        // A reentrant commit during projection may have rebuilt the index to a
        // different root; ensure it always describes the committed state.
        if (this.indexValue.documentRoot !== next) this.indexValue.rebuild(next);
        this.state = next;
        const change = { origin, label, revision: ++this.revisionValue };
        for (const listener of this.listeners) {
            try { listener(change); } catch (error) { console.error("Document observer failed", error); }
        }
        return true;
    }

    dispose() {
        this.listeners.clear();
        this.projection = undefined;
    }
}
