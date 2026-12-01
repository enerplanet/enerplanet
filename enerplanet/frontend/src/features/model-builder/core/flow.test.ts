/**
 * Flow gating — the palette and the validator.
 *
 * A module is placeable iff
 * every one of its `required` ports already exists, so a build can only ever produce a workflow
 * that runs, and the builder and the validator are the same predicate.
 */
import { describe, it, expect } from "vitest";
import {
  availablePorts,
  isValidFlow,
  missingPorts,
  palette,
  placementReport,
  transcript,
  type Flow,
  type FlowNode,
  type ModuleRegistry,
} from "./flow";
import { defineModule } from "./module";
import { createStore } from "./store";
import type { PortKey } from "./ports";

// ── port names ──────────────────────────────────────────────────────────────
// Constants rather than literals: a typo becomes a compile error, and the fixtures read as data.

const MODEL_NAME: PortKey = "modelName";
const RESOLUTION: PortKey = "resolution";
const REGION: PortKey = "region";
const COORDINATES: PortKey = "coordinates";
const BUILDINGS: PortKey = "buildings";
const TRANSFORMERS: PortKey = "transformers";
const LINES: PortKey = "lines";
const WEATHER_SELECTION: PortKey = "weatherSelection";
const BUILDING_PARAMS: PortKey = "buildingParams";
const SAVE_RESULT: PortKey = "saveResult";

// ── a small but faithful registry ───────────────────────────────────────────

const modelStart = defineModule({
  id: "model-start",
  params: [
    { port: MODEL_NAME },
    { port: "fromDate" },
    { port: "toDate" },
    { port: RESOLUTION },
    { port: REGION },
  ],
  produces: [MODEL_NAME, "fromDate", "toDate", RESOLUTION, REGION],
  affect: {},
  layout: ["sidebar"],
});

const areaDraw = defineModule({
  id: "area-draw",
  params: [{ port: REGION, required: true }, { port: COORDINATES }],
  produces: [REGION, COORDINATES],
  affect: { region: [COORDINATES] },
  layout: ["map", "sidebar"],
});

const gridGeneration = defineModule({
  id: "grid-generation",
  params: [
    { port: COORDINATES, required: true },
    { port: BUILDINGS },
    { port: TRANSFORMERS },
    { port: LINES },
  ],
  produces: [COORDINATES, BUILDINGS, TRANSFORMERS, LINES],
  affect: { coordinates: [BUILDINGS, TRANSFORMERS, LINES] },
  layout: [],
});

const buildingDemand = defineModule({
  id: "building-demand",
  params: [
    { port: BUILDINGS, required: true },
    { port: WEATHER_SELECTION }, // optional — must never gate placement
    { port: BUILDING_PARAMS },
  ],
  produces: [BUILDINGS, WEATHER_SELECTION, BUILDING_PARAMS],
  affect: { buildings: [BUILDING_PARAMS] },
  layout: [],
});

const modelSave = defineModule({
  id: "model-save",
  params: [
    { port: MODEL_NAME, required: true },
    { port: COORDINATES, required: true },
    { port: BUILDINGS, required: true },
    { port: BUILDING_PARAMS, required: true },
    { port: SAVE_RESULT },
  ],
  produces: [MODEL_NAME, COORDINATES, BUILDINGS, BUILDING_PARAMS, SAVE_RESULT],
  affect: {},
  layout: ["sidebar"],
});

// One source of truth for ids: the fixtures declare them, everything downstream references them.
const registry: ModuleRegistry = Object.fromEntries(
  [modelStart, areaDraw, gridGeneration, buildingDemand, modelSave].map((module) => [
    module.id,
    module,
  ]),
);

/** What `model-start` seeds before any node runs. */
const SEEDS = [MODEL_NAME, "fromDate", "toDate", RESOLUTION, REGION] as const;

const node = (id: string, moduleId: string): Flow[number] => ({ id, moduleId });


describe("a module is placeable iff every required port exists", () => {
  it("offers only what the available-set already satisfies", () => {
    const available = availablePorts([], registry, SEEDS);

    const offered = palette(available, registry).map((module) => module.id);

    // area-draw's single requirement (region) is seeded; everything else needs produced data
    expect(offered).toEqual(["model-start", "area-draw"]);
  });

  it("names what is missing instead of offering a broken node", () => {
    const available = availablePorts([], registry, SEEDS);

    expect(missingPorts(gridGeneration, available)).toEqual([COORDINATES]);
    expect(missingPorts(modelSave, available)).toEqual([
      COORDINATES,
      BUILDINGS,
      BUILDING_PARAMS,
    ]);
    expect(missingPorts(areaDraw, available)).toEqual([]);
  });

  it("never gates on an optional param", () => {
    const available = availablePorts([node("grid", gridGeneration.id)], registry, SEEDS);

    // building-demand requires buildings (produced by the placed node) but only *offers*
    // weatherSelection — so it is placeable without any weather node upstream.
    expect(palette(available, registry).map((module) => module.id)).toContain(buildingDemand.id);
    expect(missingPorts(buildingDemand, available)).toEqual([]);
  });

  it("grows the available-set with each placed node", () => {
    const before = availablePorts([], registry, SEEDS);
    const after = availablePorts([node("grid", gridGeneration.id)], registry, SEEDS);

    expect(before.has(BUILDINGS)).toBe(false);
    expect(after.has(BUILDINGS)).toBe(true);
    expect(after.has(TRANSFORMERS)).toBe(true);
  });

  it("does not let a node satisfy its own requirement", () => {
    // grid-generation declares coordinates as both required and writable; it must not count as
    // its own producer, or every module would be placeable everywhere.
    const available = availablePorts([], registry, SEEDS);

    expect(missingPorts(gridGeneration, available)).toEqual([COORDINATES]);
  });
});


describe("the builder and the validator are the same predicate", () => {
  /** Grow a flow the only way the UI can: take whatever the palette offers, in order. */
  function buildGreedily(): Flow {
    // `Flow` is readonly by design — a builder assembles a mutable list and hands it over once.
    const flow: FlowNode[] = [];
    for (let step = 0; step < registryCount(); step += 1) {
      const available = availablePorts(flow, registry, SEEDS);
      const placed = new Set(flow.map((entry) => entry.moduleId));
      const next = palette(available, registry).find((module) => !placed.has(module.id));
      if (next === undefined) break;
      flow.push(node(next.id, next.id));
    }
    return flow;
  }

  function registryCount(): number {
    return Object.keys(registry).length;
  }

  it("builds a flow that validates with no second pass", () => {
    const flow = buildGreedily();

    expect(flow.map((entry) => entry.moduleId)).toEqual([
      modelStart.id,
      areaDraw.id,
      gridGeneration.id,
      buildingDemand.id,
      modelSave.id,
    ]);
    expect(placementReport(flow, registry, SEEDS).every((entry) => entry.placeable)).toBe(true);
    expect(isValidFlow(flow, registry, SEEDS)).toBe(true);
  });

  it("reports a hand-built violation as unplaceable, not merely invalid", () => {
    // demand before its producer: buildings was never produced at this position
    const broken: Flow = [node("start", modelStart.id), node("demand", buildingDemand.id)];

    const report = placementReport(broken, registry, SEEDS);

    expect(report[1]).toMatchObject({
      nodeId: "demand",
      placeable: false,
      missing: [BUILDINGS],
    });
    expect(isValidFlow(broken, registry, SEEDS)).toBe(false);
    // the palette could not have produced it — the same predicate that offers modules refuses it
    expect(palette(availablePorts([node("start", modelStart.id)], registry, SEEDS), registry).map((module) => module.id))
      .not.toContain(buildingDemand.id);
  });

  it("is unaffected by ports a node merely writes later", () => {
    const full: Flow = [
      node("start", modelStart.id),
      node("area", areaDraw.id),
      node("grid", gridGeneration.id),
      node("demand", buildingDemand.id),
      node("save", modelSave.id),
    ];

    const report = placementReport(full, registry, SEEDS);

    expect(report.map((entry) => entry.placeable)).toEqual([true, true, true, true, true]);
  });
});

// ── the transcript: a re-run walks as a placement and READS as the step it re-runs ──────
// The log records what a run needs to be replayed, which is not what the step list needs to name it: a re-run's
// committed node carries its id and module id only. Its name is the placement it re-runs, so the placement it
// mirrors is what supplies the label — and without that, a re-run of "Run model (Calliope)" reads as the raw
// module id `run-meme-calliope` in the panel.

describe("transcript", () => {
  const PLACED: Flow = [
    { id: "start", moduleId: "model-start", label: "Model start" },
    { id: "run-calliope", moduleId: "run-meme-calliope", label: "Run model (Calliope)" },
    { id: "bare", moduleId: "grid-generation", skippable: true },
  ];

  it("appends a re-run under its own id, borrowing the label of the placement it mirrors", () => {
    const store = createStore({});
    store.applyTransaction([], undefined, {
      node: { id: "1-run-calliope", moduleId: "run-meme-calliope" },
    });

    const flow = transcript(PLACED, store.log);
    expect(flow.map((entry) => entry.id)).toEqual(["start", "run-calliope", "bare", "1-run-calliope"]);

    // The appended node is a placement in its own right — a new history entry, as it should be — and it reads as
    // the step it re-runs.
    expect(flow[3]).toMatchObject({ label: "Run model (Calliope)" });
  });

  it("borrows nothing when the placement it mirrors carries nothing to borrow", () => {
    const store = createStore({});
    store.applyTransaction([], undefined, { node: { id: "1-bare", moduleId: "grid-generation" } });

    const flow = transcript(PLACED, store.log);

    // `skippable` is the placement's, so it rides along; a label the source does not have stays absent rather
    // than being invented from the module.
    expect(flow[3]).toMatchObject({ id: "1-bare", skippable: true });
    expect(flow[3].label).toBeUndefined();
  });

  it("leaves the placed flow untouched and appends nothing for a node already present", () => {
    const store = createStore({});
    store.applyTransaction([], undefined, { node: { id: "start", moduleId: "model-start" } });

    // A commit stamped with an id the placed flow already holds is that placement's own history, not a copy of it.
    expect(transcript(PLACED, store.log)).toEqual(PLACED);
  });
});
