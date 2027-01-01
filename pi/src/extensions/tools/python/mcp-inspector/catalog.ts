import { getPersonalConfigPath } from "@dotfiles/pi-config";
import { isRawNumber } from "@dotfiles/pi-ui/inspector/json";
import type { MarkdownCell, ReportSection } from "@dotfiles/pi-ui/inspector/report";
import type { ConfiguredServer } from "../../../../codex-plugins/index.ts";
import { phases, singleLine, type JsonValue, type JsonObject, type McpDiscovery } from "../mcp.js";

export interface Document {
  title: string;
  sections: () => ReportSection[];
  json?: JsonObject;
}

export interface Menu {
  title: string;
  summary?: string;
  empty: string;
  entries: Entry[];
}

interface Entry {
  group: string;
  label: string;
  detail: string | MarkdownCell;
  open: () => Menu | Document;
}

function object(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !isRawNumber(value);
}

function fieldText(value: JsonValue): string {
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value, null, 2);
}

function fields(title: string, data: JsonObject, descriptionKey = "description"): ReportSection {
  return {
    title,
    columns: [
      { heading: "字段", weight: 1 },
      { heading: "值", weight: 3 },
    ],
    rows: Object.entries(data).map(([key, value]) => [
      key,
      key === descriptionKey && typeof value === "string" ? { markdown: value } : fieldText(value),
    ]),
    note: Object.keys(data).length ? undefined : "{}",
  };
}

function metadataSections(title: string, data: JsonObject): ReportSection[] {
  const entries = Object.entries(data);
  const scalars = entries.filter(([, value]) => !object(value));
  return [
    ...(scalars.length || !entries.length ? [fields(title, Object.fromEntries(scalars))] : []),
    ...entries.flatMap(([key, value]) => {
      if (!object(value)) {
        return [];
      }
      if (key === "_meta" && object(value["io.modelcontextprotocol/serverInfo"])) {
        return metadataSections(key, value);
      }
      return [fields(key, value)];
    }),
  ];
}

function toolReport(tool: JsonObject): ReportSection[] {
  const { inputSchema, outputSchema, ...metadata } = tool;
  const sections = metadataSections("工具定义", metadata);
  for (const [key, schema] of Object.entries({ inputSchema, outputSchema })) {
    if (schema === undefined) {
      continue;
    }
    if (!object(schema) || !object(schema.properties)) {
      sections.push(fields(key, object(schema) ? schema : { [key]: schema }));
      continue;
    }
    const { properties, ...constraints } = schema;
    sections.push(fields(key, constraints));
    sections.push({
      title: `${key}.properties`,
      columns: [
        { heading: "参数", weight: 2 },
        { heading: "类型", weight: 1 },
        { heading: "必填", weight: 1 },
        { heading: "定义", weight: 5 },
      ],
      rows: Object.entries(properties as JsonObject).map(([name, definition]) => {
        const { type, description, ...rest } = object(definition) ? definition : {};
        if (description !== undefined && typeof description !== "string") {
          rest.description = description;
        }
        const constraints = object(definition)
          ? Object.entries(rest)
              .map(([k, v]) => `${k}: ${fieldText(v)}`)
              .join("\n")
          : fieldText(definition);
        return [
          name,
          type === undefined ? "—" : fieldText(type),
          Array.isArray(schema.required) && schema.required.includes(name) ? "是" : "否",
          typeof description === "string" ? { markdown: description, trailingText: constraints } : constraints,
        ];
      }),
    });
  }
  return sections;
}

export function serverMenu(servers: ReadonlyMap<string, ConfiguredServer>, discovery: McpDiscovery | undefined): Menu {
  const configPath = getPersonalConfigPath();
  const entries = [...servers].map(([alias, { config, source }]): Entry => {
    const status = discovery?.status(alias);
    let phase = "尚未启动";
    if (config.enabled === false) {
      phase = "已禁用";
    } else if (status) {
      phase = phases[status.phase];
    }
    const transport = "command" in config ? "stdio" : "HTTP";
    const origin = source.kind === "personal" ? "个人配置" : `插件 ${source.name}`;
    const detail = [phase, transport, status?.count !== undefined && `${status.count} 个工具`, origin]
      .filter(Boolean)
      .join(" · ");
    return {
      group: status?.phase === "ready" ? "已连接" : "未就绪",
      label: alias,
      detail,
      open: () => {
        const connection: JsonObject = { 别名: alias, 状态: phase, 传输: transport, 配置来源: origin };
        if (source.kind === "personal") {
          connection["配置位置"] = `${configPath} › mcpServers › ${alias}`;
          if (source.overrides.length) {
            connection["覆盖插件声明"] = source.overrides.join(", ");
          }
        }
        if ("command" in config) {
          connection["程序"] = config.command;
        } else if (URL.canParse(config.url)) {
          const url = new URL(config.url);
          connection["HTTP 地址（主机与路径）"] = url.origin + url.pathname;
        }
        if (config.description) {
          connection["配置说明"] = config.description;
        }
        if (status?.error) {
          connection["错误"] = status.error;
        }
        if (status?.protocolVersion) {
          connection["协商协议版本"] = status.protocolVersion;
        }
        const handshake = status?.handshake;
        const document: Document = {
          title: `${alias} › Server 信息`,
          json: handshake?.result,
          sections: () => [
            fields("连接", connection, "配置说明"),
            ...(handshake ? metadataSections(handshake.method, handshake.result) : []),
          ],
        };
        const pages = status?.pages ?? [];
        const excluded = new Set(status?.excluded);
        return {
          title: `MCP › ${alias}`,
          summary: status?.error ? `${detail} · ${singleLine(status.error)}` : detail,
          empty: "没有匹配项",
          entries: [
            { group: "Server", label: "Server 信息", detail: handshake?.method ?? phase, open: () => document },
            ...pages.flatMap((page) =>
              page.tools.map((tool): Entry => {
                let group = "Tool";
                if (excluded.has(tool.name)) {
                  group = "SDK 未加载";
                } else if (status?.phase === "failed") {
                  group = "上次发现";
                }
                return {
                  group,
                  label: tool.name,
                  detail: typeof tool.description === "string" ? { markdown: tool.description } : "",
                  open: () => ({ title: `${alias} › ${tool.name}`, sections: () => toolReport(tool), json: tool }),
                };
              }),
            ),
            ...pages.map((page, i): Entry => ({
              group: "响应",
              label: `tools/list · 第 ${i + 1} 页`,
              detail: `${page.tools.length} 个工具`,
              open: () => ({
                title: `${alias} › tools/list › ${i + 1}`,
                sections: () => {
                  const { tools, ...metadata } = page;
                  return [
                    fields("分页响应", metadata),
                    { title: "tools", columns: [{ heading: "工具名", weight: 1 }], rows: tools.map((t) => [t.name]) },
                  ];
                },
                json: page,
              }),
            })),
          ],
        };
      },
    };
  });
  entries.sort((a, b) => Number(b.group === "已连接") - Number(a.group === "已连接") || a.label.localeCompare(b.label));
  return {
    title: "MCP servers",
    entries,
    empty: `暂无 MCP server。配置位置：${configPath}（mcpServers 或 codexPlugins）。`,
  };
}
