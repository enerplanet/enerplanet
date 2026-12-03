/** `technologies`'s tests: one heat per building, the expected-fit table, and `estimated` flagging. */
import { describe, expect, it } from "vitest";
import {
  contractIssues,
  createEngine,
  createStore,
  runInScratch,
  type ModelData,
  type TechAssignment,
} from "@model-builder/core";
import technologies, {
  addTechnology,
  assign,
  glyphLayer,
  hasHeatSupply,
  holdAutoresolve,
  holdType,
  issuesFor,
  osmIdOf,
  removeTechnology,
  resetHeat,
} from "./index";
import {
  expectedFitTech,
  HEAT_SUPPLY_TYPES,
  isZeroHeatDemandClass,
  loadCatalogue,
  normalizeFClass,
  productType,
  setCatalogueSource,
  vectorsOfType,
} from "./catalogue";

const NODE = technologies.module.id;
const AUTORESOLVE = "autoresolve";

/** A building as the grid writes them. */
function building(osmId: string, props: Record<string, unknown> = {}): GeoJSON.Feature {
  return {
    type: "Feature",
    properties: { osm_id: osmId, building_type: "residential", area_m2: 120, ...props },
    geometry: { type: "Point", coordinates: [8.6, 49.4] },
  };
}

/** What a run starts from: the grid, and a demand figure per vector. */
function ready(heatKwh = 10_800): Partial<ModelData> {
  return {
    buildings: { type: "FeatureCollection", features: [building("b1")] },
    transformers: { type: "FeatureCollection", features: [] },
    buildingParams: {
      electricity: { b1: { fClass: "residential", yearlyKwh: 12_000, peakKw: 4 } },
      heat: { b1: { fClass: "residential", yearlyKwh: heatKwh, peakKw: 0 } },
    },
  };
}

/** The assignments the run left for one building. */
function techsOf(store: { data: ModelData }, osmId = "b1"): TechAssignment[] {
  return store.data.technologies?.[osmId] ?? [];
}

describe("technologies's declaration", () => {
  it("is consistent with the contract", () => {
    expect(contractIssues(technologies)).toEqual([]);
  });

  it("requires the grid, the transformers and the demand it resolves", () => {
    const required = technologies.module.params
      .filter((param) => param.required === true)
      .map((param) => param.port);

    expect([...required].sort()).toEqual(["buildingParams", "buildings", "transformers"]);
  });

  it("declares both edges it has, leaving transitivity to the module that owns it", () => {
    expect([...technologies.module.affect.buildings!]).toEqual(["technologies"]);
    expect([...technologies.module.affect.buildingParams!]).toEqual(["technologies"]);
    // The step to the save's completeness belongs to the save node's own gate.
    expect(technologies.module.affect.technologies).toBeUndefined();
  });

  it("renders in the map (for the pick) and the sidebar (the panel)", () => {
    expect([...technologies.module.layout]).toEqual(["map", "sidebar"]);
  });

  it("makes the grid's buildings clickable while it is the focused step", () => {
    // The frame owns interactivity; this module only names which layer takes the click while it is active.
    expect(technologies.module.interactive).toBe("buildings");
  });

  it("claims a non-interactive glyph layer above the buildings", () => {
    expect(technologies.module.layers).toEqual([{ id: "building-technologies", above: "buildings" }]);
    // Drawn from the `map` region so the chips follow the DRAFT — not by the frame's `draw`, which sees only the
    // committed store.
    expect(technologies.module.draw).toBeUndefined();
  });
});

describe("technologies's run", () => {
  it("applies a held type to every building, flagged as the user's own choice", async () => {
    holdType(NODE, "pv_supply");

    // The expected-fit heat fill is ON by default now, so turn it off: this case is about the TYPE apply.
    const { store, error } = await runInScratch({
      module: technologies.module,
      mock: { ...ready(), advancedParams: { autoresolve: false } },
    });

    expect(error).toBeUndefined();
    // The assignment carries the product (legacy pattern): the catalogue is not installed here, so it falls back
    // to the type as the product key.
    expect(techsOf(store)).toEqual([
      { techId: "pv_supply", outputVector: "electricity", source: "user", params: { product: "pv_supply" } },
    ]);
  });

  it("fills heat from the expected-fit table when the toggle is on", async () => {
    holdAutoresolve(NODE, true);

    const { store } = await runInScratch({ module: technologies.module, mock: ready() });

    // `residential` resolves to a gas boiler in the legacy's table, and an autoplaced pick is provisional.
    expect(techsOf(store)).toEqual([
      {
        techId: "gas_boiler",
        inputVector: "gas",
        outputVector: "heat",
        source: "estimated",
        params: { product: "gas_boiler" },
      },
    ]);
    // The toggle is a setting, so it lands in the settings port.
    expect(store.data.advancedParams?.[AUTORESOLVE]).toBe(true);
  });

  it("refuses a second heat supply — the legacy skips rather than replaces", async () => {
    holdType(NODE, "gas_boiler");
    holdAutoresolve(NODE, true);

    const { store } = await runInScratch({ module: technologies.module, mock: ready() });

    // The user's choice stands and the autoresolve does not stack a second one on top of it.
    expect(techsOf(store)).toHaveLength(1);
    expect(techsOf(store)[0]).toMatchObject({ techId: "gas_boiler", source: "user" });
  });

  it("accumulates mass-assigned types — a heat chosen for all survives a later Add all", async () => {
    // Two "Add all" presses in one draft: heat first, then PV. The heat must stay the user's, and auto must not
    // stack an estimated one on top of it.
    const store = createStore(ready());
    const engine = createEngine(store);

    holdType(NODE, "gas_boiler");
    holdType(NODE, "pv_supply");
    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });

    expect(techsOf(store)).toEqual([
      { techId: "gas_boiler", inputVector: "gas", outputVector: "heat", source: "user", params: { product: "gas_boiler" } },
      { techId: "pv_supply", outputVector: "electricity", source: "user", params: { product: "pv_supply" } },
    ]);
  });

  it("assigns nothing to a building with no heat demand", async () => {
    holdAutoresolve(NODE, true);

    // A demand of zero — a garage, or a building the demand step found nothing for.
    const { store } = await runInScratch({ module: technologies.module, mock: ready(0) });

    expect(techsOf(store)).toEqual([]);
  });

  it("does not assign the same type twice, however often it is asked", async () => {
    // One store, two runs: a second scratch store would start empty and prove nothing about the dedupe. The
    // expected-fit heat fill is ON by default, so turn it off — this case is about the dedupe, not the fill.
    const store = createStore({ ...ready(), advancedParams: { autoresolve: false } });
    const engine = createEngine(store);

    holdType(NODE, "pv_supply");
    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });
    holdType(NODE, "pv_supply");
    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });

    expect(techsOf(store)).toHaveLength(1);
  });

  it("fills heat for the buildings that need it by DEFAULT, and stops when it is turned off", async () => {
    // Nothing collected: the expected-fit pass is what this step is FOR, so it runs without being asked.
    const on = await runInScratch({ module: technologies.module, mock: ready() });

    expect(on.error).toBeUndefined();
    const filled = techsOf(on.store);
    expect(filled.length).toBeGreaterThan(0);
    // Flagged as the module's own estimate, never as the user's choice.
    expect(filled.every((assignment) => assignment.source === "estimated")).toBe(true);

    // An explicit OFF still wins — persisted, since that is where the toggle writes.
    const off = await runInScratch({
      module: technologies.module,
      mock: { ...ready(), advancedParams: { autoresolve: false } },
    });

    expect(techsOf(off.store)).toEqual([]);
  });
});

describe("technologies's gate", () => {
  it("reports buildings with heat demand but no supply", () => {
    // The completeness the module owns: demand was resolved by something, or the model is not finished.
    expect(issuesFor(ready() as ModelData)).toEqual([
      { port: "technologies", message: "1 building(s) have heat demand but no supply." },
    ]);
  });

  it("is satisfied once every heated building has a supply", () => {
    const solved = {
      ...ready(),
      technologies: { b1: [{ techId: "gas_boiler", outputVector: "heat" as const }] },
    };
    expect(issuesFor(solved as ModelData)).toEqual([]);
  });

  it("asks nothing of a building with no heat demand", () => {
    expect(issuesFor(ready(0) as ModelData)).toEqual([]);
  });

  it("says nothing before the demand it would judge exists", () => {
    expect(issuesFor({})).toEqual([]);
  });
});

describe("the catalogue's arithmetic", () => {
  it("maps each type to the carriers it converts", () => {
    expect(vectorsOfType("pv_supply")).toEqual({ outputVector: "electricity" });
    expect(vectorsOfType("gas_boiler")).toEqual({ inputVector: "gas", outputVector: "heat" });
    expect(vectorsOfType("not_a_technology")).toBeUndefined();
  });

  it("resolves the expected fit from the legacy's table, and its fallback", () => {
    // The table is ported verbatim; these two are its point: a class it knows, and one it does not.
    expect(expectedFitTech("apartment", 10_000)?.techId).toBe("gas_boiler");
    expect(expectedFitTech("house", 10_000)?.techId).toBe("air_source_heat_pump");
    expect(expectedFitTech("something_unlisted", 10_000)?.techId).toBe("gas_boiler");
    // Undefined, not a guess: no heat demand means nothing to resolve.
    expect(expectedFitTech("house", 0)).toBeUndefined();
    expect(expectedFitTech("garage", 10_000)).toBeUndefined();
  });

  it("knows the classes that mean no heating demand", () => {
    expect(isZeroHeatDemandClass("garage")).toBe(true);
    expect(isZeroHeatDemandClass("Shed")).toBe(true);
    expect(isZeroHeatDemandClass("apartment")).toBe(false);
    expect(normalizeFClass("Town House")).toBe("town_house");
  });

  it("takes a product's type from its own field or its key", () => {
    expect(productType({ key: "pv-400", type: "pv_supply", alias: "PV 400" })).toBe("pv_supply");
    expect(productType({ key: "pv_supply", alias: "PV" })).toBe("pv_supply");
  });
});

describe("the assignment rules", () => {
  it("adds a heat supply to a building that has none, and refuses a second", () => {
    const boiler: TechAssignment = { techId: "gas_boiler", outputVector: "heat" };
    const pump: TechAssignment = { techId: "air_source_heat_pump", outputVector: "heat" };

    const once = assign(undefined, boiler);
    expect(once).toHaveLength(1);
    expect(assign(once, pump)).toEqual(once);
    expect(hasHeatSupply(once)).toBe(true);
  });

  it("allows a non-heat technology alongside a heat one", () => {
    const withBoiler = assign(undefined, { techId: "gas_boiler", outputVector: "heat" });
    const withPv = assign(withBoiler, { techId: "pv_supply", outputVector: "electricity" });

    expect(withPv).toHaveLength(2);
  });

  it("counts exactly the legacy's heat types as heat supplies", () => {
    expect(HEAT_SUPPLY_TYPES).toContain("electric_boilers");
    // An air conditioner is in the legacy's heat group but is not a supply, so it must not satisfy the rule.
    expect(HEAT_SUPPLY_TYPES).not.toContain("air_conditioner");
  });

  it("reads the id from osm_id, and falls back to the feature id", () => {
    expect(osmIdOf(building("b1"))).toBe("b1");
    expect(osmIdOf({ type: "Feature", id: 7, properties: {}, geometry: { type: "Point", coordinates: [0, 0] } })).toBe("7");
  });
});

/** A store whose one building already has a gas boiler — the "resolved" state a removal starts from. */
function withHeat(extra: Partial<ModelData> = {}): ModelData {
  return {
    ...ready(),
    technologies: { b1: [{ techId: "gas_boiler", inputVector: "gas", outputVector: "heat" }] },
    advancedParams: { autoresolve: false },
    ...extra,
  };
}

describe("heat removal and the demand ledger", () => {
  it("makes a building heatless — and zeroes its demand — when its last heat supply is removed", async () => {
    const store = createStore(withHeat());
    const engine = createEngine(store);

    removeTechnology(NODE, "b1", "gas_boiler");
    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });

    expect(techsOf(store)).toEqual([]);
    // The demand is the statement: zero, with the producer's value kept beside it.
    expect(store.data.buildingParams?.heat?.b1?.yearlyKwh).toBe(0);
    expect(store.data.demandOverrides?.b1).toEqual({ base: 10_800, overwrite: 0 });
  });

  it("keeps a heatless building heatless on a later run", async () => {
    const store = createStore(withHeat());
    const engine = createEngine(store);

    removeTechnology(NODE, "b1", "gas_boiler");
    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });
    // Nothing collected: the ledger alone must hold the state.
    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });

    expect(store.data.buildingParams?.heat?.b1?.yearlyKwh).toBe(0);
    expect(store.data.demandOverrides?.b1).toEqual({ base: 10_800, overwrite: 0 });
  });

  it("restores the demand when a heat supply is added back", async () => {
    const store = createStore(withHeat());
    const engine = createEngine(store);

    removeTechnology(NODE, "b1", "gas_boiler");
    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });
    addTechnology(NODE, "b1", "gas_boiler");
    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });

    expect(store.data.buildingParams?.heat?.b1?.yearlyKwh).toBe(10_800);
    expect(store.data.demandOverrides?.b1).toBeUndefined();
  });

  it("reverses a heatless building on Reset heat, filling it from the expected fit", async () => {
    const store = createStore(
      withHeat({
        technologies: { b1: [] },
        buildingParams: {
          electricity: { b1: { fClass: "residential", yearlyKwh: 12_000, peakKw: 4 } },
          heat: { b1: { fClass: "residential", yearlyKwh: 0, peakKw: 0 } },
        },
        demandOverrides: { b1: { base: 10_800, overwrite: 0 } },
      }),
    );
    const engine = createEngine(store);

    resetHeat(NODE, "b1");
    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });

    expect(store.data.buildingParams?.heat?.b1?.yearlyKwh).toBe(10_800);
    expect(store.data.demandOverrides?.b1).toBeUndefined();
    // `residential` expected-fits a gas boiler, flagged as the module's estimate — and reset fills it even with
    // the toggle off (the gesture is its own autoresolve).
    expect(techsOf(store)).toEqual([
      {
        techId: "gas_boiler",
        inputVector: "gas",
        outputVector: "heat",
        source: "estimated",
        params: { product: "gas_boiler" },
      },
    ]);
  });

  it("notices the producer recomputed the demand and refreshes its base", async () => {
    const store = createStore(
      withHeat({
        technologies: { b1: [] },
        buildingParams: {
          electricity: { b1: { fClass: "residential", yearlyKwh: 12_000, peakKw: 4 } },
          // building-demand wrote a NEW value (9000) while our overwrite (0) is what the store held before.
          heat: { b1: { fClass: "residential", yearlyKwh: 9_000, peakKw: 0 } },
        },
        demandOverrides: { b1: { base: 5_000, overwrite: 0 } },
      }),
    );
    const engine = createEngine(store);

    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });

    expect(store.data.demandOverrides?.b1).toEqual({ base: 9_000, overwrite: 0 });
    expect(store.data.buildingParams?.heat?.b1?.yearlyKwh).toBe(0);
  });

  it("edits one building and leaves the others alone", async () => {
    const store = createStore({
      buildings: {
        type: "FeatureCollection",
        features: [building("b1"), building("b2")],
      },
      transformers: { type: "FeatureCollection", features: [] },
      buildingParams: {
        electricity: {
          b1: { fClass: "residential", yearlyKwh: 12_000, peakKw: 4 },
          b2: { fClass: "residential", yearlyKwh: 10_000, peakKw: 3 },
        },
        heat: {
          b1: { fClass: "residential", yearlyKwh: 10_800, peakKw: 0 },
          b2: { fClass: "residential", yearlyKwh: 9_000, peakKw: 0 },
        },
      },
      advancedParams: { autoresolve: false },
    });
    const engine = createEngine(store);

    addTechnology(NODE, "b1", "pv_supply");
    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });

    expect(techsOf(store, "b1")).toEqual([
      { techId: "pv_supply", outputVector: "electricity", source: "user", params: { product: "pv_supply" } },
    ]);
    expect(techsOf(store, "b2")).toEqual([]);
  });
});

describe("the glyph layer", () => {
  it("puts one chip per building, keyed by its technologies", () => {
    const data: ModelData = {
      buildings: { type: "FeatureCollection", features: [building("b1")] },
      technologies: { b1: [{ techId: "gas_boiler", outputVector: "heat" }] },
    };

    const { features, glyphs } = glyphLayer(data);

    expect(features).toHaveLength(1);
    expect(features[0].properties).toEqual({ icon: "gas_boiler" });
    expect(features[0].geometry).toEqual({ type: "Point", coordinates: [8.6, 49.4] });
    expect(glyphs).toEqual({ gas_boiler: ["🔥"] });
  });

  it("draws several technologies side by side, heat first, centred on a polygon", () => {
    const footprint: GeoJSON.Feature = {
      type: "Feature",
      properties: { osm_id: "b1" },
      geometry: { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]] },
    };
    const data: ModelData = {
      buildings: { type: "FeatureCollection", features: [footprint] },
      technologies: {
        b1: [
          { techId: "pv_supply", outputVector: "electricity" },
          { techId: "air_source_heat_pump", inputVector: "electricity", outputVector: "heat" },
        ],
      },
    };

    const { features, glyphs } = glyphLayer(data);

    // Heat is ordered before PV whatever order they were assigned in — one chip, drawn as a row.
    expect(features[0].properties).toEqual({ icon: "air_source_heat_pump|pv_supply" });
    expect(glyphs["air_source_heat_pump|pv_supply"]).toEqual(["♨️", "☀️"]);
    expect(features[0].geometry).toEqual({ type: "Point", coordinates: [1, 1] });
  });

  it("draws nothing for a building with no technologies", () => {
    const data: ModelData = { buildings: { type: "FeatureCollection", features: [building("b1")] } };
    expect(glyphLayer(data)).toEqual({ features: [], glyphs: {} });
  });

  it("skips a technology that has no glyph", () => {
    const data: ModelData = {
      buildings: { type: "FeatureCollection", features: [building("b1")] },
      technologies: { b1: [{ techId: "unknown_tech", outputVector: "heat" }] },
    };
    expect(glyphLayer(data)).toEqual({ features: [], glyphs: {} });
  });
});

describe("the catalogue's defaults on an assignment", () => {
  it("carries the product and its default constraints — the legacy pattern the backend reads", async () => {
    setCatalogueSource({
      load: async () => [
        {
          key: "pv-400",
          type: "pv_supply",
          alias: "PV 400",
          constraints: [{ key: "cont_energy_cap_max", default_value: 8 }],
        },
      ],
    });
    await loadCatalogue();

    const store = createStore({ ...ready(), advancedParams: { autoresolve: false } });
    const engine = createEngine(store);
    holdType(NODE, "pv_supply");
    await engine.runModule(technologies.module, { id: NODE, moduleId: technologies.module.id });

    const pv = techsOf(store).find((assignment) => assignment.techId === "pv_supply");
    expect(pv?.params).toEqual({ product: "pv-400", cont_energy_cap_max: 8 });

    // Do not leak the catalogue into other cases.
    setCatalogueSource(null);
  });
});
