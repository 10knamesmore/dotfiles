import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { PythonSession, type PythonToolDetails } from "./session.js";
import { toolView } from "@dotfiles/pi-ui/tool-view";
import { executionText, pythonView } from "./render.js";
import { readPythonEnvironment } from "@dotfiles/pi-config/python-environment";
import { McpDiscovery } from "./mcp.js";
import { getPluginResources } from "../../../codex-plugins/index.ts";
import { identityOf, registerPeerCommand } from "../../session/sessions/role.js";
import { describePythonEnvironment } from "./environment.js";
import { currentNeovim } from "../../session/neovim/api.js";
import { serverMenu } from "./mcp-inspector/catalog.js";
import { inspectMcp } from "./mcp-inspector/view.js";

const Parameters = Type.Object(
  {
    code: Type.String({
      minLength: 1,
      description: "Complete Python code to execute. Use print() to display values.",
    }),
    cwd: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "Working directory for this call only. Omit to use the session directory; relative paths resolve from it.",
      }),
    ),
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
  "Execute Python code in a repl environment. Variables, functions, and imports survive calls. Call summarize() to inspect retained objects. Runs in cwd for this call, defaulting to the session directory; Working directory changes are restored after each call. Host environment variables are inherited unchanged; stdin is unavailable.use display_image(image) to display image; accepts a file path, encoded image bytes, or an image object.";

/** Register one persistent Python environment per live Pi session, including independent subagent sessions. */
export async function registerPython(pi: ExtensionAPI): Promise<void> {
  const environment = await readPythonEnvironment();
  const resources = await getPluginResources(pi);
  const { servers } = resources;
  const serverPurposes = Object.entries(servers).map(([alias, config]) => ({ alias, purpose: config.description }));
  pi.on("resources_discover", (_event, ctx) => ({
    skillPaths: [
      TERMINAL_USE_SKILL,
      BROWSER_USE_SKILL,
      COMPUTER_USE_SKILL,
      PI_USE_SKILL,
      ...(identityOf(ctx.sessionManager)?.kind === "subagent" ? [] : [NVIM_USE_SKILL]),
    ],
  }));

  let session: PythonSession | undefined;

  registerPeerCommand(pi, "mcp", {
    description: "查看当前 Python MCP 连接、server 和工具的完整协议定义",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") return ctx.ui.notify("/mcp 需要交互式终端", "info");
      await inspectMcp(
        ctx,
        () => serverMenu(resources.configuredServers, session?.mcp),
        pi.getSettings().externalEditor,
      );
    },
  });

  const createSession = (ctx: ExtensionContext): PythonSession => {
    const mcp = new McpDiscovery(servers, ctx);
    const runtime = new PythonSession(ctx, notifyEnvironmentCleared, mcp);
    if (mcp.configured) runtime.start();
    return runtime;
  };

  pi.on("session_start", (_event, ctx) => {
    session = createSession(ctx);
    if (hasPythonHistory(ctx)) notifyEnvironmentCleared();
  });
  pi.on("session_shutdown", async () => {
    await session?.close();
    session = undefined;
  });
  pi.on("session_tree", async (event, ctx) => {
    if (event.newLeafId === event.oldLeafId) return;
    const hadEnvironment = session?.available;
    await session?.close();
    session = createSession(ctx);
    if (hadEnvironment || hasPythonHistory(ctx)) notifyEnvironmentCleared();
  });
  pi.on("tool_result", (event) => {
    if (event.toolName !== PYTHON_TOOL_NAME) return;
    const details = event.details as PythonToolDetails | undefined;
    if (details) return { isError: details.outcome !== "completed" };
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
      if (!params.code.trim()) throw new Error("code must not be blank.");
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
      const cwd = resolve(ctx.cwd, params.cwd ?? ".");
      const result = await runtime.execute(
        params.code,
        params.timeout ?? 60,
        callId,
        cwd,
        currentNeovim(pi),
        signal,
        () => {
          onUpdate?.({
            content: [{ type: "text", text: "Running Python…" }],
            details: undefined,
          });
        },
      );
      return {
        content: [{ type: "text", text: executionText(result) }, ...result.images],
        details: result.details,
      };
    },
    ...toolView(pi, pythonView, { images: true }),
  };
  pi.registerTool(tool);

  function notifyEnvironmentCleared(): void {
    // Use the live message queue so the active tool loop and saved history receive the same notice.
    pi.sendMessage(
      {
        customType: "python-environment",
        content: EMPTY_ENVIRONMENT_NOTICE,
        display: false,
      },
      { deliverAs: "steer" },
    );
  }
}

export default registerPython;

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
      )
        return true;
    }
    entry = entry.parentId ? sessionManager.getEntry(entry.parentId) : undefined;
  }
  return false;
}
