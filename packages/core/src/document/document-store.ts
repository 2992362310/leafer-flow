import { createDocument, documentsEqual, validateDocument, type DocumentEdge, type DocumentNode, type EditorDocument } from "./model";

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

    constructor(initial: EditorDocument = createDocument()) {
        validateDocument(initial);
        this.state = structuredClone(initial);
    }

    get revision() { return this.revisionValue; }

    snapshot(): EditorDocument {
        return structuredClone(this.state);
    }

    getNode(id: string): DocumentNode | undefined {
        const find = (nodes: DocumentNode[]): DocumentNode | undefined => {
            for (const node of nodes) {
                if (node.id === id) return node;
                const child = find(node.children);
                if (child) return child;
            }
        };
        const node = find(this.state.nodes);
        return node ? structuredClone(node) : undefined;
    }

    /** Read a single edge by id without snapshotting the whole document. */
    getEdge(id: string): DocumentEdge | undefined {
        const edge = this.state.edges.find((item) => item.id === id);
        return edge ? structuredClone(edge) : undefined;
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
            const draft = this.snapshot();
            const result: unknown = edit(draft);
            if (result && typeof (result as PromiseLike<unknown>).then === "function") {
                throw new Error("Document transactions must be synchronous");
            }
            return this.commit(draft, "command", label);
        } finally {
            this.editing = false;
        }
    }

    replace(document: unknown, origin: DocumentChangeOrigin, label: string): boolean {
        if (this.editing) throw new Error("Cannot replace a document inside a transaction");
        return this.commit(document, origin, label);
    }

    private commit(document: unknown, origin: DocumentChangeOrigin, label: string): boolean {
        validateDocument(document);
        if (documentsEqual(this.state, document)) return false;
        const next = structuredClone(document);
        try {
            this.projection?.apply(next, origin);
        } catch (error) {
            try {
                this.projection?.apply(this.snapshot(), "history");
            } catch (rollbackError) {
                throw new AggregateError([error, rollbackError], "Document projection and rollback failed");
            }
            throw error;
        }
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
