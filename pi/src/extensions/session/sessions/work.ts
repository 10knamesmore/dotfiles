import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { RunSummary } from "../../workflow/subagent-workflow/src/store/run-projection.js";
import type { TodoPhase } from "../../workflow/todo/model.js";

interface Work {
  todo: TodoPhase[];
  subagents: RunSummary[];
}

const query = "dotfiles:sessions:work";

export function reportWork(pi: ExtensionAPI, snapshot: () => Partial<Work>): void {
  pi.events.on(query, (target) => {
    if (target && typeof target === "object") {
      Object.assign(target, snapshot());
    }
  });
}

export function currentWork(pi: ExtensionAPI): Work {
  const work: Work = { todo: [], subagents: [] };
  pi.events.emit(query, work);
  return work;
}
