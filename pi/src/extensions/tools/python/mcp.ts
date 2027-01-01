import type { McpServers } from "@dotfiles/pi-config";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { stripVTControlCharacters } from "node:util";

const WIDGET = "python-mcp";
export const phases = {
  starting: "正在启动 Python worker",
  connecting: "正在连接",
  auth: "等待浏览器 OAuth 授权",
  listing: "正在获取工具列表",
  ready: "已就绪",
  failed: "失败",
};
export type JsonValue = string | number | boolean | null | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}
export interface ToolPage extends JsonObject {
  tools: (JsonObject & { name: string })[];
}
export interface McpStatus {
  type: "mcp_status";
  server: string;
  phase: keyof typeof phases;
  count?: number;
  error?: string;
  protocolVersion?: string;
  handshake?: { method: string; result: JsonObject };
  pages?: ToolPage[];
  excluded?: string[];
}

export function isMcpStatus(value: Record<string, unknown>): boolean {
  return (
    value.type === "mcp_status" &&
    typeof value.server === "string" &&
    typeof value.phase === "string" &&
    Object.hasOwn(phases, value.phase) &&
    (value.phase !== "ready" || Number.isSafeInteger(value.count)) &&
    (value.phase !== "failed" || typeof value.error === "string")
  );
}

export function singleLine(value: string): string {
  return stripVTControlCharacters(value)
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim();
}

export class McpDiscovery {
  private rows = new Map<string, McpStatus>();
  private hide?: NodeJS.Timeout;
  constructor(
    readonly servers: McpServers,
    private ctx: ExtensionContext,
  ) {}

  get configured(): boolean {
    return Object.keys(this.servers).length > 0;
  }

  get inspected(): boolean {
    return this.ctx.mode === "tui";
  }

  status(server: string) {
    return this.rows.get(server);
  }

  reset(error?: string): void {
    this.rows = new Map(
      Object.keys(this.servers).map((server) => [
        server,
        {
          type: "mcp_status",
          server,
          phase: error ? "failed" : "starting",
          error,
        },
      ]),
    );
    this.render();
  }

  update(status: McpStatus): void {
    if (!Object.hasOwn(this.servers, status.server)) {
      return;
    }
    const previous = this.rows.get(status.server);
    this.rows.set(
      status.server,
      status.phase === "connecting"
        ? status
        : {
            ...status,
            handshake: status.handshake ?? previous?.handshake,
            protocolVersion: status.protocolVersion ?? previous?.protocolVersion,
            pages: status.pages ?? previous?.pages,
            excluded: status.excluded ?? previous?.excluded,
          },
    );
    this.render();
  }

  private render(): void {
    if (!this.configured || this.ctx.mode !== "tui") {
      return;
    }
    clearTimeout(this.hide);
    const rows = [...this.rows.values()];
    const ready = rows.filter((r) => r.phase === "ready");
    const tools = ready.reduce((sum, r) => sum + r.count!, 0);
    const lines = [`MCP · ${ready.length}/${rows.length} 就绪 · ${tools} 个工具`];
    if (ready.length < rows.length) {
      for (const row of rows) {
        const transport = "command" in this.servers[row.server]! ? "stdio" : "HTTP";
        let detail = "";
        if (row.error) {
          detail = ` · ${singleLine(row.error)}`;
        } else if (row.count !== undefined) {
          detail = ` · ${row.count} 个工具`;
        }
        lines.push(`  ${singleLine(row.server)}  ${transport}  ${phases[row.phase]}${detail}`);
      }
    }
    this.ctx.ui.setWidget(WIDGET, lines);
    if (rows.every((r) => ["ready", "failed", "auth"].includes(r.phase))) {
      this.hide = setTimeout(() => this.ctx.ui.setWidget(WIDGET, undefined), 5000);
      this.hide.unref();
    }
  }

  close(): void {
    clearTimeout(this.hide);
    if (this.configured && this.ctx.mode === "tui") {
      this.ctx.ui.setWidget(WIDGET, undefined);
    }
  }
}
