import { once } from "node:events";
import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { decode, encode } from "@msgpack/msgpack";

const limit = 4 * 1024 * 1024;
export type Params = Record<string, unknown>;
export type Notify = (method: string, value: unknown) => void;
export interface Peer {
  request(method: string, params: Params): Promise<unknown>;
  notification(method: string, params: Params): void;
  close(): void;
}

async function* frames(socket: Socket) {
  let target = Buffer.alloc(4);
  let offset = 0;
  let header = true;
  for await (let chunk of socket as AsyncIterable<Buffer>) {
    while (chunk.length) {
      const size = chunk.copy(target, offset);
      offset += size;
      chunk = chunk.subarray(size);
      if (offset !== target.length) continue;
      if (header) {
        const length = target.readUInt32BE();
        if (!length || length > limit) throw new Error("Invalid Surface frame length");
        target = Buffer.alloc(length);
      } else {
        yield decode(target, { maxArrayLength: 128, maxMapLength: 64, maxStrLength: 64 * 1024 });
        target = Buffer.alloc(4);
      }
      header = !header;
      offset = 0;
    }
  }
}

async function serve(socket: Socket, connect: (notify: Notify) => Peer) {
  function send(message: unknown[]) {
    if (socket.destroyed) return;
    const payload = encode(message);
    if (payload.length > limit || socket.writableLength > limit) {
      socket.destroy();
      return;
    }
    const size = Buffer.alloc(4);
    size.writeUInt32BE(payload.length);
    socket.write(size);
    socket.write(payload);
  }
  const peer = connect((method, params) => send([2, method, [params]]));
  socket.setTimeout(10000, () => socket.destroy());
  try {
    for await (const frame of frames(socket)) {
      if (!Array.isArray(frame)) break;
      const [kind, id, method, args] = frame[0] === 2 ? [2, null, frame[1], frame[2]] : frame;
      if (typeof method !== "string" || !Array.isArray(args) || args.length !== 1) break;
      const params = args[0];
      if (!params || typeof params !== "object" || Array.isArray(params)) break;
      if (kind === 2) peer.notification(method, params);
      else if (kind === 0 && Number.isSafeInteger(id)) {
        try {
          const result = await peer.request(method, params);
          send([1, id, null, result]);
          if (method === "session.hello") socket.setTimeout(0);
        } catch (error) {
          send([1, id, error instanceof Error ? error.message : String(error), null]);
        }
      } else break;
    }
  } finally {
    peer.close();
    socket.destroy();
  }
}

export async function listen(session: string, connect: (notify: Notify) => Peer) {
  const dir = join(homedir(), ".local/state/pi-surface");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.uid !== process.getuid?.()) throw new Error(`不安全的 Surface 目录：${dir}`);
  await chmod(dir, 0o700);
  const path = join(dir, session + ".sock");
  if (Buffer.byteLength(path) > (process.platform === "darwin" ? 103 : 107))
    throw new Error(`Socket 路径过长：${path}`);
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    void serve(socket, connect).catch(() => socket.destroy());
  });
  const bind = async () => {
    server.listen(path).unref();
    await once(server, "listening");
  };
  try {
    await bind();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || !(await lstat(path)).isSocket()) throw error;
    const probe = createConnection(path);
    try {
      await once(probe, "connect");
      throw new Error("另一 Pi 实例已在此会话提供 Surface");
    } catch (failure) {
      if ((failure as NodeJS.ErrnoException).code !== "ECONNREFUSED") throw failure;
    } finally {
      probe.destroy();
    }
    await unlink(path);
    await bind();
  }
  return () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
}
