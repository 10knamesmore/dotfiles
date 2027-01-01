import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getPluginResources } from "../../../codex-plugins/index.ts";

export default async function (pi: ExtensionAPI) {
  const { plugins, errors } = await getPluginResources(pi);
  if (errors.length) {
    pi.on("session_start", (_event, ctx) => {
      ctx.ui.notify(errors.join("\n"), "error");
    });
  }
  if (!plugins.length) {
    return;
  }
  pi.on("resources_discover", () => ({ skillPaths: plugins.flatMap((plugin) => plugin.skillPaths) }));
  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    options.sections.plugins = JSON.stringify(
      plugins.map((plugin) => ({
        name: plugin.name,
        description: plugin.description,
        userDescription: plugin.userDescription,
        skills: options.skills
          .filter(
            (skill) =>
              !skill.disableModelInvocation &&
              plugin.skillPaths.some((path) => skill.filePath === path || skill.filePath.startsWith(`${path}/`)),
          )
          .map((skill) => skill.name),
        mcpServers: Object.keys(plugin.servers),
      })),
    );
  });
}
