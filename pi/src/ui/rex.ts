import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { run } from "./picker/process.ts";

export function rexBlock(ctx: ExtensionContext) {
  return ctx.mode === "tui" ? process.env.REX_BLOCK : undefined;
}

interface Pane {
  session_id: string;
  block: { window_id: string; owner?: string | null };
}

export async function jumpToRexBlock(block: string, signal: AbortSignal) {
  const rex = (...args: string[]) => run("rex", ["--autostart=false", ...args], signal);
  const inspect = async (id: string): Promise<Pane> =>
    JSON.parse(await rex("block", "inspect", "-s", id, id, "--json"));
  const source = process.env.REX_BLOCK;
  const target = await inspect(block);
  const current = source ? await inspect(source) : undefined;
  const switchSession = current?.session_id !== target.session_id;
  let client = process.env.REX_CLIENT || current?.block.owner;
  if (switchSession && !client) {
    const { clients }: { clients: { client_id: string; info?: { kind?: string } }[] } = JSON.parse(
      await rex("client", "ls", ...(source ? ["-s", source] : []), "--json"),
    );
    const apps = clients.filter((item) => item.info?.kind === "app");
    if (apps.length !== 1) {
      throw new Error("无法确定当前 Rex 客户端，请设置 REX_CLIENT");
    }
    client = apps[0]!.client_id;
  }
  await rex("block", "focus", "-s", block, block);
  if (switchSession && client) {
    await rex(
      "-C",
      client,
      "do",
      "session.select",
      `session_id=${target.session_id}`,
      `window_id=${target.block.window_id}`,
    );
  }
}
