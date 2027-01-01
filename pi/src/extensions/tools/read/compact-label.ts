import { realpathSync } from "node:fs";
import { basename, dirname, relative } from "node:path";
import { getReadmePath, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const resources = new Set(["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"]);

function skillDirectories(pi: ExtensionAPI) {
  const directories = new Map<string, string>();
  for (const { source, sourceInfo } of pi.getCommands()) {
    if (source !== "skill" || basename(sourceInfo.path) !== "SKILL.md") {
      continue;
    }
    const dir = dirname(sourceInfo.path);
    const name = basename(dir);
    directories.set(dir, name);
    try {
      directories.set(realpathSync.native(dir), name);
    } catch {
      // A skill referenced by a restored session may no longer be on disk.
    }
  }
  return directories;
}

type CompactLabel = { kind: "skill" | "docs" | "resource"; label: string };

export function createCompactLabeler(pi: ExtensionAPI) {
  const packageDir = dirname(getReadmePath());
  let skills: Map<string, string> | undefined;
  return (file: string, pathLabel: string): CompactLabel | undefined => {
    const name = basename(file);
    if (name === "SKILL.md") {
      return { kind: "skill", label: basename(dirname(file)) || name };
    }

    const local = relative(packageDir, file);
    if (local.startsWith("docs/")) {
      return { kind: "docs", label: local.slice("docs/".length) };
    }
    if (local === "README.md" || local.startsWith("examples/")) {
      return { kind: "docs", label: local };
    }
    if (resources.has(name)) {
      return { kind: "resource", label: pathLabel };
    }

    if (!/\.md$/i.test(name)) {
      return;
    }
    // Extension-provided skills are discovered after session_start.
    skills ??= skillDirectories(pi);
    for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
      const skill = skills.get(dir);
      if (skill) {
        return { kind: "skill", label: `${skill}/${relative(dir, file)}` };
      }
    }
    return undefined;
  };
}
