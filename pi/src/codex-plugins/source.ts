import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import type { CodexPluginSource } from "@dotfiles/pi-config";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const git = promisify(execFile);
const gitUrl = /^(?:https?:\/\/|ssh:\/\/|git@[\w.-]+:|file:\/\/)/;

export async function readJson(path: string) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`${path}: ${error instanceof Error ? error.message : error}`);
  }
}

export function packagePath(root: string, path: string): string {
  const target = realpathSync(resolve(root, path));
  const rel = relative(realpathSync(root), target);
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    throw new Error(`Path outside ${root}: ${path}`);
  }
  return target;
}

async function checkout(url: string, ref = "HEAD") {
  if (!gitUrl.test(url)) {
    throw new Error(`Unsupported Git URL: ${url}`);
  }
  const cache = join(getAgentDir(), "cache", "codex-plugins");
  const target = join(
    cache,
    createHash("sha256")
      .update(JSON.stringify([url, ref]))
      .digest("hex"),
  );
  if (existsSync(target)) {
    return target;
  }
  await mkdir(cache, { recursive: true });
  const temp = await mkdtemp(join(cache, ".checkout-"));
  try {
    await git("git", ["init", "--quiet", temp]);
    await git("git", ["-C", temp, "fetch", "--depth=1", "--", url, ref], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    await git("git", ["-C", temp, "checkout", "--quiet", "--detach", "FETCH_HEAD"]);
    try {
      await rename(temp, target);
    } catch (error) {
      if (!existsSync(target)) {
        throw error;
      }
    }
    return target;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function pluginRoot(entry: CodexPluginSource) {
  const source = "source" in entry ? entry.source : entry.marketplace;
  if (entry.ref && !gitUrl.test(source)) {
    throw new Error(`ref requires a Git URL: ${source}`);
  }
  const root = gitUrl.test(source)
    ? await checkout(source, entry.ref)
    : realpathSync(resolve(getAgentDir(), source.replace(/^~(?=\/|$)/, homedir())));
  if ("source" in entry) {
    return root;
  }

  const catalog = await readJson(join(root, ".agents/plugins/marketplace.json"));
  const item = catalog.plugins.find((item: { name: string }) => item.name === entry.plugin);
  if (!item) {
    throw new Error(`No plugin named ${entry.plugin} in ${source}`);
  }
  const location = item.source;
  if (typeof location === "string") {
    return packagePath(root, location);
  }
  switch (location.source) {
    case "local": {
      return packagePath(root, location.path);
    }
    case "url":
    case "git-subdir": {
      const repo = await checkout(location.url, location.sha ?? location.ref);
      return location.source === "git-subdir" ? packagePath(repo, location.path) : repo;
    }
    default: {
      throw new Error(`Unsupported marketplace source: ${location.source}`);
    }
  }
}
