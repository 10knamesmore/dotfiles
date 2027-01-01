import type { AgentToolResult, ReadToolDetails } from "@earendil-works/pi-coding-agent";
import { lineNumberGutter } from "@dotfiles/pi-ui/components";

export interface SourceRange {
  firstLine: number;
  lineCount: number;
}

export interface NumberedReadDetails extends ReadToolDetails {
  sourcePath?: string;
  sourceRange?: SourceRange;
}

export function numberTextRead(
  result: AgentToolResult<ReadToolDetails | undefined>,
  firstLine: number,
  requestedLines: number | undefined,
): AgentToolResult<NumberedReadDetails | undefined> {
  const block = result.content[0];
  if (block?.type !== "text") {
    return result;
  }

  const { text } = block;
  const lines = text.split("\n");
  // Pi appends its continuation notice after the requested source lines.
  let lineCount = result.details?.truncation?.outputLines;
  if (lineCount == null) {
    if (requestedLines !== undefined && lines.length > requestedLines) {
      lineCount = requestedLines;
    } else if (text.length === 0) {
      lineCount = 0;
    } else {
      lineCount = lines.length - (text.endsWith("\n") ? 1 : 0);
    }
  }
  if (lineCount === 0) {
    return result;
  }

  const sourceRange = { firstLine, lineCount };
  const gutter = lineNumberGutter(firstLine, lineCount);
  for (let index = 0; index < lineCount; index++) {
    lines[index] = gutter.prefix(index) + lines[index];
  }
  return {
    ...result,
    content: [{ type: "text", text: lines.join("\n") }],
    details: { ...result.details, sourceRange },
  };
}

export function splitNumberedRead(text: string, range: SourceRange) {
  const lines = text.split("\n");
  const prefixWidth = lineNumberGutter(range.firstLine, range.lineCount).width;
  return {
    source: lines
      .slice(0, range.lineCount)
      .map((line) => line.slice(prefixWidth))
      .join("\n"),
    notice: lines.slice(range.lineCount).join("\n"),
  };
}
