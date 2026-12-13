import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";
import type { SubagentSpec } from "./types.ts";
import { MODEL_TIERS, type ModelTier } from "@dotfiles/pi-config";

/** Public requests select a tier; the runner receives its resolved model. */
export type TierSubagentSpec = Omit<SubagentSpec, "model" | "modelTier"> & {
  model: ModelTier;
};

/** Explicit overrides an orchestrator may pick. */
const THINKING_LEVEL_OVERRIDES = ["medium", "xhigh", "max"] as const;

export function choices<const Values extends readonly string[]>(
  values: Values,
  options: { description?: string } = {},
) {
  return Type.Unsafe<Values[number]>({ type: "string", enum: [...values], ...options });
}

const ThinkingLevelSchema = choices(THINKING_LEVEL_OVERRIDES, {
  description: "Child reasoning level. Omit to inherit the parent conversation's current level.",
});

export const SubagentPromptSchema = Type.String({
  minLength: 1,
  description: "Initial instructions. Include the necessary context unless using fork.",
});

export const MODEL_DESCRIPTION =
  "Required model tier: max, high, or mid. Use the current model-tier mappings and guidance in the system prompt. Provider/model-id strings are not accepted. No default or parent-model inheritance.";

/** Options shared by the subagent tool and workflow agent() calls. */
export const PublicSubagentOptionFields = {
  model: choices(MODEL_TIERS, { description: MODEL_DESCRIPTION }),
  thinkingLevel: Type.Optional(ThinkingLevelSchema),
  fork: Type.Optional(
    Type.String({ minLength: 1, description: "Full source session ID. Copy its current branch into a new session." }),
  ),
  cwd: Type.Optional(
    Type.String({
      description:
        "Child working directory. Omit to inherit the parent cwd; extension and tool discovery follows the child cwd.",
    }),
  ),
  label: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 128,
      description: "Short display label.",
    }),
  ),
};

/** Runtime contract for workflow agent(prompt, opts). */
const WorkflowAgentOptionsSchema = Type.Object(
  {
    ...PublicSubagentOptionFields,
    phase: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

type WorkflowAgentOptions = Omit<TierSubagentSpec, "prompt">;

export function validateWorkflowAgentOptions(value: unknown): WorkflowAgentOptions {
  const options = value === undefined ? {} : value;
  assertSchemaValue(WorkflowAgentOptionsSchema, options, "agent() options");
  return options as Static<typeof WorkflowAgentOptionsSchema> as WorkflowAgentOptions;
}

/** Throw a stable, field-addressed error for a TypeBox runtime contract. */
export function assertSchemaValue(schema: TSchema, value: unknown, label: string): void {
  for (const error of Value.Errors(schema, value)) {
    const details = error as typeof error & {
      keyword?: string;
      instancePath?: string;
      params?: { additionalProperties?: string[]; allowedValue?: unknown };
    };
    const unknownField = details.params?.additionalProperties?.[0];
    const escapedUnknownField = unknownField?.replaceAll("~", "~0").replaceAll("/", "~1");
    const path =
      escapedUnknownField === undefined
        ? (details.instancePath ?? "")
        : `${details.instancePath ?? ""}/${escapedUnknownField}`;
    const expected = details.keyword === "const" ? `; expected ${JSON.stringify(details.params?.allowedValue)}` : "";
    throw new TypeError(`Invalid ${label}${path}: ${error.message}${expected}`);
  }
}
