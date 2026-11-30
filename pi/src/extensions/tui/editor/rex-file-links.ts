import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Terminal } from "@earendil-works/pi-tui";

const hyperlinkStart = /(\x1b\]8;[^\x00-\x1f;]*;)([^\x00-\x1f]+)(\x1b\\|\x07)/g;
const lineFragment = /#[Ll]([1-9][0-9]*)$/u;

function fileTarget(href: string, cwd: string): { path: string; line?: string } | undefined {
  try {
    if (href.startsWith("file:")) {
      const url = new URL(href);
      const line = lineFragment.exec(url.hash)?.[1];
      if (url.search || (url.hash && !line)) return;
      return { path: fileURLToPath(url), line };
    }

    const line = lineFragment.exec(href);
    const target = line ? href.slice(0, line.index) : href;
    if (!target || /[?#]/u.test(target) || target.startsWith("//") || /^[\w+.-]+:/u.test(target)) return;
    if (!line && !/^(?:\/|~\/|\.\.?\/)/u.test(target)) return;
    const path = decodeURIComponent(target);
    return { path: path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(cwd, path), line: line?.[1] };
  } catch {
    return;
  }
}

export function installRexFileLinks(terminal: Terminal, cwd: () => string): (() => void) | undefined {
  const { TERM_PROGRAM: term, REX_SESSION: session, REX_BLOCK: block } = process.env;
  if (term !== "rex" || !session || !block) return;

  const write = terminal.write;
  const writeWithRexLinks: Terminal["write"] = (data) => {
    write.call(
      terminal,
      data.replace(hyperlinkStart, (sequence: string, prefix: string, href: string, end: string) => {
        const directory = cwd();
        const target = fileTarget(href, directory);
        if (!target) return sequence;
        const params = new URLSearchParams({ session, block, cwd: directory, path: target.path });
        if (target.line) params.set("line", target.line);
        return `${prefix}pi-rex-file://open?${params.toString().replaceAll("+", "%20")}${end}`;
      }),
    );
  };

  terminal.write = writeWithRexLinks;
  return () => {
    if (terminal.write === writeWithRexLinks) terminal.write = write;
  };
}
