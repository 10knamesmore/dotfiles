import type { Row, Source } from "@dotfiles/pi-ui/picker/types";
import { sanitizeFooterText as clean } from "@dotfiles/pi-ui/status-format";
import type { ProjectHit } from "@dotfiles/pi-native";
import type { Reference } from "../sources.ts";
import type { Mode, ProjectEngine } from "./engine.ts";

function row({ path, line, text, positions }: ProjectHit): Row<Reference> {
  const ref: Reference =
    line === undefined
      ? { key: `files:${path}`, file: { path } }
      : { key: `grep:${path}:${line}`, file: { path, line, expected: text } };
  return {
    ref,
    name: text,
    columns: line === undefined ? undefined : [`${path}:${line}`],
    match: positions.length ? { field: text, positions } : undefined,
  };
}

export function projectSource(engine: ProjectEngine, mode: Mode): Source<Reference> {
  const files = mode === "files";
  return {
    id: mode,
    label: files ? "Files" : "Grep",
    title: files ? "路径" : "正文",
    headers: files ? [] : ["位置"],
    pathColumn: files ? 0 : 1,
    refresh: () => engine.refresh(mode),
    query({ text, signal, current }, publish) {
      let locating = false;
      const read = engine.query(
        mode,
        text,
        signal,
        (page) => {
          const { start, count, complete, hits, focus, notice } = page;
          // On refresh the previous file may arrive in the last batch.
          if (locating && focus === undefined && !complete) {
            return;
          }
          locating = false;
          const rows = hits.map(row);
          const previous = current();
          if (previous) {
            const same = rows.find((item) => item.ref.key === previous.key);
            if (same) {
              same.ref = previous;
            }
          }
          publish({
            start,
            count,
            complete,
            provisional: !complete,
            rows,
            focus,
            notice: notice && clean(notice),
          });
        },
        (error) => publish({ start: 0, rows: [], count: 0, complete: true, error: clean(error) }),
      );
      return {
        read(start, size, focus) {
          const file = focus?.file;
          locating = !!file;
          read(start, size, file && { path: file.path, line: file.line });
        },
      };
    },
  };
}
