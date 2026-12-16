import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

// Resolve package directories so Pi honors each extension's manifest, including compiled entry points.
const extensions = [
  "apply-patch",
  "bash/subagent.ts",
  "codex-plugins",
  "fast",
  "python",
  "read",
  "session-activity",
  "session-compaction",
  "sessions",
  "web",
];

export function subagentResources() {
  return {
    noExtensions: true,
    noThemes: true,
    noPromptTemplates: true,
    additionalExtensionPaths: extensions.map((name) => join(getAgentDir(), "extensions", name)),
  };
}

export function subagentResourceArgs(): string[] {
  const resources = subagentResources();
  return [
    "--no-extensions",
    "--no-themes",
    "--no-prompt-templates",
    ...resources.additionalExtensionPaths.flatMap((path) => ["--extension", path]),
  ];
}
