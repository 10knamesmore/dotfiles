import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isModelTier, parsePersonalConfig, type ModelTiers, type PersonalConfig } from "./schema.js";

export {
  MODEL_TIERS,
  isModelTier,
  type FastMode,
  type ModelTier,
  type McpServers,
  type CodexPluginSource,
  type ModelTiers,
  type PersonalConfig,
  type WorkflowSettings,
} from "./schema.js";

/** One user-global file for personal extensions; Pi's native settings stay in settings.json. */
export function getPersonalConfigPath(): string {
  return join(getAgentDir(), "config.json");
}

/** Resolve only explicitly configured tiers whose provider model is available. */
export function resolveTierModel(
  tier: unknown,
  tiers: Readonly<ModelTiers>,
  registry: Pick<ExtensionContext["modelRegistry"], "getAvailable">,
) {
  if (!isModelTier(tier)) {
    throw new Error(
      'model must be "max", "high", or "mid"; provider/model-id values and omitted model are not accepted',
    );
  }
  const reference = tiers[tier];
  if (!reference) {
    throw new Error(
      `Model tier "${tier}" is not configured. Ask the user to configure it with /model-tiers or the "model-tier" field in ${getPersonalConfigPath()}.`,
    );
  }
  const model = registry.getAvailable().find((candidate) => `${candidate.provider}/${candidate.id}` === reference);
  if (!model) {
    throw new Error(
      `Model tier "${tier}" maps to unavailable model ${reference}. Ask the user to check the provider configuration or change the tier binding with /model-tiers.`,
    );
  }
  return model;
}

/** Read current disk contents. A missing file uses defaults; invalid configuration throws. */
export function readPersonalConfig(): PersonalConfig {
  const path = getPersonalConfigPath();
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return parsePersonalConfig({}, path);
    }
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON in personal configuration at ${path}`);
  }
  return parsePersonalConfig(value, path);
}

/** Read current values, change the caller's fields, and write the config back. */
export function updatePersonalConfig(update: (config: PersonalConfig) => void): void {
  const path = getPersonalConfigPath();
  const config = readPersonalConfig();
  update(config);
  const validated = parsePersonalConfig(config, path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(validated, null, 2)}\n`, { mode: 0o600 });
}
