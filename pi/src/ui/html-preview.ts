import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { basename, dirname, join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { lookup } from "mrmime";
import { openBrowser } from "./open-browser.ts";

const run = promisify(execFile);

interface Forward {
  block_id: string;
  session_id: string;
  direction: string;
  connect: string;
}

async function previewForwards(block: string, target: string) {
  const { stdout } = await run("rex", ["forward", "ls", "-s", block, "--json"]);
  const { forwards }: { forwards: Forward[] } = JSON.parse(stdout);
  return forwards.filter((forward) => forward.direction === "local" && forward.connect === target);
}

function hidden(part: string) {
  return part.startsWith(".");
}

async function previewFile(root: string, parts: string[]) {
  if (parts.some(hidden)) {
    return;
  }
  const file = await realpath(join(root, ...parts));
  // A symlink can point outside the preview or into a hidden directory.
  if (relative(root, file).split("/").some(hidden) || !(await stat(file)).isFile()) {
    return;
  }
  return file;
}

export class HtmlPreview {
  private readonly roots = new Map<string, string>();
  private readonly forwards = new Map<string, string>();
  private pending = Promise.resolve();
  private origin?: string;
  private readonly server = createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    void this.serve(request.url!, response).catch(() => {
      if (!response.headersSent) {
        response.writeHead(404).end("Not found");
      }
    });
  });

  // Rendering a link must not start a listener or grant access to a directory.
  opener(file: string) {
    const id = randomUUID();
    return () => {
      // tlink can dispatch another click or close its receiver before rex open finishes.
      const opening = this.pending.then(() => this.open(file, id));
      this.pending = opening.catch(() => {});
      return opening;
    };
  }

  private async open(file: string, id: string) {
    const root = await realpath(dirname(file));
    if (!(await previewFile(root, [basename(file)]))) {
      throw new Error(`无法预览 HTML：${file}`);
    }
    this.origin ??= await this.listen();
    this.roots.set(id, root);
    const url = `${this.origin}/${id}/${encodeURIComponent(basename(file))}`;
    const block = process.env.REX_BLOCK;
    if (!block) {
      return openBrowser(url);
    }

    // rex open can reuse a user's existing forward and does not return a tunnel ID.
    const target = new URL(url).host;
    const before = new Set((await previewForwards(block, target)).map((f) => f.block_id));
    try {
      await openBrowser(url);
    } finally {
      for (const { block_id, session_id } of await previewForwards(block, target)) {
        if (!before.has(block_id)) {
          this.forwards.set(block_id, session_id);
        }
      }
    }
  }

  private async listen() {
    this.server.listen(0, "127.0.0.1");
    await once(this.server, "listening");
    const address = this.server.address();
    if (!address || typeof address === "string") {
      throw new Error("HTML preview has no TCP address");
    }
    return `http://localhost:${address.port}`;
  }

  private async serve(url: string, response: ServerResponse) {
    const [, id, ...parts] = decodeURIComponent(url.split("?", 1)[0]!).split("/");
    const root = id && this.roots.get(id);
    const file = root && (await previewFile(root, parts));
    if (!file) {
      return void response.writeHead(404).end();
    }
    const type = lookup(file) ?? "application/octet-stream";
    response.writeHead(200, {
      "Content-Type": type === "text/html" ? "text/html; charset=utf-8" : type,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    if (response.req.method === "HEAD") {
      return void response.end();
    }
    await pipeline(createReadStream(file), response);
  }

  async close() {
    await this.pending;
    if (!this.origin) {
      return;
    }
    try {
      await Promise.all(
        Array.from(this.forwards, ([id, session]) => run("rex", ["forward", "close", "-s", session, id])),
      );
    } finally {
      this.server.close();
      this.server.closeAllConnections();
    }
  }
}
