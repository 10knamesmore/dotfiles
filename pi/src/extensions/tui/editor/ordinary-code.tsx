import { isDeepStrictEqual } from "node:util";
import type { ActionScope } from "@dotfiles/pi-ui/actions";
import { Button, CopyButton, Frame, Source, Text } from "@dotfiles/pi-ui/components";
import type { ReplyBlock } from "@dotfiles/pi-ui/prompt-editor";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { readExcerpt, type FileExcerpt } from "./file-excerpt.js";
import type { ReplyCodeBlock } from "./reply-markdown.js";

export function ordinaryCode(code: ReplyCodeBlock, scope: ActionScope, cwd?: string) {
  const { file, lines } = code.metadata;
  if (
    cwd === undefined ||
    !code.language ||
    file === undefined ||
    code.fence?.phase !== "closed" ||
    code.fence.source.trim()
  ) {
    return { component: codeFrame(code, scope) };
  }
  const read = () => readExcerpt(cwd, file, lines);
  const excerpt = read();
  return {
    component: codeFrame(code, scope, excerpt),
    changed: () => !isDeepStrictEqual(excerpt, read()),
  };
}

function codeFrame(code: ReplyCodeBlock, scope: ActionScope, excerpt?: FileExcerpt): ReplyBlock {
  const { theme } = scope.host;
  const { language, metadata } = code;
  const path = stripTerminalSequences(metadata.file ?? "");
  if (excerpt && "error" in excerpt) {
    const diagnostic = stripTerminalSequences(excerpt.error);
    const frame = (
      <Frame theme={theme} title={path || language}>
        <Text selectable={false}>{theme.fg("error", diagnostic)}</Text>
      </Frame>
    );
    return Object.assign(frame, { copyRenderedText: () => undefined });
  }
  const text = excerpt?.text ?? code.text;
  const firstLine = excerpt?.ranges[0]?.[0];
  const lineNumbers =
    excerpt && excerpt.ranges.length > 1
      ? excerpt.ranges.flatMap(([start, end]) => Array.from({ length: end - start + 1 }, (_, i) => start + i))
      : undefined;
  const title = excerpt ? (
    <Button scope={scope} action={{ kind: "open", location: { ...excerpt.file, line: firstLine } }}>
      {path}
    </Button>
  ) : (
    language
  );
  const frame = (
    <Frame theme={theme} title={title} button={<CopyButton scope={scope} text={text} />}>
      <Source
        text={text}
        theme={theme}
        language={language}
        sourceId={scope.id}
        file={excerpt?.file}
        firstLine={firstLine}
        lineNumbers={lineNumbers}
        scope={scope}
      />
    </Frame>
  );
  return Object.assign(frame, { copyRenderedText: () => text });
}
