/**
 * Position — a placement's state read from its own single commit (`done` / `stale` / `pending`),
 * with `index` the frontier: the first placement that is not done.
 */
import { describe, it, expect } from "vitest";
import { activeNode, nodeStates, position, positionReport } from "./position";
import { resolve } from "./resolve";
import { placementId, transcript, type ModuleRegistry } from "./flow";
import { createEngine } from "./engine";
import { createStore } from "./store";
import { defineModule } from "./module";
import { building, fc, seed } from "./fixtures";
import type { PortKey } from "./ports";

// ── a four-node flow ────────────────────────────────────────────────────────

const REGION: PortKey = "region";
const COORDINATES: PortKey = "coordinates";
const BUILDINGS: PortKey = "buildings";
const SAVE_RESULT: PortKey = "saveResult";

const start = defineModule({
  id: "start",
  params: [{ port: REGION }],
  produces: [REGION],
  affect: {},
  layout: [],
  run: (ctx) => ctx.commit({ region: { country: "DE", state: "BW" } }),
  validate: () => [],
});

/** `produces` is what `run` writes — not what `params` reads. Over-declaring it makes a placement a false
 * producer for the ones after it, which supersession and availability both read. */
const draw = defineModule({
  id: "draw",
  params: [{ port: REGION, required: true }, { port: COORDINATES }],
  produces: [COORDINATES],
  affect: { region: [COORDINATES] },
  layout: [],
  run: (ctx) => {
    ctx.read(COORDINATES);
    ctx.commit({ coordinates: [[[8.6, 49.4]]] });
  },
  validate: () => [],
});

const grid = defineModule({
  id: "grid",
  params: [{ port: COORDINATES, required: true }, { port: BUILDINGS }],
  produces: [BUILDINGS],
  affect: { coordinates: [BUILDINGS] },
  layout: [],
  run: (ctx) => {
    ctx.read(BUILDINGS);
    ctx.commit({ buildings: fc([building("b1")]) });
  },
  validate: () => [],
});

const save = defineModule({
  id: "save",
  params: [{ port: BUILDINGS, required: true }, { port: SAVE_RESULT }],
  produces: [SAVE_RESULT],
  affect: {},
  layout: [],
  run: (ctx) => ctx.commit({ saveResult: { modelId: 1, created: true } }),
  validate: () => [],
});

const registry: ModuleRegistry = Object.fromEntries(
  [start, draw, grid, save].map((module) => [module.id, module]),
);

const FLOW = [start, draw, grid, save].map((module) => ({ id: module.id, moduleId: module.id }));

const GRID_BUILDINGS = fc([building("b1")]);
/** A module used by one case, whose id is quoted repeatedly. */
const DECLARES_MORE = "declares-more";
// ── helpers ─────────────────────────────────────────────────────────────────

async function run(store: ReturnType<typeof createStore>, moduleId: string): Promise<void> {
  await createEngine(store).runModule(registry[moduleId], { id: moduleId, moduleId });
}

async function runAll(store: ReturnType<typeof createStore>): Promise<void> {
  for (const moduleId of ["start", "draw", "grid", "save"]) await run(store, moduleId);
}


describe("the position is the frontier: the first placement that is not done", () => {
  it("sits at the first placement that has not run", async () => {
    const store = createStore(seed());
    await run(store, "start");
    await run(store, "draw");
    await run(store, "grid");

    const current = position(FLOW, registry, store);

    expect(current).toMatchObject({ index: 3, nodeId: "save", complete: false });
    expect(activeNode(FLOW, registry, store)?.id).toBe("save");
    expect(nodeStates(FLOW, registry, store)).toEqual({
      start: "done",
      draw: "done",
      grid: "done",
      save: "pending",
    });
  });

  it("starts at the first placement when nothing has run", () => {
    const store = createStore(seed());

    expect(position(FLOW, registry, store)).toMatchObject({ index: 0, nodeId: "start" });
    expect(Object.values(nodeStates(FLOW, registry, store))).toEqual([
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
  });

  it("reports a complete transcript past the last placement", async () => {
    const store = createStore(seed());
    await runAll(store);

    expect(position(FLOW, registry, store)).toMatchObject({ index: 4, complete: true });
    expect(activeNode(FLOW, registry, store)).toBeUndefined();
  });

  it("rests on the first placement whose work was pruned — the frontier follows the data", async () => {
    const store = createStore(seed());
    await runAll(store);

    // A prune of grid's output (as its own re-run's cascade would do): grid's own commit no
    // longer has a value in the store, so it reads stale and the frontier rests there. The prune
    // carries no node — it is not grid's work, so it adds no commit to grid.
    store.applyTransaction([], [{ op: "remove", path: "/buildings", prev: GRID_BUILDINGS }]);

    const current = position(FLOW, registry, store);
    const report = positionReport(FLOW, registry, store);

    expect(current).toMatchObject({ index: 2, nodeId: "grid", complete: false });
    expect(report[2]).toMatchObject({ state: "stale", pruned: [BUILDINGS] });
    // save keeps its own work, and its input is not gone for good: `grid` sits ahead of it and makes
    // `buildings`, so save owes nothing and is not blocked. Only `grid` is owed.
    expect(report[3]).toMatchObject({ state: "done", blocked: [] });
    expect(report.slice(0, 2).map((entry) => entry.state)).toEqual(["done", "done"]);
  });

  it("resolves back with undo, following the data", async () => {
    const store = createStore(seed());
    await runAll(store);
    expect(position(FLOW, registry, store).complete).toBe(true);

    store.undo(); // a rollback of save's commit — save's output leaves the store

    expect(position(FLOW, registry, store)).toMatchObject({ index: 3, nodeId: "save" });
    expect(nodeStates(FLOW, registry, store).save).toBe("stale");
  });

  it("believes the log about what a placement wrote, not its declaration", async () => {
    // Declares `lines` but never writes it: were done-ness derived from declarations, this
    // node would read as stale forever. Declarations are not promises — a module that writes less than
    // it declares is fine, as long as its own `validate()` is satisfied with what it did produce.
    const LINES: PortKey = "lines";
    const declaresMore = defineModule({
      id: DECLARES_MORE,
      params: [{ port: COORDINATES, required: true }, { port: BUILDINGS }, { port: LINES }],
      produces: [COORDINATES, BUILDINGS, LINES],
      affect: {},
      layout: [],
      run: (ctx) => {
        ctx.read(BUILDINGS);
        ctx.commit({ buildings: fc([building("b1")]) });
      },
      validate: () => [],
    });

    const store = createStore(seed());
    await run(store, "start");
    await run(store, "draw");
    await createEngine(store).runModule(declaresMore, { id: DECLARES_MORE, moduleId: DECLARES_MORE });

    const flow = [{ id: DECLARES_MORE, moduleId: DECLARES_MORE }];
    const local: ModuleRegistry = { [DECLARES_MORE]: declaresMore };

    expect(store.data.lines).toBeUndefined();
    expect(positionReport(flow, local, store)[0]).toMatchObject({ state: "done", pruned: [] });
  });
});


describe("a placement is done only when the module's own gate is satisfied", () => {
  const PICKY = "picky-grid";

  /**
   * A module whose `validate()` is the real gate: it wrote *something*, but not enough to stand behind.
   * This is the shape `grid-generation` has — an area can legitimately yield no buildings, and the module
   * is the only thing that knows whether what it produced is finished.
   */
  function picky(buildings: readonly unknown[]) {
    return defineModule({
      id: PICKY,
      params: [{ port: COORDINATES, required: true }, { port: BUILDINGS }],
      produces: [COORDINATES, BUILDINGS],
      affect: {},
      layout: [],
      run: (ctx) => {
        ctx.read(BUILDINGS);
        ctx.commit({ buildings: fc(buildings as never[]) });
      },
      validate: (ctx) =>
        (ctx.store.buildings?.features.length ?? 0) > 0
          ? []
          : [{ port: BUILDINGS, message: "The area yielded no buildings." }],
    });
  }

  it("reads a finished run as stale while the gate reports issues", async () => {
    // Without this rule, "every node done" means "every node was visited" — and the model the save node
    // promotes to `draft` would be one the flow only *walked past*.
    const store = createStore(seed({ coordinates: [[[8.6, 49.4]]] }));
    await createEngine(store).runModule(picky([]), { id: PICKY, moduleId: PICKY });

    const flow = [{ id: PICKY, moduleId: PICKY }];
    const local: ModuleRegistry = { [PICKY]: picky([]) };

    expect(store.log).toHaveLength(1); // it did write
    expect(nodeStates(flow, local, store)[PICKY]).toBe("stale");
    expect(position(flow, local, store)).toMatchObject({ index: 0, complete: false });
  });

  it("reads the same placement as done once the gate is satisfied", async () => {
    const store = createStore(seed({ coordinates: [[[8.6, 49.4]]] }));
    await createEngine(store).runModule(picky([building("b1")]), { id: PICKY, moduleId: PICKY });

    const flow = [{ id: PICKY, moduleId: PICKY }];
    const local: ModuleRegistry = { [PICKY]: picky([building("b1")]) };

    expect(nodeStates(flow, local, store)[PICKY]).toBe("done");
    expect(position(flow, local, store).complete).toBe(true);
  });

  it("treats a module with no gate as always satisfied", async () => {
    const store = createStore(seed());
    await run(store, "start");

    expect(positionReport(FLOW, registry, store)[0]).toMatchObject({ state: "done" });
  });

  it("reads a run that had nothing to write as done, not stale", async () => {
    const IDLE = "idle";
    const idle = defineModule({
      id: IDLE,
      params: [{ port: BUILDINGS, required: true }],
      produces: [BUILDINGS],
      affect: {},
      layout: [],
      run: () => undefined,
      validate: () => [],
    });

    const store = createStore(seed({ buildings: fc([building("b1")]) }));
    await createEngine(store).runModule(idle, { id: IDLE, moduleId: IDLE });

    const flow = [{ id: IDLE, moduleId: IDLE }];
    const local: ModuleRegistry = { [IDLE]: idle };

    // The run still sealed a commit — a run always leaves a trace — and the placement is finished by it.
    expect(store.log).toHaveLength(1);
    expect(nodeStates(flow, local, store)[IDLE]).toBe("done");
    expect(position(flow, local, store).complete).toBe(true);
  });
});


describe("the transcript grows by appends, and every placement keys its own state", () => {
  it("appends a successor placement and reads both occurrences from their own commits", async () => {
    const store = createStore(seed());
    await runAll(store);

    // A re-run of `grid` appends a successor placement rather than rewriting `grid`.
    const successor = placementId(transcript(FLOW, store.log).length, "grid");
    await createEngine(store).runModule(grid, { id: successor, moduleId: "grid" });

    const full = transcript(FLOW, store.log);
    expect(full.map((node) => node.id)).toEqual(["start", "draw", "grid", "save", "4-grid"]);

    const states = nodeStates(full, registry, store);
    expect(states["grid"]).toBe("done"); // the earlier occurrence is untouched
    expect(states["4-grid"]).toBe("done"); // the successor, from its own commit
    expect(position(full, registry, store).complete).toBe(true);
  });
});


describe("the step list and the resolver agree about what is finished", () => {
  it("reads work that was pruned as owed, in both models", async () => {
    const store = createStore(seed());
    await runAll(store);

    // A prune of grid's output, carrying no node — it is not grid's work, so it adds no commit to grid.
    store.applyTransaction([], [{ op: "remove", path: "/buildings", prev: GRID_BUILDINGS }]);

    const states = nodeStates(FLOW, registry, store);
    const { rerun, unresolved, broad } = resolve({
      flow: FLOW,
      catalogue: [],
      end: [],
      registry,
      store,
    });

    // grid lost the work it did, so it owes it again.
    expect(states.grid).toBe("stale");
    expect(rerun.map((entry) => entry.id)).toEqual(["grid"]);
    // Nothing can re-run it but the flow itself, and that is enough: there is nothing to append.
    expect(unresolved).toEqual([]);
    // One placement is the ordinary "something went stale" case, not a broad change.
    expect(broad).toBe(false);
    expect(states.start).toBe("done");
    expect(states.draw).toBe("done");
  });

  it("agrees with the resolver about a placement whose input a step ahead of it will remake", async () => {
    const store = createStore(seed());
    await runAll(store);
    store.applyTransaction([], [{ op: "remove", path: "/buildings", prev: GRID_BUILDINGS }]);

    const states = nodeStates(FLOW, registry, store);
    const { rerun } = resolve({ flow: FLOW, catalogue: [], end: [], registry, store });

    // `grid` owes its work; `save` does not — it kept its own output, and its input is not gone for good,
    // because `grid` ahead of it makes `buildings`. The resolver's walk and the step list now answer from the
    // same rule, which is the point: one rule, read in two places.
    expect(rerun.map((entry) => entry.id)).toEqual(["grid"]);
    expect(states.grid).toBe("stale");
    expect(states.save).toBe("done");
  });

  it("leaves a placement it can never run to the shell, rather than pretending to run it", () => {
    // A store with no `buildings`, and a flow with nothing that makes it.
    const store = createStore(seed());
    store.applyTransaction([], [{ op: "remove", path: "/buildings", prev: fc() }]);
    const onlySave = [{ id: "save", moduleId: "save" }];

    const { rerun, unresolved } = resolve({ flow: onlySave, catalogue: [], end: [], registry, store });

    expect(rerun).toEqual([]);
    expect(unresolved).toEqual([BUILDINGS]);
    // The step list still shows the work as owed; `unresolved` is what tells the shell that it cannot be done
    // where the flow stands, and that something has to be appended first.
    expect(nodeStates(onlySave, registry, store).save).toBe("pending");
  });
});


describe("a second pass over the same port decides the first, not the store alone", () => {
  /** Writes `buildings`. */
  const maker = defineModule({
    id: "maker",
    params: [{ port: BUILDINGS }],
    produces: [BUILDINGS],
    affect: {},
    layout: [],
    run: (ctx) => {
      ctx.read(BUILDINGS);
      ctx.commit({ buildings: fc([building("b1")]) });
    },
    validate: () => [],
  });

  /** Needs `buildings`, writes `saveResult`. */
  const consumer = defineModule({
    id: "consumer",
    params: [{ port: BUILDINGS, required: true }, { port: SAVE_RESULT }],
    produces: [SAVE_RESULT],
    affect: {},
    layout: [],
    run: (ctx) => {
      ctx.read(SAVE_RESULT);
      ctx.commit({ saveResult: { modelId: 1, created: true } });
    },
    validate: () => [],
  });

  const local: ModuleRegistry = { maker, consumer };

  /**
   * A first pass, then a SECOND writer of the same port — the shape the default flow has, where the variant
   * block saves and re-runs against a new model and writes the very ports the first pass wrote.
   */
  const twoPasses = [
    { id: "maker", moduleId: "maker" },
    { id: "consumer", moduleId: "consumer" },
    { id: "maker-variant", moduleId: "maker" },
  ];

  it("reads the first pass as done and rests the frontier on the second, not back at the start", async () => {
    const store = createStore(seed());
    const engine = createEngine(store);
    await engine.runModule(maker, { id: "maker", moduleId: "maker" });
    await engine.runModule(consumer, { id: "consumer", moduleId: "consumer" });

    // A change wipes the port both passes make, while the second pass has not run yet. That is exactly what the
    // variant block does to the first pass: `saveResult → memeRun`, and both passes write both.
    store.applyTransaction([], [{ op: "remove", path: "/buildings", prev: store.data.buildings }]);

    const states = nodeStates(twoPasses, local, store);

    // The first pass is done: a LATER placement makes `buildings`, so its loss is superseded rather than owed.
    expect(states.maker).toBe("done");
    // And the consumer keeps its own work; `buildings` is available to it because `maker` ahead of it makes it.
    expect(states.consumer).toBe("done");

    // So the frontier is the second pass — forward, where the work actually is.
    expect(position(twoPasses, local, store)).toMatchObject({ index: 2, nodeId: "maker-variant" });
    const { rerun } = resolve({ flow: twoPasses, catalogue: [], end: [], registry: local, store });
    expect(rerun.map((entry) => entry.id)).toEqual(["maker-variant"]);
  });

  it("drops a module's OWN complaint about a port a later placement re-makes", async () => {
    // A module whose verdict is about a port some later placement also makes — the shape every solver has:
    // `run-meme-calliope` reports "the model has not been run yet" whenever `memeRun` is absent.
    const picky = defineModule({
      id: "picky",
      params: [{ port: BUILDINGS }],
      produces: [],
      affect: {},
      layout: [],
      run: () => undefined,
      validate: (ctx) =>
        ctx.store.buildings === undefined ? [{ port: BUILDINGS, message: "Nothing built yet." }] : [],
    });
    const pickyLocal: ModuleRegistry = { ...local, picky };
    const withPicky = [
      { id: "picky", moduleId: "picky" },
      { id: "maker-variant", moduleId: "maker" },
    ];

    const store = createStore(seed());
    // It ran — a no-op run seals its own trace — and then the port it complains about was taken away.
    store.applyTransaction([], [], { node: { id: "picky", moduleId: "picky" } });
    store.applyTransaction([], [{ op: "remove", path: "/buildings", prev: store.data.buildings }]);

    // Its own `validate` still says buildings are missing, but `maker-variant` behind it is about to make them.
    expect(picky.validate?.({ store: store.data })).toHaveLength(1);
    expect(nodeStates(withPicky, pickyLocal, store).picky).toBe("done");
  });
});
