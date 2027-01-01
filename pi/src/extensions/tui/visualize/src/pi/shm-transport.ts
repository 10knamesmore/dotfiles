import { loadNative, type SharedMemory } from "@dotfiles/pi-native";
import { DIRECT_UPLOAD } from "@dotfiles/pi-ui/image-placements";
import { transformTerminalOutput } from "@dotfiles/pi-ui/terminal-output";
import { allocateImageId, getCapabilities, type TUI } from "@earendil-works/pi-tui";

const END = "\x1b\\";
const LAST_CHUNK = "\x1b_Gm=0;";
const encodeName = (shm: SharedMemory) => Buffer.from(shm.name).toString("base64");

export function installImageTransport(tui: TUI): () => void {
  if (getCapabilities().images !== "kitty") {
    return () => {};
  }
  let probe: SharedMemory;
  try {
    probe = loadNative().shareBytes(Buffer.alloc(3));
  } catch {
    return () => {};
  }
  const probeId = allocateImageId();
  const pending = new Map<number, SharedMemory[]>();
  let supported = false;
  let partial = "";
  const removeInput = tui.addInputListener((data) => {
    const reply = /^\x1b_Gi=(\d+)(?:,[^;]*)?;([^\x1b]*)\x1b\\$/.exec(data);
    if (!reply) {
      return;
    }
    const id = Number(reply[1]);
    if (id === probeId) {
      supported = reply[2] === "OK";
      probe.discard();
      clearTimeout(timeout);
      return { consume: true };
    }
    const queue = pending.get(id);
    if (!queue) {
      return;
    }
    queue.shift()!.discard();
    if (!queue.length) {
      pending.delete(id);
    }
    return { consume: true };
  });
  const timeout = setTimeout(() => probe.discard(), 2000);
  timeout.unref();
  tui.terminal.write(`\x1b_Ga=q,t=s,f=24,s=1,v=1,S=3,i=${probeId};${encodeName(probe)}${END}`);

  // Fullscreen Pi has already replaced cache hits with a=p at this point. Regular mode
  // can split a transmission across terminal.write calls at its 1 MiB flush boundary.
  const removeOutput = transformTerminalOutput(tui.terminal, (chunk) => {
    if (!supported) {
      return chunk;
    }
    const data = partial + chunk;
    partial = "";
    let start = 0;
    let output = "";
    for (;;) {
      const at = data.indexOf(DIRECT_UPLOAD, start);
      if (at < 0) {
        const esc = data.lastIndexOf("\x1b");
        if (esc >= start && data.length - esc < DIRECT_UPLOAD.length && DIRECT_UPLOAD.startsWith(data.slice(esc))) {
          partial = data.slice(esc);
          return output + data.slice(start, esc);
        }
        return output + data.slice(start);
      }
      output += data.slice(start, at);
      const semicolon = data.indexOf(";", at);
      const header = semicolon < 0 ? "" : data.slice(at + DIRECT_UPLOAD.length, semicolon);
      const last = /(?:^|,)m=1(?:,|$)/.test(header) ? data.indexOf(LAST_CHUNK, semicolon) : semicolon;
      const end = last < 0 ? -1 : data.indexOf(END, last);
      if (end < 0) {
        partial = data.slice(at);
        return output;
      }
      start = end + END.length;
      const id = Number(/(?:^|,)i=(\d+)/.exec(header)?.[1]);
      const png = Buffer.from(data.slice(semicolon + 1, end).replaceAll(/\x1b\\\x1b_Gm=[01];/g, ""), "base64");
      try {
        const shm = loadNative().shareBytes(png);
        const queue = pending.get(id) ?? [];
        queue.push(shm);
        pending.set(id, queue);
        const controls = header.split(",").filter((key) => !/^[mq]=/.test(key));
        output += `\x1b_Ga=T,t=s,${controls.join(",")},S=${png.length};${encodeName(shm)}${END}`;
      } catch {
        output += data.slice(at, start);
      }
    }
  });
  return () => {
    removeOutput();
    if (partial) {
      tui.terminal.write(partial);
    }
    removeInput();
    clearTimeout(timeout);
    probe.discard();
    for (const queue of pending.values()) {
      for (const shm of queue) {
        shm.discard();
      }
    }
    pending.clear();
  };
}
