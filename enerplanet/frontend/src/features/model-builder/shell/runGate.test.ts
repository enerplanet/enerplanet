/**
 * The frame's run gate — the one rule the walker and the continue button share.
 *
 * A step may run when nothing objects: not the store (a required input absent), and not the module's own verdict
 * (a port it needs from someone else that is not ready yet). The subtlety the last case pins is the direction that
 * must NOT be read as a wait: a module complaining about a port it makes itself is the reason to RUN it, and
 * gating that would deadlock the one node that can clear the complaint.
 */
import { describe, expect, it } from "vitest";
import type { Flow, ModuleRegistry } from "../core/flow";
import { defineModule } from "../core/module";
import type { MemeRun, PortKey } from "../core/ports";
import { createStore } from "../core/store";
import { runGate } from "./runGate";

const AREA: PortKey = "coordinates";
const BUILDINGS: PortKey = "buildings";
const MEME_RUN: PortKey = "memeRun";

/** Nothing to object to: it makes its own output and complains about nothing. */
const drawer = defineModule({
  id: "drawer",
  params: [],
  produces: [AREA],
  affect: {},
  layout: [],
  run: (ctx) => ctx.commit({ coordinates: [[[1, 2]]] }),
  validate: () => [],
});

/** Needs `buildings`, and nothing in this flow makes it. */
const consumer = defineModule({
  id: "consumer",
  params: [{ port: BUILDINGS, required: true }],
  produces: [],
  affect: {},
  layout: [],
  run: () => undefined,
  validate: () => [],
});

/** Waits on a run someone else makes: it complains about `memeRun`, which it does NOT produce. */
const leg = defineModule({
  id: "leg",
  params: [{ port: MEME_RUN }],
  produces: [],
  affect: {},
  layout: [],
  run: () => undefined,
  validate: (ctx) =>
    ctx.store.memeRun?.status === "completed"
      ? []
      : [{ port: MEME_RUN, message: "The run has not completed yet." }],
});

/** Makes `memeRun`, and complains until it has — a complaint about its OWN port. */
const starter = defineModule({
  id: "starter",
  params: [],
  produces: [MEME_RUN],
  affect: {},
  layout: [],
  run: (ctx) => ctx.commit({ memeRun: { framework: "calliope", status: "pending" } }),
  validate: (ctx) =>
    ctx.store.memeRun === undefined ? [{ port: MEME_RUN, message: "Not made yet." }] : [],
});

function gateFor(module: keyof typeof REGISTRY, store = createStore({})) {
  const flow: Flow = [{ id: "one", moduleId: module }];
  return { flow, store, gate: runGate(flow, REGISTRY, store, 0) };
}

const REGISTRY: ModuleRegistry = { drawer, consumer, leg, starter };

describe("the frame's run gate", () => {
  it("lets a step run when nothing objects", () => {
    const { gate } = gateFor("drawer");

    expect(gate).toEqual({ ready: true });
  });

  it("waits, without words of its own, when a required input is missing from the store", () => {
    const { gate } = gateFor("consumer");

    // The store is the one objecting, and it has no sentence for it; the frame supplies the generic one.
    expect(gate).toEqual({ ready: false });
  });

  it("waits in the module's own words when it is missing someone else's work", () => {
    const { gate } = gateFor("leg");

    expect(gate.ready).toBe(false);
    expect(gate.waiting).toBe("The run has not completed yet.");
  });

  it("lets the step that MAKES the missing thing run — a wait there would deadlock it", () => {
    const { gate } = gateFor("starter");

    // `starter` complains about `memeRun` and `memeRun` is absent — but it is the module's OWN port, so the run
    // is exactly what clears it. Only a complaint about someone else's port is a wait.
    expect(gate).toEqual({ ready: true });

    // Once it has made the port, its own verdict is quiet and the run of it is still allowed (a re-run).
    const store = createStore({ memeRun: { framework: "calliope", status: "completed" } as MemeRun });
    expect(runGate([{ id: "one", moduleId: "starter" }], REGISTRY, store, 0)).toEqual({ ready: true });
  });

  it("gates nothing that is not a placement", () => {
    const store = createStore({});

    // A module previewed in test mode has no index in the flow: there is nothing to gate, and no button either.
    expect(runGate([], REGISTRY, store, -1)).toEqual({ ready: true });
    expect(runGate([], REGISTRY, store, 7)).toEqual({ ready: true });
  });
});
