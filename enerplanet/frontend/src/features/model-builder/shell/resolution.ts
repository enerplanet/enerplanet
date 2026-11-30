/**
 * Applying the resolver, from the frame's side.
 *
 * `core/resolve.ts` says what a flow still owes. This is what the frame does with that answer: it takes the two
 * documents the shell holds — the build catalogue and the end block — asks the resolver, and turns the answer
 * into the flow the session should now be walking.
 *
 * Resolution only ever APPENDS (`Plan-v6` invariant 4). Nothing here rewrites a placement, moves a head or
 * touches the store: the flow it returns is the one it was given, possibly longer, never different.
 */

import type { Flow, FlowNode, ModuleRegistry } from "../core/flow";
import type { PortKey } from "../core/ports";
import { resolve, type Resolution } from "../core/resolve";
import type { Store } from "../core/store";

export interface ResolutionInput {
  /** The flow the session is walking — the transcript, so re-runs' successors are part of it. */
  readonly flow: Flow;
  /** The build catalogue: the build document's placements, expanded. */
  readonly catalogue: Flow;
  /** The end block: the end document's placements, expanded. */
  readonly end: Flow;
  readonly registry: ModuleRegistry;
  readonly store: Store;
}

export interface SessionResolution {
  /** The flow as it should stand once this is applied — the given flow, plus what the resolver appends. */
  readonly flow: Flow;
  /** The placements this resolution ADDS to the flow, in the order they will appear. */
  readonly adding: readonly FlowNode[];
  /** The placements that still owe work, in order — what the frame runs next. */
  readonly rerun: readonly FlowNode[];
  /** Ports nothing can make. The flow cannot resolve from here, and the frame has to say so. */
  readonly unresolved: readonly PortKey[];
  /** Whether the user should confirm before this is applied: appending structure, or more than one re-run. */
  readonly broad: boolean;
  /** Whether applying it changes the flow at all. `false` is the ordinary case, and needs no telling. */
  readonly changes: boolean;
}

export function resolveSession(input: ResolutionInput): SessionResolution {
  const resolution = resolve(input);
  const flow = applyTo(input.flow, resolution, input.end);
  const held = new Set(input.flow.map((node) => node.id));

  return {
    flow,
    adding: flow.filter((node) => !held.has(node.id)),
    rerun: resolution.rerun,
    unresolved: resolution.unresolved,
    broad: resolution.broad,
    changes: flow.length !== input.flow.length,
  };
}

/**
 * The flow with a resolution applied: the catalogue prefix in front of the placement it fills in for, then the
 * end block after the tail.
 *
 * A placement already in the flow is never appended again. A node id is how history names a position, so the
 * same id twice would be two positions history cannot tell apart — and the catalogue and the flow usually share
 * ids, since the flow's nodes came from the very document the catalogue is. Matching on the id (not the module)
 * is what keeps a flow that already places `grid-generation` from gaining a second one.
 */
export function applyTo(flow: Flow, resolution: Resolution, end: Flow): Flow {
  const held = new Set(flow.map((node) => node.id));

  /** The placements the flow does not already hold, in order — each one taken at most once. */
  const fresh = (nodes: readonly FlowNode[]): FlowNode[] => {
    const accepted: FlowNode[] = [];
    for (const node of nodes) {
      if (held.has(node.id)) continue;
      held.add(node.id);
      accepted.push(node);
    }
    return accepted;
  };

  const at = Math.min(resolution.insertAt, flow.length);
  const withPrefix = [...flow.slice(0, at), ...fresh(resolution.append), ...flow.slice(at)];

  // The end block goes after everything, and only when the tail does not already reach it.
  return resolution.appendEnd ? [...withPrefix, ...fresh(end)] : withPrefix;
}
