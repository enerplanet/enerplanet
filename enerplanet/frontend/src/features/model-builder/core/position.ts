/**
 * Position — the transcript's derived state.
 *
 * The session holds no stored position: it is derived per placement from the placement's own commits and the
 * store. A placement is `done` when it has a commit whose work is still in the store, with its inputs present
 * and the module's gate satisfied; `stale` when that work was pruned or its inputs went away; `pending` when
 * it has no commit yet.
 *
 * Staleness is the resolver's model, not a second one, and it is decided against the FLOW'S ORDER rather than
 * against the store alone: the store says what a placement wrote and what survives, and the flow says who else
 * makes it. All THREE inputs are read that way, which matters because they are what a placement's state is made
 * of: a lost port a LATER placement also makes is superseded rather than owed; a required port counts as
 * available when a step ahead of this one makes it; and an issue the module's own `validate` raises about a port
 * a later placement re-makes is not this placement's to answer. The lost ports come through `lostPorts`, the
 * availability through `availableAt`, and the issues are filtered by `hasLaterProducer` — the same three the
 * resolver's own walk uses, so the step list and `resolve()` cannot disagree about whether a placement is
 * finished.
 *
 * `index` is the frontier — the first placement that is not done — where the work resumes.
 */

import { nodeName, type Flow, type ModuleRegistry } from "./flow";
import { requiredPorts, type Module } from "./module";
import type { ModelData, PortKey } from "./ports";
import { lastActionOf, lastValueWrittenBy, lastWriterOf } from "./replay";
import { availableAt, hasLaterProducer, lostPorts } from "./resolve";
import type { Store } from "./store";

/** The three states derivable from history — the rest of `NodeState` is session or runtime. */
export type DerivedState = "done" | "stale" | "pending";

export interface NodePosition {
  nodeId: string;
  moduleId: string;
  /** The placement's name — stable across re-runs, unlike `nodeId`. */
  name: string;
  state: DerivedState;
  /** Ports this placement wrote that are no longer in the store. */
  pruned: PortKey[];
  /** Required ports absent from the store right now — why it cannot run here. */
  blocked: PortKey[];
}

export interface Position {
  /** The frontier: index of the first placement that is not done; `flow.length` when all are done. */
  index: number;
  /** The frontier placement's id, absent when the transcript is complete. */
  nodeId?: string;
  complete: boolean;
}

/** Per-placement derived state, in transcript order. */
export function positionReport(
  flow: Flow,
  registry: ModuleRegistry,
  store: Store,
): NodePosition[] {
  return flow.map((node, index) => {
    const module: Module | undefined = registry[node.moduleId];
    // Order-aware, not store-only: a step AHEAD of this one that makes a port means it is not blocked on it.
    const available = availableAt(flow, registry, store, index);
    const blocked = module === undefined ? [] : missingFrom(module, available);

    const transaction = lastActionOf(store.log, node.id);

    if (transaction === undefined) {
      return {
        nodeId: node.id,
        moduleId: node.moduleId,
        name: nodeName(node),
        state: "pending",
        pruned: [],
        blocked,
      };
    }

    // The placement's own commits are the truth about what it wrote, the store about what survives — and a port
    // a LATER placement also makes is superseded, so losing it is not work this placement owes again.
    const pruned = lostPorts(store, node.id).filter(
      (port) => !hasLaterProducer(flow, registry, index, port),
    );

    // The module's own verdict on the store — and it is filtered the same way as the other two inputs: an issue
    // about a port a LATER placement re-makes is not this placement's to answer. `run-meme-calliope` reports
    // "The model has not been run yet" when `memeRun` is gone, which is true and irrelevant when
    // `run-calliope-variant` sits behind it and is about to make `memeRun` for the model that now exists.
    const issues = (module?.validate?.({ store: store.data }) ?? []).filter((issue) => {
      // An issue naming no port cannot be attributed to a later placement, so it stands.
      if (issue.port === undefined) return true;
      // Supersession excuses a GAP: a port the store does not have yet, which the flow re-makes downstream, so
      // there is nothing here to answer for. It does NOT excuse a VALUE the module has and rejects — a run still
      // in flight, a failed one — because a later placement re-making that port does not make THIS value usable.
      // `run-meme-calliope` says "the run is still pending" about a `memeRun` that exists; excusing that walked
      // the frontier past a step whose work is not finished and whose own UI is what polls for the arrival.
      if (store.data[issue.port] !== undefined) {
        // The port HOLDS something, so the question is whose it is. A placement answers for what IT left on a
        // port — never for a newer value another placement put there. The variant block is what forced this: it
        // re-runs the same modules against the model it forked, so `memeRun` and `memePypsaLeg` are SHARED, and
        // the variant's in-flight record made the ORIGINAL block read stale, jumping the frontier back up the
        // flow with nothing wrong.
        const writer = lastWriterOf(store.log, issue.port);
        // Its own value — or one no commit explains (the seed), which is equally this step's to answer for: that
        // is what keeps the gate a real gate over the seed.
        if (writer === undefined || writer === node.id) return true;

        // A port this module does not PRODUCE is someone else's by construction — a reader cannot be asked to
        // judge a value it never made — so it answers only when the flow will not re-make that port downstream.
        // A module that DOES produce the port is held to it whether or not its own commit wrote it on the way
        // (`duplicateModules` pins that half: a run that bailed on a live run is still that run's step).
        if (module?.produces.includes(issue.port) !== true) {
          return !hasLaterProducer(flow, registry, index, issue.port);
        }

        // It produces the port and a later placement holds it now. Hold this placement to the value IT left: its own
        // finished work is finished work, and the newer value is not its to answer for. `duplicateModules`
        // pins the other half — a placement that itself left an UNFINISHED record still reads stale, which is
        // what keeps an in-flight run's own step on screen with its UI polling.
        const left = lastValueWrittenBy(store.log, node.id, issue.port);
        if (left === undefined) return true;
        const asItLeft: Readonly<ModelData> = { ...store.data, [issue.port]: left };
        return (module?.validate?.({ store: asItLeft }) ?? []).some((next) => next.port === issue.port);
      }
      return !hasLaterProducer(flow, registry, index, issue.port);
    });

    // Running with nothing to write is a finished run; `written.length === 0` is not a reason to hold back.
    const state: DerivedState =
      pruned.length > 0 || blocked.length > 0 || issues.length > 0 ? "stale" : "done";

    return { nodeId: node.id, moduleId: node.moduleId, name: nodeName(node), state, pruned, blocked };
  });
}

/** Placement id → derived state, for the palette and the step list. */
export function nodeStates(
  flow: Flow,
  registry: ModuleRegistry,
  store: Store,
): Record<string, DerivedState> {
  const states: Record<string, DerivedState> = {};
  for (const entry of positionReport(flow, registry, store)) states[entry.nodeId] = entry.state;
  return states;
}

/** Where the work resumes: the frontier — the first placement that is not done. */
export function position(flow: Flow, registry: ModuleRegistry, store: Store): Position {
  const report = positionReport(flow, registry, store);
  const notDone = report.findIndex((entry) => entry.state !== "done");
  const complete = notDone === -1;
  const index = complete ? flow.length : notDone;

  return {
    index,
    ...(complete ? {} : { nodeId: flow[index].id }),
    complete,
  };
}

/** The placement at the frontier — the one the user should be looking at. */
export function activeNode(
  flow: Flow,
  registry: ModuleRegistry,
  store: Store,
): Flow[number] | undefined {
  const current = position(flow, registry, store);
  return current.complete ? undefined : flow[current.index];
}

function missingFrom(module: Module, available: ReadonlySet<PortKey>): PortKey[] {
  return requiredPorts(module).filter((port) => !available.has(port));
}
