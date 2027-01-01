import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parentPort } from "node:worker_threads";
import {
  parseLine,
  perSessionLimit,
  visible,
  type HistoryRequest,
  type Hit,
  type Message,
  type Session,
} from "./transcript.ts";

function prefix(path: string, size: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.allocUnsafe(size);
    return buf.subarray(0, readSync(fd, buf));
  } finally {
    closeSync(fd);
  }
}

function title(block: Buffer, sessionId: string) {
  const summary: Partial<Session> = {};
  let start = block.indexOf(10) + 1;
  while (start) {
    const end = block.indexOf(10, start);
    if (end < 0) {
      break;
    }
    const line = block.subarray(start, end);
    start = end + 1;
    if (!line.includes('"user"') && !line.includes('"session_info"') && !line.includes('"pi-collaboration"')) {
      continue;
    }
    const entry = parseLine(line);
    if (entry?.type === "custom" && entry.customType === "pi-collaboration") {
      const data = entry.data as Partial<Session> | undefined;
      if (data?.sessionId === sessionId && (data.kind === "peer" || data.kind === "subagent")) {
        summary.kind = data.kind;
        summary.label = typeof data.label === "string" ? data.label : undefined;
        summary.group = typeof data.group === "string" ? data.group : undefined;
        summary.parentSessionId = typeof data.parentSessionId === "string" ? data.parentSessionId : undefined;
      }
    }
    if (entry?.type === "session_info" && typeof entry.name === "string") {
      summary.name = entry.name;
    }
    if (entry?.type !== "message" || entry.message?.role !== "user") {
      continue;
    }
    summary.question ||= visible(entry)?.body.trim().slice(0, 100);
  }
  return summary;
}

function list({ root, directories, peers, exclude, cached }: Extract<HistoryRequest, { job: "list" }>): Hit[] {
  const sessions = peers.filter((p) => p.sessionId !== exclude).map((peer) => ({ session: { ...peer, peer } }));
  const previous = new Map(cached?.filter((s) => !s.peer).map((s) => [s.file, s]));
  const files = new Set<string>();
  const dirs = new Set(directories.filter(Boolean).map((dir) => resolve(dir)));
  for (const peer of peers) {
    if (!peer.file) {
      continue;
    }
    files.add(resolve(peer.file));
    dirs.add(dirname(resolve(peer.file)));
  }
  const standard = join(root, "sessions");
  dirs.add(standard);
  const history: Hit[] = [];
  for (const dir of dirs) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const file = join(dir, entry.name);
      if (dir === standard && (entry.isDirectory() || entry.isSymbolicLink())) {
        dirs.add(file);
      }
      if (!entry.isFile() || !entry.name.endsWith(".jsonl") || files.has(file)) {
        continue;
      }
      files.add(file);
      try {
        const lastActivity = statSync(file).mtimeMs;
        const old = previous.get(file);
        if (old?.lastActivity === lastActivity) {
          history.push({ session: old });
          continue;
        }
        // Bound title discovery even when the first prompt includes images or a large system message.
        const block = prefix(file, 64 * 1024);
        const end = block.indexOf(10);
        const header = parseLine(end < 0 ? block : block.subarray(0, end));
        if (header?.type !== "session" || typeof header.cwd !== "string" || header.id === exclude) {
          continue;
        }
        const summary = title(block, header.id);
        let profile = "";
        if (summary.kind !== "subagent") {
          try {
            profile = prefix(join(root, "profiles", `${encodeURIComponent(header.id)}.md`), 8192).toString();
          } catch {
            // Profiles are optional.
          }
        }
        history.push({
          session: {
            sessionId: header.id,
            cwd: header.cwd,
            file,
            lastActivity,
            profile,
            ...summary,
          },
        });
      } catch {
        // A file may have been deleted since readdir.
      }
    }
  }
  return [...sessions, ...history.sort((a, b) => b.session.lastActivity - a.session.lastActivity)];
}

// Retain byte addresses rather than tool output. The UI reads just the selected record for preview or insertion.
function* lines(path: string) {
  const fd = openSync(path, "r");
  let offset = 0;
  const parts: Buffer[] = [];
  try {
    for (;;) {
      const chunk = Buffer.allocUnsafe(256 * 1024);
      const size = readSync(fd, chunk);
      if (!size) {
        break;
      }
      let start = 0;
      const data = chunk.subarray(0, size);
      for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
        const last = data.subarray(start, end);
        const line = parts.length ? Buffer.concat([...parts, last]) : last;
        yield { line, offset };
        offset += line.length + 1;
        parts.length = 0;
        start = end + 1;
      }
      if (start < size) {
        parts.push(data.subarray(start));
      }
    }
    if (parts.length) {
      yield { line: Buffer.concat(parts), offset };
    }
  } finally {
    closeSync(fd);
  }
}

interface Node {
  parentId: string | null;
  model?: string;
  thinkingLevel?: string;
  question?: string;
  message?: Message;
}

function branch(session: Session, query: string, type?: string): Message[] {
  if (!session.file || session.peer?.leafId === null) {
    return [];
  }
  const nodes = new Map<string, Node>();
  let last: string | undefined;
  for (const { line, offset } of lines(session.file)) {
    const entry = parseLine(line);
    if (offset === 0 && (entry?.type !== "session" || entry.id !== session.sessionId)) {
      throw new Error("会话文件已更换");
    }
    if (!entry || entry.type === "session") {
      continue;
    }
    last = entry.id;
    const node: Node = { parentId: entry.parentId };
    nodes.set(last, node);
    if (entry.type === "session_info" && !session.peer) {
      session.name = typeof entry.name === "string" ? entry.name : undefined;
    }
    if (entry.type === "model_change") {
      node.model = `${entry.provider}/${entry.modelId}`;
    }
    if (entry.type === "thinking_level_change") {
      node.thinkingLevel = entry.thinkingLevel;
    }
    if (entry.type === "message" && entry.message?.role === "assistant") {
      const { provider, model, thinkingLevel } = entry.message;
      node.model = `${provider}/${model}`;
      node.thinkingLevel = thinkingLevel;
    }
    const content = visible(entry);
    if (!content?.body.trim()) {
      continue;
    }
    const { label, body } = content;
    if (content.type === "user") {
      node.question = body.slice(0, 100);
    }
    if (type && content.type !== type) {
      continue;
    }
    const index = query ? body.toLowerCase().indexOf(query) : 0;
    if (index < 0 && !`${entry.id}\n${label}`.toLowerCase().includes(query)) {
      continue;
    }
    let start = 0;
    if (index > 0) {
      start = index;
    } else if (!query && label === "pi-session-message") {
      start = body.indexOf("\n") + 1;
    }
    node.message = {
      id: entry.id,
      timestamp: entry.timestamp,
      type: content.type,
      label,
      snippet: body.slice(start, start + 180),
      offset,
      bytes: line.length,
      length: body.length,
    };
  }
  // Online peers can have navigated backwards without appending a record.
  let id: string | null | undefined = session.peer ? session.peer.leafId : last;
  const messages: Message[] = [];
  let question: string | undefined;
  while (id) {
    const node = nodes.get(id);
    if (!node) {
      break;
    }
    nodes.delete(id);
    session.model ??= node.model;
    session.thinkingLevel ??= node.thinkingLevel;
    question = node.question ?? question;
    if (node.message) {
      messages.push(node.message);
    }
    id = node.parentId;
  }
  session.question = question;
  return messages;
}

function run(job: HistoryRequest): Hit[] {
  if (job.job === "list") {
    return list(job);
  }
  const query = job.query.trim().toLowerCase();
  if (job.job === "branch") {
    const { session } = job;
    const messages = branch(session, query, job.type);
    return [{ session }, ...messages.map((message) => ({ session, message }))];
  }
  const sessions: Hit[] = [];
  const hits: Hit[] = [];
  for (const session of job.sessions) {
    let messages: Message[] = [];
    try {
      messages = branch(session, query, job.type);
    } catch {
      // Keep the peer discoverable even when its file has not been flushed yet.
    }
    if (
      (!job.type || job.type === "session") &&
      [
        session.sessionId,
        session.label,
        session.group,
        session.name,
        session.question,
        session.cwd,
        session.model,
        session.profile,
      ].some((s) => s?.toLowerCase().includes(query))
    ) {
      sessions.push({ session });
    }
    for (const message of messages.slice(0, perSessionLimit)) {
      hits.push({ session, message });
    }
  }
  return [...sessions, ...hits];
}

parentPort!.on("message", (request: HistoryRequest) => parentPort!.postMessage(run(request)));
