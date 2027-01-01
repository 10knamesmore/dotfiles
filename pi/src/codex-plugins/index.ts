import { readPersonalConfig, type McpServers } from "@dotfiles/pi-config";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readPlugin, type Plugin } from "./manifest.ts";
import { pluginRoot } from "./source.ts";

export interface ConfiguredServer {
  config: McpServers[string];
  source: { kind: "plugin"; name: string } | { kind: "personal"; overrides: string[] };
}

async function loadPlugins() {
  const config = readPersonalConfig();
  const plugins: (Plugin & { userDescription?: string })[] = [];
  const configuredServers = new Map<string, ConfiguredServer>();
  for (const [alias, server] of Object.entries(config.mcpServers)) {
    configuredServers.set(alias, { config: server, source: { kind: "personal", overrides: [] } });
  }
  const errors: string[] = [];
  for (const entry of config.codexPlugins) {
    if (entry.enabled === false) {
      continue;
    }
    try {
      const plugin = await readPlugin(await pluginRoot(entry), errors);
      for (const [alias, server] of Object.entries(plugin.servers)) {
        const existing = configuredServers.get(alias);
        if (existing?.source.kind === "personal") {
          existing.source.overrides.push(plugin.name);
          if (existing.config.enabled === false) {
            delete plugin.servers[alias];
          }
        } else if (existing) {
          delete plugin.servers[alias];
          errors.push(`${plugin.name}: MCP server alias already in use: ${alias}`);
        } else {
          configuredServers.set(alias, { config: server, source: { kind: "plugin", name: plugin.name } });
        }
      }
      plugins.push({ ...plugin, userDescription: entry.description });
    } catch (error) {
      errors.push(`${"source" in entry ? entry.source : `${entry.plugin} @ ${entry.marketplace}`}: ${error}`);
    }
  }
  const servers: McpServers = Object.fromEntries(
    [...configuredServers]
      .filter(([, server]) => server.config.enabled !== false)
      .map(([alias, { config }]) => [alias, config]),
  );
  return { plugins, servers, configuredServers, errors };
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
      if (typeof receive === "function") {
        receive(resources);
      }
    });
  }
  return resources;
}
