import { createConnection, type Socket } from "node:net";
import { decodeMultiStream, encode } from "@msgpack/msgpack";

export interface Instance {
  instance_id: string;
  socket: string;
  rex_block: string | null;
  paired_rex_block: string | null;
}

export interface NeovimLocation {
  path: string;
  line: number;
  modified: boolean;
  selection?:
    { kind: "line"; anchor: number } | { kind: "char" | "block"; anchor: number; start_col: number; end_col: number };
}

type Reply = (error: Error | null, result?: unknown) => void;
type Incoming =
  [kind: 1, id: number, error: [number, string] | null, result: unknown] | [kind: 2, method: string, params: unknown[]];

/** A discovery connection becomes the UI channel only after Neovim accepts pair(). */
export class Editor {
  private readonly socket: Socket;
  private readonly pending = new Map<number, Reply>();
  private sequence = 0;
  private channel = 0;
  onLocation?: (location: NeovimLocation) => void;
  onClose?: () => void;

  private constructor(readonly instance: Instance) {
    this.socket = createConnection(instance.socket);
    void this.receive();
  }

  static async open(instance: Instance): Promise<Editor> {
    const editor = new Editor(instance);
    try {
      const info = await editor.request("nvim_get_chan_info", [0]);
      editor.channel = (info as { id: number }).id;
      return editor;
    } catch (error) {
      editor.close();
      throw error;
    }
  }

  get closed(): boolean {
    return this.socket.destroyed;
  }

  close(): void {
    this.socket.destroy();
  }

  private async receive(): Promise<void> {
    let failure = new Error("Neovim 已断开");
    try {
      for await (const message of decodeMultiStream(this.socket)) {
        const frame = message as Incoming;
        if (frame[0] === 1) {
          const [, id, error, result] = frame;
          this.pending.get(id)?.(error ? new Error(error[1]) : null, result);
        } else if (frame[1] === "pi_nvim_location") {
          this.onLocation?.(frame[2][0] as NeovimLocation);
        }
      }
    } catch (error) {
      if (error instanceof Error) failure = error;
    } finally {
      this.close();
      for (const reply of this.pending.values()) reply(failure);
      this.onClose?.();
    }
  }

  private request(method: string, args: unknown[]): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("Neovim 已断开"));
    const id = ++this.sequence;
    const data = encode([0, id, method, args]);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => this.pending.get(id)?.(new Error("Neovim 响应超时")), 1500);
      this.pending.set(id, (error, result) => {
        clearTimeout(timeout);
        this.pending.delete(id);
        if (error) reject(error);
        else resolve(result);
      });
      this.socket.write(data);
    });
  }

  call<T>(method: "details" | "pair" | "preview" | "unpair" | "update", ...args: unknown[]): Promise<T> {
    return this.request("nvim_exec_lua", [
      `return require("pi_bridge").${method}(...)`,
      [this.channel, this.instance.instance_id, ...args],
    ]) as Promise<T>;
  }
}
