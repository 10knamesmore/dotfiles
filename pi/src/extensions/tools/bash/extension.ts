/** Extends Pi's bash tool with session-owned background jobs and one-shot foreground sudo. */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  type AgentToolResult,
  type BashOperations,
  type BashSpawnHook,
  type BashToolDetails,
  CONFIG_DIR_NAME,
  createBashToolDefinition,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  getShellConfig,
} from "@earendil-works/pi-coding-agent";
import { FileLink, Row, Source, Stack, Text } from "@dotfiles/pi-ui/components";
import { messageView, toolDuration, toolView } from "@dotfiles/pi-ui/tool-view";
import { bashName, bashView } from "#bash-view";
import { Type } from "typebox";
import {
  createBackgroundSession,
  publishProcesses,
  type BashResultDetails,
  type BackgroundProcess,
  type BackgroundSession,
} from "./model.js";
import { registerBackgroundUi } from "./ui.js";
import { sudoBashOperations, SudoDenied } from "./sudo.js";

const DEFAULT_FOREGROUND_TIMEOUT_SECONDS = 120;
const BACKGROUND_EXIT_MESSAGE = "bash-background:exit";

/** Pi keeps its bash parameter schema private. */
const bashSchema = Type.Object({
  command: Type.String({ description: "Shell command to execute" }),
  cwd: Type.Optional(
    Type.String({
      minLength: 1,
      description:
        "Working directory for this call only. Defaults to the session directory. Relative paths resolve from it; ~ denotes your home directory.",
    }),
  ),
  timeout: Type.Optional(
    Type.Number({
      description: `Timeout in seconds. Foreground commands default to ${DEFAULT_FOREGROUND_TIMEOUT_SECONDS} seconds; Background commands have no default timeout; `,
    }),
  ),
  background: Type.Optional(
    Type.Boolean({
      description:
        "Start the command detached and return its pid instead of waiting; output goes to a log file and an exit notification",
    }),
  ),
  sudo: Type.Optional(
    Type.Boolean({
      description:
        "Request approval to run this entire command once as root using /bin/bash. Supply the command without sudo.",
    }),
  ),
});

type BackgroundExitResult = Omit<BackgroundProcess, "exit"> & {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
};

type BackgroundExitMessage = BackgroundExitResult;

// renderResult only receives content and details. Keep the distinction between the
// shell's empty-output placeholder and a program that actually printed "(no output)".
function withOutputInfo(
  result: AgentToolResult<BashToolDetails | undefined>,
): AgentToolResult<BashResultDetails | undefined> {
  const data = result.structuredContent;
  if (!data || typeof data !== "object" || !("output" in data)) return result;
  const details: BashResultDetails = { ...result.details, emptyOutput: data.output === "" };
  if ("exit_code" in data && typeof data.exit_code === "number" && data.exit_code !== 0)
    details.exitCode = data.exit_code;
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
      const color = result.timedOut || result.signal !== null ? "warning" : result.code === 0 ? "success" : "error";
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
    description: `${builtInBash.description} Foreground commands default to a ${DEFAULT_FOREGROUND_TIMEOUT_SECONDS}-second timeout; set timeout explicitly to override it. With background: true the command runs detached with no default timeout and the call returns its pid instead of waiting; use it for long-running commands such as dev servers or watchers. An exit notification arrives as a steered message and triggers a turn when idle; do not poll for completion.`,
    parameters,

    ...toolView(pi, bashView, { waiting: (ctx) => ctx.result?.details?.sudoApproval === "pending" }),

    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const cwd = params.cwd === undefined ? ctx.cwd : resolve(ctx.cwd, expandHome(params.cwd));
      const spawnHook: BashSpawnHook = (spawn) => ({ ...spawn, cwd });
      if ("sudo" in params && params.sudo === true) {
        if (params.background) throw new Error("sudo requires a foreground Bash command. Omit background: true.");
        if (ctx.mode !== "tui" || !process.stdin.isTTY || !process.stdout.isTTY) {
          throw new Error("sudo requires a local interactive Pi terminal. The command did not run.");
        }
        const timeout = params.timeout ?? DEFAULT_FOREGROUND_TIMEOUT_SECONDS;
        const operations = sudoBashOperations(ctx, resolveTimeoutMs(timeout)!, (sudoApproval) => {
          onUpdate?.({ content: [], details: { sudoApproval } });
        });
        const command = createBashToolDefinition(ctx.cwd, { spawnHook, operations, exposeSessionEnvironment: false });
        try {
          return withOutputInfo(
            await command.execute(toolCallId, { command: params.command, timeout }, signal, onUpdate, ctx),
          );
        } catch (error) {
          if (!(error instanceof SudoDenied)) throw error;
          return {
            content: [{ type: "text", text: error.message }],
            details: { sudoApproval: "denied" },
            isError: true,
          };
        }
      }
      const settings = { ...readShellToolSettings(ctx), spawnHook };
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

      const owner = lifetime;
      const handoff: { started?: BackgroundProcess } = {};
      const definition = createBashToolDefinition(ctx.cwd, {
        ...settings,
        operations: createBackgroundOperations(
          settings.shellPath,
          owner,
          params.command,
          (started) => {
            handoff.started = started;
          },
          (result) => {
            if (!owner.active) return;
            pi.sendMessage<BackgroundExitMessage>(
              {
                customType: BACKGROUND_EXIT_MESSAGE,
                content: [
                  `Background bash ${backgroundExitStatus(result)}`,
                  `Command: ${params.command}`,
                  `PID: ${result.pid}`,
                  exitSummary(result.code, result.signal),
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
      if (started === undefined) throw new Error("Background command did not start a process");
      return {
        content: [{ type: "text", text: backgroundReport(started) }],
        details: { background: started },
      };
    },
  });

  if (role === "peer") {
    registerExitRenderer(pi);
    registerBackgroundUi(pi, () => lifetime, killProcessGroup);
  }

  pi.on("session_shutdown", () => {
    lifetime.active = false;
    for (const task of lifetime.processes.values()) {
      if (!task.exit) killProcessGroup(task.pid);
    }
    lifetime.processes.clear();
  });
}

/** What the model reads in place of command output. */
function backgroundReport(started: BackgroundProcess): string {
  return [
    `Running in the background: pid ${started.pid}`,
    `log: ${started.logPath}`,
    'The process appends its exit to the log as "[pi-bash-bg] exited with code <n>".',
    "An exit notification will arrive as a steered message and trigger a turn when idle. Do not poll for completion.",
  ].join("\n");
}

/**
 * Spawn detached instead of streaming.
 *
 * Pi's local shell backend pipes output into the tool call, which cannot outlive
 * the session and would block the child once the pipe buffer fills. Background
 * output goes to a file the model can read instead.
 */
function createBackgroundOperations(
  shellPath: string | undefined,
  session: BackgroundSession,
  commandLabel: string,
  onStarted: (started: BackgroundProcess) => void,
  onExited: (result: BackgroundExitResult) => void,
): BashOperations {
  return {
    exec: async (command, cwd, { env, timeout }) => {
      const timeoutMs = resolveTimeoutMs(timeout);
      const { shell, args, commandTransport } = getShellConfig(shellPath);
      const logPath = join(tmpdir(), `pi-bash-bg-${randomUUID().slice(0, 8)}.log`);
      const logFd = openSync(logPath, "w");
      const commandFromStdin = commandTransport === "stdin";
      const child = spawn(shell, commandFromStdin ? args : [...args, command], {
        cwd,
        detached: true,
        env,
        stdio: [commandFromStdin ? "pipe" : "ignore", logFd, logFd],
        windowsHide: true,
      });
      closeSync(logFd);
      if (commandFromStdin) {
        child.stdin?.on("error", () => {});
        child.stdin?.end(command);
      }

      // A missing working directory and an unusable shell fail asynchronously.
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", () => resolve());
        child.once("error", reject);
      });
      const pid = child.pid;
      if (pid === undefined) throw new Error(`Failed to start background command: ${command}`);

      const started: BackgroundProcess = { pid, logPath, command: commandLabel, startedAt: Date.now() };
      session.processes.set(pid, started);
      publishProcesses(session);
      // Errors after spawn, such as a failed kill, must not crash Pi.
      child.on("error", () => {});
      let timedOut = false;
      const timeoutHandle =
        timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              timedOut = true;
              killProcessGroup(pid);
            }, timeoutMs);
      child.on("exit", (code, exitSignal) => {
        clearTimeout(timeoutHandle);
        void appendFile(logPath, `\n${exitSummary(code, exitSignal)}\n`)
          .catch(() => {})
          .then(() => {
            if (!session.active) return;
            started.exit = { code, signal: exitSignal, timedOut, endedAt: Date.now() };
            publishProcesses(session);
            onExited({
              pid,
              logPath,
              command: commandLabel,
              startedAt: started.startedAt,
              code,
              signal: exitSignal,
              timedOut,
            });
          });
      });

      onStarted({ ...started });
      return { exitCode: 0 };
    },
  };
}

function backgroundExitStatus(result: BackgroundExitResult): string {
  if (result.timedOut) return "timed out";
  if (result.signal !== null) return `killed by ${result.signal}`;
  return result.code === 0 ? "completed" : `failed · exit ${result.code ?? "unknown"}`;
}

/** The log line that tells the model how a background command ended. */
function exitSummary(code: number | null, signal: NodeJS.Signals | null): string {
  return signal === null ? `[pi-bash-bg] exited with code ${code ?? "unknown"}` : `[pi-bash-bg] killed by ${signal}`;
}

/** Mirror Pi's timeout validation, since the built-in check lives in its local shell backend. */
function resolveTimeoutMs(timeout: number | undefined): number | undefined {
  if (timeout === undefined) return undefined;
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
 * Kill a detached child and everything it spawned. Detached children lead their
 * own process group, so a negative pid reaches descendants too; the second
 * attempt only reaches the shell itself.
 */
function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The process already exited.
    }
  }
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
    if (typeof parsed !== "object" || parsed === null) return {};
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
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

export default registerBashBackground;
