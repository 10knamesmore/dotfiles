import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerBashBackground } from "./extension.ts";

export default function (pi: ExtensionAPI): void {
  registerBashBackground(pi, "subagent");
}
