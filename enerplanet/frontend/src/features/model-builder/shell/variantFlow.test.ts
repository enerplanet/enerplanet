/**
 * The shipped flow's shape, driven to the variant switch.
 *
 * This is the reported bug, reproduced end to end against the real contracts: run the base pass, then commit
 * exactly what `model-variant` commits (a new `modelId` plus the variant record), and check what the frame is
 * told. The historic pass must stay done — the variant block re-makes the very ports it needs — and the frontier
 * must land on the variant block's first interactive step, NOT back on the base solvers, which would auto-run
 * the model again.
 *
 * The modules carry the REAL contracts (params, required, produces, affect) and, for the three placements that
 * went orange, the REAL verdicts — copied from `modules/<name>/index.tsx`. They are stubs only in `run`; the
 * store, the invalidation cascade and the placement order are the real ones, because those are what the bug is
 * about. The verdicts are IMPORTED rather than mirrored on purpose: this test passed the first time precisely
 * because it stubbed `validate` to "no issues", and the module's own verdict is the third thing a placement's
 * state is made of.
 */
import { describe, expect, it } from "vitest";
import type { Flow, ModuleRegistry } from "../core/flow";
import { position, nodeStates } from "../core/position";
import { resolve } from "../core/resolve";
import { createStore, type Store } from "../core/store";
import { createInvalidator } from "../core/invalidate";
import { defineModule, type Module } from "../core/module";
import type { PortKey } from "../core/ports";
import { fc } from "../core/fixtures";
import { issuesFor as calliopeIssues } from "../modules/run-meme-calliope";
import { issuesFor as pypsaIssues } from "../modules/run-meme-pypsa";
import { issuesFor as overviewIssues } from "../modules/result-overview";
import { issuesFor as startIssues } from "../modules/model-start";

/** The frame's own adapter: a module validates from the context, and its `issuesFor` reads the projection. */
const CALLIOPE_VALIDATE: Module["validate"] = (ctx) => calliopeIssues(ctx.store);
const PYPSA_VALIDATE: Module["validate"] = (ctx) => pypsaIssues(ctx.store);
const OVERVIEW_VALIDATE: Module["validate"] = (ctx) => overviewIssues(ctx.store);
const START_VALIDATE: Module["validate"] = (ctx) => startIssues(ctx.store);

/** The shipped order, exactly: `backend/cmd/seed/default_workflow.json`. */
const PLACEMENTS: readonly [string, string][] = [
  ["model-start", "model-start"],
  ["area-draw", "area-draw"],
  ["grid-generation", "grid-generation"],
  ["weather", "weather"],
  ["building-demand", "building-demand"],
  ["building-configurator", "building-configurator"],
  ["technologies", "technologies"],
  ["model-save", "model-save"],
  ["run-calliope", "run-meme-calliope"],
  ["run-pypsa", "run-meme-pypsa"],
  ["result-overview", "result-overview"],
  ["model-variant", "model-variant"],
  ["building-configurator-variant", "building-configurator"],
  ["technologies-variant", "technologies"],
  ["model-save-variant", "model-save"],
  ["run-calliope-variant", "run-meme-calliope"],
  ["run-pypsa-variant", "run-meme-pypsa"],
  ["compare-variant", "compare-variant"],
];

/** grid-generation's own list. */
const GRID_PORTS: PortKey[] = ["buildings", "transformers", "lines", "mvLines", "grids"];

/** model-save's `PERSISTED_CONFIG`, the persisted surface by port — every one lands on `saveResult`. */
const PERSISTED: Module["affect"] = Object.fromEntries(
  (
    [
      "buildings",
      "buildingParams",
      "technologies",
      "lines",
      "mvLines",
      "transformers",
      "grids",
      "weatherSelection",
      "cookingCarrier",
      "mode",
      "electricityPrices",
      "advancedParams",
      "modelName",
      "fromDate",
      "toDate",
      "coordinates",
      "workspaceId",
    ] as PortKey[]
  ).map((port) => [port, ["saveResult"]]),
);

function stub(
  id: string,
  params: Module["params"],
  produces: PortKey[],
  affect: Module["affect"],
  validate?: Module["validate"],
): Module {
  return defineModule({
    id,
    params,
    produces,
    affect,
    layout: [],
    run: () => undefined,
    validate: validate ?? (() => []),
  });
}

const REGISTRY: ModuleRegistry = Object.fromEntries(
  [
    stub(
      "model-start",
      [],
      ["modelName", "fromDate", "toDate", "resolution", "region", "cookingCarrier", "mode", "electricityPrices"],
      {},
      START_VALIDATE,
    ),
    stub("area-draw", [{ port: "region", required: true }, { port: "coordinates" }], ["coordinates"], {}),
    stub(
      "grid-generation",
      [
        { port: "coordinates", required: true },
        { port: "region", required: true },
        ...GRID_PORTS.map((port) => ({ port })),
      ],
      GRID_PORTS,
      { coordinates: GRID_PORTS, region: GRID_PORTS },
    ),
    stub(
      "weather",
      [{ port: "weatherSelection" }, { port: "fromDate", required: true }, { port: "buildingParams" }],
      ["weatherSelection"],
      { weatherSelection: ["buildingParams"], fromDate: ["weatherSelection"] },
    ),
    stub(
      "building-demand",
      [{ port: "buildings", required: true }, { port: "buildingParams" }, { port: "weatherSelection" }],
      ["buildingParams"],
      { buildings: ["buildingParams"], weatherSelection: ["buildingParams"] },
    ),
    // The variant pass places this module a second time, and it rewrites `buildings` as part of editing.
    stub(
      "building-configurator",
      [{ port: "buildings", required: true }, { port: "buildingParams" }, { port: "technologies" }],
      ["buildings", "buildingParams", "technologies"],
      { buildings: ["buildingParams", "technologies"], buildingParams: ["technologies"] },
    ),
    stub(
      "technologies",
      [
        { port: "buildings", required: true },
        { port: "transformers", required: true },
        { port: "buildingParams", required: true },
        { port: "technologies" },
        { port: "advancedParams" },
        { port: "demandOverrides" },
      ],
      // It also writes `buildingParams` (heat made heatless) and its `demandOverrides` ledger.
      ["technologies", "advancedParams", "buildingParams", "demandOverrides"],
      { buildings: ["technologies"], buildingParams: ["technologies"] },
    ),
    stub(
      "model-save",
      [
        { port: "modelName" },
        { port: "fromDate" },
        { port: "toDate" },
        { port: "resolution" },
        { port: "workspaceId" },
        { port: "coordinates", required: true },
        { port: "buildings" },
        { port: "buildingParams" },
        { port: "technologies" },
        { port: "lines" },
        { port: "mvLines" },
        { port: "transformers" },
        { port: "grids" },
        { port: "weatherSelection" },
        { port: "cookingCarrier" },
        { port: "mode" },
        { port: "electricityPrices" },
        { port: "advancedParams" },
        { port: "draftId" },
        { port: "userId" },
        { port: "modelId" },
        { port: "saveResult" },
      ],
      ["modelId", "saveResult"],
      PERSISTED,
    ),
    stub(
      "run-meme-calliope",
      [{ port: "modelId", required: true }, { port: "saveResult" }, { port: "memeRun" }],
      ["memeRun"],
      { modelId: ["memeRun"], saveResult: ["memeRun"] },
      CALLIOPE_VALIDATE,
    ),
    stub(
      "run-meme-pypsa",
      [
        { port: "modelId", required: true },
        { port: "saveResult" },
        { port: "memeRun", required: true },
        { port: "memePypsaLeg" },
      ],
      ["memePypsaLeg"],
      { modelId: ["memePypsaLeg"], saveResult: ["memePypsaLeg"], memeRun: ["memePypsaLeg"] },
      PYPSA_VALIDATE,
    ),
    stub(
      "result-overview",
      [{ port: "modelId", required: true }, { port: "memeRun", required: true }],
      [],
      {},
      OVERVIEW_VALIDATE,
    ),
    stub(
      "model-variant",
      [{ port: "modelId", required: true }, { port: "modelVariant" }],
      ["modelVariant", "modelId"],
      { modelId: ["modelVariant"] },
    ),
    stub("compare-variant", [{ port: "modelVariant", required: true }], [], {}),
  ].map((module) => [module.id, module]),
);

const FLOW: Flow = PLACEMENTS.map(([id, moduleId]) => ({ id, moduleId }));

/** A base pass that has run: every port the first eleven placements make, already in the store. */
const BASE: Record<string, unknown> = {
  modelName: "demo",
  fromDate: "2026-01-01",
  toDate: "2026-12-31",
  resolution: 60,
  region: { country: "DE", state: "BW" },
  cookingCarrier: "electricity",
  mode: "mode-1",
  electricityPrices: { import_ct_per_kwh: 30 },
  coordinates: [[[9.7, 50.5]]],
  buildings: fc(),
  transformers: {},
  lines: {},
  mvLines: {},
  grids: {},
  weatherSelection: { archive: "era5" },
  buildingParams: {},
  technologies: {},
  advancedParams: {},
  modelId: 1,
  saveResult: { modelId: 1, created: true },
  memeRun: { framework: "calliope", status: "completed" },
  memePypsaLeg: { status: "completed" },
};

function baseSession(): Store {
  const store = createStore({ ...BASE }, { deriveCascade: createInvalidator(FLOW, REGISTRY) });

  // Seal one commit per placement of the base pass, in order, so every one of them has run. The real cascade
  // runs with each seal, exactly as it does when the frame runs a step.
  FLOW.slice(0, 11).forEach((node, index) => {
    const module = REGISTRY[node.moduleId];
    const changed = module.produces
      .filter((port) => port !== "modelId" && port !== "saveResult")
      // A stub value is enough for a port nothing inspects — but the run records ARE inspected: the solvers' own
      // verdicts read their STATUS, and a seal writing junk into `memeRun` reads as a run that never finished, so
      // the frontier would (rightly) rest on the solver. Leave them the completed records the store already holds.
      .filter((port) => port !== "memeRun" && port !== "memePypsaLeg")
      .map((port) => ({ op: "replace" as const, path: `/${port}`, prev: store.data[port], next: `ran-${index}` }));

    // model-save and result-overview leave their own outputs alone here; the point is that they ran.
    store.applyTransaction(
      changed,
      undefined,
      { node: { id: node.id, moduleId: node.moduleId } },
    );
  });

  return store;
}

/** What `model-variant` commits: the variant record, and the switch onto the copy's model id. */
function commitVariantSwitch(store: Store): void {
  store.applyTransaction(
    [
      { op: "replace", path: "/modelVariant", prev: undefined, next: { variantModelId: 9, rootModelId: 1 } },
      { op: "replace", path: "/modelId", prev: 1, next: 9 },
    ],
    undefined,
    { node: { id: "model-variant", moduleId: "model-variant" } },
  );
}

describe("the shipped flow, driven to the variant switch", () => {
  it("rests on the variant node once the base pass has run", () => {
    const store = baseSession();

    expect(position(FLOW, REGISTRY, store)).toMatchObject({ index: 11, nodeId: "model-variant" });
  });

  it("PLANS the variant switch as done, so creating a variant does not run the model again", () => {
    const store = baseSession();
    commitVariantSwitch(store);

    // The variant switch writes `modelId`, which `saveResult →`… reaches `memeRun` and `memePypsaLeg`: both
    // passes' outputs are gone. The base pass must NOT owe them, because the variant block re-makes both.
    expect(store.data.memeRun).toBeUndefined();
    expect(store.data.memePypsaLeg).toBeUndefined();

    // The solvers' OWN verdicts do complain about that — this is the orange the report was about. What has to
    // ignore it is `positionReport`: the complaint is about a port the variant block is about to re-make.
    expect(calliopeIssues(store.data)).toHaveLength(1);
    expect(pypsaIssues(store.data).length).toBeGreaterThan(0);
    expect(overviewIssues(store.data)).toHaveLength(1);

    const states = nodeStates(FLOW, REGISTRY, store);
    expect(states["model-save"]).toBe("done");
    expect(states["run-calliope"]).toBe("done");
    expect(states["run-pypsa"]).toBe("done");
    expect(states["result-overview"]).toBe("done");

    // And the frontier is the variant block's first step — which is INTERACTIVE, so nothing auto-runs.
    expect(position(FLOW, REGISTRY, store)).toMatchObject({
      index: 12,
      nodeId: "building-configurator-variant",
    });
  });

  it("does not let a re-run of model-start excuse it for having no name", () => {
    // The reported trap: a successor placement re-makes everything its original writes, so counting it as a
    // "later producer" made the original's OWN complaint vanish — and the flow then walked all the way to the
    // save node with no name at all, where the only thing left to say was "the model has no name".
    //
    // A re-run is the same POSITION executed again, appended to the end of the transcript. A placement's name is
    // what tells it apart from a different position that places the same module (the variant block); the id does
    // not, because it changes on every re-run.
    const flow: Flow = [...FLOW, { id: "18-model-start", moduleId: "model-start" }];
    const store = createStore(
      { ...BASE, modelName: undefined },
      { deriveCascade: createInvalidator(flow, REGISTRY) },
    );

    // The original ran, and ran with nothing to change: `model-start` commits only what differs, so an unnamed
    // run still seals a commit — which is how it has a verdict to complain with at all.
    store.applyTransaction([], undefined, { node: { id: "model-start", moduleId: "model-start" } });

    expect(startIssues(store.data).map((issue) => issue.port)).toContain("modelName");

    // So it is stale, and the frontier rests on it: the name is the model's, and nothing downstream makes one.
    expect(nodeStates(flow, REGISTRY, store)["model-start"]).toBe("stale");
    expect(position(flow, REGISTRY, store)).toMatchObject({ index: 0, nodeId: "model-start" });
  });

  it("REST on the calliope node while the run is in flight, instead of walking past it", () => {
    // The module is honest about a run that has not reached `completed`: it says "the run is still pending". What
    // has to keep that complaint is `positionReport` — the port it names is one the store HAS (a record that is
    // present and not ready), and supersession excuses a gap, not a value the module has and rejects.
    //
    // Resting here is not cosmetic: the node's own UI is what shows the run and polls for the arrival, so a
    // frontier that walked past it left nothing to advance the flow at all.
    const store = baseSession();
    store.applyTransaction(
      [
        {
          op: "replace",
          path: "/memeRun",
          prev: store.data.memeRun,
          next: { framework: "calliope", status: "pending" },
        },
      ],
      undefined,
      { node: { id: "run-calliope", moduleId: "run-meme-calliope" } },
    );

    expect(calliopeIssues(store.data)).toHaveLength(1);

    const states = nodeStates(FLOW, REGISTRY, store);
    expect(states["run-calliope"]).toBe("stale");
    expect(position(FLOW, REGISTRY, store)).toMatchObject({ index: 8, nodeId: "run-calliope" });
  });

  it("owes only the variant pass, never a historic solver", () => {
    const store = baseSession();
    commitVariantSwitch(store);

    const { rerun } = resolve({ flow: FLOW, catalogue: FLOW, end: [], registry: REGISTRY, store });
    const owed = rerun.map((node) => node.id);

    expect(owed).toEqual([
      "building-configurator-variant",
      "technologies-variant",
      "model-save-variant",
      "run-calliope-variant",
      "run-pypsa-variant",
      "compare-variant",
    ]);
    // The whole point: not one of the base pass's solvers is owed again.
    for (const historic of ["model-save", "run-calliope", "run-pypsa", "result-overview"]) {
      expect(owed).not.toContain(historic);
    }
  });
});
