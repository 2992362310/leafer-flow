import { DocumentStore } from "../document/document-store";
import type { ResourceService } from "../document/resources";
import { validateDocument } from "../document/model";

const STORAGE_KEY = "leafer-flow.document.v6";
const IDB_DB_NAME = "leafer-flow-documents";
const IDB_STORE_NAME = "autosave";
const IDB_KEY = "current";
const DEBOUNCE_MS = 1000;
const LOCALSTORAGE_SIZE_LIMIT = 3 * 1024 * 1024; // 3MB — localStorage 安全线
const jsonCache = new WeakMap<object, string>();

/** Serialize JSON-shaped state, reusing fragments of objects that kept their identity. */
function serializeDocument(value: unknown): string {
  const encode = (input: unknown): string | undefined => {
    if (input === null || typeof input !== "object") return JSON.stringify(input);
    const cached = jsonCache.get(input);
    if (cached !== undefined) return cached;
    let output: string;
    if (Array.isArray(input)) {
      output = `[${input.map((item) => encode(item) ?? "null").join(",")}]`;
    } else {
      const parts: string[] = [];
      for (const [key, item] of Object.entries(input)) {
        const encoded = encode(item);
        if (encoded !== undefined) parts.push(`${JSON.stringify(key)}:${encoded}`);
      }
      output = `{${parts.join(",")}}`;
    }
    jsonCache.set(input, output);
    return output;
  };
  return encode(value) ?? "null";
}

const ASYNC_NODE_THRESHOLD = 1500;
const ASYNC_CHUNK_NODES = 256;

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    const schedule = (globalThis as { setTimeout?: (callback: () => void, delay?: number) => unknown }).setTimeout;
    if (typeof schedule === "function") schedule(resolve, 0);
    else Promise.resolve().then(resolve);
  });
}

/**
 * Large documents pre-encode changed subtrees in chunks so a single save never
 * blocks the main thread for the whole tree. Unchanged subtrees already hit the
 * identity cache in serializeDocument.
 */
async function serializeDocumentAsync(value: unknown): Promise<string> {
  const document = value as { nodes?: unknown[]; edges?: unknown; assets?: unknown; settings?: unknown } | null;
  if (!document || !Array.isArray(document.nodes) || document.nodes.length <= ASYNC_NODE_THRESHOLD) {
    return serializeDocument(value);
  }
  // Warm the fragment cache in slices; serializeDocument() then reuses every
  // cached fragment for the final JSON string.
  for (let index = 0; index < document.nodes.length; index++) {
    serializeDocument(document.nodes[index]);
    // oxlint-disable-next-line no-await-in-loop
    if (index % ASYNC_CHUNK_NODES === ASYNC_CHUNK_NODES - 1) await yieldToEventLoop();
  }
  serializeDocument(document.edges);
  serializeDocument(document.assets);
  serializeDocument(document.settings);
  return serializeDocument(value);
}

export class AutoSave {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private _lastSaveOk = true;
  private _saveError: string | null = null;
  private db: IDBDatabase | null = null;
  private dbReady: Promise<IDBDatabase | null>;
  private started = false;
  private disposed = false;
  private disposePromise?: Promise<void>;
  private cleanups: Array<() => void> = [];
  private saves = new Set<Promise<boolean>>();
  private writeQueue: Promise<boolean> = Promise.resolve(true);
  private lastSavedRevision?: number;
  private pendingRevision?: number;
  private pendingSave?: Promise<boolean>;

  constructor(private document: DocumentStore, private resources?: ResourceService) {
    this.dbReady = this.openDB();
  }

  get lastSaveOk(): boolean {
    return this._lastSaveOk;
  }

  get saveError(): string | null {
    return this._saveError;
  }

  start() {
    if (this.started || this.disposed) return;
    this.started = true;
    this.cleanups.push(this.document.subscribe((change) => {
      if (change.origin !== "load") this.scheduleSave();
    }));
  }

  save(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    const revision = this.document.revision;
    // 只有成功写入才记录 revision；失败后再次 save() 必须重试。
    if (typeof revision === "number") {
      if (revision === this.lastSavedRevision) return Promise.resolve(true);
      if (revision === this.pendingRevision && this.pendingSave) return this.pendingSave;
    }

    const pendingJson = serializeDocumentAsync(this.document.snapshot());
    const task = this.writeQueue.then(async () => this.persist(await pendingJson));
    this.writeQueue = task;
    this.saves.add(task);
    void task.then((ok) => {
      this.saves.delete(task);
      if (this.pendingSave === task) {
        this.pendingSave = undefined;
        this.pendingRevision = undefined;
      }
      if (ok && typeof revision === "number"
        && (this.lastSavedRevision === undefined || revision >= this.lastSavedRevision)) {
        this.lastSavedRevision = revision;
      }
    });
    if (typeof revision === "number") {
      this.pendingSave = task;
      this.pendingRevision = revision;
    }
    return task;
  }

  /** Cancel debounce and persist immediately (e.g. after Agent/MCP mutations). */
  flush(): Promise<boolean> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    return this.save();
  }

  private async persist(json: string): Promise<boolean> {
    try {
      const sizeBytes = json.length * 2; // UTF-16

      // 小数据直接存 localStorage（快）
      if (sizeBytes <= LOCALSTORAGE_SIZE_LIMIT) {
        localStorage.setItem(STORAGE_KEY, json);
        this._lastSaveOk = true;
        this._saveError = null;
        return true;
      }

      // 大数据用 IndexedDB
      const db = await this.dbReady;
      if (!db) {
        this._saveError = "IndexedDB 不可用，数据过大无法自动保存";
        this._lastSaveOk = false;
        return false;
      }

      await this.idbPut(db, json);
      // 同时清掉 localStorage 里的旧数据，避免 load 时读到过期内容
      localStorage.removeItem(STORAGE_KEY);

      this._lastSaveOk = true;
      this._saveError = null;
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : "未知错误";
      if (msg.includes("quota") || msg.includes("QuotaExceededError") || msg.includes("exceeded")) {
        this._saveError = "自动保存空间不足，请手动保存文件（Ctrl+S）";
      } else {
        this._saveError = `自动保存失败: ${msg}`;
      }
      this._lastSaveOk = false;
      console.warn(this._saveError);
      return false;
    }
  }

  async load(): Promise<{ loaded: boolean }> {
    if (this.disposed) return { loaded: false };
    try {
      // 优先读 localStorage（快，且覆盖小文件场景）
      let raw = localStorage.getItem(STORAGE_KEY);

      // localStorage 没有则尝试 IndexedDB
      if (!raw) {
        const db = await this.dbReady;
        if (db && !this.disposed) {
          raw = await this.idbGet(db);
        }
      }

      if (!raw || this.disposed) return { loaded: false };
      const document = JSON.parse(raw);
      validateDocument(document);
      await this.resources?.hydrateAssets(document.assets);
      if (this.disposed) return { loaded: false };
      this.document.replace(document, "load", "Restore document");
      return { loaded: true };
    } catch (error) {
      console.warn("自动加载失败:", error);
      return { loaded: false };
    }
  }

  async clear(): Promise<void> {
    // 先取消待写防抖并等在途写入结束，否则挂起的 save 会在删除后把旧内容写回。
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await Promise.allSettled([...this.saves]);
    this.lastSavedRevision = undefined;
    this.pendingRevision = undefined;
    this.pendingSave = undefined;
    localStorage.removeItem(STORAGE_KEY);
    const db = await this.dbReady;
    if (db) {
      const tx = db.transaction(IDB_STORE_NAME, "readwrite");
      tx.objectStore(IDB_STORE_NAME).delete(IDB_KEY);
    }
  }

  destroy(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      void this.save();
    }
    this.disposed = true;
    this.cleanups.splice(0).forEach((cleanup) => cleanup());
    this.disposePromise = (async () => {
      await Promise.allSettled([...this.saves]);
      const db = await this.dbReady;
      db?.close();
      this.db = null;
    })();
    return this.disposePromise;
  }

  private scheduleSave() {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.save();
    }, DEBOUNCE_MS);
  }

  // ---- IndexedDB ----

  private openDB(): Promise<IDBDatabase | null> {
    return new Promise((resolve) => {
      if (typeof indexedDB === "undefined") {
        resolve(null);
        return;
      }

      const request = indexedDB.open(IDB_DB_NAME, 1);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME);
        }
      };

      request.onsuccess = () => {
        this.db = request.result;
        resolve(this.db);
      };

      request.onerror = () => {
        console.warn("IndexedDB 打开失败:", request.error);
        resolve(null);
      };
    });
  }

  private idbPut(db: IDBDatabase, value: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_NAME, "readwrite");
      tx.objectStore(IDB_STORE_NAME).put(value, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  private idbGet(db: IDBDatabase): Promise<string | null> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_NAME, "readonly");
      const request = tx.objectStore(IDB_STORE_NAME).get(IDB_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  }
}
