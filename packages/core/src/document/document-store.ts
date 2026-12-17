import { createDocument, validateDocument, type DocumentEdge, type DocumentNode, type EditorDocument } from "./model";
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
    private nodePaths = new WeakMap<EditorDocument, Map<string, number[]>>();

    constructor(initial: EditorDocument = createDocument()) {
        validateDocument(initial);
        this.state = clone(initial);
    }

    get revision() { return this.revisionValue; }

    /** Shared immutable root. Callers must never mutate it. */
    snapshot(): EditorDocument {
        return this.state;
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
        return node;
    }

    /** Read a single edge by id without snapshotting the whole document. */
    getEdge(id: string): DocumentEdge | undefined {
        return this.state.edges.find((item) => item.id === id);
    }

    /**
     * Child-index path to a node in the shared snapshot. Cached per root, so a
     * mostly-shared document pays for the scan only once. Commands use it to
     * reach a node inside a draft by a handful of indexed hops instead of
     * scanning (and proxying) every node on each edit.
     */
    getNodePath(id: string): number[] | undefined {
        let index = this.nodePaths.get(this.state);
        if (!index) {
            index = new Map<string, number[]>();
            const visit = (nodes: DocumentNode[], path: number[]) => {
                for (let i = 0; i < nodes.length; i++) {
                    const node = nodes[i];
                    const next = [...path, i];
                    index!.set(node.id, next);
                    visit(node.children, next);
                }
            };
            visit(this.state.nodes, []);
            this.nodePaths.set(this.state, index);
        }
        return index.get(id);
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
        if (!trusted) validateDocument(next);
        const previous = this.state;
        try {
            this.projection?.apply(next, origin);
        } catch (error) {
            try {
                this.projection?.apply(previous, "history");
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
