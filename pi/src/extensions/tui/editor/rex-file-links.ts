import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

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

export async function createRexFileLinkTransform(pi: ExtensionAPI, cwd: () => string) {
  const { TERM_PROGRAM: term, REX_BLOCK: block } = process.env;
  if (term !== "rex" || !block) return;

  const result = await pi.exec("rex", ["whoami", "--json"]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "rex whoami failed");
  const endpoint: unknown = JSON.parse(result.stdout).tailscale?.https?.url;
  if (typeof endpoint !== "string" || !endpoint) throw new Error("Rex has no Tailscale HTTPS endpoint");

  return (data: string) =>
    data.replace(hyperlinkStart, (sequence: string, prefix: string, href: string, end: string) => {
      const directory = cwd();
      const target = fileTarget(href, directory);
      if (!target) return sequence;
      const params = new URLSearchParams({ endpoint, block, cwd: directory, path: target.path });
      if (target.line) params.set("line", target.line);
      return `${prefix}pi-rex-file://open?${params.toString().replaceAll("+", "%20")}${end}`;
    });
}
