/**
 * Child spec resolution shared by the subprocess backend and workflow
 * fingerprinting: model resolution, thinking inheritance and extension discovery.
 */

import {
  DefaultResourceLoader,
  getAgentDir,
  hasTrustRequiringProjectResources,
  ProjectTrustStore,
  SettingsManager,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { clampThinkingLevel } from "@earendil-works/pi-ai";
import type { SubagentSpec, ResolvedSpec, ThinkingLevel } from "../types.ts";
import type { ChildSession } from "./child-session.ts";
import { subagentResources } from "./resources.ts";

/** The slice of ExtensionContext the child spawn path actually consumes. */
export type ParentExtensionContext = Pick<ExtensionContext, "cwd" | "sessionManager" | "modelRegistry" | "model">;

export interface ParentContext {
  ctx: ParentExtensionContext;
  thinkingLevel: ThinkingLevel;
}

export interface ConstructedChild {
  session: ChildSession;
  resolved: ResolvedSpec;
}

export function parseModel(value: string, registry: ExtensionContext["modelRegistry"]): [string, string] {
  const slash = value.indexOf("/");
  if (slash < 1 || slash === value.length - 1) {
    // Stay strict (multiple providers can expose same-named models), but make
    // the most common authoring mistake - a bare model id - self-healing by
    // naming the qualified id when it is unambiguous.
    throw new Error(
      `Invalid resolved model ${JSON.stringify(value)}. Expected "provider/model-id"${suggestQualified(value, registry)}.`,
    );
  }
  return [value.slice(0, slash), value.slice(slash + 1)];
}

/**
 * Validate an internal model reference after tier resolution.
 * Returns undefined when the model
 * resolves; otherwise a message with a near-miss suggestion (the exact id
 * under another provider, or the same name tokens in a different order, e.g.
 * anthropic/claude-5-sonnet -> claude-bridge/claude-sonnet-5).
 */
export function unknownModelError(value: string, registry: ExtensionContext["modelRegistry"]): string | undefined {
  let provider: string;
  let id: string;
  try {
    [provider, id] = parseModel(value, registry);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  if (registry.find(provider, id)) {
    return undefined;
  }
  const tokens = (name: string) =>
    name
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter(Boolean)
      .sort()
      .join("\u0000");
  const target = tokens(id);
  const suggestions = [
    ...new Set(
      registry
        .getAll()
        .filter((model) => model.id === id || tokens(model.id) === target)
        .map((model) => `"${model.provider}/${model.id}"`),
    ),
  ];
  const hint =
    suggestions.length > 0
      ? ` Did you mean ${suggestions.join(" or ")}?`
      : " Use a provider/model-id pair from the model list.";
  return `Model not found: ${value}.${hint}`;
}

function suggestQualified(bareId: string, registry: ExtensionContext["modelRegistry"]): string {
  const matches = registry
    .getAll()
    .filter((model) => model.id === bareId)
    .map((model) => `"${model.provider}/${model.id}"`);
  if (matches.length === 1) {
    return `, e.g. ${matches[0]}`;
  }
  if (matches.length > 1) {
    return ` (matches: ${matches.join(", ")})`;
  }
  return "";
}

/**
 * Resolve the child's model and the level it will actually run at. pi clamps
 * unsupported levels per model inside the child, so clamp here with the same
 * function: the run record, the UI receipt, and the workflow fingerprint must
 * show the effective level rather than the requested one.
 */
export function resolveModel(
  spec: SubagentSpec,
  ctx: Pick<ParentExtensionContext, "model" | "modelRegistry">,
  inheritedThinking: ThinkingLevel,
): { model: NonNullable<ExtensionContext["model"]>; thinking: ThinkingLevel } {
  const requested = spec.thinkingLevel ?? inheritedThinking;
  // Only an OMITTED model inherits; an empty string is an authoring error and
  // must fail loudly like any other invalid reference.
  if (spec.model === undefined) {
    if (!ctx.model) {
      throw new Error("No model is active in the parent session, and the spec does not name one");
    }
    return { model: ctx.model, thinking: clampThinkingLevel(ctx.model, requested) };
  }
  const [provider, id] = parseModel(spec.model, ctx.modelRegistry);
  const model = ctx.modelRegistry.find(provider, id);
  if (!model) {
    throw new Error(unknownModelError(spec.model, ctx.modelRegistry));
  }
  return { model, thinking: clampThinkingLevel(model, requested) };
}

/**
 * The prospective extension environment for a child cwd: what a child pi
 * process discovers there. Workflow call fingerprints record its statically
 * declared tool names, so replay decisions compare the same scan resume will
 * recompute. Never enable untrusted project configuration to perform a scan.
 */
export interface ChildExtensionEnvironment {
  /** Sorted, deduped tool names declared by the extensions a child discovers. */
  extensionTools: string[];
}

export async function loadChildExtensionEnvironment(cwd: string): Promise<ChildExtensionEnvironment> {
  // Real settings, not inMemory(): installed packages (web access, MCP, ...)
  // are resolved from the settings manager's package list, and an empty
  // in-memory settings object would silently strip every installed extension
  // from children - on a minimal-base pi that leaves them with builtins only.
  const agentDir = getAgentDir();
  const projectTrusted = new ProjectTrustStore(agentDir).get(cwd) ?? !hasTrustRequiringProjectResources(cwd);
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted });
  const extensionTools = new Set<string>();
  const resourceLoader = new DefaultResourceLoader({
    ...subagentResources(),
    cwd,
    agentDir,
    settingsManager,
    extensionsOverride: (base) => {
      for (const extension of base.extensions) {
        for (const name of extension.tools.keys()) {
          extensionTools.add(name);
        }
      }
      return base;
    },
  });
  await resourceLoader.reload();
  return { extensionTools: [...extensionTools].sort() };
}
