import { existsSync } from "node:fs";
import { join } from "node:path";
import type { McpServers } from "@dotfiles/pi-config";
import { packagePath, readJson } from "./source.ts";

export interface Plugin {
  name: string;
  description?: string;
  skillPaths: string[];
  servers: McpServers;
}

interface ServerDeclaration {
  type?: string;
  description?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  http_headers?: Record<string, string>;
  scopes?: string[];
  oauth_resource?: string;
  oauth?: { client_id?: string; client_secret?: string; callback_port?: number };
  extensions?: { "com.openai"?: { auth?: { type: string; baseScopes?: string[]; client?: { clientId?: string } } } };
}

function serverConfig(root: string, server: ServerDeclaration): McpServers[string] {
  const expand = (value: string) => value.replace(/\$\{(?:CODEX_|CLAUDE_)?PLUGIN_ROOT\}/g, () => root);
  const { description } = server;
  if (server.command && (!server.type || server.type === "stdio")) {
    return {
      command: expand(server.command),
      cwd: server.cwd ? packagePath(root, expand(server.cwd)) : root,
      args: server.args?.map(expand),
      env: Object.fromEntries(Object.entries(server.env ?? {}).map(([key, value]) => [key, expand(value)])),
      description,
    };
  }
  if (server.url && (!server.type || ["http", "streamable-http"].includes(server.type))) {
    const auth = server.extensions?.["com.openai"]?.auth;
    const oauth =
      server.oauth || server.oauth_resource || server.scopes || auth?.type === "oauth" || auth?.type === "mixed";
    return {
      url: server.url,
      headers: server.headers ?? server.http_headers,
      description,
      oauth: oauth
        ? {
            scopes: server.scopes ?? auth?.baseScopes,
            clientId: server.oauth?.client_id ?? auth?.client?.clientId,
            clientSecret: server.oauth?.client_secret,
            callbackPort: server.oauth?.callback_port,
          }
        : undefined,
    };
  }
  throw new Error(`Unsupported MCP transport: ${server.type ?? "missing command or url"}`);
}

export async function readPlugin(root: string, errors: string[]): Promise<Plugin> {
  const portable = existsSync(join(root, "plugin.json"));
  const manifest = await readJson(join(root, portable ? "plugin.json" : ".codex-plugin/plugin.json"));
  if (typeof manifest.name !== "string" || !manifest.name) {
    throw new Error(`Missing plugin name in ${root}`);
  }
  const skills = (!portable && manifest.skills) || (existsSync(join(root, "skills")) ? "./skills" : []);
  const skillPaths = (Array.isArray(skills) ? skills : [skills]).map((path) => packagePath(root, path));
  const servers: McpServers = Object.create(null);
  const defaultMcp = portable ? "mcp.json" : ".mcp.json";
  const source = (!portable && manifest.mcpServers) || (existsSync(join(root, defaultMcp)) && defaultMcp);
  if (source) {
    try {
      const declarations = typeof source === "string" ? await readJson(packagePath(root, source)) : source;
      const entries = declarations.mcpServers ?? declarations;
      for (const [alias, server] of Object.entries<ServerDeclaration>(entries)) {
        try {
          servers[alias] = serverConfig(root, server);
        } catch (error) {
          errors.push(`${manifest.name}/${alias}: ${error}`);
        }
      }
    } catch (error) {
      errors.push(`${manifest.name}: ${error}`);
    }
  }
  return { name: manifest.name, description: manifest.description, skillPaths, servers };
}
