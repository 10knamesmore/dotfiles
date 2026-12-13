import { getLanguageFromPath, type Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { FileLink, Row, Source, Stack, Text } from "@dotfiles/pi-ui/components";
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
import { displayPath, patchHeader, type Operation } from "./patch.js";
import type { PatchDetails, PatchFileChange } from "./run.js";

type Context = ToolViewContext<{ input: string }, PatchDetails>;
const operations = {
  Add: ["New", "toolDiffAdded"],
  Delete: ["Delete", "toolDiffRemoved"],
  Update: ["Edit", "accent"],
  Move: ["Move", "syntaxType"],
} as const;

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
    if (raw.startsWith("+")) this.additions++;
    else if (raw.startsWith("-")) this.removals++;
    else return;
    if (newLine) this.firstChange ??= newLine;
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
      if (end === -1 && !argsComplete) break;
      const line = input.slice(this.offset, end === -1 ? input.length : end).replace(/\r$/, "");
      this.offset = end === -1 ? input.length : end + 1;
      const header = patchHeader(line, cwd);
      const file = this.files.at(-1);
      if (header?.operation === "Move") {
        if (file) file.destination = header.path;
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
  const operation = !existsAfter ? "Delete" : diff.startsWith("--- /dev/null\n") ? "Add" : "Update";
  const file = new PatchFile(path, operation, existsAfter);
  file.destination = destination;
  let oldLine: number | undefined;
  let newLine: number | undefined;
  // Only the first two lines are headers. A removed line of source can itself begin with "--".
  const lines = diff.split("\n");
  const start = lines[0]?.startsWith("--- ") && lines[1]?.startsWith("+++ ") ? 2 : 0;
  for (let i = start; i < lines.length; i++) {
    const raw = lines[i]!;
    if (!raw) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      file.append(raw);
    } else if (oldLine !== undefined && newLine !== undefined && /^[+\- ]/.test(raw)) {
      file.append(raw, oldLine, newLine);
      if (!raw.startsWith("+")) oldLine++;
      if (!raw.startsWith("-")) newLine++;
    } else file.append(raw);
  }
  return file;
}

function stats({ additions, removals }: { additions: number; removals: number }, theme: Theme) {
  return [
    additions && theme.fg("toolDiffAdded", `+${additions}`),
    removals && theme.fg("toolDiffRemoved", `−${removals}`),
  ]
    .filter(Boolean)
    .join(" ");
}

function fileHeading(
  file: PatchFile,
  { theme, scope, cwd }: Context,
  row?: { disclosure?: ToolView["fileDisclosure"] },
) {
  const { path, destination, existsAfter, firstChange } = file;
  const [operation, color] = operations[destination ? "Move" : file.operation];
  const target = destination ?? path;
  const label = sourceLine(displayPath(target, cwd)).text;
  const count = row ? stats(file, theme) : "";
  const action = theme.fg(color, theme.bold(row ? operation.padEnd(6) : operation));
  return (
    <Row prefix={() => (row ? (row.disclosure?.mark() ?? "  ") : "") + action + "  "}>
      {destination !== undefined && (
        <Text suffix={theme.fg("dim", " → ")}>{sourceLine(displayPath(path, cwd)).text}</Text>
      )}
      {existsAfter ? (
        <FileLink scope={scope} location={{ cwd, path: target, line: firstChange }}>
          {label}
        </FileLink>
      ) : (
        <Text>{theme.fg("text", label)}</Text>
      )}
      {!!count && <Text selectable={false}>{`  ${count}`}</Text>}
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
    if (!/^[+\- ]/.test(raw)) return <Text selectable={false}>{theme.fg("dim", sourceLine(raw).text)}</Text>;
    const sign = raw[0]!;
    const color = sign === "+" ? "toolDiffAdded" : sign === "-" ? "toolDiffRemoved" : "toolDiffContext";
    const number = sign === "+" ? newLine : oldLine;
    const prefix = number ? `${sign}${String(number).padStart(digits)} ` : sign;
    const location = file.existsAfter && sign !== "-" ? { cwd, path, line: newLine } : undefined;
    return (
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
  });
  return <Stack>{rows}</Stack>;
}

interface Expansion {
  all: boolean;
  files: Map<string, boolean>;
}

function fileChoices(ctx: Context) {
  let expansion = ctx.state.expansion as Expansion | undefined;
  if (!expansion || expansion.all !== ctx.expanded) {
    expansion = { all: ctx.expanded, files: new Map() };
    ctx.state.expansion = expansion;
  }
  return expansion.files;
}

function fileBlocks(files: PatchFile[], ctx: Context, choices: Map<string, boolean>): Component[] {
  return files.map((file) => {
    const expanded = choices.get(file.path) ?? ctx.expanded;
    const disclosure = file.expandable ? fileDisclosure(ctx, expanded, file.path) : undefined;
    const block = (
      <Stack>
        {fileHeading(file, ctx, { disclosure })}
        {expanded && file.expandable && indent(fileDiff(file, ctx), ctx.theme.fg("dim", "  │ "))}
      </Stack>
    );
    if (!disclosure) return block;
    return clickTarget(
      ctx.scope,
      block,
      () => {
        choices.set(file.path, !expanded);
        ctx.invalidate();
      },
      { disclosure },
    );
  });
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

  const choices = fileChoices(ctx);
  // While arguments stream, another file can still follow. A click then belongs to this file alone.
  const single =
    (!isPartial || ctx.argsComplete) && files.length === 1 && !choices.has(files[0]!.path) ? files[0] : undefined;
  const fileCount = files.length === 1 ? "1 file" : files.length ? `${files.length} files` : undefined;
  const total = { additions: 0, removals: 0 };
  for (const file of files) {
    total.additions += file.additions;
    total.removals += file.removals;
  }
  const body: Component[] = single ? [] : fileBlocks(files, ctx, choices);
  if (single && ctx.expanded) body.push(fileDiff(single, ctx));
  const labels: string[] = [];
  const diagnostic = !isPartial && (isError || status !== "applied") ? resultText(result) : "";
  if (isPartial) labels.push(theme.fg("muted", ctx.executionStarted ? "Applying…" : "Generating…"));
  else if (status === "cancelled" || diagnostic === "Operation aborted")
    labels.push(theme.fg("warning", "Interrupted"));
  else if (isError || status === "failed")
    labels.push(theme.fg("error", status === "applied" ? "Verification failed" : "Failed"));
  else if (!files.length) labels.push(theme.fg("muted", "No changes"));
  if (!isPartial && files.length && status !== "applied") labels.push(theme.fg("warning", "Changes on disk"));
  labels.push(stats(total, theme));
  if (diagnostic)
    body.push(<Source theme={theme} text={diagnostic.replace(/\n$/, "")} sourceId={`${ctx.toolCallId}:diagnostic`} />);
  const diff = isPartial ? "" : changes.map((change) => change.diff).join("");
  return {
    name: "Patch",
    expandable: single?.expandable,
    fileDisclosure: single?.expandable ? fileDisclosure(ctx, ctx.expanded, single.path) : undefined,
    nameStyle: nameTint(theme, "syntaxNumber"),
    subject: single ? fileHeading(single, ctx) : fileCount,
    status: labels.filter(Boolean).join(theme.fg("dim", " · ")),
    body: <Stack>{body}</Stack>,
    rawArgs,
    copies: diff ? [{ label: "diff", text: diff }] : [],
  };
}
