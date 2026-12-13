---
name: workflow-authoring
description: Write, review, or resume a Peer’s JavaScript workflow for one-shot Subagents. Covers agent results, session forks, concurrent branches, and deterministic replay.
---

# Authoring workflow scripts

Only a Peer can call `workflow`. Use it for dependent steps, concurrent
pipelines, or work that needs to resume. Inside the script, `agent()` starts
one Subagent for one task. For independent sessions or conversations with a
Peer, use the session tools outside the script.

## Write and launch a workflow

Supply exactly one of `script` (inline JavaScript) or `scriptPath` (absolute
path), plus optional JSON input in `args`. The VM deep-freezes `args`; it
defaults to `null` for a new workflow. A TUI approval prompt, when enabled,
lets the user inspect and edit both the script and its inputs.

Start with a literal `export const meta` declaration. Use a kebab-case `name`,
a string `description`, and optional `phases` with `title` and optional
`detail`. The VM supplies globals; imports are unavailable. Return a
JSON-serializable value for the parent.

```js
export const meta = {
  name: "review-routes",
  description: "Trace route registration and check for conflicts",
  phases: [{ title: "Trace" }, { title: "Review" }],
};
const trace = await agent("Trace route registration. List paths and source locations.", { model: "mid" });
if (trace === null) return { review: "Skipped: route trace unavailable." };
phase("Review");
log("Checking for conflicting routes");
const review = await agent("Check the traced routes for conflicts. Cite the registration sites.", {
  model: "high",
  fork: trace.sessionId,
});
return { routes: trace.content, conflicts: review?.content ?? null };
```

With a UI, `workflow` returns a receipt with `workflowId` and `runDir`.
Completion is pushed to the parent Peer; do not poll. Headless calls return
the outcome inline. Closing the parent session stops the workflow and its
children. Reopening the session leaves interrupted work stopped.

## Call a Subagent

`await agent(prompt, { model, thinkingLevel?, label?, cwd?, phase?, fork? })`
returns `{ sessionId, content }` on success. `sessionId` identifies the new
Subagent and `content` is its final text. A failed or individually stopped
Subagent yields `null`; check before using either field. Invalid arguments
are script errors.

- Write a self-contained `prompt`. By default the Subagent starts without
  the parent conversation. Interpolate any workflow variables it needs.
- Resolve user decisions before launch. A Subagent can receive steering but
  cannot ask the user, send messages, or delegate. Its group is recorded for
  discovery. Give it explicit paths to shared files it needs to read.
- Background sessions use a fixed set of execution extensions. For tasks that
  need interactive UI or additional project extensions, start a Peer instead.
- To reuse a conversation, set `fork` to the full source Session ID. A live
  call starts a new Subagent with a snapshot of that session’s current
  branch. The source session does not receive the prompt.
- `label` names the child in the UI. `cwd` defaults to the Peer’s working directory.
  `phase` overrides the current phase for this call.

### Choose a model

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

## Coordinate branches and show progress

- `parallel(thunks, options?)` runs functions concurrently and returns
  results in input order. A thrown error rejects the barrier after the
  branches settle.
- `pipeline(items, options?, ...stages)` runs items concurrently. Each item
  passes through the stages in order. `stage(item, previous)` receives the
  original item first and the prior stage's result second (`undefined` for
  the first stage).
- Both helpers accept `{ concurrency: positiveInteger }` to limit concurrent
  branches below the session's limit.
- `phase(title)` sets the phase for subsequent calls. Use it only at an idle
  workflow root. Inside branches pass `phase` to `agent()`.
- `log(message)` shows progress to the user. `console.log(...values)`
  stringifies and joins its arguments into one message.

```js
export const meta = { name: "review-races", description: "Review three modules for race conditions" };
const reviews = await parallel(
  ["routing", "caching", "storage"].map(
    (area) => () => agent(`Review ${area} for race conditions. Cite source locations.`, { model: "high", label: area }),
  ),
  { concurrency: 2 },
);
return reviews.map((review) => review?.content ?? null);
```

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
component arguments are rejected. Pass external inputs such as timestamps or
random seeds in `args` so they remain fixed on resume.

## Replay and resume

Resume from the original Peer session using `workflowId` and `runDir` from
the receipt. Supply the script again. Omit `args` to reuse the saved input;
supplying `args` replaces it.

```js
workflow({ scriptPath: `${runDir}/script.js`, resumeWorkflowId: workflowId });
```

The script starts at the top. For each `agent()` call the runtime checks
its position in the branch, prompt, options, phase, and execution environment.

- A matching success replays the original `{ sessionId, content }` from
  the journal. `fork` is keyed by source Session ID. **New turns in that
  source do not dispatch another Subagent on replay.**
- Failed or stopped calls have no journal entry and are retried. A changed
  call and its dependent steps run again; successful sibling branches can
  still replay. Repository contents are outside the fingerprint. Include a
  revision in the prompt if it should affect replay.
- A changed provider, resolved model, effective thinking level, working
  directory, or set of statically declared extension tools blocks replay.
  Start a new workflow without `resumeWorkflowId` to use the new environment.
  A fresh workflow can repeat side effects. Check for them before starting
  fresh if the journal is unreadable, a completed session is missing from
  it, or an interrupted generation left a `generation.pending` marker.

## Manage sessions outside the script

These tools are available to the Peer outside the workflow VM:

| Peer action                         | Tool call                                                                                                            |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Start a one-shot Subagent or a Peer | `session_spawn({ kind, prompt, model, cwd?, label?, thinkingLevel?, fork? })`. Only `kind: "peer"` accepts `group?`. |
| List sessions, optionally by group  | `sessions({ action: "list", group? })`                                                                               |
| Wait for, stop, or close a session  | `sessions({ action, sessionId })` with `action: "wait"`, `"stop"`, or `"close"`                                      |
| Message a Peer or steer a Subagent  | `session_send({ to, message })` with the recipient’s full Session ID in `to`                                         |

Use a `sessionId` for a single session. Stopping a workflow child makes its
`agent()` resolve to `null` and lets the script continue. To stop the entire
workflow and its children, the user selects the workflow in `/agents`.
