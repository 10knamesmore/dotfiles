import { dirname, extname, join, normalize } from "node:path";
import { LIMITS } from "../lang/library.ts";

export interface ModuleImport {
  specifier: string;
  line: number;
  names: string[];
  importedAsApp?: string;
}

type Transpile = (source: string, path: string) => { outputText: string; imports: ModuleImport[] };

const MAX_MODULES = 32;
const extensions = new Set([".js", ".jsx", ".ts", ".tsx"]);

/** Build a dependency-ordered program for the reply's QuickJS wrapper. readFile resolves relative paths in the session. */
export function bundle(
  source: string,
  sourcePath: string | undefined,
  readFile: (path: string) => string,
  transpile: Transpile,
) {
  const entry = sourcePath === undefined ? "<inline>" : normalize(sourcePath);
  const pending = new Set<string>();
  const files = new Map<string, string>();
  let size = 0;

  function visit(path: string, text: string, origin = path) {
    size += text.length;
    if (size > LIMITS.source) {
      throw Error(`JSX and its imports exceed ${LIMITS.source} characters`);
    }
    const { outputText, imports } = transpile(text, path);
    if (path === entry && !imports.length) {
      return outputText;
    }
    pending.add(path);
    const links = [];
    let app = "App";
    for (const { specifier, line, names, importedAsApp } of imports) {
      // Bare specifiers stay with the VM's restricted require. Never invoke Node's package resolver.
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
        continue;
      }
      const target = join(dirname(path), specifier);
      const location = `${path} line ${line} → ${target}`;
      try {
        if (!extensions.has(extname(target))) {
          throw Error("expected an explicit .js, .jsx, .ts or .tsx extension");
        }
        if (target.split("/").some((part) => part.toLowerCase() === "node_modules")) {
          throw Error("cannot import from node_modules in a reply");
        }
        if (pending.has(target)) {
          throw Error("circular import");
        }
        if (!files.has(target)) {
          if (pending.size + files.size >= MAX_MODULES) {
            throw Error(`a reply allows at most ${MAX_MODULES} modules including the entry`);
          }
          visit(target, readFile(target), location);
        }
      } catch (error) {
        throw Error(`${location}: ${(error as Error).message}`);
      }
      links.push({ specifier, target, line, names });
      // TypeScript rewrites an imported App into a property access, leaving no local App for the wrapper.
      if (importedAsApp !== undefined) {
        app = `require(${JSON.stringify(specifier)})[${JSON.stringify(importedAsApp)}]`;
      }
    }
    pending.delete(path);
    const result = path === entry ? `exports.default ?? exports.App ?? ${app}` : "exports";
    files.set(
      path,
      `[${JSON.stringify(path)}, ${JSON.stringify(origin)}, ${JSON.stringify(links)}, (exports, require) => {
        ${outputText}
        return ${result};
      }]`,
    );
    return undefined;
  }

  const main = visit(entry, source);
  if (main !== undefined) {
    return main;
  }

  // Factories close over the wrapper's React, components and hooks, never another module's bindings.
  return `exports.default = ((files) => {
    const loaded = new Map();
    for (const [path, origin, links, run] of files) {
      const local = new Map();
      for (const { specifier, target, line, names } of links) {
        const value = loaded.get(target);
        for (const name of names) {
          if (!Object.hasOwn(value, name))
            throw Error(path + " line " + line + " → " + target + ": missing export " + name);
        }
        local.set(specifier, value);
      }
      try {
        loaded.set(path, run({}, name => local.has(name) ? local.get(name) : require(name)));
      } catch (error) {
        throw Error(origin + ": " + error);
      }
    }
    return loaded.get(${JSON.stringify(entry)});
  })([${[...files.values()].join(",\n")}]);`;
}
