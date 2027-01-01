#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { componentExamples, exampleSource } from "../component-examples.ts";
import { DEFAULT_PREVIEW_WIDTH, renderPreview } from "./preview.ts";

const usage = `用法：visualize-preview [--width 列数] [文件.jsx | - | --example 组件名]
省略文件或传入 - 时从 stdin 读取 JSX。--example 使用组件参考页中的示例。
--width 指定内容宽度（24–4096 列，默认 ${DEFAULT_PREVIEW_WIDTH}）。
相对 import 从导入方文件所在目录解析，stdin 从当前目录解析。useFile 和 useJson 始终从当前目录解析。`;

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      width: { type: "string", default: String(DEFAULT_PREVIEW_WIDTH) },
      example: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1 || (values.example !== undefined && positionals.length)) {
    throw Error(usage);
  }
  const width = Number(values.width);
  if (!Number.isInteger(width) || width < 24 || width > 4096) {
    throw Error("--width 需要 24–4096 之间的整数列数");
  }

  let source: string;
  let sourcePath: string | undefined;
  if (values.example !== undefined) {
    const name = values.example;
    const example = componentExamples.find(({ components }) => components.includes(name));
    if (!example) {
      throw Error(`未知组件：${name}。可用组件：${componentExamples.flatMap((e) => e.components).join("、")}`);
    }
    source = exampleSource(example);
  } else {
    sourcePath = positionals[0] === "-" ? undefined : positionals[0];
    source = readFileSync(sourcePath ?? 0, "utf8");
  }
  const { text, warnings, errors } = await renderPreview(source, { width, cwd: process.cwd(), sourcePath });
  console.log(text);
  for (const warning of warnings) {
    console.error(`visualize-preview: ${warning}`);
  }
  if (errors.length) {
    throw Error(errors.join("\n"));
  }
}

main().catch((error) => {
  console.error(`visualize-preview: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
