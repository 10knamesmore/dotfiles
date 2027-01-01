import { basename } from "node:path";
import type { SessionActivity } from "@dotfiles/pi-ui/session-activity";
import { toolActivityLabel } from "@dotfiles/pi-ui/status-format";
import { spinnerFrameAt } from "./spinner.ts";

/**
 * Prefix Pi writes in front of its own terminal title. Pi derives it from the
 * package config and the deployed package declares no `piConfig.name`, so the
 * literal default is stable for this distribution.
 */
const TITLE_PREFIX = "π";

/** Pi's own title, restored whenever the agent is idle. */
export function baseTitle(cwd: string, sessionName: string | undefined): string {
  const directory = basename(cwd);
  return sessionName ? `${TITLE_PREFIX} - ${sessionName} - ${directory}` : `${TITLE_PREFIX} - ${directory}`;
}

export function sessionTitle({ work, questions }: SessionActivity, identity: string): string {
  const prefix = questions.total ? `? ${questions.total} Question(s) · ` : "";
  if (work.kind === "ready") {
    return prefix + identity;
  }
  const label = work.kind === "tool" ? toolActivityLabel(work.tools) : work.kind.toUpperCase();
  return `${prefix}${spinnerFrameAt(Date.now())} ${label}`;
}
