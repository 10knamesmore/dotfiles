import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { JSException, QuickJS } from "quickjs-wasi";
import { compile } from "./compile.ts";
import { liveSources, readText, type LiveHost } from "./sources.ts";
import { LIMITS, SPECS, type El } from "../lang/library.ts";
import { textWidth } from "../diagram/canvas.ts";
import { validateTree } from "../lang/validate.ts";
import { ERROR_ELEMENT } from "../lang/diagnostic.ts";

export type { NvimSource } from "./sources.ts";

const require = createRequire(import.meta.url);
const fromRenderer = createRequire(require.resolve("react-reconciler/package.json"));
function productionModule(name: string, file = name) {
  const dir = dirname(fromRenderer.resolve(`${name}/package.json`));
  const source = readFileSync(join(dir, `cjs/${file}.production.min.js`), "utf8");
  return `((module) => { const exports = module.exports; ${source}\nreturn module.exports; })({exports:{}})`;
}
const bootstrap = `
  const scheduled = [];
  globalThis.setImmediate = fn => scheduled.push(fn);
  const React = ${productionModule("react")};
  const scheduler = ${productionModule("scheduler")};
  const modules = new Map([["react", React], ["scheduler", scheduler]]);
  const require = name => {
    if (!modules.has(name)) throw Error("Module unavailable in a reply: " + name);
    return modules.get(name);
  };
  const Reconciler = ((console) => ${productionModule("react-reconciler")})({error() {}});
  const {LegacyRoot, DefaultEventPriority} = ${productionModule("react-reconciler", "react-reconciler-constants")};
  const ERROR_ELEMENT = ${JSON.stringify(ERROR_ELEMENT)};
  const MAX_ROWS = ${LIMITS.rows};
  ${readFileSync(new URL("./renderer.js", import.meta.url), "utf8")}
  const components = Object.fromEntries(${JSON.stringify(SPECS)}.map(s => [s.name, component(s)]));
  const hosts = new Set(Object.values(components));
  const { ${SPECS.map((s) => s.name).join(", ")} } = components;
  modules.set("react/jsx-dev-runtime", {
    Fragment: React.Fragment,
    guard(line, build) {
      try { return build(); } catch (error) { return expressionFailure(error, line); }
    },
    jsxDEV(type, props, key, _, source) {
      if (type == null) return expressionFailure(TypeError("Undefined JSX component"), source?.lineNumber);
      if (type === React.Fragment) return React.createElement(type, { key }, slotChildren(props.children, source?.lineNumber));
      return React.createElement(protectedType(type), { ...props, key: key === undefined ? props.key : key, __line: source?.lineNumber });
    }
  });
  const replyReact = { ...React, createElement(type, props, ...children) {
    return React.createElement(protectedType(type), props, ...children);
  }};
  modules.set("react", replyReact);
  function useLocalFile(path, hook, parse) {
    return React.useMemo(() => {
      try {
        const text = readFile(path);
        return parse ? parse(text) : text;
      } catch (error) {
        throw Error(hook + "(" + path + "): " + error.message);
      }
    }, [path, parse]);
  }
  function useFile(path) { return useLocalFile(path, "useFile"); }
  function useJson(path) { return useLocalFile(path, "useJson", JSON.parse); }
`;
let wasm: Promise<WebAssembly.Module> | undefined;

interface MountOptions {
  sourcePath?: string;
  imageError?(src: string): string | undefined;
  live?: LiveHost;
}

export async function mount(source: string, cwd: string, { sourcePath, imageError, live }: MountOptions = {}) {
  const readFile = (path: string) => readText(resolve(cwd, path));
  const outputText = compile(source, readFile, sourcePath);
  wasm ??= WebAssembly.compile(readFileSync(require.resolve("quickjs-wasi/quickjs.wasm")));
  let until = Infinity;
  const vm = await QuickJS.create({
    wasm: await wasm,
    memoryLimit: 32 * 1024 * 1024,
    interruptHandler: () => Date.now() > until,
  });
  const sources = liveSources(cwd, live);
  function dispose() {
    sources.dispose();
    vm.dispose();
  }
  function evaluate(code: string) {
    until = Date.now() + 250;
    try {
      return vm.evalCode(code, "reply.js").consume((value) => value.toString());
    } catch (error) {
      if (!(error instanceof JSException)) {
        throw error;
      }
      const failure = new Error(error.message);
      failure.name = error.name;
      error.dispose();
      throw failure;
    }
  }
  try {
    vm.newFunction("measureText", (text) => {
      if (!text?.isString) {
        throw Error("measure expects a string");
      }
      return vm.newNumber(textWidth(text.toString()));
    }).consume((fn) => vm.global.setProp("measureText", fn));
    vm.newFunction("readFile", (path) => {
      if (!path?.isString) {
        throw Error("expected a file path string");
      }
      return vm.newString(readFile(path.toString()));
    }).consume((fn) => vm.global.setProp("readFile", fn));
    vm.newFunction("readLive", (key) => {
      if (!key?.isString) {
        throw Error("expected a data source key");
      }
      return vm.newString(sources.read(key.toString()));
    }).consume((fn) => vm.global.setProp("readLive", fn));
    evaluate(`${bootstrap}\nconst renderReply = mountTerminal(((React) => { const exports = {}; ${outputText}
      return exports.default ?? App; })(replyReact), ${JSON.stringify(cwd)});`);
    return {
      render(width: number, action?: number, ...args: unknown[]): { root: El; actionFailed: boolean } {
        const changes = JSON.stringify(sources.takeChanges());
        const { root, actionFailed, subscriptions } = JSON.parse(
          evaluate(`renderReply(${width}, ${JSON.stringify(action)}, ${JSON.stringify(args)}, ${changes})`),
        );
        sources.retain(subscriptions);
        return { root: validateTree(root, imageError), actionFailed };
      },
      drawCanvas(width: number, height: number, draw: number): { height: number; commands: unknown[][] } {
        return JSON.parse(evaluate(`renderReply.draw(${width}, ${height}, ${draw})`));
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
export type ReplyApp = Awaited<ReturnType<typeof mount>>;
