import { basename, relative, resolve } from "node:path";
import { getLanguageFromPath } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { FileLink, Source, Stack, Text } from "@dotfiles/pi-ui/components";
import { sanitizeFooterText } from "@dotfiles/pi-ui/status-format";
import { fileDisclosure, nameTint, resultText, toolStatus, type ToolViewContext } from "@dotfiles/pi-ui/tool-view";
import { splitNumberedRead, type NumberedReadDetails } from "./numbered-text.js";

type Args = { path?: string; offset?: number; limit?: number };
type ReadContext = ToolViewContext<Args, NumberedReadDetails | undefined>;

function readInfo({ args, result, isError, cwd, images }: ReadContext) {
  const details = result?.details;
  const requested = details?.sourcePath ?? args.path;
  const path = typeof requested === "string" ? requested : "";
  const local = path.startsWith("/") ? relative(cwd, path) : path;
  const label = sanitizeFooterText(local.startsWith("../") ? path : local);
  const firstLine = details?.sourceRange?.firstLine ?? Math.max(1, args.offset ?? 1);
  const count = details?.sourceRange?.lineCount ?? args.limit;
  const suffix = count
    ? `:${firstLine}${count > 1 ? `–${firstLine + count - 1}` : ""}`
    : args.offset
      ? `:${firstLine}`
      : "";
  const image = result?.content.find((part) => part.type === "image");
  const picture = images?.pictures[0];
  if (picture) picture.name = basename(path);
  const diagnostic = isError || !!details?.truncation?.firstLineExceedsLimit;
  const hasText = !!(
    details?.sourceRange?.lineCount ?? result?.content.some((part) => part.type === "text" && part.text)
  );
  return {
    path,
    label: image ? label : label + suffix,
    firstLine,
    image,
    diagnostic,
    hasText,
    expandable: !diagnostic && (image ? !!images?.enabled : hasText),
  };
}

function title({ theme }: ReadContext) {
  return { name: "Read", nameStyle: nameTint(theme, "mdLink") };
}

export function readSummary(ctx: ReadContext) {
  const { path, label, expandable, diagnostic } = readInfo(ctx);
  return {
    ...title(ctx),
    file: path ? resolve(ctx.cwd, path) : undefined,
    subjectWidth: visibleWidth(label),
    expandable,
    failed: diagnostic,
  };
}

export function readView(ctx: ReadContext) {
  const { result, scope, theme, cwd, toolCallId, isError, expanded } = ctx;
  const details = result?.details;
  const range = details?.sourceRange;
  const { path, label, firstLine, image, diagnostic, hasText, expandable } = readInfo(ctx);
  const file = { cwd, path };
  const subject =
    path && !isError ? (
      <FileLink scope={scope} location={image ? file : { ...file, line: firstLine }}>
        {label}
      </FileLink>
    ) : (
      label
    );
  const text = image
    ? resultText(result).replace(/^Read image file \[image\/[^\]\n]+\](?:\n|$)/, "")
    : resultText(result);
  const { source, notice } = range && !isError ? splitNumberedRead(text, range) : { source: text, notice: "" };
  const raw = range && !notice && text.endsWith("\n") ? source + "\n" : source;
  const unsupported = details?.imageUnsupportedByModel;
  const content = hasText && !!source && (image || expanded || !expandable) && (
    <Source
      text={source}
      file={!image && expandable ? file : undefined}
      scope={scope}
      firstLine={range?.firstLine}
      sourceId={toolCallId}
      language={!image && expandable ? getLanguageFromPath(path) : undefined}
      theme={theme}
    />
  );
  return {
    ...title(ctx),
    expandable,
    fileDisclosure: expandable ? fileDisclosure(ctx, expanded, path) : undefined,
    subject,
    status: image
      ? [theme.fg("muted", ctx.images?.pictures[0]?.label ?? image.mimeType), toolStatus(ctx)]
          .filter((part) => visibleWidth(part))
          .join(theme.fg("dim", " · "))
      : undefined,
    copies: raw && !image ? [{ label: diagnostic ? "error" : "source", text: raw }] : [],
    body: (
      <Stack>
        {content}
        {!!notice.trim() && !!details?.truncation?.truncated && (
          <Text selectable={false}>{theme.fg("warning", notice.trim())}</Text>
        )}
        {!!unsupported && (
          <Text selectable={false}>{theme.fg("warning", `${unsupported} received a placeholder for this image.`)}</Text>
        )}
        {scope && image && expanded && expandable && ctx.images?.preview(scope, true)}
      </Stack>
    ),
  };
}
