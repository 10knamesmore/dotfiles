import type { McpServers } from "@dotfiles/pi-config";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { stripVTControlCharacters } from "node:util";

const WIDGET = "python-mcp";
const phases = {
  starting: "正在启动 Python worker",
  connecting: "正在连接",
  auth: "等待浏览器 OAuth 授权",
  listing: "正在获取工具列表",
  ready: "已就绪",
  failed: "失败",
};
export interface McpStatus {
  type: "mcp_status";
  server: string;
  phase: keyof typeof phases;
  count?: number;
  error?: string;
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

function singleLine(value: string): string {
  return stripVTControlCharacters(value)
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim();
}

/** Displays one worker's discovery progress until its startup widget expires. */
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
    if (!Object.hasOwn(this.servers, status.server)) return;
    this.rows.set(status.server, status);
    this.render();
  }

  private render(): void {
    if (!this.configured || this.ctx.mode !== "tui") return;
    clearTimeout(this.hide);
    const rows = [...this.rows.values()];
    const ready = rows.filter((r) => r.phase === "ready");
    const tools = ready.reduce((sum, r) => sum + r.count!, 0);
    const lines = [`MCP · ${ready.length}/${rows.length} 就绪 · ${tools} 个工具`];
    if (ready.length < rows.length) {
      for (const row of rows) {
        const transport = "command" in this.servers[row.server]! ? "stdio" : "HTTP";
        const detail = row.error
          ? ` · ${singleLine(row.error)}`
          : row.count !== undefined
            ? ` · ${row.count} 个工具`
            : "";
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
    if (this.configured && this.ctx.mode === "tui") this.ctx.ui.setWidget(WIDGET, undefined);
  }
}
