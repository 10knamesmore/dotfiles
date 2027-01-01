import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { rexBlock } from "@dotfiles/pi-ui/rex";
import type { SessionActivity } from "@dotfiles/pi-ui/session-activity";
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registrations, request, type Registration } from "./transport.ts";
import type { Identity } from "./role.ts";

export interface Peer {
  kind: "peer" | "subagent";
  label?: string;
  group?: string;
  parentSessionId?: string;
  lastError?: string;
  instanceId: string;
  pid: number;
  sessionId: string;
  cwd: string;
  file?: string;
  name?: string;
  model?: string;
  thinkingLevel?: string;
  contextUsage?: ReturnType<ExtensionContext["getContextUsage"]>;
  activity: SessionActivity;
  rexBlock?: string;
  lastActivity: number;
  leafId: string | null;
  profile: string;
}

export const profilePath = (id: string) => join(getAgentDir(), "profiles", `${encodeURIComponent(id)}.md`);

export async function describePeer(
  self: Registration,
  ctx: ExtensionContext,
  activity: SessionActivity,
  lastActivity: number,
  identity: Identity,
  lastError?: string,
): Promise<Peer> {
  const { instanceId, pid, sessionId, cwd } = self;
  const { sessionManager, model, thinkingLevel } = ctx;
  const peer = {
    instanceId,
    pid,
    ...identity,
    lastError,
    cwd,
    file: sessionManager.getSessionFile(),
    name: sessionManager.getSessionName(),
    model: model && `${model.provider}/${model.id}`,
    thinkingLevel,
    contextUsage: ctx.getContextUsage(),
    activity,
    rexBlock: identity.kind === "peer" ? rexBlock(ctx) : undefined,
    lastActivity,
    leafId: sessionManager.getLeafId(),
  };
  if (identity.kind === "subagent") {
    return { ...peer, profile: "" };
  }
  const profile = await readFile(profilePath(sessionId), "utf8").catch(() => "");
  return { ...peer, profile: profile.length > 8192 ? `${profile.slice(0, 8192)}…` : profile };
}

async function probe(records: Registration[], signal?: AbortSignal): Promise<Peer[]> {
  const results = await Promise.allSettled(records.map((r) => request<Peer>(r, { op: "info" }, signal)));
  signal?.throwIfAborted();
  return results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
}

export async function listPeers(signal?: AbortSignal): Promise<Peer[]> {
  const peers = await probe(await registrations(), signal);
  return peers.sort(
    (a, b) => Number(b.pid === process.pid) - Number(a.pid === process.pid) || b.lastActivity - a.lastActivity,
  );
}

export const messageLimit = 16_384;

/** Resolve the stable session ID again on every send, including sends from an old picker row. */
export async function route(from: Pick<Peer, "sessionId" | "cwd">, to: string) {
  if (to === from.sessionId) {
    throw new Error("请选择另一个 Pi 会话");
  }
  const records = await registrations();
  const sender = records.find((r) => r.pid === process.pid && r.sessionId === from.sessionId && r.cwd === from.cwd);
  if (!sender) {
    throw new Error("发送方已切换会话或未上线");
  }
  let targets = records.filter((r) => r.sessionId === to);
  if (targets.length > 1) {
    const online = await probe(targets);
    targets = targets.filter((r) => online.some((p) => p.instanceId === r.instanceId));
  }
  if (!targets.length) {
    throw new Error(`找不到在线 Pi 会话：${to}，请用 sessions 核对完整 ID`);
  }
  if (targets.length > 1) {
    throw new Error(`会话 ${to} 在多个实例中打开，未发送。请先关闭多余实例。`);
  }
  return { target: targets[0]!, sender: sender.instanceId };
}

export async function sendToPeer(from: Pick<Peer, "sessionId" | "cwd">, to: string, message: string): Promise<Peer> {
  if (!message.trim() || message.length > messageLimit) {
    throw new Error(`消息不能为空或超过 ${messageLimit} 字符`);
  }
  const { target, sender } = await route(from, to);
  return request<Peer>(target, { op: "send", sender, message });
}
