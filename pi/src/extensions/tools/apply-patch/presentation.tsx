import { getLanguageFromPath, type Theme } from "@earendil-works/pi-coding-agent";
import { MouseRegion, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { cursorAction } from "@dotfiles/pi-ui/code-block";
import { FileLink, Row, Source, Stack, Text } from "@dotfiles/pi-ui/components";
import { fileTree } from "@dotfiles/pi-ui/file-tree";
import { sourceLine } from "@dotfiles/pi-ui/selection";
import {
  clickTarget,
  fileDisclosure,
  indent,
  nameTint,
  resultText,
  type ToolView,
  type ToolViewContext,
} from "@dotfiles/pi-ui/tool-view";
import { displayPath, patchHeader, type Operation } from "./patch.ts";
import type { PatchDetails, PatchFileChange } from "./run.ts";

type Context = ToolViewContext<{ input: string }, PatchDetails>;
const operations = {
  Add: ["New", "toolDiffAdded"],
  Delete: ["Delete", "toolDiffRemoved"],
  Update: ["Edit", "accent"],
  Move: ["Move", "syntaxFunction"],
} as const;
const operationWidth = 6;

interface DiffLine {
  raw: string;
  sourceLine: number;
  oldLine?: number;
  newLine?: number;
}

class PatchFile {
  readonly lines: DiffLine[] = [];
  additions = 0;
  removals = 0;
  destination?: string;
  firstChange?: number;
  lastLine = 0;

  get expandable() {
    return this.lines.length > 0;
  }

  constructor(
    readonly path: string,
    readonly operation: Exclude<Operation, "Move">,
    readonly existsAfter = false,
  ) {}

  append(raw: string, oldLine?: number, newLine?: number) {
    const line = { raw, sourceLine: this.lines.length + 1, oldLine, newLine };
    this.lines.push(line);
    this.lastLine = Math.max(this.lastLine, oldLine ?? 0, newLine ?? 0);
    if (raw.startsWith("+")) {
      this.additions++;
    } else if (raw.startsWith("-")) {
      this.removals++;
    } else {
      return;
    }
    if (newLine) {
      this.firstChange ??= newLine;
    }
  }
}

/** Parse only complete lines. A tool_call handler can replace the argument snapshot before execution. */
class PatchStream {
  private source = "";
  private offset = 0;
  private files: PatchFile[] = [];

  update(input: string, { argsComplete, cwd }: Context) {
    if (!input.startsWith(this.source.slice(0, this.offset))) {
      this.offset = 0;
      this.files = [];
    }
    this.source = input;
    while (this.offset < input.length) {
      const end = input.indexOf("\n", this.offset);
      if (end === -1 && !argsComplete) {
        break;
      }
      const line = input.slice(this.offset, end === -1 ? input.length : end).replace(/\r$/, "");
      this.offset = end === -1 ? input.length : end + 1;
      const header = patchHeader(line, cwd);
      const file = this.files.at(-1);
      if (header?.operation === "Move") {
        if (file) {
          file.destination = header.path;
        }
      } else if (header) {
        this.files.push(new PatchFile(header.path, header.operation));
      } else if (/^[+\- ]|^@@|^\*\*\* End of File$/.test(line)) {
        file?.append(line);
      }
    }
    return this.files;
  }
}

function changedFile({ path, destination, existsAfter, diff }: PatchFileChange) {
  let operation: Exclude<Operation, "Move"> = "Update";
  if (!existsAfter) {
    operation = "Delete";
  } else if (diff.startsWith("--- /dev/null\n")) {
    operation = "Add";
  }
  const file = new PatchFile(path, operation, existsAfter);
  file.destination = destination;
  let oldLine: number | undefined;
  let newLine: number | undefined;
  // Only the first two lines are headers. A removed line of source can itself begin with "--".
  const lines = diff.split("\n");
  const start = lines[0]?.startsWith("--- ") && lines[1]?.startsWith("+++ ") ? 2 : 0;
  for (let i = start; i < lines.length; i++) {
    const raw = lines[i]!;
    if (!raw) {
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      file.append(raw);
    } else if (oldLine !== undefined && newLine !== undefined && /^[+\- ]/.test(raw)) {
      file.append(raw, oldLine, newLine);
      if (!raw.startsWith("+")) {
        oldLine++;
      }
      if (!raw.startsWith("-")) {
        newLine++;
      }
    } else {
      file.append(raw);
    }
  }
  return file;
}

type Counts = Pick<PatchFile, "additions" | "removals">;

function totals(files: PatchFile[]): Counts {
  const total = { additions: 0, removals: 0 };
  for (const file of files) {
    total.additions += file.additions;
    total.removals += file.removals;
  }
  return total;
}

function stats({ additions, removals }: Counts, theme: Theme) {
  return [
    additions && theme.fg("toolDiffAdded", `+${additions}`),
    removals && theme.fg("toolDiffRemoved", `−${removals}`),
  ]
    .filter(Boolean)
    .join(" ");
}

function fileName(file: PatchFile, cwd: string, depth: number) {
  const path = displayPath(file.destination ?? file.path, cwd);
  const label = sourceLine(path.split("/").slice(depth).join("/")).text;
  const from = file.destination ? sourceLine(displayPath(file.path, cwd)).text : "";
  return { label, from };
}

function fileHeading(
  file: PatchFile,
  { theme, scope, cwd }: Context,
  row?: {
    disclosure?: ToolView["fileDisclosure"];
    name: ReturnType<typeof fileName>;
    count?: Component;
  },
) {
  const { path, destination, existsAfter, firstChange } = file;
  const [operation, color] = operations[destination ? "Move" : file.operation];
  const target = destination ?? path;
  const { label, from } = row?.name ?? fileName(file, cwd, 0);
  const action = theme.fg(color, theme.bold(row ? operation.padEnd(operationWidth) : operation));
  return (
    <Row prefix={() => (row ? (row.disclosure?.mark() ?? "  ") : "") + action + "  "}>
      {!!from && <Text suffix={theme.fg("dim", " → ")}>{from}</Text>}
      {existsAfter ? (
        <FileLink scope={scope} location={{ cwd, path: target, line: firstChange }}>
          {label}
        </FileLink>
      ) : (
        <Text>{theme.fg("text", label)}</Text>
      )}
      {row?.count}
    </Row>
  );
}

function fileDiff(file: PatchFile, ctx: Context) {
  const { theme, cwd, toolCallId } = ctx;
  const sourceId = `${toolCallId}:${file.path}`;
  const path = file.destination ?? file.path;
  const language = getLanguageFromPath(path);
  const digits = String(file.lastLine).length;
  const rows = file.lines.map(({ raw, oldLine, newLine, sourceLine: index }) => {
    if (!/^[+\- ]/.test(raw)) {
      return <Text selectable={false}>{theme.fg("dim", sourceLine(raw).text)}</Text>;
    }
    const sign = raw[0]!;
    let color: "toolDiffAdded" | "toolDiffRemoved" | "toolDiffContext" = "toolDiffContext";
    if (sign === "+") {
      color = "toolDiffAdded";
    } else if (sign === "-") {
      color = "toolDiffRemoved";
    }
    const number = sign === "-" ? oldLine : newLine;
    const prefix = number ? `${sign}${String(number).padStart(digits)} ` : sign;
    const location = file.existsAfter && sign !== "-" ? { cwd, path, line: newLine } : undefined;
    const text = (
      <Text
        sourceId={sourceId}
        sourceLine={index}
        location={location}
        language={language}
        prefix={theme.fg(color, prefix)}
      >
        {theme.fg(color, sourceLine(raw.slice(1).replace(/\r$/, "␍")).text)}
      </Text>
    );
    const host = ctx.scope?.host;
    if (!location || !host) {
      return text;
    }
    return new MouseRegion(text, (event) =>
      cursorAction(event)?.("link", () => {
        const url = host.file(location);
        if (url) {
          void host.open(url).catch((error: Error) => host.error(error.message));
        }
      }),
    );
  });
  return <Stack>{rows}</Stack>;
}

interface Expansion {
  all: boolean;
  files: Map<string, boolean>;
  folded: Set<string>;
  closed: boolean;
}

function expansionFor(ctx: Context) {
  let expansion = ctx.state.expansion as Expansion | undefined;
  if (!expansion || expansion.all !== ctx.expanded) {
    expansion = { all: ctx.expanded, files: new Map(), folded: new Set(), closed: false };
    ctx.state.expansion = expansion;
  }
  return expansion;
}

/** Rows register their natural widths when built. Pi supplies the available width at render time. */
function statColumns(theme: Theme) {
  let start = 0;
  let plusWidth = 0;
  let minusWidth = 0;
  const decoration = new Map([[0, []]]);
  return ({ additions, removals }: Counts, inset: number, label: string) => {
    const size = visibleWidth(label);
    start = Math.max(start, inset + size + 2);
    if (!additions && !removals) {
      return;
    }
    const plus = additions ? `+${additions}` : "";
    const minus = removals ? `−${removals}` : "";
    plusWidth = Math.max(plusWidth, plus.length);
    minusWidth = Math.max(minusWidth, minus.length);
    return {
      render(width: number) {
        const gap = plusWidth && minusWidth ? 2 : 0;
        const column = Math.min(start - inset, width - plusWidth - gap - minusWidth);
        if (column < size + 2) {
          return [truncateToWidth("  " + stats({ additions, removals }, theme), width)];
        }
        const left = plus && theme.fg("toolDiffAdded", plus);
        const right = minus && " ".repeat(plusWidth - plus.length + gap) + theme.fg("toolDiffRemoved", minus);
        return [" ".repeat(column - size) + left + right];
      },
      selectionRows: () => decoration,
      invalidate() {},
    };
  };
}

function fileBlocks(files: PatchFile[], ctx: Context, expansion: Expansion): Component[] {
  const { theme, cwd, scope } = ctx;
  const rows = fileTree(
    files,
    (file) =>
      displayPath(file.destination ?? file.path, cwd)
        .split("/")
        .slice(0, -1)
        .map((part) => sourceLine(part).text + "/"),
    expansion.folded,
  );
  const counts = statColumns(theme);
  return rows.map((row) => {
    const branch = files.length > 1 ? row.branch : "";
    const wrap = (child: Component) =>
      branch ? indent(child, theme.fg("dim", branch), theme.fg("dim", row.continuation)) : child;
    if (row.kind === "directory") {
      const { key, label, closed } = row;
      const disclosure = fileDisclosure(ctx, !closed, `dir:${key}`);
      const heading = (
        <Row prefix={disclosure.mark}>
          <Text selectable={false}>{theme.bold(label)}</Text>
          {closed && counts(totals(row.items), branch.length + 2, label)}
        </Row>
      );
      return clickTarget(
        scope,
        wrap(heading),
        () => {
          if (!expansion.folded.delete(key)) {
            expansion.folded.add(key);
          }
          ctx.invalidate();
        },
        { disclosure },
      );
    }
    const { item: file, depth } = row;
    const name = fileName(file, cwd, depth);
    const text = name.from ? `${name.from} → ${name.label}` : name.label;
    const count = counts(file, branch.length + 2 + operationWidth + 2, text);
    const expanded = expansion.files.get(file.path) ?? ctx.expanded;
    const disclosure = file.expandable ? fileDisclosure(ctx, expanded, file.path) : undefined;
    const block = wrap(
      <Stack>
        {fileHeading(file, ctx, { disclosure, name, count })}
        {expanded && file.expandable && indent(fileDiff(file, ctx), theme.fg("dim", "  │ "))}
      </Stack>,
    );
    if (!disclosure) {
      return block;
    }
    return clickTarget(
      scope,
      block,
      () => {
        expansion.files.set(file.path, !expanded);
        ctx.invalidate();
      },
      { disclosure },
    );
  });
}

function fileCountLabel(count: number): string | undefined {
  if (count === 1) {
    return "1 file";
  }
  if (count === 0) {
    return undefined;
  }
  return `${count} files`;
}

function patchFileDisclosure(
  ctx: Context,
  headerFold: { expanded: boolean } | undefined,
  single: PatchFile | undefined,
): ToolView["fileDisclosure"] {
  if (headerFold) {
    return fileDisclosure(ctx, headerFold.expanded, "patch");
  }
  if (single?.expandable) {
    return fileDisclosure(ctx, ctx.expanded, single.path);
  }
  return undefined;
}

export function patchView(ctx: Context): ToolView {
  const { args, result, state, theme, isPartial, isError } = ctx;
  const rawArgs = typeof args?.input === "string" ? args.input : "";
  const changes = result?.details?.changes ?? [];
  const status = result?.details?.status;
  let files: PatchFile[];
  if (isPartial) {
    const stream = (state.stream ??= new PatchStream()) as PatchStream;
    files = stream.update(rawArgs, ctx);
  } else {
    delete state.stream;
    files = changes.map(changedFile);
  }

  const expansion = expansionFor(ctx);
  // While arguments stream, another file can still follow. A click then belongs to this file alone.
  const single =
    (!isPartial || ctx.argsComplete) && files.length === 1 && !expansion.files.has(files[0]!.path)
      ? files[0]
      : undefined;
  const fileCount = fileCountLabel(files.length);
  const headerFold =
    files.length > 1
      ? {
          expanded: !expansion.closed,
          toggle() {
            expansion.closed = !expansion.closed;
            ctx.invalidate();
          },
        }
      : undefined;
  const body: Component[] = single || headerFold?.expanded === false ? [] : fileBlocks(files, ctx, expansion);
  if (single && ctx.expanded) {
    body.push(fileDiff(single, ctx));
  }
  const labels: string[] = [];
  const diagnostic = !isPartial && (isError || status !== "applied") ? resultText(result) : "";
  if (isPartial) {
    if (ctx.executionStarted) {
      labels.push(theme.fg("muted", "Applying…"));
    }
  } else if (status === "cancelled" || diagnostic === "Operation aborted") {
    labels.push(theme.fg("warning", "Interrupted"));
  } else if (isError || status === "failed") {
    labels.push(theme.fg("error", status === "applied" ? "Verification failed" : "Failed"));
  } else if (!files.length) {
    labels.push(theme.fg("muted", "No changes"));
  }
  if (!isPartial && files.length && status !== "applied") {
    labels.push(theme.fg("warning", "Changes on disk"));
  }
  labels.push(stats(totals(files), theme));
  if (diagnostic) {
    body.push(<Source theme={theme} text={diagnostic.replace(/\n$/, "")} sourceId={`${ctx.toolCallId}:diagnostic`} />);
  }
  const diff = isPartial ? "" : changes.map((change) => change.diff).join("");
  return {
    name: "Patch",
    headerFold,
    expandable: single?.expandable,
    fileDisclosure: patchFileDisclosure(ctx, headerFold, single),
    nameStyle: nameTint(theme, "syntaxNumber"),
    subject: single ? fileHeading(single, ctx) : fileCount,
    status: labels.filter(Boolean).join(theme.fg("dim", " · ")),
    body: <Stack>{body}</Stack>,
    rawArgs,
    copies: diff ? [{ label: "diff", text: diff }] : [],
  };
}
