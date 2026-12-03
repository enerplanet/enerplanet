/**
 * A port two placements SHARE — the variant block in miniature.
 *
 * The variant block re-runs the same modules against the model it forked, so `memeRun` and `memePypsaLeg` are
 * written twice in one flow: the ORIGINAL block finished its run, and the variant's run then overwrote the port
 * with a record of its own that is still in flight. A placement answers for what IT left on a port, so the
 * original must not go stale because of a newer value it does not own — that made the whole original block read
 * orange and jumped the frontier back up the flow while nothing was wrong.
 *
 * The other half is pinned in `workflows/duplicateModules.test.ts`: a placement that itself left an UNFINISHED
 * record must still read stale, or an in-flight run's own polling step would fall off the screen.
 */

import { describe, expect, it } from "vitest";
import { defineModule } from "./module";
import { position, positionReport } from "./position";
import type { ModuleRegistry } from "./flow";
import { createEngine } from "./engine";
import { createStore } from "./store";
import { seed } from "./fixtures";
import type { PortKey } from "./ports";

const REGION: PortKey = "region";
const MEME: PortKey = "memeRun";
const BUILDINGS: PortKey = "buildings";

/** The original block's solver: it finishes, so it leaves a record its own gate accepts. */
const finisher = defineModule({
  id: "finisher",
  params: [{ port: REGION, required: true }, { port: MEME }],
  produces: [MEME],
  affect: { region: [MEME] },
  layout: [],
  run: (ctx) => {
    ctx.read(MEME);
    ctx.commit({ [MEME]: { framework: "calliope", status: "completed" } });
  },
  validate: ({ store }) =>
    store[MEME]?.status === "completed" ? [] : [{ port: MEME, message: "The run is still going." }],
});

/** The variant's solver: same port, a record of its own that is NOT finished. */
const inFlight = defineModule({
  id: "inFlight",
  params: [{ port: REGION, required: true }, { port: MEME }],
  produces: [MEME],
  affect: { region: [MEME] },
  layout: [],
  run: (ctx) => {
    ctx.read(MEME);
    ctx.commit({ [MEME]: { framework: "calliope", status: "running" } });
  },
  validate: ({ store }) =>
    store[MEME]?.status === "completed" ? [] : [{ port: MEME, message: "The run is still going." }],
});

/** Reports on a port it never writes — the reader half of the same problem. */
const reporter = defineModule({
  id: "reporter",
  params: [{ port: MEME }, { port: REGION }],
  produces: [REGION],
  affect: {},
  layout: [],
  run: (ctx) => {
    ctx.read(REGION);
    ctx.commit({ region: { country: "DE", state: "BW" } });
  },
  validate: ({ store }) =>
    store[MEME]?.status === "completed" ? [] : [{ port: MEME, message: "No finished run to report on." }],
});

/** Complains about a port no commit ever writes — the seeded case. */
const complains = defineModule({
  id: "complains",
  params: [{ port: BUILDINGS }, { port: REGION }],
  produces: [REGION],
  affect: {},
  layout: [],
  run: (ctx) => {
    ctx.read(REGION);
    ctx.commit({ region: { country: "DE", state: "BW" } });
  },
  validate: ({ store }) =>
    store[BUILDINGS] === undefined ? [] : [{ port: BUILDINGS, message: "the buildings are not mine to judge" }],
});

const registry: ModuleRegistry = { finisher, inFlight, reporter, complains };

/** The seed plus a region, so nothing is blocked on a required input the flow has not reached. */
const seeded = () => createStore({ ...seed(), region: { country: "DE", state: "BW" } });

/** The variant block's shape: the same job at two positions, with distinct placement names. */
const TWO_RUNS = [
  { id: "run", moduleId: "finisher" },
  { id: "run-variant", moduleId: "inFlight" },
];

describe("a port two placements share", () => {
  it("does not let a later placement's UNFINISHED value stale the one that finished", async () => {
    const store = seeded();
    const engine = createEngine(store);

    await engine.runModule(finisher, { id: "run", moduleId: "finisher" });
    await engine.runModule(inFlight, { id: "run-variant", moduleId: "inFlight" });

    const [original, variant] = positionReport(TWO_RUNS, registry, store);

    // Its own work on that port was finished; the value there now is not its to answer for.
    expect(original?.state).toBe("done");
    // The guard: the placement holding an unfinished value of its own is still held to it.
    expect(variant?.state).toBe("stale");
  });

  it("keeps the frontier on the placement that is still running", async () => {
    const store = seeded();
    const engine = createEngine(store);

    await engine.runModule(finisher, { id: "run", moduleId: "finisher" });
    await engine.runModule(inFlight, { id: "run-variant", moduleId: "inFlight" });

    expect(position(TWO_RUNS, registry, store).nodeId).toBe("run-variant");
  });

  it("does not stale a READER on a port it never wrote, when the flow re-makes that port later", async () => {
    const store = seeded();
    const engine = createEngine(store);

    await engine.runModule(finisher, { id: "run", moduleId: "finisher" });
    await engine.runModule(inFlight, { id: "run-variant", moduleId: "inFlight" });

    const flow = [{ id: "report", moduleId: "reporter" }, ...TWO_RUNS];
    await engine.runModule(reporter, { id: "report", moduleId: "reporter" });

    const [entry] = positionReport(flow, registry, store);

    expect(entry?.state).toBe("done");
  });

  it("still holds a step to a complaint about a SEEDED value no commit explains", async () => {
    // `seed()` carries an empty `buildings`; nothing in the log ever writes it, so the complaint stands.
    const store = seeded();
    await createEngine(store).runModule(complains, { id: "complains", moduleId: "complains" });

    const [entry] = positionReport([{ id: "complains", moduleId: "complains" }], registry, store);

    expect(entry?.state).toBe("stale");
  });
});
