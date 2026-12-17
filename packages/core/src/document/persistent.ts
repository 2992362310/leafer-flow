/**
 * Minimal persistent draft for JSON-shaped document state.
 *
 * Commands keep the familiar mutable style, but writes are path-copied and
 * untouched subtrees keep their identity. `produce()` therefore returns a new
 * root that can be compared by reference and shared by history/render caches.
 */

type NodeState = {
  base: unknown;
  copy?: unknown;
  parent?: NodeState;
  key?: PropertyKey;
  proxy: object;
  children: Map<PropertyKey, NodeState>;
};

const states = new WeakMap<object, NodeState>();
let stateByObject = new WeakMap<object, NodeState>();
const MUTATING_ARRAY_METHODS = new Set([
  "push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin",
]);

function isObject(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === "object" && value !== null;
}

export function isDraft(value: unknown): boolean {
  return isObject(value) && states.has(value);
}

function draftState(value: unknown): NodeState | undefined {
  return isObject(value) ? states.get(value) : undefined;
}

/** Unwrap one draft level. Nested drafts remain untouched. */
function unwrapOne(value: unknown): unknown {
  const state = draftState(value);
  return state ? state.copy ?? state.base : value;
}

/** Deep-clone a draft or plain JSON value into detached data. */
export function clone<T>(value: T): T {
  const raw = unwrapOne(value);
  if (Array.isArray(raw)) return raw.map((item) => clone(item)) as T;
  if (isObject(raw)) {
    const output: Record<PropertyKey, unknown> = {};
    for (const key of Reflect.ownKeys(raw)) {
      if (typeof key !== "string" && typeof key !== "symbol") continue;
      output[key] = clone(raw[key]);
    }
    return output as T;
  }
  return raw as T;
}

function sourceOf(state: NodeState): unknown {
  return state.copy ?? state.base;
}

function prepareCopy(state: NodeState): unknown {
  if (state.copy !== undefined) return state.copy;
  const source = state.parent ? (sourceOf(state.parent) as Record<PropertyKey, unknown>)?.[state.key as PropertyKey] : state.base;
  const copy = Array.isArray(source) ? [...source] : { ...(source as object) };
  state.copy = copy;
  stateByObject.set(copy as object, state);
  if (state.parent) {
    (prepareCopy(state.parent) as Record<PropertyKey, unknown>)[state.key as PropertyKey] = copy;
  }
  return copy;
}

function childState(parent: NodeState, key: PropertyKey, value: unknown): NodeState {
  const existing = parent.children.get(key);
  if (existing) return existing;
  if (isObject(value)) {
    const known = draftState(value) ?? stateByObject.get(value);
    if (known) return known;
  }
  const state: NodeState = {
    base: value,
    parent,
    key,
    proxy: Array.isArray(value) ? [] : {},
    children: new Map(),
  };
  state.proxy = new Proxy(state.proxy, {
    get(_target, property, receiver) {
      if (property === Symbol.iterator && Array.isArray(sourceOf(state))) {
        // Materialize child proxies lazily: a find/scan that stops early should
        // not allocate a proxy for every element. Source and length are fixed
        // at iterator creation to match Array iterator snapshot semantics.
        const source = sourceOf(state) as unknown[];
        const length = source.length;
        function* iterate() {
          for (let index = 0; index < length; index++) yield readChild(state, index, source[index]);
        }
        return iterate;
      }
      const source = sourceOf(state) as Record<PropertyKey, unknown>;
      const resolved = Reflect.get(source, property, receiver);
      if (Array.isArray(source) && typeof property === "string" && MUTATING_ARRAY_METHODS.has(property)) {
        return (...args: unknown[]) => {
          const target = prepareCopy(state) as unknown[];
          const method = (target as unknown as Record<string, (...items: unknown[]) => unknown>)[property];
          return method.apply(target, args.map((item) => unwrapOne(item)));
        };
      }
      return isObject(resolved) ? readChild(state, property, resolved) : resolved;
    },
    set(_target, property, value) {
      (prepareCopy(state) as Record<PropertyKey, unknown>)[property] = unwrapOne(value);
      return true;
    },
    deleteProperty(_target, property) {
      prepareCopy(state);
      delete (state.copy as Record<PropertyKey, unknown>)[property];
      return true;
    },
    has(_target, property) {
      return Reflect.has(sourceOf(state) as object, property);
    },
    ownKeys() {
      return Reflect.ownKeys(sourceOf(state) as object);
    },
    getOwnPropertyDescriptor(_target, property) {
      const descriptor = Reflect.getOwnPropertyDescriptor(sourceOf(state) as object, property);
      if (descriptor) descriptor.configurable = true;
      return descriptor;
    },
  });
  states.set(state.proxy, state);
  if (isObject(value)) stateByObject.set(value, state);
  parent.children.set(key, state);
  return state;
}

function readChild(parent: NodeState, key: PropertyKey, value: unknown) {
  const state = childState(parent, key, value);
  return state.proxy;
}

function reconcile(base: unknown, value: unknown): unknown {
  if (value === base) return base;
  const state = draftState(value);
  if (state) return reconcile(state.base, finalize(state));
  if (!isObject(value)) return Object.is(base, value) ? base : value;

  const raw = unwrapOne(value);
  if (!isObject(raw)) return reconcile(base, raw);
  if (Array.isArray(raw)) {
    const previous = Array.isArray(base) ? base : undefined;
    const output = raw.map((item, index) => reconcile(previous?.[index], item));
    if (previous && previous.length === output.length && output.every((item, index) => item === previous[index])) {
      return previous;
    }
    return output;
  }

  const previous = isObject(base) && !Array.isArray(base) ? base : undefined;
  const output: Record<PropertyKey, unknown> = {};
  let changed = !previous;
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== "string" && typeof key !== "symbol") continue;
    const next = reconcile(previous?.[key], raw[key]);
    output[key] = next;
    if (!previous || next !== previous[key]) changed = true;
  }
  if (previous && !changed) {
    const previousKeys = Reflect.ownKeys(previous).filter((key) => typeof key === "string" || typeof key === "symbol");
    if (previousKeys.length === Reflect.ownKeys(raw).length) return previous;
  }
  return output;
}

function finalize(state: NodeState): unknown {
  return reconcile(state.base, sourceOf(state));
}

export function produce<T>(base: T, recipe: (draft: T) => unknown): T {
  stateByObject = new WeakMap();
  const state: NodeState = { base, proxy: Array.isArray(base) ? [] : {}, children: new Map() };
  state.proxy = new Proxy(state.proxy, {
    get(_target, property, receiver) {
      const source = sourceOf(state) as Record<PropertyKey, unknown>;
      const resolved = Reflect.get(source, property, receiver);
      if (Array.isArray(source) && typeof property === "string" && MUTATING_ARRAY_METHODS.has(property)) {
        return (...args: unknown[]) => {
          const target = prepareCopy(state) as unknown[];
          const method = (target as unknown as Record<string, (...items: unknown[]) => unknown>)[property];
          return method.apply(target, args.map((item) => unwrapOne(item)));
        };
      }
      return isObject(resolved) ? readChild(state, property, resolved) : resolved;
    },
    set(_target, property, value) {
      (prepareCopy(state) as Record<PropertyKey, unknown>)[property] = unwrapOne(value);
      return true;
    },
    deleteProperty(_target, property) {
      prepareCopy(state);
      delete (state.copy as Record<PropertyKey, unknown>)[property];
      return true;
    },
    has(_target, property) {
      return Reflect.has(sourceOf(state) as object, property);
    },
    ownKeys() {
      return Reflect.ownKeys(sourceOf(state) as object);
    },
    getOwnPropertyDescriptor(_target, property) {
      const descriptor = Reflect.getOwnPropertyDescriptor(sourceOf(state) as object, property);
      if (descriptor) descriptor.configurable = true;
      return descriptor;
    },
  });
  states.set(state.proxy, state);
  if (isObject(base)) stateByObject.set(base, state);
  const result = recipe(state.proxy as T);
  if (result && typeof (result as PromiseLike<unknown>).then === "function") {
    throw new Error("Document transactions must be synchronous");
  }
  return finalize(state) as T;
}
