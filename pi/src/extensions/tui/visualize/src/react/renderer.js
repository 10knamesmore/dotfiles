// Runs inside QuickJS. Named JSX slots participate in the same React tree as ordinary children.
function failure(message, line = 0) {
  return React.createElement(ERROR_ELEMENT, { values: { message }, line });
}

function JsxExpression({ error }) {
  throw error;
}

function expressionFailure(error, line) {
  return React.createElement(protectedType(JsxExpression), { error, __line: line });
}

function slotChildren(value, line) {
  if (!value || typeof value !== "object" || React.isValidElement(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((child) => slotChildren(child, line));
  }
  if (value[Symbol.iterator]) {
    return value;
  }
  return expressionFailure(TypeError("Expected a React child, received an object"), line);
}

const liveStores = new Map();
const pendingReads = React.createContext(null);

function liveStore(key, kind, path) {
  if (liveStores.has(key)) {
    return liveStores.get(key);
  }
  const listeners = new Set();
  let snapshot;
  function refresh() {
    try {
      const raw = readLive(key);
      if (kind === "nvim") {
        snapshot = JSON.parse(raw);
        if (snapshot?.selection) {
          Object.freeze(snapshot.selection);
        }
        Object.freeze(snapshot);
      } else if (kind === "log") {
        snapshot = { ...JSON.parse(raw), error: null };
      } else {
        snapshot = { value: kind === "json" ? JSON.parse(raw) : raw, error: null };
      }
    } catch (error) {
      if (kind === "nvim") {
        snapshot = null;
      } else {
        const initial = kind === "log" ? { value: undefined, truncated: false } : { value: undefined };
        snapshot = { ...(snapshot ?? initial), error: `${path}: ${error.message}` };
      }
    }
    for (const changed of listeners) {
      changed();
    }
  }
  const store = {
    refresh,
    getSnapshot: () => snapshot,
    subscribe(changed) {
      listeners.add(changed);
      return () => listeners.delete(changed);
    },
    active: () => listeners.size > 0,
  };
  refresh();
  liveStores.set(key, store);
  return store;
}

const paused = () => () => {};
function useLive(kind, path, lines, follow = true) {
  const key = kind === "nvim" ? kind : JSON.stringify([kind, path, lines]);
  const last = React.useMemo(() => ({}), [key]);
  const store = follow || !("snapshot" in last) ? liveStore(key, kind, path) : undefined;
  if (store) {
    last.snapshot = store.getSnapshot();
  }

  // A component that throws before commit never subscribes. Leave its reads with the error boundary for retry.
  const pending = React.useContext(pendingReads);
  if (follow) {
    pending?.add(store);
  }
  React.useLayoutEffect(() => {
    pending?.delete(store);
  });
  return React.useSyncExternalStore(
    follow ? store.subscribe : paused,
    follow ? store.getSnapshot : () => last.snapshot,
  );
}

function useNvimLocation() {
  return useLive("nvim");
}
function useLiveFile(path) {
  return useLive("text", path);
}
function useLiveJson(path) {
  return useLive("json", path);
}
function useLog(path, { lines = 200, follow = true } = {}) {
  return useLive("log", path, lines, follow);
}

function FailedComponent({ boundary, message, line }) {
  React.useLayoutEffect(() => {
    const retry = () => boundary.setState({ message: null });
    const stops = Array.from(boundary.pending, (store) => store.subscribe(retry));
    return () => stops.forEach((stop) => stop());
  });
  return failure(message, line);
}

class ComponentBoundary extends React.Component {
  state = { children: null, message: null };
  static getDerivedStateFromProps({ children }, state) {
    return children === state.children ? null : { children, message: null };
  }
  static getDerivedStateFromError(error) {
    return { message: String(error) };
  }
  render() {
    const { children, origin, line } = this.props;
    if (this.state.message !== null) {
      const message = `${origin}: ${this.state.message}`;
      return this.pending?.size
        ? React.createElement(FailedComponent, { boundary: this, message, line })
        : failure(message, line);
    }
    if (hosts.has(children.type)) {
      return children;
    }
    this.pending ??= new Set();
    this.pending.clear();
    return React.createElement(pendingReads.Provider, { value: this.pending }, children);
  }
}

const explicitBoundary = React.createContext(false);
const protectedTypes = new WeakMap();
function protectedType(type) {
  if (type == null || (typeof type !== "function" && typeof type !== "object")) {
    return type;
  }
  if (protectedTypes.has(type)) {
    return protectedTypes.get(type);
  }
  const name = type.displayName || type.name || "Component";
  const handlesErrors = type.getDerivedStateFromError || type.prototype?.componentDidCatch;
  const wrapper = React.forwardRef(({ __line, ...props }, ref) => {
    const explicit = React.useContext(explicitBoundary);
    if (ref !== null) {
      props.ref = ref;
    }
    if (hosts.has(type)) {
      props.__line = __line;
    }
    let child = React.createElement(type, props);
    if (handlesErrors) {
      child = React.createElement(explicitBoundary.Provider, { value: true }, child);
    }
    if (explicit) {
      return child;
    }
    const location = __line ? `JSX line ${__line}` : "";
    const origin = type === JsxExpression ? location || "JSX" : [name, location].filter(Boolean).join(" at ");
    return React.createElement(ComponentBoundary, { origin, line: __line }, child);
  });
  wrapper.displayName = name;
  protectedTypes.set(type, wrapper);
  return wrapper;
}

function component(spec) {
  function TerminalComponent(props) {
    const values = {};
    const callbacks = {};
    const slots = [];
    for (const { name, t } of spec.params) {
      const value = props[name === spec.children ? "children" : name];
      if (value == null) {
        continue;
      }
      if (t?.arr === "child" || t?.arr?.comp || name === spec.children) {
        slots.push(
          React.createElement("slot", { key: name, name, text: t === "string" }, slotChildren(value, props.__line)),
        );
      } else if (t.callback === "canvasHeight" && typeof value === "number") {
        callbacks[name] = () => value;
      } else if (t.callback) {
        if (typeof value !== "function") {
          throw Error(`${spec.name}.${name} expects a function`);
        }
        callbacks[name] = value;
      } else {
        values[name] = value;
      }
    }
    return React.createElement(spec.name, { values, callbacks, line: props.__line }, slots);
  }
  TerminalComponent.displayName = spec.name;
  return TerminalComponent;
}

function drawCanvas(width, heightForWidth, draw) {
  const height = heightForWidth(width);
  if (!Number.isSafeInteger(height) || height < 1 || height > MAX_ROWS) {
    throw Error(`height must be an integer from 1 to ${MAX_ROWS}`);
  }
  const commands = [];
  const record =
    (name) =>
    (...args) => {
      commands.push([name, ...args]);
    };
  const result = draw(
    Object.freeze({
      width,
      height,
      measure: measureText,
      set: record("set"),
      text: record("text"),
      line: record("line"),
      rect: record("rect"),
      fillRect: record("fillRect"),
      region(id, { x, y, w, h, hint }) {
        commands.push(["region", x, y, w, h, id, hint]);
      },
      dots: Object.freeze({
        width: width * 2,
        height: height * 4,
        set: record("dots.set"),
        line: record("dots.line"),
        rect: record("dots.rect"),
        fillRect: record("dots.fillRect"),
        circle: record("dots.circle"),
      }),
    }),
  );
  if (result?.then) {
    throw Error("draw must be synchronous");
  }
  return JSON.stringify({ height, commands });
}

function mountTerminal(App, cwd) {
  let instance = 0;
  function remove(parent, child) {
    const at = parent.children.indexOf(child);
    if (at !== -1) {
      parent.children.splice(at, 1);
    }
  }
  function insert(parent, child, before) {
    remove(parent, child);
    parent.children.splice(before ? parent.children.indexOf(before) : parent.children.length, 0, child);
  }
  const renderer = Reconciler({
    supportsMutation: true,
    isPrimaryRenderer: true,
    getRootHostContext: () => null,
    getChildHostContext: () => null,
    getCurrentEventPriority: () => DefaultEventPriority,
    getPublicInstance: (node) => node,
    prepareForCommit: () => null,
    resetAfterCommit() {},
    shouldSetTextContent: () => false,
    finalizeInitialChildren: () => false,
    createInstance: (type, props) => ({ type, props, instance: ++instance, children: [] }),
    createTextInstance: (text) => ({ text }),
    appendInitialChild: insert,
    appendChild: insert,
    appendChildToContainer: insert,
    insertBefore: insert,
    insertInContainerBefore: insert,
    removeChild: remove,
    removeChildFromContainer: remove,
    detachDeletedInstance() {},
    clearContainer: (node) => {
      node.children.length = 0;
    },
    prepareUpdate: (_node, _type, _old, props) => props,
    commitUpdate: (node, props) => {
      node.props = props;
    },
    commitTextUpdate: (node, _old, text) => {
      node.text = text;
    },
  });
  const container = { children: [] };
  const root = renderer.createContainer(
    container,
    LegacyRoot,
    null,
    false,
    null,
    "",
    (e) => {
      throw e;
    },
    null,
  );
  const actions = new Map();
  let nextAction = 0;
  function snapshot(node, checkSerialization) {
    if ("text" in node) {
      return { type: "Text", line: 0, props: { text: node.text } };
    }
    const { line = 0 } = node.props;
    const origin = `${node.type}${line ? ` at JSX line ${line}` : ""}`;
    const diagnostic = (error) => ({
      type: ERROR_ELEMENT,
      props: { message: `${origin}: ${String(error)}` },
      line,
      instance: node.instance,
    });
    try {
      if (!node.props.values) {
        throw Error(`Unknown terminal element <${node.type}>`);
      }
      const props = { ...node.props.values };
      if (checkSerialization) {
        JSON.stringify(props);
      }
      for (const [name, callback] of Object.entries(node.props.callbacks ?? {})) {
        // Captured gestures can outlive a snapshot. Keep the ID tied to the mounted prop.
        node.actionIds ??= {};
        const id = (node.actionIds[name] ??= nextAction++);
        props[name] = id;
        actions.set(id, { callback, node, origin });
      }
      for (const slot of node.children) {
        if (slot.props.text) {
          const failed = slot.children.find((child) => child.type === ERROR_ELEMENT);
          if (failed) {
            return snapshot(failed, checkSerialization);
          }
          props[slot.props.name] = slot.children
            .map((child) => {
              if (!("text" in child)) {
                throw Error(`${node.type} takes text children`);
              }
              return child.text;
            })
            .join("");
        } else if (node.type === "Text" && slot.children.every((child) => "text" in child)) {
          props[slot.props.name] = slot.children.map((child) => child.text).join("");
        } else if (node.type === "Text") {
          props[slot.props.name] = slot.children.map((child) =>
            "text" in child ? { type: "Span", props: { text: child.text }, line } : snapshot(child, checkSerialization),
          );
        } else {
          props[slot.props.name] = slot.children.map((child) => snapshot(child, checkSerialization));
        }
      }
      return {
        type: node.type,
        props,
        line,
        instance: node.instance,
        diagnostics: node.actionError ? [node.actionError] : undefined,
      };
    } catch (error) {
      return diagnostic(error);
    }
  }
  let lastWidth;
  function render(width, action, args, changes) {
    let actionFailed = false;
    renderer.flushSync(() => {
      for (const key of changes) {
        liveStores.get(key)?.refresh();
      }
      if (action === undefined) {
        if (changes.length && width === lastWidth) {
          return;
        }
        lastWidth = width;
        renderer.updateContainer(React.createElement(protectedType(App), { width, cwd }), root, null);
        return;
      }
      const entry = actions.get(action);
      if (!entry) {
        return;
      }
      const { callback, node, origin } = entry;
      try {
        callback(...args);
        node.actionError = undefined;
      } catch (error) {
        node.actionError = `${origin}: ${String(error)}`;
        actionFailed = true;
      }
    });
    while (scheduled.length) {
      scheduled.shift()();
    }
    for (const [key, store] of liveStores) {
      if (!store.active()) {
        liveStores.delete(key);
      }
    }
    const subscriptions = [...liveStores.keys()];
    function serialize(checkSerialization) {
      actions.clear();
      const children = container.children.map((child) => snapshot(child, checkSerialization));
      const root = children.length === 1 ? children[0] : { type: "Stack", props: { children, gap: "none" }, line: 0 };
      return JSON.stringify({ root, actionFailed, subscriptions });
    }
    try {
      return serialize(false);
    } catch {
      return serialize(true);
    }
  }
  render.draw = (width, height, draw) => drawCanvas(width, actions.get(height).callback, actions.get(draw).callback);
  return render;
}
