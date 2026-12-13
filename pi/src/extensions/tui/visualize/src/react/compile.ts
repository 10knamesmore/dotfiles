import { parse } from "acorn";
import ts from "typescript";
import { LIMITS } from "../lang/library.ts";

/** Only a standalone literal reference selects an entry file. Calls inside components are hooks. */
function entryFile(source: string): string | undefined {
  if (!/^\s*useFile\s*\(/.test(source)) return;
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
  )
    throw Error('For an external JSX entry, use only useFile("path/to/App.jsx") in the block');
  return path.value;
}

/** JSX evaluates tags and props in the parent before React can enter a child's error boundary. */
const isolateJsx: ts.TransformerFactory<ts.SourceFile> = (context) => (source) => {
  const f = context.factory;
  const guard = f.createUniqueName("guardJsx");
  let used = false;
  const suspends = (n: ts.Node): boolean =>
    ts.isAwaitExpression(n) || ts.isYieldExpression(n) || (!ts.isFunctionLike(n) && !!ts.forEachChild(n, suspends));
  const visit: ts.Visitor = (node) => {
    const inner = ts.visitEachChild(node, visit, context);
    const child = ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent);
    const expression =
      ts.isJsxExpression(inner) && child
        ? inner.expression
        : ts.isJsxElement(inner) || ts.isJsxSelfClosingElement(inner) || ts.isJsxFragment(inner)
          ? inner
          : undefined;
    if (!expression || suspends(expression)) return inner;
    used = true;
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const call = f.createCallExpression(guard, undefined, [
      f.createNumericLiteral(line),
      f.createArrowFunction(undefined, undefined, [], undefined, undefined, expression),
    ]);
    return child || ts.isJsxAttribute(node.parent) ? f.createJsxExpression(undefined, call) : call;
  };
  const body = ts.visitEachChild(source, visit, context);
  if (!used) return body;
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
};

function checkSize(source: string) {
  if (source.length > LIMITS.source) throw Error(`JSX exceeds ${LIMITS.source} characters`);
}

export function compile(source: string, readFile: (path: string) => string): string {
  checkSize(source);
  const path = entryFile(source);
  if (path === undefined) return transpile(source);
  try {
    const jsx = readFile(path);
    checkSize(jsx);
    return transpile(jsx);
  } catch (error) {
    throw Error(`useFile(${path}): ${(error as Error).message}`);
  }
}

function transpile(source: string): string {
  const { outputText, diagnostics } = ts.transpileModule(source, {
    fileName: "reply.tsx",
    reportDiagnostics: true,
    transformers: { before: [isolateJsx] },
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSXDev,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      target: ts.ScriptTarget.ES2022,
    },
  });
  if (diagnostics?.length) {
    const d = diagnostics[0];
    const line = d.file?.getLineAndCharacterOfPosition(d.start ?? 0).line ?? 0;
    throw Error(`line ${line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
  }
  return outputText;
}
