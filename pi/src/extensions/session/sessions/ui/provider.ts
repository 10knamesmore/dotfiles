import { once } from "node:events";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Worker } from "node:worker_threads";
import { paletteColors as colors } from "@dotfiles/pi-ui/palette";
import {
  formatFooterCwd,
  plainText,
  sanitizeFooterText as clean,
  toolActivityLabel,
} from "@dotfiles/pi-ui/status-format";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { tint } from "@dotfiles/pi-ui/picker/highlight";
import type { Row } from "../../../tui/editor/references/search.js";
import type { Candidate, Preview, Provider, RowHighlight } from "../../../tui/editor/references/types.js";
import { listPeers, type Peer } from "../peers.js";
import {
  parseLine,
  perSessionLimit,
  searchLimit,
  visible,
  type HistoryRequest,
  type Hit,
  type Message,
  type Session,
} from "./transcript.js";

function state({ peer }: Session) {
  if (!peer) {
    return "历史";
  }
  const { work, questions } = peer.activity;
  let status: string;
  if (peer.lastError) {
    status = "✗ 执行失败";
  } else if (work.kind === "tool") {
    status = toolActivityLabel(work.tools);
  } else {
    status = work.kind;
  }
  return [
    peer.pid === process.pid ? "当前" : "在线",
    peer.kind,
    status,
    questions.total ? `待答 ${questions.total}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

const piSource = tint(colors.green);
const muted = { fg: colors.overlay2 };
const messageTypes = {
  user: { fg: colors.sky },
  assistant: { fg: colors.lavender },
  tool: { fg: colors.peach },
  custom: { fg: colors.mauve },
  summary: { fg: colors.yellow },
};

function statusHighlight({ peer }: Session) {
  if (!peer) {
    return muted;
  }
  if (peer.lastError) {
    return { fg: colors.red };
  }
  if (peer.activity.questions.total) {
    return { fg: colors.yellow };
  }
  return { fg: peer.activity.work.kind === "ready" ? colors.green : colors.sky };
}

let clock: Intl.DateTimeFormat | undefined;
function date(time: string | number) {
  clock ??= new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" });
  const value = new Date(time);
  return Number.isNaN(value.getTime()) ? "" : clock.format(value);
}

const short = (session: Session) =>
  clean(
    session.label || session.name || session.question || session.profile.slice(0, 80) || session.sessionId.slice(0, 12),
  );
const location = (session: Session) => formatFooterCwd(session.cwd, homedir());
const model = (s: Session) => [s.model, s.thinkingLevel].filter(Boolean).join(" · ");
const quoteLimit = 64 * 1024;
const recordLimit = 2 * 1024 * 1024;

async function original(session: Session, message: Message, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const file = await open(session.file!, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(message.bytes), 0, message.bytes, message.offset);
    signal.throwIfAborted();
    const entry = parseLine(buffer.subarray(0, bytesRead));
    const content = entry && entry.type !== "session" && entry.id === message.id && visible(entry);
    if (!content) {
      throw new Error("消息已更改，请刷新会话");
    }
    return plainText(content.body);
  } finally {
    await file.close();
  }
}

function about(session: Session): string[] {
  return [
    `${state(session)} · ${date(session.lastActivity)}`,
    `Session  ${session.sessionId}`,
    ...(session.group ? [`Group    ${clean(session.group)}`] : []),
    ...(session.parentSessionId ? [`委托方   ${clean(session.parentSessionId)}`] : []),
    ...(session.peer?.lastError ? [`错误     ${clean(session.peer.lastError)}`] : []),
    `目录     ${location(session)}`,
    `模型     ${model(session) || "未知"}`,
    ...(session.peer?.rexBlock ? [`Rex      ${session.peer.rexBlock}`] : []),
    ...(session.kind === "subagent" ? [] : ["", `Profile\n${session.profile || "未填写"}`]),
  ];
}

export class PiCandidate implements Candidate {
  readonly provider = "pi";
  readonly type: string;
  readonly id: string;
  readonly name: string;
  readonly columns: string[];
  readonly fields: string[];
  readonly detail: string;
  readonly ids: string;
  readonly summary: string;

  constructor(
    readonly hit: Hit,
    private readonly providerState: Sessions,
    private readonly query: string,
  ) {
    const { session, message } = hit;
    const title = short(session);
    this.type = message?.type ?? "session";
    this.id = JSON.stringify([session.peer?.instanceId ?? session.file, message?.id]);
    this.name = message ? clean(message.snippet) : title;
    this.detail = message ? `${message.label} · ${title}` : `${state(session)} · ${location(session)}`;
    this.columns = [
      message ? this.detail : state(session),
      message ? message.id : location(session),
      date(message?.timestamp ?? session.lastActivity),
    ];
    this.fields = [session.sessionId, session.group ?? "", session.cwd, model(session), session.profile.slice(0, 256)];
    this.ids = message ? `session ${session.sessionId} · message ${message.id}` : session.sessionId;
    this.summary = message ? `${message.label} 原文 (${message.length} 字符) · ${this.ids}` : this.ids;
  }

  async preview(signal: AbortSignal): Promise<Preview> {
    const { session, message } = this.hit;
    if (!message) {
      return this.providerState.preview(session, signal, this.query);
    }
    const text =
      message.bytes > recordLimit
        ? `${message.snippet}\n… 单条记录超过 2 MiB，仅显示摘要`
        : await original(session, message, signal);
    const index = text.toLowerCase().indexOf(this.query.toLowerCase());
    const start = Math.max(0, index - 2048);
    const end = start + 16_384;
    const header = [this.ids, `${short(session)} · ${location(session)}`, model(session), ""];
    return {
      title: `${message.label} · ${date(message.timestamp)} · ${message.length} 字符`,
      text: [
        ...header,
        (start ? "…\n" : "") + text.slice(start, end) + (text.length > end ? "\n… 预览已截断" : ""),
      ].join("\n"),
      anchor: { query: this.query, skipLines: index >= 0 ? header.length : 0 },
    };
  }

  async insert(signal: AbortSignal) {
    const { session, message } = this.hit;
    if (!message) {
      return session.sessionId;
    }
    if (message.bytes > recordLimit) {
      throw new Error("单条记录超过 2 MiB，请按 Ctrl+Y 插入 ID");
    }
    if (message.length > quoteLimit) {
      throw new Error("原文超过 65,536 字符，请按 Ctrl+Y 插入 ID");
    }
    const text = await original(session, message, signal);
    return `Pi ${this.ids} · ${clean(message.label)}\n> ${text.replaceAll("\n", "\n> ")}`;
  }
}

export function isPi(item?: Candidate): item is PiCandidate {
  return item?.provider === "pi";
}

const graphemes = new Intl.Segmenter();
function literalMatch(item: PiCandidate, query: string): Row["match"] {
  if (!query) {
    return;
  }
  const lower = query.toLowerCase();
  for (const field of [item.name, ...item.columns, ...item.fields]) {
    const index = field.toLowerCase().indexOf(lower);
    if (index === -1) {
      continue;
    }
    const start = [...graphemes.segment(field.slice(0, index))].length;
    const positions = Array.from(graphemes.segment(query), (_, n) => start + n);
    return { field, positions, score: 0, rank: 0 };
  }
  return;
}

/** The All tab only requests peers. Entering Pi opts into history discovery, scoped to this panel. */
export class Sessions implements Provider {
  readonly source = "pi";
  readonly types = ["session", "user", "assistant", "tool", "custom", "summary"];
  readonly headers = ["状态 / 来源", "目录 / ID", "时间"];
  readonly limits = `消息最多 ${searchLimit} 条 · 每会话 ${perSessionLimit} 条`;
  private peers?: Promise<Peer[]>;
  private idle?: Worker;
  private idleTimer?: NodeJS.Timeout;
  private online = new Map<string, PiCandidate>();
  private catalog?: Session[];
  private listed?: Promise<Peer[]>;
  private matches?: { query: string; type?: string; hits: Map<Session, Hit[]> };
  private branch?: { session: Session; query: string; type?: string; hits: Hit[] };
  private readonly exclude?: string;
  private readonly directories: string[];

  constructor(pi: ExtensionAPI, ctx: ExtensionContext, standalone = false) {
    this.exclude = standalone ? undefined : ctx.sessionManager.getSessionId();
    const current = ctx.sessionManager.getSessionFile();
    this.directories = [
      ctx.sessionManager.getSessionDir(),
      current && dirname(current),
      process.env.PI_CODING_AGENT_SESSION_DIR,
      pi.getSettings().sessionDir,
    ]
      .filter((dir): dir is string => !!dir)
      .map((dir) => resolve(ctx.cwd, dir.replace(/^~(?=\/|$)/, homedir())));
  }

  highlight(item: Candidate): RowHighlight {
    if (!isPi(item)) {
      return {};
    }
    const { session, message } = item.hit;
    if (message) {
      return { source: piSource, type: messageTypes[message.type], columns: [undefined, muted, muted] };
    }
    const status = statusHighlight(session);
    return { source: piSource, detail: status, columns: [status, undefined, muted] };
  }

  async load(signal: AbortSignal, live = false) {
    const request = listPeers(signal);
    if (!live) {
      this.peers = request;
      this.online.clear();
      this.catalog = undefined;
      this.branch = undefined;
      this.matches = undefined;
    }
    const peers = await request;
    signal.throwIfAborted();
    this.peers = request;
    const online = new Map<string, PiCandidate>();
    for (const peer of peers) {
      if (peer.sessionId === this.exclude) {
        continue;
      }
      const old = this.online.get(peer.instanceId);
      const item =
        old && isDeepStrictEqual(old.hit.session.peer, peer)
          ? old
          : new PiCandidate({ session: { ...peer, peer } }, this, "");
      online.set(peer.instanceId, item);
    }
    this.online = online;
    return [...online.values()];
  }

  // Search and preview can overlap. Only reuse a worker after consuming its reply.
  private async history(request: HistoryRequest, signal: AbortSignal): Promise<Hit[]> {
    signal.throwIfAborted();
    clearTimeout(this.idleTimer);
    const worker = this.idle ?? new Worker(new URL("./history-worker.ts", import.meta.url));
    this.idle = undefined;
    try {
      worker.postMessage(request);
      const [hits] = await once(worker, "message", { signal });
      signal.throwIfAborted();
      if (!this.idle) {
        this.idle = worker;
        this.idleTimer = setTimeout(() => this.dispose(), 5000);
      }
      return hits;
    } finally {
      if (this.idle !== worker) {
        void worker.terminate();
      }
    }
  }

  dispose() {
    clearTimeout(this.idleTimer);
    void this.idle?.terminate();
    this.idle = undefined;
  }

  private async list(signal: AbortSignal) {
    const request = this.peers;
    if (this.catalog && this.listed === request) {
      return this.catalog;
    }
    const peers = (await request?.catch(() => [])) ?? [];
    const items = await this.history(
      {
        job: "list",
        root: getAgentDir(),
        directories: this.directories,
        peers,
        exclude: this.exclude,
        cached: this.catalog,
      },
      signal,
    );
    signal.throwIfAborted();
    const previous = new Map(this.catalog?.map((s) => [s.peer?.instanceId ?? s.file, s]));
    this.listed = request;
    this.catalog = items.map(({ session }) => {
      const old = previous.get(session.peer?.instanceId ?? session.file);
      return old && isDeepStrictEqual(old, session) ? old : session;
    });
    return this.catalog;
  }

  private async searchHistory(sessions: Session[], query: string, type: string | undefined, signal: AbortSignal) {
    const cached = this.matches?.query === query && this.matches.type === type ? this.matches.hits : undefined;
    const changed = sessions.filter((s) => !cached?.has(s));
    const fresh = changed.length ? await this.history({ job: "search", sessions: changed, query, type }, signal) : [];
    signal.throwIfAborted();
    const hits = new Map(sessions.map((s) => [s, cached?.get(s) ?? []]));
    const originals = new Map(changed.map((s) => [s.peer?.instanceId ?? s.file, s]));
    for (const hit of fresh) {
      const session = originals.get(hit.session.peer?.instanceId ?? hit.session.file)!;
      hits.get(session)!.push(hit);
    }
    const titles: Hit[] = [];
    const messages: Hit[] = [];
    for (const group of hits.values()) {
      for (const hit of group) {
        (hit.message ? messages : titles).push(hit);
      }
    }
    // Apply the global limit after merging: another session may move ahead of a cached result.
    this.matches = { query, type, hits };
    return [...titles, ...messages.slice(0, searchLimit)];
  }

  private async context(session: Session, signal: AbortSignal, query = "", type?: string) {
    const previous = this.branch;
    if (previous?.session === session && previous.query === query && previous.type === type) {
      return previous.hits;
    }
    const hits = await this.history({ job: "branch", session, query, type }, signal);
    signal.throwIfAborted();
    this.branch = { session, query, type, hits };
    return hits;
  }

  async preview(session: Session, signal: AbortSignal, query: string): Promise<Preview> {
    let recent: string[];
    try {
      const hits = await this.context(session, signal);
      session = hits[0]!.session;
      recent = hits.slice(1, 9).map(({ message: m }) => `${m!.label} · ${m!.id}\n${clean(m!.snippet)}`);
    } catch (error) {
      signal.throwIfAborted();
      recent = [`无法读取会话记录：${String(error)}`];
    }
    return {
      title: short(session),
      anchor: { query },
      text: [...about(session), "", "当前分支 · 最近消息", ...(recent.length ? recent : ["暂无已保存的可见消息"])].join(
        "\n",
      ),
    };
  }

  async rows(scope: Session | undefined, query: string, type: string | undefined, signal: AbortSignal): Promise<Row[]> {
    query = query.trim();
    const sessions = await this.list(signal);
    let hits: Hit[];
    if (scope) {
      const current =
        sessions.find((s) => s.sessionId === scope.sessionId && s.peer?.instanceId === scope.peer?.instanceId) ??
        sessions.find((s) => s.sessionId === scope.sessionId);
      if (!current) {
        return [];
      }
      hits = (await this.context(current, signal, query, type)).slice(1);
    } else {
      hits =
        query || (type && type !== "session")
          ? await this.searchHistory(sessions, query, type, signal)
          : sessions.map((session) => ({ session }));
    }
    return hits.map((hit) => {
      const item = new PiCandidate(hit, this, query);
      return { item, key: `pi:${item.id}`, match: literalMatch(item, query) };
    });
  }
}
