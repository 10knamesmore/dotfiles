import { open, stat } from "node:fs/promises";
import { basename, dirname, relative } from "node:path";
import { paletteColors as colors } from "@dotfiles/pi-ui/palette";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { tint } from "@dotfiles/pi-ui/picker/highlight";
import type { Candidate, Provider, RowHighlight } from "../../tui/editor/references/types.ts";
import type { PreviewRenderer } from "./renderer.ts";
import { currentPairing } from "./api.ts";
import type { DraftReference, Editor, NeovimLocation } from "./rpc.ts";

interface SymbolInfo {
  name: string;
  kind?: string;
  workspace: boolean;
  client_id: number;
  uri: string;
  position: { line: number; character: number };
}

type Reference = { path: string; modified: boolean } & (
  | { type: "buffer"; line?: undefined }
  | { type: "cursor" | "jump" | "window"; line: number }
  | { type: "selection"; line: number; selection: NonNullable<NeovimLocation["selection"]> }
  | { type: "diagnostic"; line: number; code?: string; message: string }
  | { type: "symbol"; line: number; symbol: SymbolInfo }
);

function position(row: DraftReference) {
  const { line, selection } = row;
  if (!selection || !line) {
    return { first: line ?? 1, last: line ?? 1, range: String(line ?? "") };
  }
  const first = Math.min(selection.anchor, line);
  const last = Math.max(selection.anchor, line);
  if (selection.kind === "line") {
    return { first, last, range: `${first}-${last}` };
  }
  const { start_col: a, end_col: b } = selection;
  if (selection.kind === "block") {
    return { first, last, range: `${first}-${last}（屏幕列 ${a}-${b}，块选）` };
  }
  const backwards = selection.anchor > line || (selection.anchor === line && a > b);
  const [start, end] = backwards ? [b, a] : [a, b];
  return { first, last, range: `${first}:${start}-${last}:${end}（字符列）` };
}

export function formatReference(cwd: string, row: DraftReference) {
  const { first, last, range } = position(row);
  const path = relative(cwd, row.path) || ".";
  const suffix = row.modified ? "（Neovim 未保存）" : "";
  const column = row.column ? `:${row.column}` : "";
  const location = `${path}${range ? `:${range}` : ""}${column}${suffix}${row.note ? ` — ${row.note}` : ""}`;
  return { path, first, last, range, location };
}

type HoverPart = string | { value: string; language?: string; kind?: "markdown" | "plaintext" };
type Hover = HoverPart | HoverPart[] | false;

function signature(hover: Hover, name: string): string | undefined {
  if (!hover) {
    return;
  }
  const identifier = name.split("(")[0]!.trim() || name;
  for (const part of Array.isArray(hover) ? hover : [hover]) {
    const value = (typeof part === "string" ? part : part.value).replaceAll("\r\n", "\n").trim();
    if (typeof part !== "string" && (part.language || part.kind === "plaintext")) {
      const declaration = value.split(/\n\s*\n/, 1)[0]!;
      if (part.kind === "plaintext" && !/[(:=]/.test(declaration)) {
        continue;
      }
      if (declaration.includes(identifier)) {
        return declaration;
      }
    } else {
      // Only consume leading code blocks. Examples later in the documentation can mention the same name.
      for (const block of value.matchAll(/```[^\n]*\n([\s\S]*?)^```\s*/gmy)) {
        const declaration = block[1]!.trim();
        if (declaration.includes(identifier)) {
          return declaration;
        }
      }
    }
  }
  return undefined;
}

interface SourceText {
  lines: string[];
  first: number;
  filetype: string;
}

async function diskPreview(path: string, first: number, last: number, signal: AbortSignal): Promise<SourceText> {
  const info = await stat(path);
  if (!info.isFile()) {
    throw new Error("无法预览非普通文件");
  }
  if (info.size > 8 * 1024 * 1024) {
    throw new Error("文件超过 8 MiB，无法预览");
  }
  signal.throwIfAborted();
  const file = await open(path);
  try {
    let number = 0;
    const lines: string[] = [];
    for await (const line of file.readLines({ signal, autoClose: false })) {
      if (line.includes("\0")) {
        throw new Error("无法预览二进制文件");
      }
      if (++number >= first) {
        lines.push(line);
      }
      if (number === last) {
        break;
      }
    }
    if (Buffer.byteLength(lines.join("\n")) > 1024 * 1024) {
      throw new Error("预览范围超过 1 MiB");
    }
    if (!number) {
      lines.push("");
    }
    return { lines, first, filetype: "" };
  } finally {
    await file.close();
  }
}

function candidate(editor: Editor, renderer: PreviewRenderer, cwd: string, row: Reference): Candidate {
  const { path, first, last, range, location } = formatReference(cwd, row);
  const file = basename(path);
  const mark = row.modified ? "[+]" : "";
  const symbol = row.type === "symbol" ? row.symbol : undefined;
  const diagnostic = row.type === "diagnostic" ? row : undefined;
  const name = symbol?.name ?? diagnostic?.code ?? diagnostic?.message ?? file;
  const description = symbol?.kind ?? (diagnostic?.code ? diagnostic.message : "");
  const target = symbol || diagnostic ? [file, range].join(":") : range;
  const annotation = diagnostic ? [diagnostic.code, diagnostic.message].filter(Boolean).join(": ") : "";
  // Document and workspace symbols can identify the same declaration at different columns.
  const id = JSON.stringify([row.path, range, annotation, symbol?.name]);

  return {
    provider: "neovim",
    type: row.type,
    id,
    name,
    detail: [target, mark, description].filter(Boolean).join(" "),
    fields: [path, file, range, description],
    columns: [range, mark, symbol || diagnostic ? path : dirname(path), description],
    async preview(signal) {
      const start = Math.max(1, first - 100);
      const end = Math.min(first + 300, last + 100);
      const arg = { path: row.path, first: start, last: end };
      const buffer = await editor.reference<SourceText | false>("preview", signal, arg);
      const { lines, first: origin, filetype } = buffer || (await diskPreview(row.path, start, end, signal));
      const line = first - origin + 1;
      if (line > lines.length) {
        throw new Error(`文件已没有第 ${first} 行`);
      }
      const title = [location, symbol?.name ?? annotation].filter(Boolean).join(" — ");
      return renderer.preview(
        {
          lines,
          path: row.path,
          filetype,
          first: row.type === "buffer" ? undefined : line,
          last: Math.min(lines.length, last - origin + 1),
        },
        title,
        signal,
      );
    },
    async insert(signal) {
      signal.throwIfAborted();
      if (diagnostic) {
        return `${location} — ${annotation}`;
      }
      if (!symbol) {
        return location;
      }
      const hover = await editor.reference<Hover>("hover", signal, symbol).catch(() => false as const);
      signal.throwIfAborted();
      const declaration = signature(hover, symbol.name);
      return `${location}\n${declaration ?? `${symbol.name}（LSP 签名不可用）`}`;
    },
  };
}

export function neovimProvider(pi: ExtensionAPI, cwd: string, renderer: PreviewRenderer): Provider {
  const source = tint(colors.lavender);
  function typeHighlight(type: string): RowHighlight["type"] {
    if (type === "diagnostic") {
      return { fg: colors.yellow };
    }
    if (type === "symbol") {
      return { fg: colors.mauve };
    }
    return undefined;
  }
  async function references(operation: "list" | "symbols", signal: AbortSignal, query?: string) {
    signal.throwIfAborted();
    const editor = currentPairing(pi)?.editor;
    if (!editor) {
      return [];
    }
    const rows = await editor.reference<Reference[]>(operation, signal, query);
    signal.throwIfAborted();
    return rows.map((row) => candidate(editor, renderer, cwd, row));
  }
  return {
    source: "neovim",
    types: ["selection", "cursor", "jump", "window", "buffer", "diagnostic", "symbol"],
    headers: ["范围", "修改", "路径", "说明"],
    highlight(item) {
      return { source, type: typeHighlight(item.type), columns: [undefined, { fg: colors.peach }] };
    },
    load: (signal) => references("list", signal),
    search: (query, signal) => references("symbols", signal, query.trim()),
  };
}
