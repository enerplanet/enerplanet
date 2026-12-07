/**
 * The resolver — what a flow still owes, and what must be added so it can finish.
 *
 * One pure function of the flow, the build catalogue, the end block, the registry and the store. It runs
 * nothing and writes nothing: it reports which placements must run, which catalogue placements have to be
 * appended because the flow can no longer make their inputs, which ports nothing can make at all, and whether
 * the tail still reaches the end block.
 *
 * It takes PLACEMENTS rather than workflow documents on purpose: nothing in `core/` may know about documents
 * (no file here imports from `workflows/`). The caller expands the build and end documents — whose roles are a
 * document concern — and hands the placements in.
 */

import type { Flow, FlowNode, ModuleRegistry } from "./flow";
import { nodeName } from "./flow";
import { requiredPorts } from "./module";
import type { ModelData, PortKey } from "./ports";
import { lastActionOf, writtenPortsOf } from "./replay";
import type { Store } from "./store";

export interface ResolveInput {
  /** The flow as it stands, in execution order. */
  readonly flow: Flow;
  /** The build catalogue: the build document's placements, expanded. */
  readonly catalogue: Flow;
  /** The end block: the end document's placements, expanded. An empty list means no end block is configured. */
  readonly end: Flow;
  readonly registry: ModuleRegistry;
  readonly store: Store;
}

export interface Resolution {
  /** Placements already in the flow that still owe work, in flow order — what has to run. */
  readonly rerun: readonly FlowNode[];
  /** The catalogue prefix to append, for inputs nothing left in the flow can make. */
  readonly append: readonly FlowNode[];
  /**
   * Where `append` belongs: the index of the first placement that needed what the prefix makes, or the flow's
   * length when nothing did.
   *
   * The prefix has to run before the placement it fills in for, so it goes in front of it — which also keeps the
   * order walkable, since a catalogue prefix is self-satisfying and the placement it precedes comes after it.
   */
  readonly insertAt: number;
  /** Ports nothing can make: not in the flow, and not produced anywhere in the catalogue. Stops the walk. */
  readonly unresolved: readonly PortKey[];
  /** The tail does not reach the end block, so the end block must be appended after it. */
  readonly appendEnd: boolean;
  /** Enough would change that the user should confirm before this is applied. */
  readonly broad: boolean;
}

export function resolve({ flow, catalogue, end, registry, store }: ResolveInput): Resolution {
  // What a placement can count on as it runs: the values the store already holds.
  const available = new Set<PortKey>(portsPresent(store.data));

  const rerun: FlowNode[] = [];
  const append: FlowNode[] = [];
  const unresolved: PortKey[] = [];
  /** The index of the first placement something had to be appended for — where the prefix belongs. */
  let neededAt: number | undefined;

  for (const [index, node] of flow.entries()) {
    const module = registry[node.moduleId];
    // A placement naming a module the registry does not declare says nothing about the store.
    if (module === undefined) continue;

    if (!owesWork(store, flow, registry, index)) {
      // Already done: its work is the store's, so what it makes is available to everything after it.
      addAll(available, module.produces);
      continue;
    }

    const missing = requiredPorts(module).filter((port) => !available.has(port));

    if (missing.length > 0) {
      const prefix = cataloguePrefixFor(missing, catalogue, registry);
      if (prefix.length > 0 && neededAt === undefined) neededAt = index;

      for (const candidate of prefix) {
        if (append.some((appended) => appended.id === candidate.id)) continue;
        append.push(candidate);
        // The catalogue is appended ABOVE this placement, so what it makes is available here.
        addAll(available, registry[candidate.moduleId]?.produces ?? []);
      }

      for (const port of missing) {
        if (!available.has(port) && !unresolved.includes(port)) unresolved.push(port);
      }
    }

    // A port nothing can make stops the walk: every placement after this one is unreachable too.
    if (unresolved.length > 0) break;

    rerun.push(node);
    addAll(available, module.produces);
  }

  return {
    rerun,
    append,
    unresolved,
    insertAt: neededAt ?? flow.length,
    appendEnd: !endsWith(flow, end),
    // Appending structure, or re-running more than one placement, is worth asking about. One placement is the
    // ordinary "changed something, it went stale" case, which the flow carries on from by itself.
    broad: append.length > 0 || rerun.length > 1,
  };
}

/**
 * The catalogue prefix through the last placement that makes one of `ports` — the nodes to append so those
 * ports get made, in the only order the catalogue guarantees.
 *
 * A prefix is the right answer because the catalogue IS an ordered flow whose order is its dependency order: a
 * build document is validated as self-satisfying in that order, so any prefix of it is self-satisfying too.
 * Taking only the placements that *mention* a missing port would append a node whose own inputs nothing makes
 * — `buildings` is made by `grid-generation`, which needs `coordinates`, which a placement earlier in the
 * catalogue makes. The prefix is what carries those with it.
 *
 * Empty when nothing in the catalogue makes any of the ports.
 */
export function cataloguePrefixFor(
  ports: readonly PortKey[],
  catalogue: Flow,
  registry: ModuleRegistry,
): Flow {
  let last = -1;
  catalogue.forEach((node, index) => {
    const makes = registry[node.moduleId]?.produces ?? [];
    if (makes.some((port) => ports.includes(port))) last = index;
  });

  return last < 0 ? [] : catalogue.slice(0, last + 1);
}

/** Whether the flow's tail already spells the end block, placement for placement. */
export function endsWith(flow: Flow, end: Flow): boolean {
  // No end block configured is trivially satisfied — nothing to demand of the tail.
  if (end.length === 0) return true;
  if (flow.length < end.length) return false;

  const tail = flow.slice(flow.length - end.length);
  return tail.every((node, index) => node.moduleId === end[index].moduleId);
}

/** The ports the store holds a value for. A port set to `undefined` is absent, as it is everywhere else. */
function portsPresent(data: Readonly<ModelData>): PortKey[] {
  return Object.entries(data)
    .filter(([, value]) => value !== undefined)
    .map(([port]) => port as PortKey);
}

/**
 * Whether a placement still owes work: it never ran, or a port it wrote is no longer in the store.
 *
 * Read from the log, not from the current run: a placement whose commit is the oldest of several still has
 * every port it ever wrote to answer for (`writtenPortsOf` is cumulative over its commits).
 */
function owesWork(store: Store, flow: Flow, registry: ModuleRegistry, index: number): boolean {
  const node = flow[index];
  if (lastActionOf(store.log, node.id) === undefined) return true;

  // A lost port that a LATER placement also makes is not owed: the later placement supersedes it, so this one is
  // history rather than a gap to go back to. That is what keeps a second pass over the same ports — the variant
  // block, which saves and re-runs against a new model — from rewinding the first pass.
  return lostPorts(store, node.id).some((port) => !hasLaterProducer(flow, registry, index, port));
}

/**
 * Whether a placement later in the flow also makes `port`.
 *
 * When it does, an earlier writer's loss of that port is superseded: the flow makes it again downstream. Two
 * placements may write one port — the variant block deliberately does — and the later writer is the one that
 * counts.
 *
 * A later placement only supersedes when it can make the port FROM SCRATCH: one that also lists the port as
 * `required` needs what is already there and TRANSFORMS it (a grid editor over a grid generator), so it cannot
 * stand in for the earlier producer's loss — the earlier producer has to re-run first. Without this, a
 * transformer step would excuse its own source's loss and be asked to re-run against a store that no longer
 * holds its input.
 *
 * A RE-RUN of the same placement is not a later point in the flow: it is the same position, executed again, and
 * its commit is appended to the end of the transcript. Counting it would let a successor excuse its own original
 * for everything the original writes — which read as `model-start` being done with no name at all, because
 * `18-model-start` "makes" `modelName` too. A placement's NAME is what tells the two apart: it is stable across
 * re-runs, and the id is not (`nodeName`). So the test is the name, not the module — two different positions that
 * happen to place the same module (the variant block) still supersede each other.
 */
export function hasLaterProducer(
  flow: Flow,
  registry: ModuleRegistry,
  index: number,
  port: PortKey,
): boolean {
  const name = nodeName(flow[index]);

  for (let later = index + 1; later < flow.length; later += 1) {
    if (nodeName(flow[later]) === name) continue;
    const laterModule = registry[flow[later].moduleId];
    if (laterModule?.produces.includes(port) !== true) continue;
    // A transformer, not an independent producer: it needs the port to already exist, so it cannot excuse the
    // earlier producer's loss.
    if (requiredPorts(laterModule).includes(port)) continue;
    return true;
  }

  return false;
}

/**
 * The ports available to the placement at `index`: the store's own, plus everything the placements BEFORE it
 * make — run or not.
 *
 * Answering against the store alone is wrong in one direction: it calls a placement blocked when a step ahead of
 * it is about to make the port it needs. The flow's order is the truth about what is available where, and it is
 * what the resolver's walk already uses.
 */
export function availableAt(flow: Flow, registry: ModuleRegistry, store: Store, index: number): Set<PortKey> {
  const available = new Set<PortKey>(portsPresent(store.data));

  for (let before = 0; before < index; before += 1) {
    addAll(available, registry[flow[before].moduleId]?.produces ?? []);
  }

  return available;
}

/**
 * Ports a placement wrote that are no longer in the store — the work it owes again.
 *
 * Exported so the step list reads the same rule rather than a second copy of it: a placement is stale exactly
 * when this is non-empty, which is exactly what puts it in `rerun`. Two readings of "invalidated" is how the
 * UI and the resolver would drift apart.
 */
export function lostPorts(store: Store, nodeId: string): PortKey[] {
  return writtenPortsOf(store.log, nodeId).filter(
    (port) => store.data[port as PortKey] === undefined,
  ) as PortKey[];
}

function addAll(target: Set<PortKey>, ports: readonly PortKey[]): void {
  for (const port of ports) target.add(port);
}
