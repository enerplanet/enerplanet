/**
 * The two run gates, side by side — because "may I run this?" and "is this ready to leave?" are different
 * questions, and only one of them is the button's.
 *
 * The case that pins the difference is `starter`: it complains about the port it makes ITSELF. The walker must
 * read that as "run me" (a wait there would deadlock the one node that clears it — `run-meme-calliope` with a
 * missing `memeRun`), and the frame's continue must read it as "not ready to leave" — which is what the button
 * each module used to render did, staying disabled on an unnamed `model-start`. One shared rule made the button
 * enabled on every step whose work had not been made yet.
 */
import { describe, expect, it } from "vitest";
import type { Flow, ModuleRegistry } from "../core/flow";
import { defineModule } from "../core/module";
import type { MemeRun, PortKey } from "../core/ports";
import { createStore, type Store } from "../core/store";
import { continueGate, mayRun } from "./runGate";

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

const REGISTRY: ModuleRegistry = { drawer, consumer, leg, starter };

function flowFor(moduleId: keyof typeof REGISTRY): Flow {
  return [{ id: "one", moduleId }];
}

function storeWith(run?: MemeRun): Store {
  return createStore(run === undefined ? {} : { memeRun: run });
}

describe("the walker's gate (mayRun)", () => {
  it("lets a step run when nothing objects", () => {
    expect(mayRun(flowFor("drawer"), REGISTRY, storeWith(), 0)).toBe(true);
  });

  it("holds back a step whose required input is absent", () => {
    expect(mayRun(flowFor("consumer"), REGISTRY, storeWith(), 0)).toBe(false);
  });

  it("holds back a step waiting on someone else's work", () => {
    expect(mayRun(flowFor("leg"), REGISTRY, storeWith(), 0)).toBe(false);
  });

  it("lets the step that MAKES the missing thing run — a wait there would deadlock it", () => {
    // `starter` complains about `memeRun` and `memeRun` is absent — but it is the module's OWN port, so running it
    // is exactly what clears the complaint.
    expect(mayRun(flowFor("starter"), REGISTRY, storeWith(), 0)).toBe(true);
  });
});

describe("the frame's continue gate (continueGate)", () => {
  it("is ready when the module's verdict is clean", () => {
    expect(continueGate(flowFor("drawer"), REGISTRY, storeWith(), 0)).toEqual({ ready: true });
  });

  it("holds a step that is not ready to LEAVE while its own work is still missing", () => {
    // The very store `mayRun` says yes to above: the walker may run it, but the flow may not move on yet.
    expect(continueGate(flowFor("starter"), REGISTRY, storeWith(), 0)).toEqual({
      ready: false,
      waiting: "Not made yet.",
    });

    // Once it has made the port its verdict is quiet, and the step is ready to leave.
    const made = storeWith({ framework: "calliope", status: "completed" });
    expect(continueGate(flowFor("starter"), REGISTRY, made, 0)).toEqual({ ready: true });
  });

  it("holds a step waiting on someone else's work, in the module's own words", () => {
    expect(continueGate(flowFor("leg"), REGISTRY, storeWith(), 0)).toEqual({
      ready: false,
      waiting: "The run has not completed yet.",
    });
  });

  it("holds a step whose required input is absent, with no words of its own to give", () => {
    // The store is what objects and it has no sentence; the frame supplies the generic line for this case.
    expect(continueGate(flowFor("consumer"), REGISTRY, storeWith(), 0)).toEqual({ ready: false });
  });

  it("gates nothing that is not a placement", () => {
    // A module previewed in test mode has no index in the flow: the frame renders no button, so nothing is gated.
    expect(continueGate([], REGISTRY, storeWith(), -1)).toEqual({ ready: true });
    expect(mayRun([], REGISTRY, storeWith(), 7)).toBe(true);
  });
});

describe("the frame's continue, with the module's own answer published", () => {
  it("takes the module's answer over the store's verdict — the reason the channel exists", () => {
    // `starter` has made nothing, so a verdict over the store complains about `memeRun`; the module says it is
    // ready anyway, because a press would commit what its draft holds. That is the state the store cannot see.
    expect(continueGate(flowFor("starter"), REGISTRY, storeWith(), 0, { ready: true })).toEqual({ ready: true });
  });

  it("holds the step in the module's own words while it is not ready", () => {
    expect(
      continueGate(flowFor("drawer"), REGISTRY, storeWith(), 0, {
        ready: false,
        waiting: "Pick a quarter to continue.",
      }),
    ).toEqual({ ready: false, waiting: "Pick a quarter to continue." });
  });

  it("stays held by a required input whatever the module says", () => {
    // The missing input is the FRAME's own objection, and a module's readiness cannot clear it.
    expect(continueGate(flowFor("consumer"), REGISTRY, storeWith(), 0, { ready: true })).toEqual({ ready: false });
  });

  it("falls back to the placement's own state when nothing is published", () => {
    expect(continueGate(flowFor("drawer"), REGISTRY, storeWith(), 0)).toEqual({ ready: true });
    expect(continueGate(flowFor("starter"), REGISTRY, storeWith(), 0)).toEqual({
      ready: false,
      waiting: "Not made yet.",
    });
  });
});
