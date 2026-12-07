import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

export const MODEL_TIERS = ["max", "high", "mid"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];
export type ModelTiers = Partial<Record<ModelTier, string>>;

export function isModelTier(value: unknown): value is ModelTier {
  return MODEL_TIERS.some((tier) => tier === value);
}

const WorkflowSettingsSchema = Type.Object(
  {
    maxConcurrentAgents: Type.Optional(Type.Union([Type.Literal("auto"), Type.Integer({ minimum: 1, maximum: 64 })])),
    workflowApproval: Type.Optional(Type.Union([Type.Literal("always-prompt"), Type.Literal("auto")])),
    agentTimeoutMinutes: Type.Optional(Type.Integer({ minimum: 0, maximum: 240 })),
    showStatusWidget: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export type WorkflowSettings = Required<Static<typeof WorkflowSettingsSchema>>;

const DEFAULT_WORKFLOW_SETTINGS: Readonly<WorkflowSettings> = {
  maxConcurrentAgents: "auto",
  workflowApproval: "always-prompt",
  agentTimeoutMinutes: 0,
  showStatusWidget: true,
};

const ModelReferenceSchema = Type.String({ pattern: "^[^/\]+/\\S+$" });
const FastModeSchema = Type.Union([Type.Literal("fast"), Type.Literal("ultrafast")]);
export type FastMode = Static<typeof FastModeSchema>;

const text = Type.String({ minLength: 1 });
const strings = Type.Record(Type.String(), Type.String());
const serverFields = {
  description: text,
  enabled: Type.Optional(Type.Boolean()),
  mode: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("legacy")])),
};
const oauth = Type.Object(
  {
    scopes: Type.Optional(Type.Array(text)),
    clientId: Type.Optional(text),
    clientSecret: Type.Optional(text),
    issuer: Type.Optional(text),
    callbackPort: Type.Optional(Type.Integer({ minimum: 1, maximum: 65535 })),
  },
  { additionalProperties: false },
);
const McpServersSchema = Type.Record(
  Type.String(),
  Type.Union([
    Type.Object(
      { ...serverFields, command: text, args: Type.Optional(Type.Array(Type.String())), env: Type.Optional(strings) },
      { additionalProperties: false },
    ),
    Type.Object(
      {
        ...serverFields,
        url: Type.String({ pattern: "^https?://" }),
        headers: Type.Optional(strings),
        oauth: Type.Optional(oauth),
      },
      { additionalProperties: false },
    ),
  ]),
);
type PersonalMcpServers = Static<typeof McpServersSchema>;
type RuntimeServer<T> = T extends { description: string }
  ? Omit<T, "description"> & { description?: string; cwd?: string }
  : never;
export type McpServers = Record<string, RuntimeServer<PersonalMcpServers[string]>>;

const pluginOptions = {
  enabled: Type.Optional(Type.Boolean()),
  ref: Type.Optional(text),
  description: Type.Optional(text),
};
const CodexPluginSchema = Type.Union([
  Type.Object({ source: text, ...pluginOptions }, { additionalProperties: false }),
  Type.Object({ marketplace: text, plugin: text, ...pluginOptions }, { additionalProperties: false }),
]);
export type CodexPluginSource = Static<typeof CodexPluginSchema>;

const PersonalConfigSchema = Type.Object(
  {
    language: Type.Optional(Type.String({ minLength: 1 })),
    mcpServers: Type.Optional(McpServersSchema),
    codexPlugins: Type.Optional(Type.Array(CodexPluginSchema)),
    "subagent-workflow": Type.Optional(WorkflowSettingsSchema),
    "apply-patch": Type.Optional(
      Type.Object({ replaceEditAndWrite: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
    ),
    fast: Type.Optional(Type.Record(ModelReferenceSchema, FastModeSchema)),
    "model-tier": Type.Optional(
      Type.Object(
        {
          max: Type.Optional(ModelReferenceSchema),
          high: Type.Optional(ModelReferenceSchema),
          mid: Type.Optional(ModelReferenceSchema),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: true },
);

/** Personal extension settings with defaults applied; other fields survive updates. */
export interface PersonalConfig {
  mcpServers: PersonalMcpServers;
  codexPlugins: CodexPluginSource[];
  /** Language requested by the todo and user-question tool descriptions. */
  language: string;
  /** User-selected provider/model-id bindings. Unconfigured tiers remain absent. */
  "model-tier": ModelTiers;
  "subagent-workflow": WorkflowSettings;
  /** Remove edit/write from the active tool set when apply_patch is active. */
  "apply-patch": { replaceEditAndWrite: boolean };
  /** The fast extension's selection by provider/model. Omitted models use Standard. */
  fast: Record<string, FastMode>;
  [key: string]: unknown;
}

/** Validate file input and apply defaults only to omitted fields. */
export function parsePersonalConfig(value: unknown, path: string): PersonalConfig {
  for (const error of Value.Errors(PersonalConfigSchema, value)) {
    throw new Error(`Invalid personal configuration at ${path}${error.instancePath}: ${error.message}`);
  }
  const config = value as Static<typeof PersonalConfigSchema>;
  return {
    ...config,
    mcpServers: config.mcpServers ?? {},
    codexPlugins: config.codexPlugins ?? [],
    language: config.language ?? "中文",
    "model-tier": config["model-tier"] ?? {},
    "subagent-workflow": { ...DEFAULT_WORKFLOW_SETTINGS, ...config["subagent-workflow"] },
    "apply-patch": { replaceEditAndWrite: false, ...config["apply-patch"] },
    fast: config.fast ?? {},
  };
}
