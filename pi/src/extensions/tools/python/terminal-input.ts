import type { Input } from "@dotfiles/pi-native";
import {
  decodePrintableKey,
  isKeyRelease,
  isKittyProtocolActive,
  parseKey,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";

const pasteStart = "\x1b[200~";
const pasteEnd = "\x1b[201~";

// Ghostty takes US key positions, including for symbols that Pi reports with Shift consumed.
const shifted = `~!@#$%^&*()_+{}|:"<>?`;
const unshifted = "`1234567890-=[]\\;',./";

function nativeKey(chord: string): string | undefined {
  // The last character can itself be the "+" key.
  const start = chord.slice(0, -1).lastIndexOf("+") + 1;
  const mods = chord.slice(0, start);
  const key = chord.slice(start);
  if (key === "pageUp") {
    return mods + "page_up";
  }
  if (key === "pageDown") {
    return mods + "page_down";
  }
  if (key === "clear") {
    return undefined;
  }

  const symbol = shifted.indexOf(key);
  if (symbol < 0 && !/^[A-Z]$/.test(key)) {
    return chord;
  }
  const base = symbol < 0 ? key.toLowerCase() : unshifted[symbol];
  return (mods.includes("shift+") ? mods : "shift+" + mods) + base;
}

function keyName(data: string): string | undefined {
  // Preserve legacy Alt+b/f/n/p as letters; Pi aliases them to navigation commands.
  if (/^\x1b[!-~]$/.test(data)) {
    return `alt+${data[1]}`;
  }
  if (data === "\x1b[1~") {
    return "home";
  }
  if (data === "\x1b[4~") {
    return "end";
  }
  if (data === "\x08") {
    return "ctrl+h";
  }
  if (data === "\n" && !isKittyProtocolActive()) {
    return "ctrl+j";
  }
  if (data === "\x1e") {
    return "ctrl+6";
  }
  // Ghostty encodes Ctrl+/ as 0x1f and Ctrl+- as CSI-u.
  if (data === "\x1f") {
    return "ctrl+/";
  }
  if (data === "\x1b\x1f") {
    return "ctrl+alt+/";
  }
  return parseKey(data);
}

function decodeInput(data: string): Input | undefined {
  if (data.startsWith(pasteStart) && data.endsWith(pasteEnd)) {
    return { kind: "paste", text: data.slice(pasteStart.length, -pasteEnd.length) };
  }

  // Prefer committed text over the alternate US layout key in a Kitty report.
  const text = decodePrintableKey(data) ?? data;
  if (!/^[ -~]$/.test(text) && /^[^\p{Cc}\p{Cs}]+$/u.test(text)) {
    return { kind: "text", text };
  }

  const chord = keyName(data) ?? (text !== data ? parseKey(text) : undefined);
  const key = chord && nativeKey(chord);
  if (key) {
    return { kind: "key", key };
  }
  return undefined;
}

export class TerminalInput {
  private prefix = false;
  private highSurrogate = "";

  get pending(): boolean {
    return this.prefix;
  }

  handle(data: string): Input | "normal" | "once" | undefined {
    if (data.startsWith("\x1b[") && isKeyRelease(data)) {
      return undefined;
    }
    // Pi's StdinBuffer emits ordinary input one UTF-16 code unit at a time.
    if (/^[\ud800-\udbff]$/.test(data)) {
      this.highSurrogate = data;
      return undefined;
    }
    if (/^[\udc00-\udfff]$/.test(data)) {
      data = this.highSurrogate + data;
    }
    this.highSurrogate = "";

    const input = decodeInput(data);
    if (!input) {
      return undefined;
    }
    if (this.prefix) {
      this.prefix = false;
      if (input.key === "ctrl+n") {
        return "normal";
      }
      if (input.key === "ctrl+o") {
        return "once";
      }
    } else if (input.key === "ctrl+\\") {
      this.prefix = true;
      return undefined;
    }
    return input;
  }
}

export function mouseInput(event: TuiMouseEvent): Input | undefined {
  // Pi synthesizes click after dispatching both press and release to the same target.
  if (event.type === "click") {
    return undefined;
  }
  const modifiers = (["shift", "alt", "ctrl"] as const).filter((name) => event[name]);
  const mouse = { kind: "mouse", col: event.x, row: event.y, modifiers };
  if (event.type === "wheel") {
    const delta = event.wheelDelta;
    if (!delta) {
      return undefined;
    }
    return { ...mouse, action: "scroll", direction: delta < 0 ? "up" : "down", steps: Math.abs(delta) };
  }
  const action = event.type === "drag" ? "move" : event.type;
  if (event.button === "none") {
    return action === "move" ? { ...mouse, action } : undefined;
  }
  return { ...mouse, action, button: event.button };
}
