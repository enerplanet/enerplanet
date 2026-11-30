/**
 * The resolver: what a flow still owes, and what the catalogue must supply.
 *
 * The fixtures are small on purpose — a module's `produces` is the whole of what the resolver reads about it,
 * so these cases are about the walk and the three cases it distinguishes, not about any real module.
 */
import { describe, expect, it } from "vitest";
import type { Flow, FlowNode, ModuleRegistry } from "./flow";
import type { Module, Param } from "./module";
import type { PortKey } from "./ports";
import { cataloguePrefixFor, endsWith, resolve } from "./resolve";
import { createStore, type Store } from "./store";

/** A module with just what the resolver reads (a region by default, so nothing here is a host module). */
function module(id: string, params: Param[], produces: PortKey[]): Module {
  return { id, name: id, params, produces, affect: {}, layout: ["sidebar"] };
}

const START = module("start", [], ["region"]);
const DRAW = module("draw", [{ port: "region", required: true }], ["coordinates"]);
const GRID = module("grid", [{ port: "coordinates", required: true }], ["buildings"]);
const SAVE = module("save", [{ port: "buildings", required: true }], ["modelId", "saveResult"]);
const RUN = module("run", [{ port: "modelId", required: true }], ["memeRun"]);
const VIEW = module("view", [{ port: "modelId", required: true }, { port: "memeRun", required: true }], []);

const REGISTRY: ModuleRegistry = Object.fromEntries(
  [START, DRAW, GRID, SAVE, RUN, VIEW].map((entry) => [entry.id, entry]),
);

const node = (id: string, moduleId: string): FlowNode => ({ id, moduleId });
const flow = (...ids: string[]): Flow => ids.map((id) => node(id, id));

/** The end block: what every resolved model runs last. */
const END = flow("save", "run", "view");

/** Seal one commit for a placement, writing the ports its module makes. */
function ran(store: Store, placement: FlowNode): void {
  const entry = REGISTRY[placement.moduleId];
  store.applyTransaction(
    entry.produces.map((port) => ({ op: "replace" as const, path: `/${port}`, prev: undefined, next: 1 })),
    [],
    { node: { id: placement.id, moduleId: placement.moduleId } },
  );
}

/** A store with every placement of `steps` run, in order. */
function storeWith(steps: readonly FlowNode[]): Store {
  const store = createStore({});
  for (const step of steps) ran(store, step);
  return store;
}

describe("a flow the store already satisfies", () => {
  it("owes nothing: no placements to re-run, nothing to append", () => {
    const placements = [node("start", "start"), node("draw", "draw"), node("grid", "grid")];
    const store = storeWith(placements);

    const result = resolve({ flow: placements, catalogue: [], end: [], registry: REGISTRY, store });

    expect(result.rerun).toEqual([]);
    expect(result.append).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.broad).toBe(false);
  });
});

describe("placements that still owe work", () => {
  it("includes a placement that never ran", () => {
    const store = storeWith([node("start", "start")]);
    const placements = [node("start", "start"), node("draw", "draw")];

    const result = resolve({ flow: placements, catalogue: [], end: [], registry: REGISTRY, store });

    expect(result.rerun.map((entry) => entry.id)).toEqual(["draw"]);
  });

  it("includes a placement whose written port was pruned out of the store", () => {
    const placements = [node("start", "start"), node("draw", "draw")];
    const store = storeWith(placements);
    // A later change invalidated the drawn area: its work is gone, so it owes it again.
    store.applyTransaction([], [{ op: "remove", path: "/coordinates", prev: 1 }], {
      node: { id: "grid", moduleId: "grid" },
    });

    const result = resolve({ flow: placements, catalogue: [], end: [], registry: REGISTRY, store });

    expect(result.rerun.map((entry) => entry.id)).toEqual(["draw"]);
  });

  it("skips the placements that are already done, and keeps the flow's order", () => {
    const placements = [node("start", "start"), node("draw", "draw"), node("grid", "grid")];
    const store = storeWith([placements[0]]); // only `start` has run

    const result = resolve({ flow: placements, catalogue: [], end: [], registry: REGISTRY, store });

    expect(result.rerun.map((entry) => entry.id)).toEqual(["draw", "grid"]);
  });

  it("treats a placement whose run wrote nothing as done, once it has a commit", () => {
    const placements = [node("view", "view")];
    const store = createStore({ modelId: 1, memeRun: { framework: "calliope", status: "completed" } });
    store.applyTransaction([], [], { node: { id: "view", moduleId: "view" } });

    const result = resolve({ flow: placements, catalogue: [], end: [], registry: REGISTRY, store });

    expect(result.rerun).toEqual([]);
  });

  it("ignores a placement naming a module the registry does not declare", () => {
    const store = createStore({});
    const placements = [node("ghost", "not-in-registry")];

    const result = resolve({ flow: placements, catalogue: [], end: [], registry: REGISTRY, store });

    expect(result.rerun).toEqual([]);
    expect(result.append).toEqual([]);
  });
});

describe("inputs the flow can no longer make", () => {
  /** A store holding only what a build starts from — no grid, so `buildings` is missing. */
  const starting = (): Store => createStore({ region: { country: "DE", state: "BW" } });

  it("appends the catalogue prefix through the placement that makes the missing port", () => {
    const placements = [node("save", "save")];
    const catalogue = [node("draw-c", "draw"), node("grid-c", "grid")];

    const result = resolve({ flow: placements, catalogue, end: [], registry: REGISTRY, store: starting() });

    // `grid` makes `buildings` and needs `coordinates`, which `draw` makes — so the prefix carries it.
    expect(result.append.map((entry) => entry.id)).toEqual(["draw-c", "grid-c"]);
    expect(result.rerun.map((entry) => entry.id)).toEqual(["save"]);
    expect(result.unresolved).toEqual([]);
  });

  it("appends that prefix once, however many placements need it", () => {
    const placements = [node("save", "save"), node("run", "run")];
    const catalogue = [node("draw-c", "draw"), node("grid-c", "grid")];

    const result = resolve({ flow: placements, catalogue, end: [], registry: REGISTRY, store: starting() });

    expect(result.append.map((entry) => entry.id)).toEqual(["draw-c", "grid-c"]);
    expect(result.rerun.map((entry) => entry.id)).toEqual(["save", "run"]);
  });

  it("reports a port nothing can make, and stops the walk there", () => {
    const placements = [node("save", "save"), node("run", "run")];
    // The catalogue gets as far as `coordinates`; nothing in it makes `buildings`.
    const catalogue = [node("draw-c", "draw")];

    const result = resolve({ flow: placements, catalogue, end: [], registry: REGISTRY, store: starting() });

    expect(result.unresolved).toEqual(["buildings"]);
    // Nothing after the blocker is reachable, so nothing after it is reported either.
    expect(result.rerun).toEqual([]);
    expect(result.append).toEqual([]);
  });

  it("takes the catalogue prefix through the LAST placement that makes a needed port", () => {
    const catalogue = [node("a", "draw"), node("b", "grid")];

    expect(cataloguePrefixFor(["coordinates"], catalogue, REGISTRY).map((entry) => entry.id)).toEqual(["a"]);
    expect(cataloguePrefixFor(["buildings"], catalogue, REGISTRY).map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(cataloguePrefixFor(["memeRun"], catalogue, REGISTRY)).toEqual([]);
  });

  it("says where the prefix belongs — in front of the placement it fills in for", () => {
    const placements = [node("start", "start"), node("save", "save")];
    const catalogue = [node("draw-c", "draw"), node("grid-c", "grid")];
    const store = createStore({ region: { country: "DE", state: "BW" } });

    const result = resolve({ flow: placements, catalogue, end: [], registry: REGISTRY, store });

    // `start` runs first; then `save` needs `buildings`, which the prefix makes — so the prefix goes between
    // them, in front of the placement it fills in for, and both still have to run.
    expect(result.rerun.map((entry) => entry.id)).toEqual(["start", "save"]);
    expect(result.append.map((entry) => entry.id)).toEqual(["draw-c", "grid-c"]);
    expect(result.insertAt).toBe(1);
  });

  it("has nothing to insert, and says so, when no placement needed the catalogue", () => {
    const placements = [node("start", "start")];
    const store = storeWith(placements);

    const result = resolve({ flow: placements, catalogue: [], end: [], registry: REGISTRY, store });

    expect(result.append).toEqual([]);
    expect(result.insertAt).toBe(1);
  });
});

describe("whether the tail reaches the end block", () => {
  it("holds when the flow ends on the end block's placements", () => {
    expect(endsWith(flow("start", "save", "run", "view"), END)).toBe(true);
  });

  it("fails when the tail spells something else", () => {
    expect(endsWith(flow("save", "run"), END)).toBe(false);
    expect(endsWith(flow("save", "run", "view", "grid"), END)).toBe(false);
  });

  it("holds for an empty end block — nothing to demand of the tail", () => {
    expect(endsWith(flow("start"), [])).toBe(true);
  });

  it("is reported as appendEnd where the tail does not reach it", () => {
    const placements = [node("start", "start")];
    const store = storeWith(placements);

    const result = resolve({ flow: placements, catalogue: [], end: END, registry: REGISTRY, store });

    expect(result.appendEnd).toBe(true);
  });
});

describe("when a resolution is broad enough to confirm", () => {
  it("is narrow for a single placement re-running", () => {
    const placements = [node("start", "start"), node("draw", "draw")];
    const store = storeWith([node("start", "start")]);

    const result = resolve({ flow: placements, catalogue: [], end: [], registry: REGISTRY, store });

    expect(result.rerun).toHaveLength(1);
    expect(result.broad).toBe(false);
  });

  it("is broad for more than one placement", () => {
    const placements = [node("start", "start"), node("draw", "draw"), node("grid", "grid")];
    const store = storeWith([node("start", "start")]);

    const result = resolve({ flow: placements, catalogue: [], end: [], registry: REGISTRY, store });

    expect(result.broad).toBe(true);
  });

  it("is broad whenever structure would be appended", () => {
    const placements = [node("save", "save")];
    const catalogue = [node("draw-c", "draw"), node("grid-c", "grid")];
    const store = createStore({ region: { country: "DE", state: "BW" } });

    const result = resolve({ flow: placements, catalogue, end: [], registry: REGISTRY, store });

    expect(result.broad).toBe(true);
  });

  it("is not made broad by the end block alone — appending it is additive", () => {
    const placements = [node("save", "save"), node("run", "run")];
    const store = storeWith(placements);

    const result = resolve({
      flow: placements,
      catalogue: [],
      end: flow("save", "run"),
      registry: REGISTRY,
      store,
    });

    expect(result.appendEnd).toBe(false);
    expect(result.broad).toBe(false);
  });
});
