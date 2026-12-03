/**
 * The auto-run decision and its guard: an auto node runs on arrival and once — not for a re-render or
 * a bare move, only for a genuine input change or the first time it is seen.
 */

import { describe, expect, it } from "vitest";
import { defineModule, type PortKey } from "@model-builder/core";
import { createEngine } from "../core/engine";
import { createStore, type Store } from "../core/store";
import { createInvalidator } from "../core/invalidate";
import { position } from "../core/position";
import { portPath, type DiffOp } from "../core/diff";
import type { Flow, ModuleRegistry } from "../core/flow";
import { autoRunFor, createAutoGuard } from "./autoRun";

const COORDINATES: PortKey = "coordinates";
const BUILDINGS: PortKey = "buildings";
const TECHNOLOGIES: PortKey = "technologies";

/** A drawn ring, in the store's coordinate type; two, so an upstream value can change. */
const AREA_0: [number, number][][] = [[[9.7, 50.5], [9.71, 50.5], [9.71, 50.51]]];
const AREA_1: [number, number][][] = [[[9.8, 50.6], [9.81, 50.6], [9.81, 50.61]]];

const BUILDINGS_VALUE = { type: "FeatureCollection", features: [] } as GeoJSON.FeatureCollection;

/** The three modules: a producer, the **auto** node, and the node after it. */
const producer = defineModule({
  id: "producer",
  params: [{ port: COORDINATES }],
  produces: [COORDINATES],
  affect: { coordinates: [BUILDINGS] },
  layout: [],
  run: (ctx) => {
    ctx.read(COORDINATES);
    ctx.commit({ coordinates: AREA_1 });
  },
  validate: () => [],
});

const autoModule = defineModule({
  id: "auto-node",
  params: [{ port: COORDINATES, required: true }, { port: BUILDINGS }],
  produces: [BUILDINGS],
  affect: { coordinates: [BUILDINGS] },
  layout: [],
  // The module declares it is automatic — the rule these cases exist to pin.
  auto: true,
  run: (ctx) => {
    ctx.read(BUILDINGS);
    ctx.commit({ buildings: BUILDINGS_VALUE });
  },
  validate: () => [],
});

const afterwards = defineModule({
  id: "afterwards",
  params: [{ port: BUILDINGS, required: true }, { port: TECHNOLOGIES }],
  produces: [TECHNOLOGIES],
  affect: {},
  layout: [],
  run: (ctx) => ctx.commit({ technologies: {} }),
  validate: () => [],
});

const REGISTRY: ModuleRegistry = {
  producer,
  "auto-node": autoModule,
  afterwards,
};

const FLOW: Flow = [
  { id: "a", moduleId: "producer" },
  { id: "auto", moduleId: "auto-node" },
  { id: "n", moduleId: "afterwards" },
];

function session(): Store {
  return createStore(
    { coordinates: AREA_0 },
    { deriveCascade: createInvalidator(FLOW, REGISTRY) },
  );
}

/** Run one node the way the frame does — the auto node stamped `auto`. */
async function runNode(store: Store, id: string, moduleId: string, auto = false): Promise<void> {
  await createEngine(store).runModule(REGISTRY[moduleId], {
    id,
    moduleId,
    ...(auto ? { auto: true } : {}),
  });
}

function replace(port: PortKey, prev: unknown, next: unknown): DiffOp {
  return { op: "replace", path: portPath(port), prev, next };
}

describe("the auto-run decision (autoRunFor)", () => {
  it("plans a run the moment the session lands on an auto node that never ran", async () => {
    const store = session();
    await runNode(store, "a", "producer");

    // The position has moved onto the auto node and it is `pending` — never run.
    expect(position(FLOW, REGISTRY, store)).toMatchObject({ index: 1, nodeId: "auto" });

    const plan = autoRunFor(FLOW, REGISTRY, store);
    expect(plan).toMatchObject({ id: "auto" });
    expect(plan?.module.id).toBe("auto-node");
  });

  it("is the module's declaration that decides — the node is only a placement", async () => {
    const store = session();
    await runNode(store, "a", "producer");

    // `auto-node` declares `auto`, so arriving at its node runs…
    expect(autoRunFor(FLOW, REGISTRY, store)?.module.id).toBe("auto-node");

    // …and the same flow, with an interactive module at that node, plans nothing — the module carries the flag.
    const interactiveAt: ModuleRegistry = {
      ...REGISTRY,
      "auto-node": { ...autoModule, auto: undefined },
    };
    expect(autoRunFor(FLOW, interactiveAt, store)).toBeUndefined();
  });

  it("plans nothing for an interactive node, or a complete flow", async () => {
    const store = session();
    // Before anything runs the position is the interactive producer — not an auto node.
    expect(autoRunFor(FLOW, REGISTRY, store)).toBeUndefined();

    await runNode(store, "a", "producer");
    await runNode(store, "auto", "auto-node", true);
    // The auto node's run made it done, so the position advanced onto the interactive tail — nothing to run.
    expect(position(FLOW, REGISTRY, store)).toMatchObject({ index: 2, nodeId: "n" });
    expect(autoRunFor(FLOW, REGISTRY, store)).toBeUndefined();
  });

  it("waits, rather than erroring, when a required input is missing", () => {
    // The only node is the auto one, and its required input is absent: it *cannot* run.
    const flow: Flow = [{ id: "auto", moduleId: "auto-node" }];
    const store = createStore({}, { deriveCascade: createInvalidator(flow, REGISTRY) });

    expect(position(flow, REGISTRY, store)).toMatchObject({ index: 0, nodeId: "auto" });
    expect(autoRunFor(flow, REGISTRY, store)).toBeUndefined();
  });

  it("does NOT plan a re-run when the session comes back with nothing changed (rule 3)", async () => {
    const store = session();
    await runNode(store, "a", "producer");
    await runNode(store, "auto", "auto-node", true);

    // A view changes no data, so the auto node's work is still in the store and there is nothing to re-run.
    expect(autoRunFor(FLOW, REGISTRY, store)).toBeUndefined();
    expect(store.data.buildings).toBeDefined();
  });

  it("DOES plan a re-run when an upstream change pruned the node's work (rule 4)", async () => {
    const store = session();
    await runNode(store, "a", "producer");
    await runNode(store, "auto", "auto-node", true);

    // An input change prunes what it affects: `coordinates` affects `buildings`, so the auto node is stale.
    store.applyTransaction([replace(COORDINATES, AREA_0, AREA_1)], undefined, { node: { id: "a", moduleId: "producer" } });

    expect(position(FLOW, REGISTRY, store)).toMatchObject({ index: 1, nodeId: "auto" });
    expect(autoRunFor(FLOW, REGISTRY, store)).toMatchObject({ id: "auto" });
  });
});

describe("the auto-run guard (createAutoGuard)", () => {
  it("claims a run once — a re-render or StrictMode's double-invoke is not a second run", async () => {
    const store = session();
    await runNode(store, "a", "producer");
    const guard = createAutoGuard();
    const plan = autoRunFor(FLOW, REGISTRY, store)!;

    expect(guard.claim(plan)).toBe(true); // the run is claimed
    expect(guard.claim(plan)).toBe(false); // the same attempt again — skipped
    expect(guard.claim(plan)).toBe(false); // …and again
  });

  it("claims a fresh run once the store has moved on (an input change is a new attempt)", async () => {
    const store = session();
    await runNode(store, "a", "producer");
    const guard = createAutoGuard();

    expect(guard.claim(autoRunFor(FLOW, REGISTRY, store)!)).toBe(true);

    // The change moves the store's change token, so the next plan is a new attempt — the same node, a new fingerprint.
    store.applyTransaction([replace(COORDINATES, AREA_0, AREA_1)], undefined, { node: { id: "a", moduleId: "producer" } });
    const next = autoRunFor(FLOW, REGISTRY, store)!;

    expect(guard.claim(next)).toBe(true);
  });
});

describe("the auto-run decision (autoRunFor), on a node waiting for a run to finish", () => {
  const MEME_RUN: PortKey = "memeRun";
  const MEME_LEG: PortKey = "memePypsaLeg";

  /** The run everything downstream waits on: its OWN output is the thing it exists to make. */
  const firstLeg = defineModule({
    id: "first-leg",
    params: [{ port: MEME_RUN }],
    produces: [MEME_RUN],
    affect: {},
    layout: [],
    auto: true,
    run: (ctx) => ctx.commit({ memeRun: { framework: "calliope", status: "pending" } }),
    // A complaint about a port it MAKES — "I have not made my thing yet" — which is the reason to run.
    validate: (ctx) =>
      ctx.store.memeRun === undefined ? [{ port: MEME_RUN, message: "not run yet" }] : [],
  });

  /** The leg behind it: it needs that run to have REACHED `completed`, not merely to exist. */
  const secondLeg = defineModule({
    id: "second-leg",
    params: [{ port: MEME_RUN, required: true }, { port: MEME_LEG }],
    produces: [MEME_LEG],
    affect: {},
    layout: [],
    auto: true,
    run: (ctx) => ctx.commit({ memePypsaLeg: { framework: "pypsa", status: "completed" } }),
    // A complaint about a port it does NOT make — it is waiting on someone else's work.
    validate: (ctx) =>
      ctx.store.memeRun?.status === "completed" ? [] : [{ port: MEME_RUN, message: "still pending" }],
  });

  const FLOW: Flow = [
    { id: "first", moduleId: "first-leg" },
    { id: "second", moduleId: "second-leg" },
  ];
  const REGISTRY: ModuleRegistry = { "first-leg": firstLeg, "second-leg": secondLeg };

  /** A session whose run is in flight — the record exists, so the required-port check is satisfied. */
  function withRun(run: { framework: "calliope"; status: string }): Store {
    const store = createStore({}, { deriveCascade: createInvalidator(FLOW, REGISTRY) });
    store.applyTransaction(
      [{ op: "replace", path: portPath(MEME_RUN), prev: undefined, next: run }],
      undefined,
      { node: { id: "first", moduleId: "first-leg" } },
    );
    return store;
  }

  it("runs the node whose complaint is about its OWN output — a wait must not deadlock it", () => {
    const store = createStore({}, { deriveCascade: createInvalidator(FLOW, REGISTRY) });

    // `memeRun` is absent and the node's own verdict says so. That is the reason to RUN, not to wait: read as a
    // wait, the one node that can clear the complaint would wait on itself forever.
    expect(autoRunFor(FLOW, REGISTRY, store)).toMatchObject({ id: "first" });
  });

  it("WAITS on the node whose complaint is about an input that exists but is not READY", () => {
    const store = withRun({ framework: "calliope", status: "pending" });

    // The required port is present, so the blocked check passes and the node looks runnable — the module is the
    // only thing that knows the run has not reached `completed`, and calling it here throws instead of waiting.
    expect(position(FLOW, REGISTRY, store)).toMatchObject({ index: 1, nodeId: "second" });
    expect(autoRunFor(FLOW, REGISTRY, store)).toBeUndefined();
  });

  it("runs it as soon as the run it waits on reaches completed", () => {
    const store = withRun({ framework: "calliope", status: "completed" });

    expect(autoRunFor(FLOW, REGISTRY, store)).toMatchObject({ id: "second" });
  });
});
