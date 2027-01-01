import { execFile, spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Editor, type Instance } from "./rpc.ts";

const runtime = process.platform === "darwin" ? process.env.TMPDIR : process.env.XDG_RUNTIME_DIR;
export const directory = runtime && join(runtime, "pi-nvim");

interface Layout {
  nearby: Record<string, boolean>;
  other_pi: boolean;
}

async function layout(block: string): Promise<Layout> {
  const script = fileURLToPath(new URL("./tabs.lua", import.meta.url));
  const { stdout } = await promisify(execFile)(
    "rex",
    ["do", "-s", block, "-b", block, script, "--args", JSON.stringify({ source: block }), "--json"],
    { timeout: 2500 },
  );
  return JSON.parse(stdout);
}

/** Moving panes or exiting another Pi can leave a unique pair without changing any editor record. */
export function watchLayout(block: string, changed: () => void) {
  const events = spawn("rex", ["events", "-s", block, "--json"], { stdio: ["ignore", "pipe", "ignore"] });
  const lines = createInterface({ input: events.stdout });
  events.on("error", () => lines.close());
  lines.on("line", (line) => {
    let event;
    try {
      event = JSON.parse(line).payload?.event;
    } catch {
      // readline can emit a partial last frame when the subscription stops.
      return;
    }
    if (
      event?.type === "session_view_changed" ||
      (event?.type === "block_event" && event.payload.name === "program_status_removed")
    ) {
      changed();
    }
  });
  return () => events.kill();
}

interface Details {
  current_file: string;
  cwd: string;
  session_id: string | null;
  origin: string | null;
  declined: string | null;
}

export interface Candidate extends Details {
  editor: Editor;
  nearby: boolean;
}

async function readInstance(path: string): Promise<Instance | undefined> {
  try {
    const record: Instance = JSON.parse(await readFile(path, "utf8"));
    if ("rex_block" in record && (await stat(record.socket)).isSocket()) {
      return record;
    }
  } catch {
    // An editor can exit between readdir and the socket lookup.
  }
  return undefined;
}

export async function discover(block: string | undefined, automatic: boolean) {
  if (!directory) {
    throw new Error("Neovim 运行目录未配置");
  }
  const root = directory;
  const paths = (await readdir(root)).filter((name) => name.endsWith(".json"));
  const records = await Promise.all(paths.map((name) => readInstance(join(root, name))));
  const rex = block ? await layout(block).catch(() => undefined) : undefined;
  const candidates: Candidate[] = [];
  await Promise.all(
    records.map(async (record) => {
      if (!record) {
        return;
      }
      const nearby = !!record.rex_block && !!rex?.nearby[record.rex_block];
      if (automatic && (!nearby || record.paired_rex_block)) {
        return;
      }
      let editor;
      try {
        editor = await Editor.open(record);
        const details = await editor.call<Details>("details");
        candidates.push({ editor, ...details, nearby });
      } catch {
        editor?.close();
      }
    }),
  );
  candidates.sort(
    (a, b) =>
      Number(b.nearby) - Number(a.nearby) ||
      a.cwd.localeCompare(b.cwd) ||
      a.current_file.localeCompare(b.current_file) ||
      a.editor.instance.instance_id.localeCompare(b.editor.instance.instance_id),
  );
  const canMove = records.some(
    (record) => record?.rex_block && !record.paired_rex_block && rex?.nearby[record.rex_block] !== undefined,
  );
  return { candidates, otherPi: rex?.other_pi, canMove };
}
