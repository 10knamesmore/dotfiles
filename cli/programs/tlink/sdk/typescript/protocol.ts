import { resolve } from "node:path";

function message(json: string): Record<string, unknown> {
  const value: unknown = JSON.parse(json);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected a JSON object from tlink");
  }
  return value as Record<string, unknown>;
}

function isLink(value: unknown, base: string): value is string {
  return (
    typeof value === "string" &&
    value.startsWith(`${base}?`) &&
    !/[\x00-\x20\x7f#]/u.test(value) &&
    !!new URL(value).searchParams.get("origin")
  );
}

export function fileLinker(json: string, directory: string) {
  const { fileUrl } = message(json);
  if (!isLink(fileUrl, "tlink://file/open")) throw new Error("Invalid fileUrl from tlink context");

  return (path: string, { cwd = directory, line }: { cwd?: string; line?: number } = {}): string => {
    if (!path || path.includes("\0") || cwd.includes("\0")) throw new Error("Invalid tlink file path or cwd");
    cwd = resolve(directory, cwd);
    const query = new URLSearchParams({ cwd, path: resolve(cwd, path) });
    if (line !== undefined) {
      if (!Number.isInteger(line) || line < 1 || line > 0xffff_ffff) {
        throw new RangeError("tlink line must be an integer from 1 to 4294967295");
      }
      query.set("line", String(line));
    }
    return `${fileUrl}&${query}`;
  };
}

export function readyTemplate(json: string): string {
  const { type, receiver, urlTemplate } = message(json);
  if (
    type !== "ready" ||
    typeof receiver !== "string" ||
    !/^[0-9a-f]{32}$/iu.test(receiver) ||
    !isLink(urlTemplate, `tlink://event/${receiver}/{token}`)
  ) {
    throw new Error("Expected a ready message from tlink listen");
  }
  return urlTemplate;
}

export function eventToken(token: unknown): string {
  if (typeof token !== "string" || !/^(?!\.{1,2}$)[A-Za-z0-9_.~-]{1,256}$/u.test(token)) {
    throw new Error("Invalid tlink event token");
  }
  return token;
}

export function parseEvent(json: string): { token: string } {
  const { type, token } = message(json);
  if (type !== "event") throw new Error("Expected an event from tlink listen");
  return { token: eventToken(token) };
}
