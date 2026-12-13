/** Globals supplied by the workflow VM, exported here for editor declarations. */
export interface WorkflowAgentOptions {
  /** Required model tier; provider/model IDs are not accepted. */
  model: "mid" | "high" | "max";
  /** Omit to inherit the parent's thinking level. */
  thinkingLevel?: "medium" | "xhigh" | "max";
  /** Omit to inherit the parent's working directory. */
  cwd?: string;
  /** Short name shown in workflow status. */
  label?: string;
  /** Phase for this child; use inside parallel and pipeline branches. */
  phase?: string;
  /** Source Session ID. Replay reuses a successful result even if the source has newer turns. */
  fork?: string;
}

export interface WorkflowAgentResult {
  /** The new Subagent's Session ID. Pass it as fork to start another Subagent from its history. */
  sessionId: string;
  /** Final assistant text. */
  content: string;
}

/** Run one Subagent. Failure or stopping the individual session resolves to null. */
export function agent(prompt: string, options: WorkflowAgentOptions): Promise<WorkflowAgentResult | null>;

export interface WorkflowConcurrency {
  /** Positive integer limiting this group. Omit to use the session's agent limit. */
  concurrency?: number;
}

/** Run branches concurrently and return results in input order. */
export function parallel<Results extends unknown[]>(
  thunks: { [Index in keyof Results]: () => Results[Index] },
  options?: WorkflowConcurrency,
): Promise<{ [Index in keyof Results]: Awaited<Results[Index]> }>;

export type WorkflowStage<Item> = (item: Item, previous: unknown) => unknown;

/** Run each item through the stages; stage one receives undefined as previous. */
export function pipeline<Item>(items: Item[], ...stages: WorkflowStage<Item>[]): Promise<unknown[]>;
/** Limit concurrent items while running each item's stages sequentially. */
export function pipeline<Item>(
  items: Item[],
  options: WorkflowConcurrency,
  ...stages: WorkflowStage<Item>[]
): Promise<unknown[]>;

/** Set the phase for subsequent children. Only call while the root scope is idle. */
export function phase(title: string): void;

/** Show a progress message in the workflow UI. */
export function log(message: string): void;

export const console: {
  /** Stringify and join values into one workflow progress message. */
  log(...values: unknown[]): void;
};

export type DeepReadonly<Value> = Value extends object
  ? { readonly [Key in keyof Value]: DeepReadonly<Value[Key]> }
  : Value;
