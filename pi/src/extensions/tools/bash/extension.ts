/** Extends Pi's bash tool with session-owned background jobs and one-shot foreground sudo. */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { constants, homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  type AgentToolResult,
  type BashOperations,
  type BashToolDetails,
  CONFIG_DIR_NAME,
  createBashToolDefinition,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  getShellConfig,
} from "@earendil-works/pi-coding-agent";
import { FileLink, Row, Source, Stack, Text } from "@dotfiles/pi-ui/components";
import { sanitizeFooterText } from "@dotfiles/pi-ui/status-format";
import { messageView, toolDuration, toolView } from "@dotfiles/pi-ui/tool-view";
import { bashName, bashView } from "#bash-view";
import { Type } from "typebox";
import { initialTerminalSize } from "./browser.ts";
import {
  createBackgroundSession,
  publishProcesses,
  type BashResultDetails,
  type BackgroundExit,
  type BackgroundProcess,
  type BackgroundSession,
  type BackgroundStart,
} from "./model.ts";
import { BackgroundTerminal } from "./terminal.ts";
import { registerBackgroundUi } from "./ui.ts";
import { sudoBashOperations, SudoDenied } from "./sudo.ts";

const DEFAULT_FOREGROUND_TIMEOUT_SECONDS = 120;
const BACKGROUND_EXIT_MESSAGE = "bash-background:exit";

/** Pi keeps its bash parameter schema private. */
const bashSchema = Type.Object({
  command: Type.String({ description: "Shell command to execute" }),
  timeout: Type.Optional(
    Type.Number({
      description: `Timeout in seconds. Foreground commands default to ${DEFAULT_FOREGROUND_TIMEOUT_SECONDS} seconds; Background commands have no default timeout; `,
    }),
  ),
  background: Type.Optional(
    Type.Boolean({
      description:
        "Run in a read-only terminal and return the pid and plain-text log path immediately. An exit notification follows.",
    }),
  ),
  sudo: Type.Optional(
    Type.Boolean({
      description:
        "Request approval to run this entire command once as root using /bin/bash. Supply the command without sudo.",
    }),
  ),
});

type BackgroundExitMessage = BackgroundStart & Omit<BackgroundExit, "endedAt">;

// renderResult only receives content and details. Keep the distinction between the
// shell's empty-output placeholder and a program that actually printed "(no output)".
function withOutputInfo(
  result: AgentToolResult<BashToolDetails | undefined>,
): AgentToolResult<BashResultDetails | undefined> {
  const data = result.structuredContent;
  if (!data || typeof data !== "object" || !("output" in data)) {
    return result;
  }
  const details: BashResultDetails = { ...result.details, emptyOutput: data.output === "" };
  if ("exit_code" in data && typeof data.exit_code === "number" && data.exit_code !== 0) {
    details.exitCode = data.exit_code;
  }
  return { ...result, details };
}

/** The two settings Pi forwards to its built-in `bash` tool (`core/agent-session.js:2186`). */
interface ShellToolSettings {
  shellPath?: string;
  commandPrefix?: string;
}

/** Node's timer limit, and the bound Pi's bash tool applies (`core/tools/bash.js:18`). */
const MAX_TIMEOUT_MS = 2_147_483_647;

function registerExitRenderer(pi: ExtensionAPI) {
  pi.registerMessageRenderer(
    BACKGROUND_EXIT_MESSAGE,
    messageView<BackgroundExitMessage>(pi, (message, _expanded, theme, scope) => {
      const result = message.details!;
      const interrupted = result.timedOut || result.signal !== null;
      let color: "warning" | "success" | "error" = "error";
      if (interrupted) {
        color = "warning";
      } else if (result.code === 0 && !result.error) {
        color = "success";
      }
      const command = Source({
        text: stripVTControlCharacters(result.command),
        input: "bash",
        theme,
        sourceId: `bash:${result.pid}:command`,
        prompt: theme.fg("accent", "❯ "),
      });
      const exit = result.signal ?? `exit ${result.code ?? "unknown"}`;
      const time = toolDuration(Math.max(0, message.timestamp - result.startedAt));
      return {
        ...bashName(theme, { background: true }),
        subject: `PID ${result.pid}`,
        status: theme.fg(color, `${result.timedOut ? "Timed out · " : ""}${exit} · ${time}`),
        body: Stack({
          children: [
            command,
            ...(result.error ? [Text({ children: theme.fg("error", sanitizeFooterText(result.error)) })] : []),
            Row({
              children: [
                Text({ children: theme.fg("muted", "Log  "), selectable: false }),
                FileLink({ scope, location: { cwd: process.cwd(), path: result.logPath }, children: result.logPath }),
              ],
            }),
          ],
        }),
        copies: [
          { label: "cmd", text: result.command },
          { label: "log path", text: result.logPath },
        ],
      };
    }),
  );
}

/** Register the background-capable `bash` tool in place of Pi's built-in one. */
export function registerBashBackground(pi: ExtensionAPI, role: "peer" | "subagent" = "peer"): void {
  // Each launch captures its session lifetime, including while its exit log is being written.
  let lifetime = createBackgroundSession();
  pi.on("session_start", () => {
    lifetime = createBackgroundSession();
  });
  const builtInBash = createBashToolDefinition(process.cwd());
  const parameters = role === "peer" ? bashSchema : Type.Omit(bashSchema, ["sudo"], { additionalProperties: false });

  pi.registerTool<typeof parameters, BashResultDetails | undefined>({
    ...builtInBash,
    parameters,

    ...toolView(pi, bashView, { waiting: (ctx) => ctx.result?.details?.sudoApproval === "pending" }),

    async execute(toolCallId, params, signal, onUpdate, ctx) {
      if ("sudo" in params && params.sudo === true) {
        if (params.background) {
          throw new Error("sudo requires a foreground Bash command. Omit background: true.");
        }
        if (ctx.mode !== "tui" || !process.stdin.isTTY || !process.stdout.isTTY) {
          throw new Error("sudo requires a local interactive Pi terminal. The command did not run.");
        }
        const timeout = params.timeout ?? DEFAULT_FOREGROUND_TIMEOUT_SECONDS;
        const operations = sudoBashOperations(ctx, resolveTimeoutMs(timeout)!, (sudoApproval) => {
          onUpdate?.({ content: [], details: { sudoApproval } });
        });
        const command = createBashToolDefinition(ctx.cwd, { operations, exposeSessionEnvironment: false });
        try {
          return withOutputInfo(
            await command.execute(toolCallId, { command: params.command, timeout }, signal, onUpdate, ctx),
          );
        } catch (error) {
          if (!(error instanceof SudoDenied)) {
            throw error;
          }
          return {
            content: [{ type: "text", text: error.message }],
            details: { sudoApproval: "denied" },
            isError: true,
          };
        }
      }
      const settings = readShellToolSettings(ctx);
      if (params.background !== true) {
        return withOutputInfo(
          await createBashToolDefinition(ctx.cwd, settings).execute(
            toolCallId,
            { ...params, timeout: params.timeout ?? DEFAULT_FOREGROUND_TIMEOUT_SECONDS },
            signal,
            onUpdate,
            ctx,
          ),
        );
      }

      const handoff: { started?: BackgroundStart } = {};
      const definition = createBashToolDefinition(ctx.cwd, {
        ...settings,
        operations: createBackgroundOperations(
          settings.shellPath,
          lifetime,
          params.command,
          (started) => {
            handoff.started = started;
          },
          (result) => {
            pi.sendMessage<BackgroundExitMessage>(
              {
                customType: BACKGROUND_EXIT_MESSAGE,
                content: [
                  `Background bash ${backgroundExitStatus(result)}`,
                  `Command: ${params.command}`,
                  `PID: ${result.pid}`,
                  exitSummary(result.code, result.signal),
                  ...(result.error ? [`Error: ${result.error}`] : []),
                  `Log: ${result.logPath}`,
                ].join("\n"),
                details: result,
                display: true,
              },
              { deliverAs: "steer", triggerTurn: true },
            );
          },
        ),
      });
      await definition.execute(toolCallId, params, signal, onUpdate, ctx);

      const started = handoff.started;
      if (started === undefined) {
        throw new Error("Background command did not start a process");
      }
      return {
        content: [{ type: "text", text: backgroundReport(started) }],
        details: { background: started },
      };
    },
  });

  if (role === "peer") {
    registerExitRenderer(pi);
    registerBackgroundUi(pi, () => lifetime);
  }

  pi.on("session_shutdown", () => {
    lifetime.active = false;
    publishProcesses(lifetime);
    for (const task of lifetime.processes) {
      clearTimeout(task.timeout);
      task.terminal.dispose();
    }
    lifetime.processes.length = 0;
  });
}

/** What the model reads in place of command output. */
function backgroundReport(started: BackgroundStart): string {
  return [
    `Running in the background: pid ${started.pid}`,
    `log: ${started.logPath}`,
    'The process appends its exit to the log as "[pi-bash-bg] exited with code <n>".',
    "An exit notification will arrive as a steered message and trigger a turn when idle. Do not poll for completion.",
  ].join("\n");
}

/** Keep Pi's prefix, cwd and session environment while giving the session ownership of the PTY. */
function createBackgroundOperations(
  shellPath: string | undefined,
  session: BackgroundSession,
  commandLabel: string,
  onStarted: (started: BackgroundStart) => void,
  onExited: (result: BackgroundExitMessage) => void,
): BashOperations {
  return {
    exec: async (command, cwd, { env, timeout }) => {
      const timeoutMs = resolveTimeoutMs(timeout);
      const { shell, args, commandTransport } = getShellConfig(shellPath);
      const logPath = join(tmpdir(), `pi-bash-bg-${randomUUID().slice(0, 8)}.log`);
      const commandFromStdin = commandTransport === "stdin";
      const environment = Object.fromEntries(
        Object.entries(env ?? process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      );
      const { cols, rows } = initialTerminalSize();
      let timedOut = false;
      const terminal = new BackgroundTerminal(
        {
          shell,
          args: commandFromStdin ? args : [...args, command],
          cwd,
          // The preview has no keyboard input for a pager. Git's core.pager overrides PAGER.
          env: { ...environment, PAGER: "cat", GIT_PAGER: "cat" },
          stdin: commandFromStdin ? command : undefined,
          logPath,
          cols,
          rows,
        },
        (code, signal, error) => {
          clearTimeout(task.timeout);
          task.timeout = undefined;
          const result: BackgroundExitMessage = { ...started, code, signal: signalName(signal), timedOut };
          if (error) {
            result.error = error;
          }
          void finishBackground(session, task, result, onExited);
        },
      );
      const started = { pid: terminal.pid, logPath, command: commandLabel, startedAt: Date.now() };
      const task: BackgroundProcess = { started, terminal };
      if (timeoutMs !== undefined) {
        task.timeout = setTimeout(() => {
          timedOut = true;
          terminal.stop();
        }, timeoutMs);
      }
      session.processes.push(task);
      publishProcesses(session);
      onStarted(started);
      return { exitCode: 0 };
    },
  };
}

function signalName(signal: number | null): string | null {
  if (signal === null) {
    return null;
  }
  return Object.entries(constants.signals).find(([, value]) => value === signal)?.[0] ?? `signal ${signal}`;
}

/** Native output has been flushed. Publish the exit only once the log includes the final status. */
async function finishBackground(
  session: BackgroundSession,
  task: BackgroundProcess,
  result: BackgroundExitMessage,
  onExited: (result: BackgroundExitMessage) => void,
): Promise<void> {
  const { code, signal, timedOut } = result;
  const endedAt = Date.now();
  const summary = [
    ...(timedOut ? ["[pi-bash-bg] timed out"] : []),
    ...(result.error ? [`[pi-bash-bg] ${result.error}`] : []),
    exitSummary(code, signal),
  ];
  try {
    await appendFile(result.logPath, `\n${summary.join("\n")}\n`);
  } catch (error) {
    result.error = [result.error, `Could not append exit summary: ${error}`].filter(Boolean).join("\n");
  }
  if (!session.active) {
    return;
  }
  task.exit = { code, signal, timedOut, error: result.error, endedAt };
  publishProcesses(session);
  onExited(result);
}

function backgroundExitStatus(result: BackgroundExitMessage): string {
  if (result.timedOut) {
    return "timed out";
  }
  if (result.error) {
    return "ended with an error";
  }
  if (result.signal !== null) {
    return `killed by ${result.signal}`;
  }
  return result.code === 0 ? "completed" : `failed · exit ${result.code ?? "unknown"}`;
}

/** The log line that tells the model how a background command ended. */
function exitSummary(code: number | null, signal: string | null): string {
  return signal === null ? `[pi-bash-bg] exited with code ${code ?? "unknown"}` : `[pi-bash-bg] killed by ${signal}`;
}

/** Mirror Pi's timeout validation, since the built-in check lives in its local shell backend. */
function resolveTimeoutMs(timeout: number | undefined): number | undefined {
  if (timeout === undefined) {
    return undefined;
  }
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error("Invalid timeout: must be a finite number of seconds");
  }
  const timeoutMs = timeout * 1000;
  if (timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`Invalid timeout: maximum is ${MAX_TIMEOUT_MS / 1000} seconds`);
  }
  return timeoutMs;
}

/**
 * Read the shell settings an override must forward. Pi merges these files when
 * it builds its own `bash` tool, with the project layer winning.
 */
function readShellToolSettings(ctx: ExtensionContext): ShellToolSettings {
  const globalSettings = readSettingsFile(join(getAgentDir(), "settings.json"));
  const projectSettings = ctx.isProjectTrusted()
    ? readSettingsFile(join(ctx.cwd, CONFIG_DIR_NAME, "settings.json"))
    : {};
  const shellPath = projectSettings.shellPath ?? globalSettings.shellPath;
  return {
    shellPath: shellPath === undefined ? undefined : expandHome(shellPath),
    commandPrefix: projectSettings.shellCommandPrefix ?? globalSettings.shellCommandPrefix,
  };
}

interface SettingsFile {
  shellPath?: string;
  shellCommandPrefix?: string;
}

function readSettingsFile(path: string): SettingsFile {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    if (typeof parsed !== "object" || parsed === null) {
      return {};
    }
    const settings = parsed as Record<string, unknown>;
    return {
      shellPath: typeof settings.shellPath === "string" ? settings.shellPath : undefined,
      shellCommandPrefix: typeof settings.shellCommandPrefix === "string" ? settings.shellCommandPrefix : undefined,
    };
  } catch {
    // Pi ignores an unreadable settings file and keeps its own defaults.
    return {};
  }
}

/** Pi expands a leading `~` in `shellPath` (docs/settings.md:196). */
function expandHome(path: string): string {
  if (path === "~") {
    return homedir();
  }
  if (path.startsWith("~/")) {
    return join(homedir(), path.slice(2));
  }
  return path;
}

export default registerBashBackground;
