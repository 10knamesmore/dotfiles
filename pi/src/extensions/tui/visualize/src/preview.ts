import { renderTree } from "./blocks/render.ts";
import { newState } from "./blocks/types.ts";
import { rowsToLines } from "./diagram/canvas.ts";
import { ERROR_ELEMENT } from "./lang/diagnostic.ts";
import type { El } from "./lang/library.ts";
import { imageService, loadImage } from "./pi/images.ts";
import { syncWidths } from "./pi/widths.ts";
import { mount } from "./react/runtime.ts";

export const DEFAULT_PREVIEW_WIDTH = 60;

function* validationErrors(el: El): Generator<string> {
  if (el.type === ERROR_ELEMENT) {
    yield el.props.message;
  }
  yield* el.diagnostics ?? [];
  yield* Object.values(el.imageErrors ?? {});
  for (const slot of Object.values(el.props)) {
    if (Array.isArray(slot)) {
      for (const child of slot) {
        if (child?.props) {
          yield* validationErrors(child);
        }
      }
    }
  }
}

syncWidths();

export async function renderPreview(
  source: string,
  { width, cwd, sourcePath }: { width: number; cwd: string; sourcePath?: string },
) {
  const imageError = (src: string) => {
    const image = loadImage(src);
    return "error" in image ? image.error : undefined;
  };
  const app = await mount(source, cwd, { imageError, sourcePath });
  try {
    const { root } = app.render(width);
    const { block, warnings } = renderTree(root, width, newState(), {
      drawCanvas: app.drawCanvas,
      images: { describe: imageService.describe, place: () => null },
    });
    const errors = new Set(validationErrors(root));
    for (const target of block.targets) {
      if (target.error) {
        errors.add(target.error);
      }
    }
    const text = rowsToLines(block.rows)
      .map((line) => line.trimEnd())
      .join("\n");
    return { text, warnings, errors: [...errors] };
  } finally {
    app.dispose();
  }
}
