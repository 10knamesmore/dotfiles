import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const uid = process.getuid!();
const runtime = process.platform === "darwin" ? process.env.TMPDIR : process.env.XDG_RUNTIME_DIR;
const fallback = `/tmp/pi-${uid}`;
const directory = join(runtime || fallback, "pi-sessions");
const instancePattern = /^[0-9a-f]{24}$/;

export interface Registration {
  instanceId: string;
  pid: number;
  sessionId: string;
  agentDir: string;
  socket: string;
  cwd: string;
}

export interface IncomingMessage {
  op: "send" | "start";
  sender: string;
  message: string;
}

type Request =
  | { op: "info" | "runtime" | "context" | "entries" | "branch" | "lastReply" }
  | IncomingMessage
  | { op: "seal"; sender: string };

function socketPath(id: string): string {
  const path = join(directory, `${id}.sock`);
  // macOS sockaddr_un has 104 bytes for the path, including the terminator.
  return Buffer.byteLength(path) < 104 ? path : join(fallback, `${id}.sock`);
}

async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0) {
    throw new Error(`Pi 会话目录需要由当前用户独占：${path}`);
  }
}

const recordPath = (id: string) => join(directory, `${id}.json`);

export async function registration(id: string): Promise<Registration | undefined> {
  if (!instancePattern.test(id)) {
    return;
  }
  try {
    const r: Registration = JSON.parse(await readFile(recordPath(id), "utf8"));
    if (
      r.instanceId === id &&
      r.agentDir === getAgentDir() &&
      r.socket === socketPath(id) &&
      Number.isSafeInteger(r.pid) &&
      typeof r.sessionId === "string" &&
      typeof r.cwd === "string"
    ) {
      return r;
    }
  } catch {
    // The owner can be starting or shutting down while we scan.
  }
  return undefined;
}

export async function registrations(): Promise<Registration[]> {
  const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  });
  const records = await Promise.all(files.filter((f) => f.endsWith(".json")).map((f) => registration(f.slice(0, -5))));
  return records.filter((r) => r !== undefined);
}

/** One UTF-8 JSON line in each direction. Only small requests and discovery replies reach this reader. */
function readFrame(socket: Socket, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let frame = "";
    socket.setEncoding("utf8");
    socket.setTimeout(2500, () => socket.destroy(new Error("Pi 会话连接超时")));
    socket.on("error", reject);
    socket.once("close", () => reject(new Error("Pi 会话连接已关闭")));
    const receive = (chunk: string) => {
      frame += chunk;
      if (frame.length > limit) {
        socket.destroy(new Error("Pi 会话数据过长"));
      } else if (frame.includes("\n")) {
        socket.off("data", receive);
        resolve(frame.slice(0, frame.indexOf("\n")));
      }
    };
    socket.on("data", receive);
  });
}

export async function request<T>(peer: Registration, payload: Request, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const socket = createConnection({ path: peer.socket, signal });
  try {
    const response = readFrame(socket, payload.op === "branch" ? 128 * 1024 * 1024 : 512 * 1024);
    const { sessionId, instanceId } = peer;
    socket.write(`${JSON.stringify({ ...payload, sessionId, instanceId })}\n`);
    const result = JSON.parse(await response);
    if (!result.ok) {
      throw new Error(result.error);
    }
    return result.data;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Each registration owns a fresh random path; a resumed session never reuses it.
    if (code === "ENOENT" || code === "ECONNREFUSED") {
      await removeEndpoint(peer);
      throw new Error(`Pi 会话已离线：${peer.sessionId}`);
    }
    throw error;
  } finally {
    socket.destroy();
  }
}

async function removeEndpoint(peer: Registration): Promise<void> {
  await Promise.allSettled([rm(recordPath(peer.instanceId), { force: true }), rm(peer.socket, { force: true })]);
}

export async function listen(
  sessionId: string,
  cwd: string,
  dispatch: (request: Request, self: Registration) => unknown,
): Promise<() => Promise<void>> {
  const instanceId = randomBytes(12).toString("hex");
  const self = {
    instanceId,
    pid: process.pid,
    sessionId,
    agentDir: getAgentDir(),
    socket: socketPath(instanceId),
    cwd,
  };
  if (!runtime || self.socket.startsWith(`${fallback}/`)) {
    await privateDirectory(fallback);
  }
  await privateDirectory(directory);
  const clients = new Set<Socket>();
  const server = createServer(async (socket) => {
    clients.add(socket);
    socket.once("close", () => clients.delete(socket));
    try {
      const input = JSON.parse(await readFrame(socket, 2 * 1024 * 1024));
      if (input.instanceId !== instanceId || input.sessionId !== sessionId || !server.listening) {
        throw new Error("目标 Pi 已切换会话");
      }
      const data = await dispatch(input, self);
      socket.end(`${JSON.stringify({ ok: true, data })}\n`);
    } catch (error) {
      socket.end(`${JSON.stringify({ ok: false, error: String(error) })}\n`);
    }
  });
  async function close() {
    if (server.listening) {
      server.close();
    }
    for (const client of clients) {
      client.destroy();
    }
    await removeEndpoint(self);
  }
  try {
    server.listen(self.socket).unref();
    await once(server, "listening");
    await writeFile(recordPath(instanceId), JSON.stringify(self), { mode: 0o600, flag: "wx" });
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}
