import type { Terminal } from "@earendil-works/pi-tui";

type Transform = (data: string) => string;
const outputs = new WeakMap<Terminal, { write: Terminal["write"]; transforms: Set<Transform> }>();

/** File link and image transforms may be disposed in either order on /reload. */
export function transformTerminalOutput(terminal: Terminal, transform: Transform): () => void {
  let output = outputs.get(terminal);
  if (!output) {
    const write = terminal.write;
    const transforms = new Set<Transform>();
    output = { write, transforms };
    outputs.set(terminal, output);
    terminal.write = (data) => {
      for (const fn of transforms) {
        data = fn(data);
      }
      if (data) {
        write.call(terminal, data);
      }
    };
  }
  output.transforms.add(transform);
  return () => {
    if (!output.transforms.delete(transform) || output.transforms.size) {
      return;
    }
    terminal.write = output.write;
    outputs.delete(terminal);
  };
}
