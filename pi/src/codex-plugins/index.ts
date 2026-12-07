import { readPersonalConfig, type McpServers } from "@dotfiles/pi-config";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readPlugin, type Plugin } from "./manifest.ts";
import { pluginRoot } from "./source.ts";

async function loadPlugins() {
  const config = readPersonalConfig();
  const plugins: (Plugin & { userDescription?: string })[] = [];
  const servers: McpServers = Object.create(null);
  const errors: string[] = [];
  for (const entry of config.codexPlugins) {
    if (entry.enabled === false) continue;
    try {
      const plugin = await readPlugin(await pluginRoot(entry), errors);
      for (const [alias, server] of Object.entries(plugin.servers)) {
        if (config.mcpServers[alias]?.enabled === false) {
          delete plugin.servers[alias];
        } else if (Object.hasOwn(servers, alias) && !Object.hasOwn(config.mcpServers, alias)) {
          delete plugin.servers[alias];
          errors.push(`${plugin.name}: MCP server alias already in use: ${alias}`);
        } else {
          servers[alias] = server;
        }
      }
      plugins.push({ ...plugin, userDescription: entry.description });
    } catch (error) {
      errors.push(`${"source" in entry ? entry.source : `${entry.plugin} @ ${entry.marketplace}`}: ${error}`);
    }
  }
  Object.assign(
    servers,
    Object.fromEntries(Object.entries(config.mcpServers).filter(([, server]) => server.enabled !== false)),
  );
  return { plugins, servers, errors };
}

// Each Pi extension has its own module loader. The event bus is shared for this load.
export function getPluginResources(pi: ExtensionAPI) {
  const channel = "dotfiles:codex-plugin-resources";
  let resources: ReturnType<typeof loadPlugins> | undefined;
  pi.events.emit(channel, (loaded: ReturnType<typeof loadPlugins>) => {
    resources = loaded;
  });
  if (!resources) {
    resources = loadPlugins();
    pi.events.on(channel, (receive) => {
      if (typeof receive === "function") receive(resources);
    });
  }
  return resources;
}
