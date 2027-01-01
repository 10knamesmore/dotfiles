import { realpathSync } from "node:fs";
import { BOOT_ENV, prepareSession, type Snapshot } from "../../../../../session/sessions/identity.ts";
import { connectSession, launchOptions } from "../../../../../session/sessions/launch.ts";
import { request } from "../../../../../session/sessions/transport.ts";
import type { SubagentSpec } from "../../types.ts";
import { isRecord } from "../../util.ts";
import type { ConstructedChild, ParentContext } from "../child.ts";
import { subagentResourceArgs } from "../resources.ts";
import { RpcChildSession } from "./rpc-child-session.ts";
import { spawnChildRpc } from "./rpc-transport.ts";

const requiresAnswer = new Set(["select", "confirm", "input", "editor"]);

export async function spawnSubprocessChild(
  spec: SubagentSpec,
  parent: ParentContext,
  id: string,
  fork: Snapshot | undefined,
  signal: AbortSignal,
): Promise<ConstructedChild> {
  const { cwd, identity, args, model, thinking, label } = launchOptions("subagent", id, spec, parent);
  const file = await prepareSession(cwd, identity, fork);
  const cli = realpathSync(process.argv[1]!);
  if (!cli.endsWith("/cli.js")) {
    throw new Error(`需要 Pi CLI 宿主：${cli}`);
  }
  const env: NodeJS.ProcessEnv = { ...process.env, [BOOT_ENV]: id };
  delete env.REX_BLOCK;
  delete env.PI_DESIGN_AGENT_DIR;
  signal.throwIfAborted();
  const rpc = spawnChildRpc(
    [process.execPath, cli, "--mode", "rpc", "--session", file, ...subagentResourceArgs(), ...args],
    { cwd, env },
  );
  const cancel = () => rpc.kill("SIGKILL");
  signal.addEventListener("abort", cancel, { once: true });
  try {
    rpc.onEvent((event) => {
      if (event.type === "extension_ui_request" && requiresAnswer.has(String(event.method))) {
        rpc.send({ type: "extension_ui_response", id: event.id, cancelled: true });
      }
    });
    const state = await rpc.request({ type: "get_state" }, { timeoutMs: 60_000 });
    if (
      !isRecord(state) ||
      state.sessionId !== id ||
      state.isStreaming ||
      state.isCompacting ||
      state.pendingMessageCount !== 0
    ) {
      throw new Error(`Subagent ${id} 启动时的 RPC 身份或状态异常`);
    }
    const endpoint = await connectSession(parent, id, AbortSignal.any([signal, AbortSignal.timeout(3000)]));
    const runtime = await request<{ tools: { name: string; active: boolean }[] }>(
      endpoint.target,
      { op: "runtime" },
      signal,
    );
    const tools = runtime.tools.filter((tool) => tool.active).map((tool) => tool.name);
    const peerOnly = ["sessions", "session_send", "session_spawn", "workflow", "todo", "ask_user_questions"];
    const unexpected = runtime.tools.filter((tool) => peerOnly.includes(tool.name)).map((tool) => tool.name);
    if (unexpected.length) {
      throw new Error(`Subagent ${id} 注册了 Peer 专属工具：${unexpected.join(", ")}`);
    }
    const session = new RpcChildSession(rpc, file, endpoint);
    return {
      session,
      resolved: { provider: model.provider, modelId: model.id, thinkingLevel: thinking, tools, cwd, label },
    };
  } catch (error) {
    cancel();
    await rpc.exited;
    throw new Error(`${String(error)}${rpc.stderrTail() ? `\n${rpc.stderrTail()}` : ""}`, { cause: error });
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
