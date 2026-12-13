import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerBashBackground } from "./extension.js";

export default function (pi: ExtensionAPI): void {
  registerBashBackground(pi, "subagent");
}
