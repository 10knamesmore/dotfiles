import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { basename, dirname, join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { lookup } from "mrmime";

function hidden(part: string) {
  return part.startsWith(".");
}

async function previewFile(root: string, parts: string[]) {
  if (parts.some(hidden)) return;
  const file = await realpath(join(root, ...parts));
  // A symlink can point outside the preview or into a hidden directory.
  if (relative(root, file).split("/").some(hidden) || !(await stat(file)).isFile()) return;
  return file;
}

export class HtmlPreview {
  private readonly roots = new Map<string, string>();
  private origin?: Promise<string>;
  private readonly server = createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    void this.serve(request.url!, response).catch(() => {
      if (!response.headersSent) response.writeHead(404).end("Not found");
    });
  });

  // Rendering a link must not start a listener or grant access to a directory.
  page(file: string) {
    const id = randomUUID();
    return async () => {
      this.origin ??= this.listen();
      const origin = await this.origin;
      const root = await realpath(dirname(file));
      if (!(await previewFile(root, [basename(file)]))) throw new Error(`无法预览 HTML：${file}`);
      this.roots.set(id, root);
      return `${origin}/${id}/${encodeURIComponent(basename(file))}`;
    };
  }

  private async listen() {
    this.server.listen(0, "127.0.0.1");
    await once(this.server, "listening");
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("HTML preview has no TCP address");
    return `http://localhost:${address.port}`;
  }

  private async serve(url: string, response: ServerResponse) {
    const [, id, ...parts] = decodeURIComponent(url.split("?", 1)[0]!).split("/");
    const root = id && this.roots.get(id);
    const file = root && (await previewFile(root, parts));
    if (!file) return void response.writeHead(404).end();
    const type = lookup(file) ?? "application/octet-stream";
    response.writeHead(200, {
      "Content-Type": type === "text/html" ? "text/html; charset=utf-8" : type,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    if (response.req.method === "HEAD") return void response.end();
    await pipeline(createReadStream(file), response);
  }

  async close() {
    if (!this.origin) return;
    await this.origin.catch(() => {});
    this.server.close();
    this.server.closeAllConnections();
  }
}
