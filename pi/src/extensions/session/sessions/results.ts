import { truncateHead, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createDeliveryBody, type DeliveryRunResult } from "../../workflow/subagent-workflow/src/delivery-message.ts";
import type { SubagentRunner } from "../../workflow/subagent-workflow/src/runner/runner.ts";
import { queueAcknowledgedDelivery } from "../../workflow/subagent-workflow/src/store/delivery-marker.ts";
import type { SubagentHandle, SubagentResult } from "../../workflow/subagent-workflow/src/types.ts";

const resultOutcomes = {
  completed: "success",
  failed: "error",
  aborted: "aborted",
} as const;

export function resultMessage(result: SubagentResult): string {
  const preview = truncateHead(result.text, { maxBytes: 32_000, maxLines: 1000 });
  return JSON.stringify({
    sessionId: result.id,
    label: result.resolved.label,
    outcome: resultOutcomes[result.status],
    content: preview.content,
    error: result.error,
    durationMs: result.durationMs,
    usage: result.usage,
    entryId: result.entryId,
    ...(preview.truncated
      ? { truncated: true, fullContent: "Use pi_use with sessionId to read the full answer." }
      : {}),
  });
}

export function resultView(result: SubagentResult, group?: string): DeliveryRunResult {
  return {
    kind: "subagent",
    runId: result.id,
    label: result.resolved.label,
    group,
    cwd: result.resolved.cwd,
    status: result.status,
    body: createDeliveryBody(result.text, "markdown"),
    failures: result.error ? [result.error] : undefined,
    model: `${result.resolved.provider}/${result.resolved.modelId}`,
    thinkingLevel: result.resolved.thinkingLevel,
    usage: result.usage,
    durationMs: result.durationMs,
  };
}

export function deliverResult(
  pi: ExtensionAPI,
  runner: SubagentRunner,
  parentId: string,
  handle: SubagentHandle,
  result: SubagentResult,
): void {
  const warning = runner.finalizedRunWarning(handle.runId);
  const view = resultView(result, handle.spec.group);
  if (warning) {
    view.warnings = [warning];
  }
  try {
    queueAcknowledgedDelivery(pi, {
      sessionId: parentId,
      message: `[Subagent result]\n${resultMessage(result)}`,
      runs: [view],
      targets: [{ runDir: handle.runDir, identity: { generation: handle.generation! } }],
    });
  } finally {
    runner.markDelivered(handle.runId);
  }
}
