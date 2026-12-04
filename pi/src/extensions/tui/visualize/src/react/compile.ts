import ts from "typescript";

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
    const expression = ts.isJsxExpression(inner) && child ? inner.expression
      : ts.isJsxElement(inner) || ts.isJsxSelfClosingElement(inner) || ts.isJsxFragment(inner) ? inner : undefined;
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
  const binding = f.createVariableStatement(undefined, f.createVariableDeclarationList([
    f.createVariableDeclaration(guard, undefined, undefined, f.createPropertyAccessExpression(
      f.createCallExpression(f.createIdentifier("require"), undefined, [f.createStringLiteral("react/jsx-dev-runtime")]),
      "guard",
    )),
  ], ts.NodeFlags.Const));
  return f.updateSourceFile(body, [binding, ...body.statements]);
};

export function compile(source: string): string {
  const { outputText, diagnostics } = ts.transpileModule(source, {
    fileName: "reply.tsx",
    reportDiagnostics: true,
    transformers: { before: [isolateJsx] },
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSXDev, module: ts.ModuleKind.CommonJS,
      esModuleInterop: true, target: ts.ScriptTarget.ES2022,
    },
  });
  if (diagnostics?.length) {
    const d = diagnostics[0];
    const line = d.file?.getLineAndCharacterOfPosition(d.start ?? 0).line ?? 0;
    throw Error(`line ${line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
  }
  return outputText;
}
