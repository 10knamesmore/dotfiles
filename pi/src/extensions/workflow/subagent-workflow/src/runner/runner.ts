import { uuidv7 } from "@earendil-works/pi-ai";
import { captureFork } from "../../../../session/sessions/launch.ts";
import type { Peer } from "../../../../session/sessions/peers.ts";
import { EventEmitter } from "node:events";
import { cpus } from "node:os";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  ResolvedSpec,
  SubagentEvent,
  SubagentHandle,
  SubagentResult,
  SubagentSpec,
  SubagentStatus,
  ThinkingLevel,
  UsageSummary,
} from "../types.ts";
import { cloneActivityFold, type RunActivityFold } from "../store/activity-fold.ts";
import {
  foldRunProjection as foldProjection,
  projectRunSnapshot,
  reconcileDeadOwnerProjection,
  snapshotSaysLive,
  corruptRunDetail,
  corruptRunSummary,
  type RunDetail,
  type RunSummary,
  type RunProjection,
  type RunProjectionEvent,
} from "../store/run-projection.ts";
import { readRunSnapshot, type RunSnapshot } from "../store/run-snapshot.ts";
import { runDirectory, sessionRunIds } from "../store/run-paths.ts";
import { runOwnerIsLive } from "../store/lease.ts";
import { EMPTY_USAGE, RunStore } from "../store/run-store.ts";
import { reportDiagnostic } from "../diagnostics.ts";
import { errorMessage } from "../util.ts";
import { resolveModel, type ParentContext } from "./child.ts";
import { spawnSubprocessChild } from "./subprocess/spawn-child.ts";
import type { ChildSession } from "./child-session.ts";
import { Semaphore } from "./semaphore.ts";

interface SpawnRunOptions {
  runId?: string;
  store?: RunStore;
}

const SETTLE_GRACE_MS = 15_000;

function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/** Observational handoff emitted after a child is registered but before it starts. */
export interface SpawnedRun {
  runId: string;
  runDir: string;
  /** Fully qualified provider/model used for the child, when it resolves before launch. */
  model?: string;
  /** Effective reasoning level used for the child, when it resolves before launch. */
  thinking?: ThinkingLevel;
  handle: SubagentHandle;
}

/** Child telemetry without a Handle reference, safe for long-lived aggregate observers. */
export interface ChildRunEvent {
  runId: string;
  runDir: string;
  resolved?: ResolvedSpec;
  timestamp: number;
  event: SubagentEvent;
}

class Handle implements SubagentHandle {
  readonly display: Pick<SpawnedRun, "model" | "thinking">;
  readonly construction = new AbortController();
  readonly fork: ReturnType<typeof captureFork>;
  readonly started: Promise<Peer | undefined>;
  private resolveStarted!: (peer?: Peer) => void;
  resolved: ResolvedSpec | undefined;
  status: SubagentStatus = "pending";
  readonly startedAt = Date.now();
  readonly result: Promise<SubagentResult>;
  session?: ChildSession;
  finalContextUsage?: ChildSession["contextUsage"];
  private resolveResult!: (result: SubagentResult) => void;
  private listeners = new Set<(event: SubagentEvent) => void>();
  private steering: string[] = [];
  private terminal?: SubagentResult;
  private eventUnsubscribe?: () => void;
  private sessionDisposal?: Promise<void>;
  private constructionAbort?: Promise<void>;
  private aborting?: Promise<void>;
  private externalCancellationRequested = false;
  private startupDetached = false;
  /** Set while the initial run is executing runPrompt. */
  inFlightPrompt?: Promise<SubagentResult>;
  /** Idempotent release for the initial semaphore admission. */
  releaseAdmission?: () => void;
  /** Set while the initial run is queued for semaphore admission. */
  pendingInitialAdmission?: AbortController;
  /** Initial admission, construction, prompt, and cleanup task. */
  private startup?: Promise<void>;
  constructor(
    readonly id: string,
    readonly spec: SubagentSpec,
    readonly runId: string,
    readonly runDir: string,
    readonly generation: number,
    private store: RunStore,
    private runner: SubagentRunner,
    readonly parent: ParentContext,
  ) {
    this.display = spawnDisplaySpec(spec, parent);
    // Capture before semaphore admission; the source can change while this job is queued.
    this.fork = captureFork(spec, parent);
    void this.fork.catch(() => undefined);
    this.started = new Promise((resolve) => {
      this.resolveStarted = resolve;
    });
    this.result = new Promise((resolve) => {
      this.resolveResult = resolve;
    });
  }
  accepted(peer: Peer): void {
    this.resolveStarted(peer);
    void this.flushSteering().catch((error) => reportDiagnostic(`Steering failed: ${errorMessage(error)}`));
  }
  emit(event: SubagentEvent): void {
    const timestamp = Date.now();
    // Context belongs to the live session and is cleared when that session closes.
    if (event.type !== "context") {
      this.store.recordEvent(event, timestamp);
    }
    this.runner.publishChildEvent({
      runId: this.runId,
      runDir: this.runDir,
      resolved: this.resolved,
      timestamp,
      event,
    });
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        // UI/status subscribers are observational. One broken listener must
        // not prevent result settlement, delivery, or the remaining listeners.
        this.listeners.delete(listener);
        reportDiagnostic(`[subagent-workflow] child event listener failed and was detached: ${errorMessage(error)}`);
      }
    }
  }
  setStatus(status: SubagentStatus): void {
    this.status = status;
    this.emit({ type: "status", id: this.id, status });
  }
  finish(result: SubagentResult): void {
    if (this.terminal) {
      return;
    }
    result.durationMs = Date.now() - this.startedAt;
    this.resolveStarted();
    this.terminal = result;
    // The result event already carries the terminal status. Persist and emit it
    // once so RunStore can release ownership only after the complete result is
    // durable. A separate terminal status event would close the store too early.
    this.status = result.status;
    this.emit({ type: "result", id: this.id, result });
    this.resolveResult(result);
    this.runner.childFinished(this.runId);
  }
  async steer(text: string): Promise<void> {
    if (!this.isLive || this.externalCancellationRequested || this.sessionDisposal) {
      throw new Error(`Session ${this.id} 已结束，可通过 session_spawn 的 fork 继续`);
    }
    if (this.inFlightPrompt && this.session) {
      if (!(await this.started) || !this.isLive) {
        throw new Error("Subagent 已结束");
      }
      return this.session.steer(text);
    }
    this.steering.push(text);
  }
  async flushSteering(): Promise<void> {
    for (const text of this.steering.splice(0)) {
      await this.session?.steer(text);
    }
  }
  get isTerminal(): boolean {
    return this.terminal !== undefined;
  }
  get durationMs(): number | undefined {
    return this.terminal?.durationMs;
  }
  /** Whether the handle is doing live work right now. */
  get isLive(): boolean {
    return this.status === "pending" || this.status === "running";
  }
  get isDisposingSession(): boolean {
    return this.sessionDisposal !== undefined;
  }
  get wasExternallyCancelled(): boolean {
    return this.externalCancellationRequested;
  }
  markExternalCancellation(): void {
    if (this.externalCancellationRequested) {
      return;
    }
    this.externalCancellationRequested = true;
    if (this.isLive) {
      this.runner.notifyLiveStatus();
    }
  }
  abort(): Promise<void> {
    this.markExternalCancellation();
    if (this.aborting) {
      return this.aborting;
    }
    const aborting = this.abortOnce();
    this.aborting = aborting;
    void aborting.then(
      () => {
        if (this.aborting === aborting) {
          this.aborting = undefined;
        }
      },
      () => {
        if (this.aborting === aborting) {
          this.aborting = undefined;
        }
      },
    );
    return aborting;
  }
  private async abortOnce(): Promise<void> {
    if (this.pendingInitialAdmission) {
      this.pendingInitialAdmission.abort();
      await this.waitForStartup();
      return;
    }
    // The in-flight task stays authoritative through session shutdown. Abort
    // the session when it is still attached, then
    // let that task settle the result instead of synthesizing one here.
    const inFlightPrompt = this.inFlightPrompt;
    if (inFlightPrompt) {
      const abortAndSettle = (async () => {
        try {
          await this.session?.abort();
        } finally {
          await inFlightPrompt.catch(() => undefined);
          await this.waitForStartup();
        }
      })();
      const graceElapsed = await Promise.race([
        abortAndSettle.then(() => false),
        this.runner.waitForSettleGrace().then(() => true),
      ]);
      if (graceElapsed) {
        this.runner.abandonChild(
          this,
          `Child did not settle within ${SETTLE_GRACE_MS / 1_000}s of abort; terminated after the grace period`,
        );
      }
      return;
    }
    if (this.terminal) {
      await this.waitForStartup();
      await this.runner.retire(this);
      return;
    }
    // Construction window: start() owns teardown so it can release admission
    // before awaiting extension shutdown.
    this.construction.abort();
    this.finish(this.runner.abortedResult(this));
    if (this.session) {
      this.constructionAbort ??= this.session.abort();
      await this.constructionAbort;
    }
    await this.waitForStartup();
  }
  /** Terminal or not, release the child session and its recursion-guard mark. */
  async dispose(): Promise<void> {
    if (!this.terminal || this.inFlightPrompt) {
      await this.abort();
    }
    await this.runner.finishDisposal(this);
  }
  setEventUnsubscribe(unsubscribe: () => void): void {
    this.eventUnsubscribe?.();
    this.eventUnsubscribe = unsubscribe;
  }
  clearEventSubscription(): void {
    this.eventUnsubscribe?.();
    this.eventUnsubscribe = undefined;
  }
  trackStartup(startup: Promise<void>): void {
    this.startup = startup.catch(() => undefined);
  }
  async waitForStartup(): Promise<void> {
    if (!this.startupDetached) {
      await this.startup;
    }
  }
  detachStartup(): void {
    this.startupDetached = true;
  }
  async waitForConstructionAbort(): Promise<void> {
    await this.constructionAbort?.catch(() => undefined);
  }
  async disposeSession(): Promise<void> {
    this.clearEventSubscription();
    if (this.sessionDisposal) {
      return this.sessionDisposal;
    }
    const session = this.session;
    if (!session) {
      return;
    }
    // Clear the public session reference before awaiting extension shutdown so
    // no navigator action can reuse a session being torn down.
    this.finalContextUsage = session.contextUsage;
    this.session = undefined;
    this.emit({ type: "context", id: this.id, contextUsage: undefined });
    // Defer shutdown by one microtask so reentrant shutdown handlers always see
    // sessionDisposal and cannot retire this handle before teardown completes.
    const disposal = Promise.resolve().then(async () => {
      try {
        // Awaits real process exit, so callers that run after disposal never
        // race a live child.
        await session.dispose();
      } catch (error) {
        reportDiagnostic(`[subagent-workflow] child session disposal failed: ${errorMessage(error)}`);
      } finally {
        try {
          this.store.disposed();
        } catch (error) {
          reportDiagnostic(`[subagent-workflow] child disposal persistence failed: ${errorMessage(error)}`);
        }
      }
    });
    this.sessionDisposal = disposal;
    try {
      await disposal;
    } finally {
      if (this.sessionDisposal === disposal) {
        this.sessionDisposal = undefined;
      }
    }
  }
  subscribe(listener: (event: SubagentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  get contextUsage() {
    return this.session?.contextUsage;
  }
}

/** One parent session's executions and task views, released when its extension runtime shuts down. */
export class SubagentRunner {
  private handles = new Map<string, Handle>();
  private stores = new Map<string, RunStore>();
  /** Display state survives result delivery and is released with its parent session. */
  private projections = new Map<string, RunProjection>();
  private runControllers = new Map<
    string,
    {
      controller: AbortController;
      startedAt: number;
      execution: Promise<unknown>;
      isExpectedStop: (error: unknown) => boolean;
    }
  >();
  private finalizedRuns = new Set<string>();
  private deliveredRuns = new Set<string>();
  private agentTimeoutMinutes = 0;
  private spawnListeners = new Set<(run: SpawnedRun) => void>();
  private childEventListeners = new Set<(event: ChildRunEvent) => void>();
  private readonly liveStatusEvents = new EventEmitter();
  private readonly semaphore = new Semaphore(Math.max(1, Math.min(16, cpus().length - 2)));

  /** Restore this session once at startup; UI reads use the retained projections. */
  restoreSession(sessionId: string, describeWorkflow: (script: string) => string): void {
    for (const runId of sessionRunIds(sessionId)) {
      if (this.projections.has(runId)) {
        continue;
      }
      const runDir = runDirectory(sessionId, runId);
      let projection: RunProjection;
      try {
        const snapshot = readRunSnapshot(runDir);
        projection = projectRunSnapshot(snapshot, runId, { describeWorkflow });
        if (snapshotSaysLive(snapshot) && !runOwnerIsLive(runDir)) {
          projection = reconcileDeadOwnerProjection(projection);
        }
      } catch {
        projection = {
          summary: corruptRunSummary(runDir, runId),
          detail: corruptRunDetail(runId, runDir),
          activity: { children: new Map(), complete: false },
          priorGenerationNarration: [],
          terminalStatuses: new Map(),
        };
      }
      projection.summary.parentSessionId = sessionId;
      this.projections.set(runId, projection);
    }
  }

  sessionRuns(): RunSummary[] {
    return [...this.projections.values()]
      .map((projection) => structuredClone(projection.summary))
      .sort((left, right) => right.createdAt - left.createdAt || right.runId.localeCompare(left.runId));
  }

  runDetail(runId: string): RunDetail {
    const projection = this.projections.get(runId);
    if (!projection) {
      throw new Error(`No run ${runId} belongs to this session`);
    }
    return structuredClone(projection.detail);
  }

  /** Direct spawns share a run and child ID. Transcript rows only need the live status and timing. */
  directTask(id: string) {
    const child = this.projections.get(id)?.detail.children[0];
    if (child?.id !== id) {
      return;
    }
    const { status, startedAt, endedAt, error } = child;
    return { status, startedAt, endedAt, error };
  }

  /** Keep settled siblings in an active workflow, excluding previous generations and result bodies. */
  liveStatuses() {
    return this.liveRunIds()
      .map((id) => {
        const { summary, detail } = this.projections.get(id)!;
        const workflow = this.runControllers.get(id);
        const children = detail.children.flatMap((child) => {
          const handle = this.handles.get(child.id);
          if (!handle) {
            return [];
          }
          const resolved = handle.resolved;
          return [
            {
              id: child.id,
              label: child.label,
              status: handle.status,
              startedAt: handle.startedAt,
              durationMs: handle.durationMs,
              stopping: handle.isLive && handle.wasExternallyCancelled,
              action: handle.session?.action,
              model: resolved ? `${resolved.provider}/${resolved.modelId}` : handle.display.model,
              thinking: resolved?.thinkingLevel ?? handle.display.thinking,
              context: handle.contextUsage ?? handle.finalContextUsage,
              usage: child.usage,
            },
          ];
        });
        let phase = detail.children.at(-1)?.phase ?? detail.phases[0]?.title;
        for (let i = detail.narrator.length - 1; i >= 0; i--) {
          const entry = detail.narrator[i]!;
          if (entry.kind === "phase") {
            phase = entry.text;
            break;
          }
        }
        return {
          ...summary,
          startedAt: workflow?.startedAt ?? summary.createdAt,
          stopping: workflow?.controller.signal.aborted,
          children,
          phase,
          phases: detail.phases,
        };
      })
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  subscribeLiveStatus(listener: () => void): () => void {
    this.liveStatusEvents.on("change", listener);
    return () => this.liveStatusEvents.off("change", listener);
  }

  /** @internal Transient changes never enter the durable activity log. */
  readonly notifyLiveStatus = (): void => {
    this.liveStatusEvents.emit("change");
  };

  /** Apply this session's admission limit. Existing agents are never cancelled. */
  setMaxConcurrentAgents(capacity: number): void {
    this.semaphore.resize(capacity);
  }

  /**
   * Set the wall timeout for newly admitted child prompts. Zero disables
   * timeouts for later admissions. Active prompts keep their original timeout.
   */
  setAgentTimeoutMinutes(minutes: number): void {
    if (!Number.isFinite(minutes) || minutes < 0) {
      throw new Error("Agent timeout minutes must be a non-negative number");
    }
    this.agentTimeoutMinutes = minutes;
  }

  /** Observe new child fan-outs. Telemetry listeners cannot affect runner lifecycle. */
  subscribeSpawns(listener: (run: SpawnedRun) => void): () => void {
    this.spawnListeners.add(listener);
    return () => this.spawnListeners.delete(listener);
  }

  /** Observe child telemetry without retaining child handles or sessions. */
  subscribeChildEvents(listener: (event: ChildRunEvent) => void): () => void {
    this.childEventListeners.add(listener);
    return () => this.childEventListeners.delete(listener);
  }

  /** @internal Handle-to-runner telemetry handoff. */
  publishChildEvent(event: ChildRunEvent): void {
    const projection = this.projections.get(event.runId);
    if (projection) {
      foldProjection(projection, { ...event.event, timestamp: event.timestamp } as RunProjectionEvent);
    }
    if (event.event.type !== "activity") {
      this.notifyLiveStatus();
    }
    for (const listener of this.childEventListeners) {
      try {
        listener(event);
      } catch (error) {
        reportDiagnostic(`[subagent-workflow] child observer failed: ${errorMessage(error)}`);
      }
    }
  }

  /** @internal Handle-to-runner grace timer handoff. */
  waitForSettleGrace(): Promise<void> {
    return defaultDelay(SETTLE_GRACE_MS);
  }

  /** @internal Settle a child whose RPC process ignored cancellation, then terminate it. */
  abandonChild(handle: Handle, reason: string): void {
    if (handle.isTerminal) {
      return;
    }
    // Settle the result immediately; disposal below kills the child process.
    handle.finish(this.failure(handle, reason));
    handle.releaseAdmission?.();
    handle.clearEventSubscription();
    void handle.disposeSession().catch((error: unknown) => {
      reportDiagnostic(
        `[subagent-workflow] abandoned child ${handle.id} session disposal failed: ${errorMessage(error)}`,
      );
    });
    reportDiagnostic(`[subagent-workflow] child ${handle.id} was abandoned after the grace period: ${reason}`);
  }

  /** @internal Bound post-abort startup and session disposal. */
  async finishDisposal(handle: Handle): Promise<void> {
    const disposal = (async () => {
      await handle.waitForStartup();
      await handle.disposeSession();
    })();
    const graceElapsed = await Promise.race([disposal.then(() => false), this.waitForSettleGrace().then(() => true)]);
    if (!graceElapsed) {
      return;
    }
    handle.detachStartup();
    void disposal.catch((error: unknown) => {
      reportDiagnostic(`[subagent-workflow] child ${handle.id} late disposal failed: ${errorMessage(error)}`);
    });
    reportDiagnostic(
      `[subagent-workflow] child ${handle.id} disposal did not settle within ${SETTLE_GRACE_MS / 1_000}s; continuing shutdown`,
    );
  }

  spawnRun(spec: SubagentSpec, parent: ParentContext, options: SpawnRunOptions = {}): SubagentHandle {
    const id = uuidv7();
    const runId = options.runId ?? id;
    const existingStore = this.stores.get(runId);
    const store =
      options.store ??
      existingStore ??
      new RunStore(runId, parent.ctx.sessionManager.getSessionId(), parent.ctx.sessionManager.getSessionFile());
    const ownsUnregisteredStore = options.store === undefined && existingStore === undefined;
    const identity = store.deliveryIdentity;
    if (identity.generation < 1) {
      if (ownsUnregisteredStore) {
        store.releaseOwnership();
      }
      throw new Error(`Run ${runId} has no active delivery generation`);
    }
    const handle = new Handle(id, spec, runId, store.runDir, identity.generation, store, this, parent);
    // Persist the child before it starts. If ownership was lost, the
    // unreturned child cannot run as an orphan and no fenced store is
    // retained in the runner registry.
    try {
      store.addChild(handle.id, handle.spec);
    } catch (error) {
      if (ownsUnregisteredStore) {
        store.releaseOwnership();
      }
      throw error;
    }
    const tracked = this.projections.get(runId);
    if (tracked) {
      foldProjection(tracked, {
        type: "child",
        id: handle.id,
        spec: handle.spec,
      });
    } else {
      this.projections.set(runId, projectRunSnapshot(readRunSnapshot(store.runDir), runId));
    }
    this.stores.set(runId, store);
    this.handles.set(handle.id, handle);
    this.notifySpawn({
      runId,
      runDir: store.runDir,
      ...handle.display,
      handle,
    });
    this.notifyLiveStatus();
    handle.trackStartup(this.start(handle, store));
    return handle;
  }

  get(id: string): SubagentHandle | undefined {
    return this.handles.get(id);
  }
  /** Live handles belonging to a run, for the navigator. */
  runHandles(runId: string): SubagentHandle[] {
    return [...this.handles.values()].filter((handle) => handle.runId === runId);
  }
  /** Seed a workflow projection from durable history before live execution resumes. */
  adoptRunProjection(runId: string, snapshot: RunSnapshot, workflowLabel: string): void {
    this.projections.set(runId, projectRunSnapshot(snapshot, runId, { workflowLabel }));
  }
  /** Fold workflow narration and lifecycle events that do not originate from a child handle. */
  foldRunProjection(runId: string, event: RunProjectionEvent): void {
    const projection = this.projections.get(runId);
    if (projection) {
      foldProjection(projection, event);
    }
    if (event.type === "phase" || event.type === "resolved") {
      this.notifyLiveStatus();
    }
  }
  /** Incremental activity retained through workflow result delivery. */
  runActivityFold(runId: string): RunActivityFold | undefined {
    const projection = this.projections.get(runId);
    return projection ? cloneActivityFold(projection.activity) : undefined;
  }
  /** Run ids with a live child or an active workflow controller in this process. */
  liveRunIds(): string[] {
    const ids = new Set(this.runControllers.keys());
    for (const handle of this.handles.values()) {
      if (handle.isLive) {
        ids.add(handle.runId);
      }
    }
    return [...ids];
  }
  /** The RPC-backed session for a live child, for transcript following. Undefined once disposed. */
  liveSession(childId: string): ChildSession | undefined {
    return this.handles.get(childId)?.session;
  }
  childFinished(runId: string): void {
    const runHandles = [...this.handles.values()].filter((handle) => handle.runId === runId);
    if (runHandles.length > 0 && runHandles.every((handle) => handle.isTerminal)) {
      // No store write here: statuses/usage were already persisted per result
      // event, and full results live in events.jsonl - copying them into
      // run.json would double-store the largest payloads.
      this.finalizedRuns.add(runId);
      this.dropDeliveredStore(runId);
    }
  }
  /** Read the finalized run warning before queueing its parent message. */
  finalizedRunWarning(runId: string): string | undefined {
    return this.stores.get(runId)?.persistenceDegraded;
  }
  /**
   * Release finalized in-memory resources after inline handoff or background
   * queueing. The historical method name does not indicate durable delivery.
   */
  markDelivered(runId: string): string | undefined {
    const store = this.stores.get(runId);
    // A workflow with no agent() calls never registers a store with the runner.
    // There is nothing to retain, and recording its id forever would leak one
    // deliveredRuns entry per zero-agent workflow.
    if (!store && ![...this.handles.values()].some((handle) => handle.runId === runId)) {
      return undefined;
    }
    this.deliveredRuns.add(runId);
    this.dropDeliveredStore(runId);
    return store?.persistenceDegraded;
  }
  abortedResult(handle: Handle): SubagentResult {
    return {
      id: handle.id,
      generation: handle.generation,
      status: "aborted",
      ...sessionFileFrom(handle.session),
      text: "",
      usage: usageFrom(handle.session),
      resolved: this.fallbackResolved(handle),
    };
  }
  /** A workflow run registers a controller so a run-level stop cancels its loop, not just its current children. */
  registerRunController(
    runId: string,
    controller: AbortController,
    execution: Promise<unknown>,
    isExpectedStop: (error: unknown) => boolean = () => false,
  ): void {
    this.runControllers.set(runId, { controller, startedAt: Date.now(), execution, isExpectedStop });
    controller.signal.addEventListener("abort", this.notifyLiveStatus, { once: true });
    this.notifyLiveStatus();
  }
  unregisterRunController(runId: string): void {
    this.runControllers.get(runId)?.controller.signal.removeEventListener("abort", this.notifyLiveStatus);
    this.runControllers.delete(runId);
    this.notifyLiveStatus();
  }
  /** Stop an entire run and wait for its workflow teardown or direct children. */
  async stopRun(runId: string): Promise<void> {
    const registered = this.runControllers.get(runId);
    if (registered) {
      registered.controller.abort();
      await registered.execution.catch(() => undefined);
      return;
    }
    const live = [...this.handles.values()].filter((handle) => handle.runId === runId && handle.isLive);
    await Promise.all(live.map((handle) => handle.abort()));
  }
  /** Wait for an entire run without changing its lifecycle. */
  async waitRun(runId: string): Promise<void> {
    const registered = this.runControllers.get(runId);
    if (registered) {
      await registered.execution.catch(() => undefined);
      return;
    }
    const live = [...this.handles.values()].filter((handle) => handle.runId === runId && handle.isLive);
    await Promise.all(live.map((handle) => handle.result));
  }
  /** Whether the run has live work or a registered workflow loop in THIS process; guards same-process duplicate resume. */
  isRunActive(runId: string): boolean {
    if (this.runControllers.has(runId)) {
      return true;
    }
    for (const handle of this.handles.values()) {
      if (handle.runId === runId && handle.isLive) {
        return true;
      }
    }
    return false;
  }
  async dispose(): Promise<void> {
    // Abort workflow loops first. Otherwise a background workflow can spawn a
    // new child after the handle snapshot below and keep the run owned after
    // the parent session that owns it has shut down.
    const executions: Promise<unknown>[] = [];
    for (const { controller, execution, isExpectedStop } of this.runControllers.values()) {
      controller.abort();
      executions.push(
        execution.catch((error: unknown) => {
          if (isExpectedStop(error)) {
            return;
          }
          throw error;
        }),
      );
    }
    const tasks = [
      ...executions,
      ...[...this.handles.values()].map(async (handle) => {
        await handle.dispose();
        await this.retire(handle);
      }),
    ];
    const results = await Promise.allSettled(tasks);
    this.handles.clear();
    this.stores.clear();
    this.runControllers.clear();
    this.finalizedRuns.clear();
    this.deliveredRuns.clear();
    this.projections.clear();
    this.spawnListeners.clear();
    this.childEventListeners.clear();
    const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failure) {
      throw failure.reason;
    }
  }

  private notifySpawn(run: SpawnedRun): void {
    for (const listener of this.spawnListeners) {
      try {
        listener(run);
      } catch (error) {
        reportDiagnostic(`[subagent-workflow] run observer failed: ${errorMessage(error)}`);
      }
    }
  }

  private async start(handle: Handle, store: RunStore): Promise<void> {
    const admission = new AbortController();
    handle.pendingInitialAdmission = admission;
    let release: () => void;
    const agentTimeoutMinutes = this.agentTimeoutMinutes;
    try {
      release = await this.semaphore.acquire(admission.signal);
    } catch (error) {
      const result = admission.signal.aborted ? this.abortedResult(handle) : this.failure(handle, error);
      handle.finish(result);
      return;
    } finally {
      handle.pendingInitialAdmission = undefined;
    }
    let released = false;
    const releaseAdmission = (): void => {
      if (released) {
        return;
      }
      released = true;
      release();
    };
    handle.releaseAdmission = releaseAdmission;
    const disposeSessionAndRetire = async (): Promise<void> => {
      // Terminal work no longer needs model capacity. Release it before waiting
      // for construction abort or extension shutdown, either of which can stall.
      releaseAdmission();
      await handle.waitForConstructionAbort();
      await handle.disposeSession();
      void this.retire(handle);
    };
    try {
      if (admission.signal.aborted && !handle.isTerminal) {
        handle.finish(this.abortedResult(handle));
      }
      if (handle.isTerminal) {
        return;
      }
      handle.setStatus("running");
      if (handle.isTerminal) {
        releaseAdmission();
        return;
      }
      const child = await spawnSubprocessChild(
        handle.spec,
        handle.parent,
        handle.id,
        await handle.fork,
        handle.construction.signal,
      );
      handle.session = child.session;
      if (handle.isTerminal) {
        await disposeSessionAndRetire();
        return;
      }
      handle.resolved = child.resolved;
      store.resolveChild(handle.id, child.resolved, child.session.sessionFile);
      this.foldRunProjection(handle.runId, {
        type: "resolved",
        id: handle.id,
        resolved: child.resolved,
        sessionFile: child.session.sessionFile,
      });
      this.subscribe(handle);
      if (handle.isTerminal) {
        await disposeSessionAndRetire();
        return;
      }
      // Track the run so abort() can defer to this path (which yields an
      // aborted result) instead of racing it.
      const runAndFinish = (async (): Promise<SubagentResult> => {
        const result = await this.runPrompt(handle, handle.spec.prompt, agentTimeoutMinutes);
        releaseAdmission();
        await handle.disposeSession();
        handle.finish(result);
        return result;
      })();
      handle.inFlightPrompt = runAndFinish;
      try {
        await runAndFinish;
      } finally {
        handle.inFlightPrompt = undefined;
      }
    } catch (error) {
      handle.finish(this.failure(handle, error));
      await disposeSessionAndRetire();
    } finally {
      releaseAdmission();
    }
  }

  async runPrompt(handle: Handle, prompt: string, agentTimeoutMinutes: number): Promise<SubagentResult> {
    const session = handle.session;
    if (!session || !handle.resolved) {
      return this.failure(handle, "Child session is unavailable");
    }
    const clearTimeout = this.trackPromptTimeout(handle, session, agentTimeoutMinutes);
    try {
      await session.prompt(prompt, (peer) => handle.accepted(peer));
      const message = session.latestAssistant;
      if (handle.wasExternallyCancelled) {
        return this.resultFor(handle, "aborted", message);
      }
      if (!message) {
        return this.failure(handle, "Subagent settled without an assistant response");
      }
      if (message?.stopReason === "aborted") {
        return this.resultFor(handle, "aborted", message);
      }
      if (message?.stopReason === "error") {
        return this.failure(handle, message.errorMessage ?? "Child model request failed", message);
      }
      return this.resultFor(handle, "completed", message);
    } catch (error) {
      if (handle.wasExternallyCancelled) {
        const message = session.latestAssistant;
        return this.resultFor(handle, "aborted", message);
      }
      return this.failure(handle, error);
    } finally {
      clearTimeout();
    }
  }

  private subscribe(handle: Handle): void {
    const session = handle.session;
    const unsubscribe = session?.subscribe((event) => {
      if (event.type === "action_change") {
        this.notifyLiveStatus();
      }
      if (event.type === "context_usage") {
        handle.emit({ type: "context", id: handle.id, contextUsage: event.contextUsage });
      }
      if (event.type === "tool_execution_start") {
        const activityEvent = {
          type: "activity" as const,
          id: handle.id,
          description: summarizeCall(event.toolName, event.args),
        };
        handle.emit(activityEvent);
      }
      if (event.type === "turn_end" && event.message.role === "assistant") {
        handle.emit({ type: "usage", id: handle.id, usage: { ...session.usage } });
      }
    });
    if (unsubscribe) {
      handle.setEventUnsubscribe(unsubscribe);
    }
  }
  private resultFor(handle: Handle, status: "completed" | "aborted", message?: AssistantMessage): SubagentResult {
    return {
      id: handle.id,
      generation: handle.generation,
      status,
      entryId: handle.session?.entryId,
      ...sessionFileFrom(handle.session),
      text: assistantText(message),
      usage: usageFrom(handle.session),
      resolved: handle.resolved!,
    };
  }
  private failure(handle: Handle, error: unknown, message?: AssistantMessage): SubagentResult {
    const fallback = this.fallbackResolved(handle);
    const extracted = message ?? handle.session?.latestAssistant;
    return {
      id: handle.id,
      generation: handle.generation,
      status: "failed",
      entryId: handle.session?.entryId,
      ...sessionFileFrom(handle.session),
      text: assistantText(extracted),
      error: errorMessage(error),
      usage: usageFrom(handle.session),
      resolved: fallback,
    };
  }
  private fallbackResolved(handle: Handle): ResolvedSpec {
    return (
      handle.resolved ?? {
        provider: "unknown",
        modelId: "unknown",
        thinkingLevel: "off",
        tools: [],
        cwd: handle.spec.cwd ?? handle.parent.ctx.cwd,
        label: handle.spec.label ?? "Subagent",
      }
    );
  }
  private trackPromptTimeout(handle: Handle, session: ChildSession, agentTimeoutMinutes: number): () => void {
    if (agentTimeoutMinutes === 0) {
      return () => {};
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      handle.markExternalCancellation();
      void session.abort().catch((error: unknown) => {
        reportDiagnostic(`[subagent-workflow] timed-out child abort failed: ${errorMessage(error)}`);
      });
      void this.waitForSettleGrace()
        .then(() => {
          if (cancelled || handle.isTerminal) {
            return;
          }
          this.abandonChild(
            handle,
            `Child timed out and did not settle within ${SETTLE_GRACE_MS / 1_000}s grace; terminated`,
          );
        })
        .catch((error: unknown) => {
          reportDiagnostic(`[subagent-workflow] timed-out child grace wait failed: ${errorMessage(error)}`);
        });
    }, agentTimeoutMinutes * 60_000);
    timer.unref?.();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }
  /** Drop a handle from the registry once it is terminal, its session is gone, and its run was delivered. */
  async retire(handle: Handle): Promise<void> {
    await handle.waitForStartup();
    if (handle.isTerminal && !handle.session && !handle.isDisposingSession && this.deliveredRuns.has(handle.runId)) {
      this.handles.delete(handle.id);
      this.cleanupRunTracking(handle.runId);
    }
  }
  private dropDeliveredStore(runId: string): void {
    if (!this.finalizedRuns.has(runId) || !this.deliveredRuns.has(runId)) {
      return;
    }
    this.stores.delete(runId);
    // Session disposal can finish just after delivery. Retire every handle that
    // is already clean, then drop the per-run markers once the last one leaves.
    for (const handle of [...this.handles.values()]) {
      if (handle.runId === runId) {
        void this.retire(handle);
      }
    }
    this.cleanupRunTracking(runId);
  }
  private cleanupRunTracking(runId: string): void {
    if (this.stores.has(runId)) {
      return;
    }
    if ([...this.handles.values()].some((handle) => handle.runId === runId)) {
      return;
    }
    this.finalizedRuns.delete(runId);
    this.deliveredRuns.delete(runId);
  }
}

function spawnDisplaySpec(spec: SubagentSpec, parent: ParentContext): Pick<SpawnedRun, "model" | "thinking"> {
  try {
    const resolved = resolveModel(spec, parent.ctx, parent.thinkingLevel);
    return { model: `${resolved.model.provider}/${resolved.model.id}`, thinking: resolved.thinking };
  } catch {
    // The child startup path remains authoritative for errors. This metadata is
    // observational only, so an unresolvable display value must not change the
    // existing spawn and failure behavior.
    return {};
  }
}

function assistantText(message?: AssistantMessage): string {
  return (
    message?.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n") ?? ""
  );
}
function usageFrom(session?: ChildSession): UsageSummary {
  if (!session) {
    return EMPTY_USAGE();
  }
  return { ...session.usage };
}
function sessionFileFrom(session?: ChildSession): Pick<SubagentResult, "sessionFile"> {
  return session?.sessionFile ? { sessionFile: session.sessionFile } : {};
}
function summarizeCall(name: string, args: unknown): string {
  const summary = JSON.stringify(args) ?? "";
  return `${name} ${summary.replace(/\s+/g, " ").slice(0, 120)}`.trim();
}
