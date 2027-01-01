import { fileURLToPath } from "node:url";
import { rexBlock } from "@dotfiles/pi-ui/rex";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const script = fileURLToPath(new URL("./host.lua", import.meta.url));

export default function rex(pi: ExtensionAPI) {
  let prompt: string | undefined;

  pi.on("session_start", async (_, ctx) => {
    const block = rexBlock(ctx);
    if (!block) {
      return;
    }
    const result = await pi.exec("rex", ["--autostart=false", "do", "-s", block, "-b", block, script, "--json"], {
      timeout: 2500,
    });
    if (result.code !== 0) {
      return;
    }
    const host: { id: string; label?: string } = JSON.parse(result.stdout);
    prompt = `You're running in a Rex terminal.
Host: ${host.label ?? "remote"}
Host ID: ${host.id}

Name the Rex session as part of handling the first request that identifies the work.
Run \`rex session rename <label>\` without waiting for the user to ask and before
loading the Rex skill. Use two to four lowercase words joined by hyphens, such as
\`fix-login-redirect\`. Name the task or project. Keep the existing label if it
already describes the same work.`;
  });

  pi.on("before_agent_start", ({ systemPromptOptions }) => {
    if (prompt) {
      systemPromptOptions.sections.rex = prompt;
    }
  });
}
