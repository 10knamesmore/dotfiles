import { watch, type FSWatcher } from "node:fs";
import { constants, lstat, open, readlink } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { paletteColors as colors } from "@dotfiles/pi-ui/palette";
import { getLanguageFromPath } from "@earendil-works/pi-coding-agent";
import { tint } from "@dotfiles/pi-ui/picker/highlight";
import { plainText } from "@dotfiles/pi-ui/status-format";
import { label, previewBytes, run } from "@dotfiles/pi-ui/picker/process";
import type { Candidate, Provider, Preview } from "./types.js";

const diffOptions = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-relative"];

function shellWord(value: string): string {
  if (/^[\w./:@%+,-]+$/.test(value)) {
    return value;
  }
  if (!/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value)) {
    return `'${value.replaceAll("'", "'\\''")}'`;
  }
  const escaped = value.replace(/['\\\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, (c) =>
    Array.from(Buffer.from(c), (byte) => `\\x${byte.toString(16).padStart(2, "0")}`).join(""),
  );
  return `$'${escaped}'`;
}

function reference(
  cwd: string,
  row: Omit<Candidate, "provider" | "preview" | "insert">,
  command: string[],
  targets: string[],
): Candidate {
  const text = ["git", ...command, ...targets].map(shellWord).join(" ");
  return {
    ...row,
    provider: "git",
    insert: () => text,
    async preview(signal): Promise<Preview> {
      const show = row.type === "commit" ? ["--stat", "-p", "--no-show-signature", "--diff-merges=first-parent"] : [];
      const git = ["--no-optional-locks", "-c", "core.quotePath=false"];
      const args = [...git, ...command, ...diffOptions, ...show, ...targets];
      const output = await run("git", args, signal, { cwd, truncate: true });
      return { title: text, text: plainText(output) || "无差异", language: "diff" };
    },
  };
}

function changes(cwd: string, root: string[], status: "Staged" | "Unstaged", output: string) {
  const entries = output.split("\0");
  const rows = new Map<string, Candidate>();
  for (let i = 0; i < entries.length - 1; i++) {
    const [, added, deleted, file] = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(entries[i]!)!;
    const stats = added === "-" ? "binary" : `+${added} −${deleted}`;
    // With --numstat -z a rename stores both paths in separate NUL records.
    const previous = file ? "" : entries[++i]!;
    const path = file || entries[++i]!;
    const paths = [previous, path].filter(Boolean);
    const command = [...root];
    if (paths.some((p) => /^:|[*?[\\]/.test(p))) {
      command.push("--literal-pathspecs");
    }
    command.push("diff");
    if (status === "Staged") {
      command.push("--cached");
    }
    const state = `${status} ${stats}`;
    const directory = previous ? `${label(previous)} → ${label(dirname(path))}` : label(dirname(path));
    const row = {
      type: "change",
      id: `${status}:${path}`,
      name: label(basename(path)),
      detail: `${state} · ${directory}`,
      status,
      fields: paths.map(label),
      columns: [state, directory, ""],
    };
    rows.set(path, reference(cwd, row, command, ["--", ...paths]));
  }
  return [...rows.values()];
}

async function filePreview(path: string, signal: AbortSignal): Promise<Preview> {
  signal.throwIfAborted();
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) {
    return { text: `→ ${label(await readlink(path))}` };
  }
  if (!stat.isFile()) {
    return { text: "无法预览此文件类型" };
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(previewBytes));
    signal.throwIfAborted();
    const content = buffer.subarray(0, bytesRead);
    if (content.includes(0)) {
      return { text: "二进制文件" };
    }
    const text = plainText(content.toString()) + (stat.size > bytesRead ? "\n… 预览已截断" : "");
    return { text: text || "空文件", language: getLanguageFromPath(path) };
  } finally {
    await file.close();
  }
}

function untracked(cwd: string, up: string, output: string): Candidate[] {
  const rows: Candidate[] = [];
  const prefix = up ? `git -C ${shellWord(up)}` : "git";
  for (const path of output.split("\0")) {
    if (!path || path.endsWith("/")) {
      continue;
    }
    const directory = label(dirname(path));
    const command = `${prefix} diff --no-index -- /dev/null ${shellWord(path === "-" ? "./-" : path)}`;
    rows.push({
      provider: "git",
      type: "change",
      id: `Untracked:${path}`,
      name: label(basename(path)),
      status: "Untracked",
      detail: `Untracked · ${directory}`,
      columns: ["Untracked", directory, ""],
      fields: [label(path)],
      insert: () => command,
      preview: async (signal) => ({ title: label(path), ...(await filePreview(resolve(cwd, up, path), signal)) }),
    });
  }
  return rows;
}

function commits(cwd: string, output: string) {
  const records = output.split("\0");
  const rows: Candidate[] = [];
  // Each header starts with an empty record; Git prefixes the first path with a newline.
  for (let i = 0; i + 4 < records.length;) {
    const hash = records[i + 1]!;
    const name = records[i + 2]!;
    const date = records[i + 3]!;
    const title = label(records[i + 4]!);
    i += 5;
    const start = i;
    while (records[i]) {
      i++;
    }
    if (i > start) {
      records[start] = records[start]!.slice(1);
    }
    const paths = records.slice(start, i).map(label);
    const row = {
      type: "commit",
      id: hash,
      name,
      detail: title,
      fields: [hash, ...paths],
      columns: [title, paths[0] ?? "", date],
    };
    rows.push(reference(cwd, row, ["show"], [name]));
  }
  return rows;
}

function branches(cwd: string, output: string) {
  const rows: Candidate[] = [];
  for (const line of output.split("\n")) {
    if (!line) {
      continue;
    }
    const [ref, hash, date, subject, symbolic] = line.split("\0");
    if (symbolic) {
      continue;
    }
    const name = label(ref!.replace(/^refs\/(heads|remotes)\//, ""));
    const detail = `${hash} ${label(subject!)}`;
    const row = { type: "branch", id: ref!, name, detail, fields: [label(ref!)], columns: [detail, "", date!] };
    rows.push(reference(cwd, row, ["diff"], [`HEAD...${ref}`, "--"]));
  }
  return rows;
}

function stashes(cwd: string, output: string) {
  const rows: Candidate[] = [];
  for (const line of output.split("\n")) {
    if (!line) {
      continue;
    }
    const [name, date, subject] = line.split("\0");
    const detail = label(subject!);
    const row = { type: "stash", id: name!, name: name!, detail, columns: [detail, "", date!] };
    rows.push(reference(cwd, row, ["stash", "show", "-p", "-u"], [name!]));
  }
  return rows;
}

export function gitProvider(cwd: string): Provider {
  let history: { head: string; rows: Candidate[] } | undefined;
  let snapshot: Candidate[] | undefined;
  let revision = 0;
  const watchers: FSWatcher[] = [];
  function close() {
    for (const watcher of watchers.splice(0)) {
      watcher.close();
    }
    snapshot = undefined;
  }

  function observe(root: string, gitDir: string, commonDir: string) {
    // macOS offers a tree-wide stream. Node's recursive Linux watcher walks the entire working tree.
    if (process.platform !== "darwin" || watchers.length) {
      return;
    }
    try {
      for (const path of new Set([root, gitDir, commonDir])) {
        if (path !== root && path.startsWith(root + "/")) {
          continue;
        }
        const watcher = watch(path, { recursive: true }, () => {
          revision++;
          snapshot = undefined;
        });
        watchers.push(watcher);
        watcher.on("error", close);
      }
    } catch {
      close();
    }
  }

  const source = tint(colors.peach);
  const types = new Map([
    ["change", tint(colors.peach, 0.26)],
    ["commit", tint(colors.sky, 0.26)],
    ["branch", tint(colors.green, 0.26)],
    ["stash", tint(colors.mauve, 0.26)],
  ]);
  const states = new Map([
    ["Staged", tint(colors.green, 0.28)],
    ["Unstaged", tint(colors.yellow, 0.28)],
    ["Untracked", tint(colors.red, 0.28)],
  ]);
  const muted = { fg: colors.overlay2 };
  return {
    source: "git",
    dispose: close,
    types: [...types.keys()],
    headers: ["状态 / 摘要", "路径", "日期"],
    highlight(item) {
      const type = types.get(item.type);
      const summary = states.get(item.status ?? "") ?? { fg: type?.fg };
      return { source, type, detail: summary, columns: [summary, muted, muted] };
    },
    async load(signal) {
      if (snapshot) {
        return snapshot;
      }
      const info = await run(
        "git",
        [
          "rev-parse",
          "--show-cdup",
          "--absolute-git-dir",
          "--path-format=absolute",
          "--git-common-dir",
          "--revs-only",
          "HEAD",
        ],
        signal,
        { cwd },
      );
      signal.throwIfAborted();
      const [up = "", gitDir, commonDir, head] = info.split("\n");
      observe(resolve(cwd, up), gitDir!, commonDir!);
      const start = revision;
      const root = up ? ["-C", up] : [];
      const git = (...args: string[]) => run("git", ["--no-optional-locks", ...root, ...args], signal, { cwd });
      const stats = ["diff", ...diffOptions, "--numstat", "-z"];
      const [unstaged, staged, others, log, refs, stash] = await Promise.all([
        git(...stats),
        git(...stats, "--cached"),
        git("ls-files", "--others", "--exclude-standard", "-z"),
        head && head !== history?.head
          ? git(
              "log",
              "-100",
              ...diffOptions,
              "--no-show-signature",
              "--name-only",
              "--no-renames",
              "--diff-merges=first-parent",
              "--format=%x00%H%x00%h%x00%cs%x00%s",
              "-z",
              head,
              "--",
            )
          : undefined,
        git(
          "for-each-ref",
          "--sort=-committerdate",
          "--format=%(refname)%00%(objectname:short)%00%(committerdate:short)%00%(subject)%00%(symref)",
          "refs/heads",
          "refs/remotes",
        ),
        git("stash", "list", "--no-color", "--no-show-signature", "--format=%gd%x00%cs%x00%gs"),
      ]);
      signal.throwIfAborted();
      if (log !== undefined && head) {
        history = { head, rows: commits(cwd, log) };
      }
      const rows = [
        ...changes(cwd, root, "Unstaged", unstaged),
        ...changes(cwd, root, "Staged", staged),
        ...untracked(cwd, up, others),
        ...(head && history ? history.rows : []),
        ...branches(cwd, refs),
        ...stashes(cwd, stash),
      ];
      if (watchers.length && revision === start) {
        snapshot = rows;
      }
      return rows;
    },
  };
}
