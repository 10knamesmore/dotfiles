import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveTierModel, type ModelTiers } from "@dotfiles/pi-config";
import type { TierSubagentSpec } from "../subagent-spec.ts";
import type { SubagentSpec } from "../types.ts";

/** Pin the actual model before queueing; keep the chosen tier in the run record. */
export function resolveTierSpec(
  spec: TierSubagentSpec,
  tiers: Readonly<ModelTiers>,
  registry: Pick<ExtensionContext["modelRegistry"], "getAvailable">,
): SubagentSpec {
  const model = resolveTierModel(spec.model, tiers, registry);
  return { ...spec, model: `${model.provider}/${model.id}`, modelTier: spec.model };
}
