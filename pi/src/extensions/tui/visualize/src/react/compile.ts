import { parse } from "acorn";
import ts from "typescript";
import { LIMITS } from "../lang/library.ts";
import { bundle, type ModuleImport } from "./modules.ts";

/** Only a standalone literal reference selects an entry file. Calls inside components are hooks. */
function entryFile(source: string): string | undefined {
  if (!/^\s*useFile\s*\(/.test(source)) {
    return;
  }
  const { body } = parse(source, { ecmaVersion: "latest" });
  const call = body[0]?.type === "ExpressionStatement" ? body[0].expression : undefined;
  const path = call?.type === "CallExpression" && call.arguments.length === 1 ? call.arguments[0] : undefined;
  if (
    body.length !== 1 ||
    call?.type !== "CallExpression" ||
    call.callee.type !== "Identifier" ||
    call.callee.name !== "useFile" ||
    path?.type !== "Literal" ||
    typeof path.value !== "string"
  ) {
    throw Error('For an external JSX entry, use only useFile("path/to/App.jsx") in the block');
  }
  return path.value;
}

function staticImport(node: ts.ImportDeclaration | ts.ExportDeclaration, line: number): ModuleImport | undefined {
  const specifier = node.moduleSpecifier;
  if (!specifier || !ts.isStringLiteral(specifier)) {
    return;
  }
  const importing = ts.isImportDeclaration(node);
  if (importing ? node.importClause?.isTypeOnly : node.isTypeOnly) {
    return;
  }
  const names = importing && node.importClause?.name ? ["default"] : [];
  let importedAsApp = importing && node.importClause?.name?.text === "App" ? "default" : undefined;
  const bindings = importing ? node.importClause?.namedBindings : node.exportClause;
  if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
    for (const item of bindings.elements) {
      if (item.isTypeOnly) {
        continue;
      }
      const name = (item.propertyName ?? item.name).text;
      names.push(name);
      if (importing && item.name.text === "App") {
        importedAsApp = name;
      }
    }
  }
  return { specifier: specifier.text, line, names, importedAsApp };
}

function transformReply(context: ts.TransformationContext, source: ts.SourceFile, imports: ModuleImport[]) {
  const f = context.factory;
  const guard = f.createUniqueName("guardJsx");
  let used = false;
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const suspends = (n: ts.Node): boolean =>
    ts.isAwaitExpression(n) || ts.isYieldExpression(n) || (!ts.isFunctionLike(n) && !!ts.forEachChild(n, suspends));
  const visit: ts.Visitor = (node) => {
    if (ts.isSourceFile(node.parent) && (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))) {
      const dependency = staticImport(node, lineOf(node));
      if (dependency) {
        imports.push(dependency);
      }
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      throw Error(`line ${lineOf(node)}: dynamic import() is unavailable in a reply; use a static import`);
    }

    // JSX evaluates tags and props in the parent before React can enter a child's error boundary.
    const inner = ts.visitEachChild(node, visit, context);
    const child = ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent);
    let expression: ts.Expression | undefined;
    if (ts.isJsxExpression(inner) && child) {
      expression = inner.expression;
    } else if (ts.isJsxElement(inner) || ts.isJsxSelfClosingElement(inner) || ts.isJsxFragment(inner)) {
      expression = inner;
    }
    if (!expression || suspends(expression)) {
      return inner;
    }
    used = true;
    const call = f.createCallExpression(guard, undefined, [
      f.createNumericLiteral(lineOf(node)),
      f.createArrowFunction(undefined, undefined, [], undefined, undefined, expression),
    ]);
    return child || ts.isJsxAttribute(node.parent) ? f.createJsxExpression(undefined, call) : call;
  };
  const body = ts.visitEachChild(source, visit, context);
  if (!used) {
    return body;
  }
  const binding = f.createVariableStatement(
    undefined,
    f.createVariableDeclarationList(
      [
        f.createVariableDeclaration(
          guard,
          undefined,
          undefined,
          f.createPropertyAccessExpression(
            f.createCallExpression(f.createIdentifier("require"), undefined, [
              f.createStringLiteral("react/jsx-dev-runtime"),
            ]),
            "guard",
          ),
        ),
      ],
      ts.NodeFlags.Const,
    ),
  );
  return f.updateSourceFile(body, [binding, ...body.statements]);
}

export function compile(source: string, readFile: (path: string) => string, sourcePath?: string): string {
  if (source.length > LIMITS.source) {
    throw Error(`JSX exceeds ${LIMITS.source} characters`);
  }
  const path = entryFile(source);
  if (path === undefined) {
    return bundle(source, sourcePath, readFile, transpile);
  }
  try {
    return bundle(readFile(path), path, readFile, transpile);
  } catch (error) {
    throw Error(`useFile(${path}): ${(error as Error).message}`);
  }
}

function transpile(source: string, path: string) {
  const imports: ModuleImport[] = [];
  const { outputText, diagnostics } = ts.transpileModule(source, {
    fileName: path.endsWith(".ts") ? "reply.ts" : "reply.tsx",
    reportDiagnostics: true,
    transformers: { before: [(context) => (file) => transformReply(context, file, imports)] },
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSXDev,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      // Preserve side effects even if a value import is unused.
      verbatimModuleSyntax: true,
      target: ts.ScriptTarget.ES2022,
    },
  });
  if (diagnostics?.length) {
    const d = diagnostics[0];
    const line = d.file?.getLineAndCharacterOfPosition(d.start ?? 0).line ?? 0;
    throw Error(`line ${line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
  }
  return { outputText, imports };
}
