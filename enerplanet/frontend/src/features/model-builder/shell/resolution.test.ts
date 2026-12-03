/**
 * Applying the resolver: the flow a session should be walking, and whether it is worth telling the user.
 *
 * The modules here exist only for their `produces` and `required` — the resolver reads nothing else about them —
 * so these cases are about where the appended placements land and what the frame is told, not about any module.
 */
import { describe, expect, it } from "vitest";
import type { Flow, FlowNode, ModuleRegistry } from "../core/flow";
import type { Module, Param } from "../core/module";
import type { PortKey } from "../core/ports";
import { position } from "../core/position";
import { createStore, type Store } from "../core/store";
import { building, fc } from "../core/fixtures";
import { resolveSession } from "./resolution";

function mod(id: string, params: Param[], produces: PortKey[]): Module {
  return { id, name: id, params, produces, affect: {}, layout: ["sidebar"] };
}

const start = mod("start", [], ["region"]);
const draw = mod("draw", [{ port: "region", required: true }], ["coordinates"]);
const grid = mod("grid", [{ port: "coordinates", required: true }], ["buildings"]);
const save = mod("save", [{ port: "buildings", required: true }], ["modelId", "saveResult"]);
const run = mod("run", [{ port: "modelId", required: true }], ["memeRun"]);
const results = mod("results", [{ port: "modelId", required: true }, { port: "memeRun", required: true }], []);

const REGISTRY: ModuleRegistry = Object.fromEntries(
  [start, draw, grid, save, run, results].map((entry) => [entry.id, entry]),
);

const node = (id: string): FlowNode => ({ id, moduleId: id });
const flow = (...ids: string[]): Flow => ids.map(node);

/** Seal one commit for a placement, writing what its module makes — the placement is then finished. */
function ran(store: Store, module: Module): void {
  store.applyTransaction(
    module.produces.map((port) => ({ op: "replace" as const, path: `/${port}`, prev: undefined, next: 1 })),
    [],
    { node: { id: module.id, moduleId: module.id } },
  );
}

/** A store the given modules have already filled in. */
function storeAfter(...modules: readonly Module[]): Store {
  const store = createStore({});
  for (const module of modules) ran(store, module);
  return store;
}

describe("a flow with nothing left to do", () => {
  it("is left exactly as it was, and not worth telling the user about", () => {
    const store = storeAfter(start, draw, grid);
    const placements = flow("start", "draw", "grid");

    const result = resolveSession({ flow: placements, catalogue: [], end: [], registry: REGISTRY, store });

    expect(result.flow).toEqual(placements);
    expect(result.changes).toBe(false);
    expect(result.rerun).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });
});

describe("the end block", () => {
  it("is appended when the tail does not reach it, and the frontier moves into it", () => {
    const store = storeAfter(start, draw, grid);
    const end = flow("save", "run", "results");

    const result = resolveSession({
      flow: flow("start", "draw", "grid"),
      catalogue: [],
      end,
      registry: REGISTRY,
      store,
    });

    expect(result.flow.map((entry) => entry.id)).toEqual(["start", "draw", "grid", "save", "run", "results"]);
    expect(result.changes).toBe(true);
    // What was appended is now what the flow still owes — the frame walks into it with no further instruction.
    expect(position(result.flow, REGISTRY, store).nodeId).toBe("save");
    // And it is reported as added, so the bar can name it without diffing the two flows itself.
    expect(result.adding.map((entry) => entry.id)).toEqual(["save", "run", "results"]);
  });

  it("is not appended when the tail already reaches it", () => {
    const store = createStore({ buildings: fc([building("b1")]) });
    const placements = flow("save", "run");

    const result = resolveSession({
      flow: placements,
      catalogue: [],
      end: flow("save", "run"),
      registry: REGISTRY,
      store,
    });

    expect(result.flow).toEqual(placements);
    expect(result.changes).toBe(false);
  });
});

describe("the catalogue prefix", () => {
  it("goes in front of the placement it fills in for, and never repeats what the flow holds", () => {
    // The session's flow skipped the grid; `start` is already placed, so only what is missing comes back.
    const store = createStore({ region: { country: "DE", state: "BW" } });

    const result = resolveSession({
      flow: flow("start", "save"),
      catalogue: flow("start", "draw", "grid"),
      end: [],
      registry: REGISTRY,
      store,
    });

    expect(result.flow.map((entry) => entry.id)).toEqual(["start", "draw", "grid", "save"]);
    expect(result.changes).toBe(true);
  });
});

describe("a port nothing can make", () => {
  it("is reported, and the flow is left alone", () => {
    const store = createStore({ region: { country: "DE", state: "BW" } });
    const placements = flow("save");

    const result = resolveSession({ flow: placements, catalogue: [], end: [], registry: REGISTRY, store });

    expect(result.unresolved).toEqual(["buildings"]);
    expect(result.flow).toEqual(placements);
    expect(result.changes).toBe(false);
  });
});

describe("whether the user should be asked first", () => {
  it("is broad when more than one placement has to run again", () => {
    const store = createStore({ buildings: fc([building("b1")]) });

    const result = resolveSession({
      flow: flow("save", "run"),
      catalogue: [],
      end: [],
      registry: REGISTRY,
      store,
    });

    expect(result.rerun.map((entry) => entry.id)).toEqual(["save", "run"]);
    expect(result.broad).toBe(true);
  });
});
