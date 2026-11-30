---
name: workflow-authoring
description: Author scripts for the pi-subagent-workflow runtime. This skill explains determinism, replay, concurrency, and structured output; it does not execute or orchestrate workflows.
---

# Authoring workflow scripts

This skill is an authoring reference. The `pi-subagent-workflow` extension
executes scripts and owns scheduling, concurrency, approval, journaling, and
resume behavior.

A workflow is a JavaScript module executed deterministically so completed work
replays on resume. The script starts with a literal `meta` header and uses the
injected globals; imports are unavailable.

```js
export const meta = {
  name: "audit-routes",
  description: "Audit routes",
  phases: [{ title: "Discover" }, { title: "Audit" }],
};
const result = await agent("List route files", {
  model: "mid",
  schema: {
    type: "object",
    properties: { files: { type: "array", items: { type: "string" } } },
    required: ["files"],
    additionalProperties: false,
  },
});
const files = result?.files.filter(Boolean) ?? [];
phase("Audit");
return parallel(files.map((file) => () => agent("Audit " + file, { model: "high" })));
```

`meta.name` must be kebab-case; `description` is required; `phases` is
optional. The header must be a literal - no computed values.

Declare task inputs as literals in the script so Open in editor shows both
the orchestration and its inputs for review. Supply the source through
`script` or an absolute `scriptPath`.

## Globals

- `agent(prompt, opts)` - run one subagent. Returns the schema-validated
  value when `schema` is set, otherwise the child's final text. On child
  failure it resolves to `null` (never throws) - guard results before
  dereferencing.
- `parallel(thunks, options?)` - explicit barrier over `() => Promise`
  thunks; result order is preserved. A thunk that throws rejects the barrier
  after launched branch work settles.
- `pipeline(items, options?, ...stages)` - runs each item through the stages
  concurrently. Stages are called as `stage(item, previous)`: the original
  item first, the prior stage's return second (`undefined` in stage one), so
  a later stage that needs the prior result must declare both parameters.
- `phase(title)` - sets the phase for subsequently created agents. Root-idle
  only; inside branches use `opts.phase` instead.
- `log(message)` - progress line surfaced to the user. `console.log(...values)`
  is an alias that stringifies and joins its arguments before forwarding.

`options` on the helpers supports `{ concurrency: positiveInteger }`. Omit it:
the session's agent limit already paces all spawns. Pass it only when a
branch group should intentionally run below the global limit.

## agent() options

`model`, `thinkingLevel`, `tools`, `excludeTools`, `schema`, `cwd`,
`label`, `phase`.

- `model` is required and must be `"max"`, `"high"`, or `"mid"`. Direct
  provider/model-id values are rejected. The parent system prompt shows the
  current tier-to-model mappings; these IDs are informational, not arguments.
- Start with `mid`: code exploration, repository navigation, search, evidence
  gathering, initial triage, quick feedback, and well-scoped implementation or
  edits. Large or unfamiliar codebases are still suitable for `mid` exploration.
  Choose `high` for sustained reasoning across interacting behaviors and
  tradeoffs; `max` for the hardest root-cause analysis, cross-module design with
  major uncertainty, or consequential decisions requiring the deepest judgment.
  Gathering evidence for a difficult task still belongs on `mid`; reserve stronger
  tiers for the difficult analysis or decision itself. File count, prompt length,
  or task labels such as "implement", "debug", and "review" alone do not justify
  a higher tier. Respect an explicit user choice.
- `thinkingLevel` is independent: `model: 'mid', thinkingLevel: 'max'` is valid.
  Explicit values are limited to `medium`, `xhigh`, and `max`; omit it to
  inherit the parent's current level, and do not lower it merely because you
  chose `mid`. A level the target model does not support is clamped to the
  nearest supported one, and the run record reports the effective level.
- Tiers are configured by the user through `/model-tiers` or the `model-tier`
  field in `~/.pi/agent/config.json`. Unconfigured or unavailable tiers fail;
  ask the user to fix the binding instead of changing it or substituting a tier.
  Each launch/resume snapshots the mappings so in-flight calls keep their models.
- An explicit `tools` list is a capability contract: a requested name that
  does not resolve for the child fails that call with a missing-tool
  diagnostic instead of silently running without it.
- Every prompt must be self-contained. The child receives neither the parent
  conversation nor workflow variables - interpolate what it needs.
- Omit `tools`/`excludeTools` unless deliberately constraining a child.
- Compose specs per task. Recurring shapes belong in skills or saved
  workflows, never inline personas.

## Concurrency model

Each root or branch scope may have only one active `agent()` call or branch
group; use `parallel`/`pipeline` for concurrency, never raw Promise
combinators. Host calls start concurrently up to the helper's bound, while
agent-dependent continuations resume in accepted call order, so provider
timing cannot change shared state. Unawaited calls drain before workflow or
branch completion. Helper inputs must be dense ordinary arrays of data
elements; accessors, sparse arrays, and custom prototypes are rejected before
any branch starts.

## Determinism rules

Unavailable inside the VM: `Date.now`, `Date.parse`, local-time Date methods,
locale-sensitive APIs, `Intl`, `Math.random`, `Promise.all`/`allSettled`/
`race`/`any`, proxies, nested realms, error stack frames, GC observers,
timers, `process`, `require`, `fetch`, shared-memory intrinsics, and dynamic
`import`. Construct Dates only as `new Date(epochMs)` from one primitive
finite number (a `Date.UTC` value is fine); strings, Date objects, and
component arguments are rejected. Declare external values such as timestamps
and random seeds as literals in the script so they remain fixed on resume.

## Replay and resume

Every completed `agent()` call is journaled under its stable causal call
identity, a hash of its resolved prompt/options/phase, and a fingerprint of
its resolved execution environment (provider, model, thinking level, cwd,
statically declared extension tool names for the child's cwd). Resume
(`resumeRunId` plus exactly one of `script`/`scriptPath`) re-executes from the
top: matching entries replay instantly; an edited call and its causal tail run
live while completed sibling branches are preserved. Failed calls are never
journaled, so resume retries them.

Changing a tier binding changes the resolved model fingerprint. A completed
call whose environment changed fails the resume closed, naming
the drifted fields and the childId. Recovery is one mechanism: resume with
`rerunChildIds: ["<childId from the error>"]` to authorize re-running exactly
that entry and its causal tail once, or run the workflow fresh. Repository
contents are deliberately outside the fingerprint; when such state must
participate in replay identity, interpolate it (e.g. a revision id) into the
prompt - a changed prompt already reruns.

To change task inputs on resume, edit their literals in the script; calls
whose payloads change rerun. A `generation.pending` marker left by a crash
quarantines the run directory: run the workflow fresh and delete the
quarantined directory rather than removing the marker.

## Observe and control a run

The parent calls `agents` outside the workflow script:

```js
agents({ action: "list", status: "live" });
agents({ action: "peek", runId });
agents({ action: "peek", runId, childId, messages: 6 });
agents({ action: "wait", runId });
agents({ action: "send_message", runId, childId, message: "Focus on the storage module." });
agents({ action: "stop", runId, childId });
agents({ action: "stop", runId });
```

Runs belong to the parent session that created them. Views include that
session's running and completed work, including after reopening the same
session. Closing Pi releases execution resources but keeps run files on disk.
Interrupted work requires an explicit resume; reopening a session does not restart it.
Resume and subagent follow-up must use that original parent session;
another session cannot inspect, resume, or follow up its runs through these tools.
`list` and run-level `peek` accept `offset` and `limit` for pagination.
Child-level `peek` includes bounded transcript and result previews plus full
artifact paths. Completion is pushed to the parent; use these views for
inspection, not polling. `wait` targets an entire run and rejects `childId`.
It returns when the run ends or the user sends a steering message. On
`reason: "user_input"`, the run continues in the background.

`send_message` queues steering for a pending or running child; acceptance
does not confirm consumption. Stopping one child makes its `agent()` call
resolve to `null`, so the workflow can continue. Stop the run to cancel the
workflow and its children together. Controls require the owning Pi process.
Finished children use `subagent.followUp` to start a new turn.
