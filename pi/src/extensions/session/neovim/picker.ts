import { isAbsolute, relative } from "node:path";
import { palette } from "@dotfiles/pi-ui/palette";
import { fitPath, formatFooterCwd } from "@dotfiles/pi-ui/status-format";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Candidate } from "./discovery.ts";

const paired = { text: "◆ 已配对", color: palette.lavender };
const busy = { text: "● 占用中", color: palette.peach };
const available = { text: "○ 可用", color: palette.green };

export async function chooseInstance(ctx: ExtensionContext, candidates: Candidate[], current?: string) {
  const title = "选择 Neovim";
  const rows = candidates.map(({ editor, cwd, current_file, session_id }) => {
    let status = available;
    if (editor.instance.instance_id === current) {
      status = paired;
    } else if (session_id) {
      status = busy;
    }
    const path = isAbsolute(current_file) ? relative(cwd, current_file) || "." : current_file || "[No Name]";
    return { status, cwd: formatFooterCwd(cwd, process.env.HOME), file: replaceControlCharacters(path) };
  });
  if (ctx.mode === "rpc") {
    const labels = rows.map(
      ({ status, cwd, file }, i) => `${status.text}  ${cwd}  ${file}  ${candidates[i]!.editor.instance.instance_id}`,
    );
    const choice = await ctx.ui.select(title, labels);
    return choice && candidates[labels.indexOf(choice)];
  }
  const statusWidth = visibleWidth(paired.text);
  const cwdWidth = Math.max(visibleWidth("工作目录"), ...rows.map((row) => visibleWidth(row.cwd)));
  const fileWidth = Math.max(visibleWidth("文件路径"), ...rows.map((row) => visibleWidth(row.file)));
  let selected = Math.max(
    0,
    candidates.findIndex(({ editor }) => editor.instance.instance_id === current),
  );
  const preview = (enabled: boolean) => candidates[selected]!.editor.call("preview", enabled).catch(() => {});
  try {
    return await ctx.ui.custom<Candidate | undefined>(
      (tui, theme, keys, done) => {
        void preview(true);
        return {
          render(width) {
            const count = Math.max(1, Math.min(10, tui.terminal.rows - 3));
            const start = Math.max(0, Math.min(selected - Math.floor(count / 2), rows.length - count));
            const space = Math.max(0, width - statusWidth - 6);
            const left = Math.min(cwdWidth, Math.max(Math.floor(space / 2), space - fileWidth));
            const paths = (cwd: string, file: string) =>
              `${truncateToWidth(fitPath(cwd, left), left, "…", true)}  ${fitPath(file, space - left)}`;
            const header = `  ${truncateToWidth("状态", statusWidth, "…", true)}  ${paths("工作目录", "文件路径")}`;
            const visible = rows.slice(start, start + count).map(({ status, cwd, file }, i) => {
              const active = start + i === selected;
              const marker = active ? theme.fg("accent", "→ ") : "  ";
              const state = status.color(truncateToWidth(status.text, statusWidth, "…", true));
              const columns = paths(cwd, file);
              return `${marker}${state}  ${active ? theme.fg("accent", columns) : columns}`;
            });
            const position = rows.length > count ? `  ${selected + 1}/${rows.length}` : "";
            return [
              theme.fg("dim", header),
              ...visible,
              theme.fg("dim", `j/k 预览  Enter 配对  Esc 取消${position}`),
            ].map((line) => truncateToWidth(line, width));
          },
          invalidate() {},
          handleInput(data) {
            let next = selected;
            if (keys.matches(data, "tui.select.up") || data === "k") {
              next = Math.max(0, selected - 1);
            } else if (keys.matches(data, "tui.select.down") || data === "j") {
              next = Math.min(rows.length - 1, selected + 1);
            } else if (keys.matches(data, "tui.select.confirm")) {
              return done(candidates[selected]);
            } else if (keys.matches(data, "tui.select.cancel")) {
              return done(undefined);
            }
            if (next === selected) {
              return;
            }
            void preview(false);
            selected = next;
            void preview(true);
            tui.requestRender();
          },
        };
      },
      { blocked: { kind: "question", message: title } },
    );
  } finally {
    await preview(false);
  }
}
