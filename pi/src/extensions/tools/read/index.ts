import { constants } from "node:fs";
import { access, open, readFile } from "node:fs/promises";
import {
  createReadToolDefinition,
  detectSupportedImageMimeTypeFromFile,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { toolView } from "@dotfiles/pi-ui/tool-view";
import { numberTextRead, type NumberedReadDetails } from "./numbered-text.js";
import { readSummary, readView } from "./presentation.js";

async function* readLocalChunks(path: string) {
  const handle = await open(path, "r");
  try {
    const stats = await handle.stat();
    const end = stats.isFile() && stats.size > 0 ? stats.size - 1 : undefined;
    yield* handle.createReadStream({ end, autoClose: false });
  } finally {
    await handle.close();
  }
}

export default function registerNumberedRead(pi: ExtensionAPI): void {
  const builtin = createReadToolDefinition(process.cwd());

  pi.registerTool<typeof builtin.parameters, NumberedReadDetails | undefined>({
    ...builtin,
    description: `${builtin.description} line numbers are added for text file`,
    async execute(id, input, signal, onUpdate, ctx) {
      let textPath: string | undefined;
      let fileLines = 0;
      const start = Math.max(0, (input.offset ?? 1) - 1);
      const end = input.limit === undefined ? undefined : Math.trunc(start + input.limit);
      const read = createReadToolDefinition(ctx.cwd, {
        autoResizeImages: pi.getSettings().images?.autoResize,
        operations: {
          access: (path) => access(path, constants.R_OK),
          createReadStream: readLocalChunks,
          async detectImageMimeType(path) {
            const mimeType = await detectSupportedImageMimeTypeFromFile(path);
            if (mimeType === null) textPath = path;
            return mimeType;
          },
          async readFile(path) {
            const bytes = await readFile(path);
            if (textPath && end !== undefined && end < 0) {
              fileLines = bytes.toString("utf8").split("\n").length;
            }
            return bytes;
          },
        },
      });
      const result = await read.execute(id, input, signal, onUpdate, ctx);
      if (!textPath) return result;

      const firstIndex = Math.trunc(start);
      const requestedLines =
        end === undefined ? undefined : Math.max(0, (end < 0 ? fileLines + end : end) - firstIndex);
      const numbered = numberTextRead(result, firstIndex + 1, requestedLines);
      return { ...numbered, details: { ...numbered.details, sourcePath: textPath } };
    },
    ...toolView(pi, readView, { listSummary: readSummary, images: true }),
  });
}
