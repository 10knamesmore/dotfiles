import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const hyperlinkStart = /(\x1b\]8;[^\x00-\x1f;]*;)([^\x00-\x1f]+)(\x1b\\|\x07)/g;
const lineFragment = /#[Ll]?([1-9][0-9]*)$/u;

function parseFile(href: string, cwd: string): { path: string; line?: string } | undefined {
  try {
    if (href.startsWith("file:")) {
      const url = new URL(href);
      const line = lineFragment.exec(url.hash)?.[1];
      if (url.search || (url.hash && !line)) {
        return;
      }
      return { path: fileURLToPath(url), line };
    }

    const line = lineFragment.exec(href);
    const target = line ? href.slice(0, line.index) : href;
    if (!target || /[?#]/u.test(target) || target.startsWith("//") || /^[\w+.-]+:/u.test(target)) {
      return;
    }
    if (!line && !/^(?:\/|~\/|\.\.?\/)/u.test(target)) {
      return;
    }
    const path = decodeURIComponent(target);
    return { path: path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(cwd, path), line: line?.[1] };
  } catch {
    return;
  }
}

export function fileTarget(href: string, cwd: string) {
  const target = parseFile(href, cwd);
  if (!target || target.path.includes("\0")) {
    return;
  }
  const line = target.line ? Number(target.line) : undefined;
  if (line && line > 0xffff_ffff) {
    return;
  }
  return { cwd, path: target.path, line };
}

export function createFileLinkTransform(
  file: (path: string, options: { cwd: string; line?: number }) => string,
  cwd: () => string,
) {
  return (data: string) =>
    data.replace(hyperlinkStart, (sequence: string, prefix: string, href: string, end: string) => {
      const target = fileTarget(href, cwd());
      return target ? `${prefix}${file(target.path, target)}${end}` : sequence;
    });
}
