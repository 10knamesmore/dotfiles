import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

export function resolveImagePath(path: string): string {
  if (isAbsolute(path)) {
    return path;
  }
  return path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(path);
}
