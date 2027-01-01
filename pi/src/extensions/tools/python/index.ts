import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { PythonSession, type PythonToolDetails } from "./session.ts";
import { HeadlessTerminals } from "./terminals.ts";
import { registerTerminalPanel } from "./terminal-panel.ts";
import { toolView } from "@dotfiles/pi-ui/tool-view";
import { executionText, pythonView } from "./render.ts";
import { readPythonEnvironment } from "@dotfiles/pi-config/python-environment";
import { McpDiscovery } from "./mcp.ts";
import { getPluginResources } from "../../../codex-plugins/index.ts";
import { registerPeerCommand } from "../../session/sessions/role.ts";
import { describePythonEnvironment } from "./environment.ts";
import { currentNeovimId } from "../../session/neovim/api.ts";
import { serverMenu } from "./mcp-inspector/catalog.ts";
import { inspectMcp } from "./mcp-inspector/view.ts";

const Parameters = Type.Object(
  {
    code: Type.String({
      minLength: 1,
      description: "Complete Python code to execute. Use print() to display values.",
    }),
    timeout: Type.Optional(
      Type.Number({
        exclusiveMinimum: 0,
        maximum: 2_147_483_647 / 1000,
        description: "Execution timeout in seconds (default: 60)",
      }),
    ),
  },
  { additionalProperties: false },
);

const PYTHON_TOOL_NAME = "python_repl";

const EMPTY_ENVIRONMENT_NOTICE =
  "The previous Python environment was cleared; its variables, functions, and imports were lost. Python calls executed after that reset use a new environment. Earlier tool results are history only and do not restore lost state; reinitialize any data you still need from before the reset.";

const TERMINAL_USE_SKILL = fileURLToPath(
  new URL("./packages/terminal-use/skills/terminal-use/SKILL.md", import.meta.url),
);
const computerUsePackage = process.platform === "darwin" ? "computer-use-macos" : "computer-use";
const COMPUTER_USE_SKILL = fileURLToPath(
  new URL(`./packages/${computerUsePackage}/skills/computer-use/SKILL.md`, import.meta.url),
);
const BROWSER_USE_SKILL = fileURLToPath(new URL("./packages/browser-use/skills/browser-use/SKILL.md", import.meta.url));
const NVIM_USE_SKILL = fileURLToPath(new URL("./packages/nvim-use/skills/nvim-use/SKILL.md", import.meta.url));
const PI_USE_SKILL = fileURLToPath(new URL("./packages/pi-use/skills/pi-use/SKILL.md", import.meta.url));

const TOOL_DESCRIPTION =
  "Execute Python code in a REPL. Variables, functions, and imports survive calls. Call summarize() to inspect retained objects. Each call starts in the session directory. Working directory changes last only for that call. Host environment variables are inherited unchanged; stdin is unavailable. Use display_image(image) to display an image from a file path, encoded bytes, or an image object.";

/** Register one persistent Python environment per live Pi session, including independent subagent sessions. */
export async function registerPython(pi: ExtensionAPI): Promise<void> {
  const environment = await readPythonEnvironment();
  const resources = await getPluginResources(pi);
  const { servers } = resources;
  const serverPurposes = Object.entries(servers).map(([alias, config]) => ({ alias, purpose: config.description }));
  pi.on("resources_discover", () => ({
    skillPaths: [TERMINAL_USE_SKILL, BROWSER_USE_SKILL, COMPUTER_USE_SKILL, PI_USE_SKILL, NVIM_USE_SKILL],
  }));

  let session: PythonSession | undefined;
  const terminals = new HeadlessTerminals();
  registerTerminalPanel(pi, terminals);

  registerPeerCommand(pi, "mcp", {
    description: "查看当前 Python MCP 连接、server 和工具的完整协议定义",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        return ctx.ui.notify("/mcp 需要交互式终端", "info");
      }
      await inspectMcp(
        ctx,
        () => serverMenu(resources.configuredServers, session?.mcp),
        pi.getSettings().externalEditor,
      );
    },
  });

  const createSession = (ctx: ExtensionContext): PythonSession => {
    const mcp = new McpDiscovery(servers, ctx);
    const runtime = new PythonSession(ctx, notifyEnvironmentCleared, mcp, terminals);
    if (mcp.configured) {
      runtime.start();
    }
    return runtime;
  };

  pi.on("session_start", (_event, ctx) => {
    session = createSession(ctx);
    if (hasPythonHistory(ctx)) {
      notifyEnvironmentCleared();
    }
  });
  pi.on("session_shutdown", async () => {
    await session?.close();
    terminals.close();
    session = undefined;
  });
  pi.on("session_tree", ({ oldLeafId, newLeafId }, ctx) => {
    if (oldLeafId === newLeafId) {
      return;
    }
    // A shared latest result means neither path since the fork contains another Python result.
    if (latestPythonResultId(ctx, oldLeafId) === latestPythonResultId(ctx, newLeafId)) {
      return;
    }

    sendEnvironmentNotice(
      `Tree navigation from ${oldLeafId ?? "the root"} to ${newLeafId ?? "the root"} crossed Python calls. ` +
        "Navigation keeps the live REPL without undoing or replaying calls, so its state may differ from this branch's history. " +
        'If relevant, use pi_use.current().tool_calls(name="python_repl", leaf=...) with a leaf ID above to review calls. ' +
        "Use summarize() and inspect individual objects to verify live state before relying on it.",
    );
  });
  pi.on("tool_result", (event) => {
    if (event.toolName !== PYTHON_TOOL_NAME) {
      return;
    }
    const details = event.details as PythonToolDetails | undefined;
    if (details) {
      return { isError: details.outcome !== "completed" };
    }
    return undefined;
  });

  const tool: ToolDefinition<typeof Parameters, PythonToolDetails | undefined> = {
    name: PYTHON_TOOL_NAME,
    label: "Python",
    description: `${TOOL_DESCRIPTION}\n\n${describePythonEnvironment(environment)}`,
    promptSnippet: "Run Python calculations and data analysis with variables preserved across calls",
    promptGuidelines: [
      "Use python_repl for Python calculations and structured data analysis. Reuse variables from earlier python_repl calls",
      "Prefer python_repl over running Python through bash, including heredoc scripts and python -c. ",
      ...(serverPurposes.length
        ? [
            `In python_repl, import pi_mcp as mcp. mcp.server_info(server) returns server metadata and instructions. mcp.list_tools(server) returns all tool definitions for that server. mcp.search(query, server=alias, limit=5) returns {matches, errors}; omit server to search all. mcp.describe(server, tool) returns the tool definition; mcp.call(server, tool, args) returns its result. The same methods on mcp.aio are awaitable. Configured servers: ${JSON.stringify(serverPurposes)}`,
          ]
        : []),
    ],
    parameters: Parameters,
    executionMode: "sequential",
    async execute(callId, params, signal, onUpdate, ctx) {
      if (!params.code.trim()) {
        throw new Error("code must not be blank.");
      }
      const runtime = (session ??= createSession(ctx));
      onUpdate?.({
        content: [
          {
            type: "text",
            text: runtime.available ? "Preparing Python execution…" : "Starting Python with uv…",
          },
        ],
        details: undefined,
      });
      const instanceId = currentNeovimId(pi);
      const result = await runtime.execute(params.code, params.timeout ?? 60, callId, instanceId, signal, () => {
        onUpdate?.({
          content: [{ type: "text", text: "Running Python…" }],
          details: undefined,
        });
      });
      return {
        content: [{ type: "text", text: executionText(result) }, ...result.images],
        details: result.details,
      };
    },
    ...toolView(pi, pythonView, { images: true }),
  };
  pi.registerTool(tool);

  function notifyEnvironmentCleared(): void {
    sendEnvironmentNotice(EMPTY_ENVIRONMENT_NOTICE);
  }

  function sendEnvironmentNotice(content: string): void {
    // Use the live message queue so the active tool loop and saved history receive the same notice.
    pi.sendMessage(
      {
        customType: "python-environment",
        content,
        display: false,
      },
      { deliverAs: "steer" },
    );
  }
}

export default registerPython;

function latestPythonResultId(ctx: ExtensionContext, leafId: string | null): string | undefined {
  const { sessionManager } = ctx;
  let entry = leafId ? sessionManager.getEntry(leafId) : undefined;
  while (entry) {
    if (
      entry.type === "message" &&
      entry.message.role === "toolResult" &&
      entry.message.toolName === PYTHON_TOOL_NAME
    ) {
      return entry.id;
    }
    entry = entry.parentId ? sessionManager.getEntry(entry.parentId) : undefined;
  }
  return undefined;
}

function hasPythonHistory(ctx: ExtensionContext): boolean {
  const { sessionManager } = ctx;
  // Walk backwards so a recent Python call can be found without building the full branch.
  let entry = sessionManager.getLeafEntry();
  while (entry) {
    if (entry.type === "message") {
      const message = entry.message;
      if (
        (message.role === "toolResult" && message.toolName === PYTHON_TOOL_NAME) ||
        (message.role === "assistant" &&
          message.content.some((part) => part.type === "toolCall" && part.name === PYTHON_TOOL_NAME))
      ) {
        return true;
      }
    }
    entry = entry.parentId ? sessionManager.getEntry(entry.parentId) : undefined;
  }
  return false;
}
