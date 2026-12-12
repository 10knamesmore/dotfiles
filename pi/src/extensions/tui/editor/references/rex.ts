import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { paletteColors as colors } from "@dotfiles/pi-ui/palette";
import { formatFooterCwd } from "@dotfiles/pi-ui/status-format";
import { tint } from "./highlight.js";
import { label, run } from "./process.js";
import type { Candidate, Provider, Preview } from "./types.js";

const script = fileURLToPath(new URL("./rex.lua", import.meta.url));

interface Pane {
  id: string;
  index: number;
  tab: string;
  pane: string;
  host: string;
  hostLabel?: string;
  program?: string;
  pid?: number;
  cwd?: string;
  home?: string;
  exit?: number;
  screen?: string;
}

interface Layout {
  source: { tab: number; host: string };
  panes: Pane[];
}

async function query<T>(source: string, signal: AbortSignal, target?: string): Promise<T> {
  const params = JSON.stringify({ source, target });
  const args = ["do", "--autostart=false", "-s", source, "-b", source, script, "--args", params, "--json"];
  return JSON.parse(await run("rex", args, signal));
}

function candidate(source: string, localHost: string, pane: Pane): Candidate {
  const tab = label(pane.tab);
  const name = label(pane.pane);
  const host = label(pane.hostLabel ?? (pane.host === localHost ? hostname() : pane.host));
  const status = pane.exit !== undefined ? `exit ${pane.exit}` : pane.pid ? "running" : "";
  const program = label(pane.program ?? status);
  const cwd = label(pane.cwd ?? "");
  const directory = formatFooterCwd(cwd, pane.home);
  const screen = pane.screen ?? "";
  return {
    provider: "rex",
    type: "pane",
    id: pane.id,
    name,
    detail: [tab, program, directory].filter(Boolean).join(" · "),
    columns: [tab, program, directory, screen, host],
    status,
    fields: [cwd, pane.host, String(pane.pid ?? ""), pane.id].filter(Boolean),
    async preview(signal): Promise<Preview> {
      const { text, bottom } = await query<Preview>(source, signal, pane.id);
      return {
        text,
        format: "vt",
        bottom,
        title: [tab, name, program, directory, host].filter(Boolean).join(" · "),
      };
    },
    insert: () => `Rex ${tab} / ${name}（${pane.id}）`,
  };
}

export function rexProvider(block: string): Provider {
  return {
    source: "rex",
    types: ["pane"],
    headers: ["Tab", "前台程序", "cwd", "屏幕", "主机"],
    highlight: { source: tint(colors.sky), columns: [undefined, { fg: colors.sky }] },
    async load(signal) {
      const { source, panes } = await query<Layout>(block, signal);
      // Rex encodes an empty Lua table as {}.
      return Object.values(panes)
        .sort((a, b) => Number(b.index === source.tab) - Number(a.index === source.tab))
        .map((pane) => candidate(block, source.host, pane));
    },
  };
}
