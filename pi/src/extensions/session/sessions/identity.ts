import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir, SessionManager, type ExtensionContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { identityType, type Identity } from "./role.js";
import { registrations, request } from "./transport.js";

export const BOOT_ENV = "PI_COLLABORATION_BOOT";

export function groupPath(group: string): string {
  if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,79}$/u.test(group)) {
    throw new Error("Group 名称限 1–80 个字母、数字、下划线、短横线和点，不能以点开头");
  }
  return join(getAgentDir(), "groups", group);
}

export async function ensureGroup(group?: string): Promise<void> {
  if (group !== undefined) {
    await mkdir(groupPath(group), { recursive: true, mode: 0o700 });
  }
}

export interface Snapshot {
  file?: string;
  branch: SessionEntry[];
}

export async function snapshot(id: string, manager: ExtensionContext["sessionManager"]): Promise<Snapshot> {
  if (id === manager.getSessionId()) {
    return { file: manager.getSessionFile(), branch: manager.getBranch() };
  }
  const online = (await registrations()).filter((r) => r.sessionId === id);
  const replies = await Promise.allSettled(online.map((r) => request<Snapshot>(r, { op: "branch" })));
  const live = replies.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (live.length > 1) {
    throw new Error(`Fork 来源有多个在线实例：${id}`);
  }
  if (live[0]) {
    return live[0];
  }
  if (replies.length) {
    throw new Error(`无法确认 Fork 来源的活动分支：${id}`);
  }
  const root = join(getAgentDir(), "sessions");
  const dirs = await readdir(root, { withFileTypes: true });
  const matches = (
    await Promise.all(
      dirs
        .filter((dir) => dir.isDirectory())
        .map(async (dir) => {
          const directory = join(root, dir.name);
          const files = await readdir(directory);
          return files.filter((file) => file.endsWith(`_${id}.jsonl`)).map((file) => join(directory, file));
        }),
    )
  ).flat();
  if (matches.length !== 1) {
    throw new Error(`无法唯一定位 Fork 来源，请核对完整 Session ID：${id}`);
  }
  const file = matches[0]!;
  const source = SessionManager.open(file);
  if (source.getSessionId() !== id) {
    throw new Error(`Fork 来源 ID 不匹配：${file}`);
  }
  return { file, branch: source.getBranch() };
}

/** Persist the identity before launching: Pi normally postpones its first flush until an assistant reply. */
export async function prepareSession(cwd: string, identity: Identity, source?: Snapshot): Promise<string> {
  if (identity.kind === "peer") {
    await ensureGroup(identity.group);
  }
  const target = SessionManager.create(cwd, undefined, { id: identity.sessionId });
  const file = target.getSessionFile()!;
  const header = { ...target.getHeader()!, parentSession: source?.file };
  const copy = SessionManager.inMemory(cwd, undefined, [header, ...(source?.branch ?? [])]);
  copy.appendCustomEntry(identityType, identity);
  if (identity.kind === "subagent" && identity.label) {
    copy.appendSessionInfo(identity.label);
  }
  const lines = [header, ...copy.getEntries()].map((entry) => JSON.stringify(entry));
  await mkdir(target.getSessionDir(), { recursive: true });
  await writeFile(file, `${lines.join("\n")}\n`, { mode: 0o600, flag: "wx" });
  return file;
}
