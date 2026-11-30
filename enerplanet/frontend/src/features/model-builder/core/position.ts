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
 * makes it. A lost port that a LATER placement also makes is superseded rather than owed — the flow makes it
 * again downstream — and a required port counts as available when a step ahead of this one makes it. The lost
 * ports come through `lostPorts` and the availability through `availableAt`, the same two the resolver's own
 * walk uses, so the step list and `resolve()` cannot disagree about whether a placement is finished.
 *
 * `index` is the frontier — the first placement that is not done — where the work resumes.
 */

import { nodeName, type Flow, type ModuleRegistry } from "./flow";
import { requiredPorts, type Module } from "./module";
import type { PortKey } from "./ports";
import { lastActionOf } from "./replay";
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

    // The module's own verdict on the store — what makes "every node is done" mean the model is whole.
    const issues = module?.validate?.({ store: store.data }) ?? [];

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
