/**
 * A later producer of a port that itself REQUIRES that port is a TRANSFORMER, not an independent re-maker.
 *
 * The case is the plan's `grid-editor`: it reads `buildings/transformers/lines` as its base and writes them back,
 * so grid-generation and grid-editor are two placements of one port. `hasLaterProducer` excused the generator's
 * loss of the grid because the editor "makes" it too — so after the area was redrawn the generator read `done`,
 * the editor read `stale`, and the editor was asked to re-run against a store that no longer held its base.
 *
 * The rule now: a later placement only supersedes a loss when it can make the port FROM SCRATCH (the port is not
 * in its own `required`). A transformer needs what is already there, so it cannot stand in for its source.
 *
 * The three shapes below are the generator+editor case (shared ports), the generator+editor case where the editor
 * owns its port, and the variant-block shape (an INDEPENDENT re-maker, which must still supersede).
 */

import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import { defineModule, type Module } from "./module";
import type { ModuleRegistry } from "./flow";
import { createInvalidator } from "./invalidate";
import { positionReport, position } from "./position";
import { resolve } from "./resolve";
import { createStore } from "./store";
import { fc, building } from "./fixtures";
import type { PortKey } from "./ports";

const COORDINATES: PortKey = "coordinates";
const BUILDINGS: PortKey = "buildings";
const TRANSFORMERS: PortKey = "transformers";
const LINES: PortKey = "lines";
const OWN: PortKey = "grids"; // stands in for a module's OWN port

/** A counter so two runs write different areas (a same-value commit is a no-op and would prune nothing). */
let drawCalls = 0;

/** area-draw in miniature: writes `coordinates`; redrawing is a genuine change. */
const drawer: Module = defineModule({
  id: "drawer",
  params: [{ port: COORDINATES }],
  produces: [COORDINATES],
  affect: {},
  layout: [],
  run: (ctx) => {
    ctx.read(COORDINATES);
    const d = drawCalls++;
    ctx.commit({
      coordinates: [
        [[8.5 + d * 0.01, 49.3], [8.6 + d * 0.01, 49.3], [8.6 + d * 0.01, 49.4], [8.5 + d * 0.01, 49.3]],
      ],
    });
  },
});

/** grid-generation in miniature: makes the grid from the area; needs the area, not the grid. */
const generator: Module = defineModule({
  id: "generator",
  params: [{ port: COORDINATES, required: true }, { port: BUILDINGS }, { port: TRANSFORMERS }, { port: LINES }],
  produces: [BUILDINGS, TRANSFORMERS, LINES],
  affect: { coordinates: [BUILDINGS, TRANSFORMERS, LINES] },
  layout: [],
  run: (ctx) => {
    ctx.read(COORDINATES);
    ctx.read(BUILDINGS);
    ctx.read(TRANSFORMERS);
    ctx.read(LINES);
    ctx.commit({ buildings: fc([building("gen-1")]), transformers: fc([building("trafo-1")]), lines: fc([building("line-1")]) });
  },
});

/** The editor in shape 1: it writes the SHARED grid ports, so it REQUIRES them too. */
const editorShared: Module = defineModule({
  id: "editorShared",
  params: [{ port: BUILDINGS, required: true }, { port: TRANSFORMERS, required: true }, { port: LINES, required: true }],
  produces: [BUILDINGS, TRANSFORMERS, LINES],
  affect: {},
  layout: [],
  run: (ctx) => {
    ctx.read(BUILDINGS);
    ctx.read(TRANSFORMERS);
    ctx.read(LINES);
    ctx.commit({ buildings: fc([building("edited-1")]), transformers: fc([building("edited-trafo")]), lines: fc([building("edited-line")]) });
  },
});

/** The editor in shape 2: it writes ONLY its own port, and depends on the grid. */
const editorOwn: Module = defineModule({
  id: "editorOwn",
  params: [{ port: BUILDINGS, required: true }, { port: TRANSFORMERS, required: true }, { port: LINES, required: true }, { port: OWN }],
  produces: [OWN],
  affect: { buildings: [OWN], transformers: [OWN], lines: [OWN] },
  layout: [],
  run: (ctx) => {
    ctx.read(BUILDINGS);
    ctx.read(TRANSFORMERS);
    ctx.read(LINES);
    ctx.read(OWN);
    ctx.commit({ grids: [{ grid_result_id: 42, edited: true }] });
  },
});

/** The variant-block shape: an INDEPENDENT re-maker — makes the grid WITHOUT requiring it. */
const remaker: Module = defineModule({
  id: "remaker",
  params: [{ port: COORDINATES, required: true }, { port: BUILDINGS }, { port: TRANSFORMERS }, { port: LINES }],
  produces: [BUILDINGS, TRANSFORMERS, LINES],
  affect: { coordinates: [BUILDINGS, TRANSFORMERS, LINES] },
  layout: [],
  run: (ctx) => {
    ctx.read(COORDINATES);
    ctx.read(BUILDINGS);
    ctx.read(TRANSFORMERS);
    ctx.read(LINES);
    ctx.commit({ buildings: fc([building("remade-1")]), transformers: fc([building("remade-trafo")]), lines: fc([building("remade-line")]) });
  },
});

const registry: ModuleRegistry = { drawer, generator, editorShared, editorOwn, remaker };

/** Run a flow's modules in order through the real engine; then redraw once more. */
async function passThenRedraw(flow: { id: string; moduleId: string }[], seedData: Record<string, unknown>) {
  const store = createStore(seedData as never, { deriveCascade: createInvalidator(flow, registry) });
  const engine = createEngine(store);
  for (const node of flow) await engine.runModule(registry[node.moduleId], { id: node.id, moduleId: node.moduleId });
  // Redraw: the drawer writes a fresh area, the invalidator prunes what depends on it.
  await engine.runModule(drawer, { id: "draw", moduleId: "drawer" });
  return store;
}

describe("a later producer that REQUIRES the port it makes is a transformer, not a re-maker", () => {
  it("shape 1 — editor writes the SHARED ports: after a redraw the GENERATOR is the frontier, not the editor", async () => {
    const flow = [
      { id: "draw", moduleId: "drawer" },
      { id: "gen", moduleId: "generator" },
      { id: "edit", moduleId: "editorShared" },
    ];
    const store = await passThenRedraw(flow, { coordinates: [], buildings: fc(), transformers: fc(), lines: fc() });

    // The base grid is gone…
    expect(store.data.buildings).toBeUndefined();

    const report = positionReport(flow, registry, store);
    // …and the generator is held to it (its loss is NOT excused by an editor that needs the grid)…
    expect(report.find((e) => e.nodeId === "gen")?.state).toBe("stale");
    // …so BOTH go stale and the frontier is the generator: re-make the base, then re-edit.
    expect(report.find((e) => e.nodeId === "edit")?.state).toBe("stale");
    expect(position(flow, registry, store).nodeId).toBe("gen");

    const r = resolve({ flow, catalogue: flow, end: [], registry, store });
    expect(r.rerun.map((n) => n.id)).toEqual(["gen", "edit"]);
  });

  it("shape 2 — editor writes its OWN port: same outcome (generator first)", async () => {
    const flow = [
      { id: "draw", moduleId: "drawer" },
      { id: "gen", moduleId: "generator" },
      { id: "edit", moduleId: "editorOwn" },
    ];
    const store = await passThenRedraw(flow, { coordinates: [], buildings: fc(), transformers: fc(), lines: fc(), grids: [] });

    const report = positionReport(flow, registry, store);
    expect(report.find((e) => e.nodeId === "gen")?.state).toBe("stale");
    expect(report.find((e) => e.nodeId === "edit")?.state).toBe("stale");
    expect(position(flow, registry, store).nodeId).toBe("gen");
  });

  it("keeps the variant-block shape: an INDEPENDENT re-maker still supersedes the original's loss", async () => {
    const flow = [
      { id: "draw", moduleId: "drawer" },
      { id: "gen", moduleId: "generator" },
      { id: "remake", moduleId: "remaker" },
    ];
    const store = await passThenRedraw(flow, { coordinates: [], buildings: fc(), transformers: fc(), lines: fc() });

    const report = positionReport(flow, registry, store);
    // The re-maker can build the grid from scratch, so it stands in for the generator's loss.
    expect(report.find((e) => e.nodeId === "gen")?.state).toBe("done");
    expect(report.find((e) => e.nodeId === "remake")?.state).toBe("stale");
    expect(position(flow, registry, store).nodeId).toBe("remake");
  });
});
