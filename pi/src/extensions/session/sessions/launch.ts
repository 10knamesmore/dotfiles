import { execFile } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { uuidv7 } from "@earendil-works/pi-ai";
import { resolveModel, type ParentContext } from "../../workflow/subagent-workflow/src/runner/child.ts";
import type { SubagentSpec } from "../../workflow/subagent-workflow/src/types.ts";
import { childLabel } from "../../workflow/subagent-workflow/src/util.ts";
import { BOOT_ENV, prepareSession, snapshot, type Snapshot } from "./identity.js";
import { identityOf, type Identity } from "./role.js";
import { route, type Peer } from "./peers.js";
import { registrations, request } from "./transport.js";

export function launchOptions(kind: Identity["kind"], sessionId: string, spec: SubagentSpec, parent: ParentContext) {
  const { ctx, thinkingLevel } = parent;
  const current = identityOf(ctx.sessionManager);
  if (current?.kind === "subagent") {
    throw new Error("Subagent 不能创建其他会话");
  }
  const cwd = realpathSync(resolve(ctx.cwd, spec.cwd ?? "."));
  if (!statSync(cwd).isDirectory()) {
    throw new Error(`无效的工作目录：${cwd}`);
  }
  const { model, thinking } = resolveModel(spec, ctx, thinkingLevel);
  const label = childLabel(spec);
  const identity: Identity = {
    sessionId,
    label: kind === "subagent" ? label : spec.label?.trim(),
    group: kind === "subagent" ? current?.group : (spec.group ?? current?.group),
    ...(kind === "subagent" ? { kind, parentSessionId: ctx.sessionManager.getSessionId() } : { kind }),
  };
  const args = ["--provider", model.provider, "--model", model.id, "--thinking", thinking];
  return { cwd, identity, args, model, thinking, label };
}

export function captureFork(spec: SubagentSpec, parent: ParentContext): Promise<Snapshot | undefined> {
  return spec.fork === undefined ? Promise.resolve(undefined) : snapshot(spec.fork, parent.ctx.sessionManager);
}

/** The announced instance must acknowledge the initial message; never retry an ambiguous send. */
export async function connectSession(parent: ParentContext, id: string, signal?: AbortSignal) {
  const { ctx } = parent;
  const from = { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd };
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if ((await registrations()).some((r) => r.sessionId === id)) {
      return route(from, id);
    }
    await delay(100, undefined, { signal });
  }
  throw new Error(`Pi ${id} 未在 60 秒内上线，请检查扩展加载和项目信任提示`);
}

export async function launchPeer(spec: SubagentSpec, parent: ParentContext, signal?: AbortSignal): Promise<Peer> {
  const id = uuidv7();
  const { cwd, identity, args } = launchOptions("peer", id, spec, parent);
  const file = await prepareSession(cwd, identity, await captureFork(spec, parent));
  signal?.throwIfAborted();
  await promisify(execFile)(
    "rex",
    [
      "window",
      "new",
      "--interactive",
      "--focus=false",
      "-c",
      cwd,
      "--json",
      "--env",
      `${BOOT_ENV}=${id}`,
      ...(process.env.PI_CODING_AGENT_DIR ? ["--env", "PI_CODING_AGENT_DIR"] : []),
      "--",
      "pi",
      "--session",
      file,
      ...args,
    ],
    { timeout: 20_000 },
  );
  // The independent window has already opened. Finish the handoff even if the spawning turn is interrupted.
  const { target, sender } = await connectSession(parent, id);
  return request<Peer>(target, { op: "start", sender, message: spec.prompt });
}
