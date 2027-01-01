import { basename, relative, resolve } from "node:path";
import { getLanguageFromPath, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { FileLink, Row, Source, Stack, Text } from "@dotfiles/pi-ui/components";
import { sanitizeFooterText } from "@dotfiles/pi-ui/status-format";
import {
  fileDisclosure,
  nameTint,
  resultText,
  toolStatus,
  toolView,
  type ToolViewContext,
} from "@dotfiles/pi-ui/tool-view";
import { createCompactLabeler } from "./compact-label.ts";
import { splitNumberedRead, type NumberedReadDetails } from "./numbered-text.ts";

type Args = { path?: string; offset?: number; limit?: number };
type ReadContext = ToolViewContext<Args, NumberedReadDetails | undefined>;

const tagColors = { skill: "customMessageLabel", docs: "mdHeading", resource: "syntaxVariable" } as const;

function readInfo(ctx: ReadContext, compact: ReturnType<typeof createCompactLabeler>) {
  const { args, result, isError, cwd, images, theme, expanded } = ctx;
  const details = result?.details;
  const requested = details?.sourcePath ?? args.path;
  const path = typeof requested === "string" ? requested : "";
  const file = path ? resolve(cwd, path) : undefined;
  const local = path.startsWith("/") ? relative(cwd, path) : path;
  const pathLabel = local.startsWith("../") ? path : local;
  const range = details?.sourceRange;
  const firstLine = range?.firstLine ?? Math.max(1, args.offset ?? 1);
  const count = range?.lineCount ?? args.limit;
  const image = result?.content.find((part) => part.type === "image");
  const text = image
    ? resultText(result).replace(/^Read image file \[image\/[^\]\n]+\](?:\n|$)/, "")
    : resultText(result);
  const { source, notice } = range && !isError ? splitNumberedRead(text, range) : { source: text, notice: "" };
  const partial = firstLine > 1 || details?.truncation?.truncated || (result ? !!notice.trim() : args.limit != null);
  const end = count && count > 1 ? `–${firstLine + count - 1}` : "";
  const suffix = !image && partial ? theme.fg("muted", `:${firstLine}${end}`) : "";
  const picture = images?.pictures[0];
  if (picture) {
    picture.name = basename(path);
  }
  const diagnostic = isError || !!details?.truncation?.firstLineExceedsLimit;
  const short = file && !diagnostic ? compact(file, pathLabel) : undefined;
  const tag = short ? theme.style(`[${short.kind}]`, { fg: tagColors[short.kind], bold: true }) + " " : "";
  const label = sanitizeFooterText(short?.label ?? pathLabel);
  const parts = label.split("/");
  const leaf = short?.kind === "skill" && basename(path) === "SKILL.md" ? "SKILL.md" : parts.pop()!;
  const directories = parts.map((part) => part + "/");
  if (short?.kind === "skill") {
    directories[0] = tag + directories[0];
  }
  if (short?.kind === "docs") {
    directories.unshift(tag);
  }
  const hasText = !!(range?.lineCount ?? text);
  return {
    path,
    file,
    directories,
    subject(depth = 0) {
      if (depth) {
        const prefix = short?.kind === "resource" ? tag : "";
        return { prefix, label: directories.slice(depth).join("") + leaf + suffix };
      }
      if (expanded) {
        return { prefix: "", label: sanitizeFooterText(pathLabel) + suffix };
      }
      return { prefix: tag, label: label + suffix };
    },
    text,
    source,
    notice,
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

export function readRenderers(pi: ExtensionAPI) {
  const compact = createCompactLabeler(pi);
  return toolView(pi, (ctx: ReadContext) => readView(ctx, readInfo(ctx, compact)), {
    images: true,
    listSummary(ctx) {
      const { file, directories, subject, expandable, diagnostic } = readInfo(ctx, compact);
      return {
        ...title(ctx),
        file,
        directories,
        subjectWidth(depth) {
          const { prefix, label } = subject(depth);
          return visibleWidth(prefix + label);
        },
        expandable,
        failed: diagnostic,
      };
    },
  });
}

function readView(ctx: ReadContext, info: ReturnType<typeof readInfo>) {
  const { result, scope, theme, cwd, toolCallId, isError, expanded } = ctx;
  const details = result?.details;
  const range = details?.sourceRange;
  const { path, firstLine, image, diagnostic, hasText, expandable, text, source, notice } = info;
  const { prefix, label } = info.subject(ctx.listDepth);
  const file = { cwd, path };
  const link = path && !isError && (
    <FileLink scope={scope} location={image ? file : { ...file, line: firstLine }}>
      {label}
    </FileLink>
  );
  const subject = prefix && link ? <Row prefix={prefix}>{link}</Row> : link || label;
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
