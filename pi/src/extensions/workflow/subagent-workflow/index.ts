import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { onPeerStart } from "../../session/sessions/role.js";

export default function workflowResources(pi: ExtensionAPI): void {
  const skill = fileURLToPath(new URL("./skills/workflow-authoring/SKILL.md", import.meta.url));
  onPeerStart(pi, () => {
    pi.on("resources_discover", () => ({ skillPaths: [skill] }));
  });
}
