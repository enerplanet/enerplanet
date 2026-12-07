/** `grid-editor`'s tests — the declaration, the pure edit logic, and a run through the real engine. */
import { beforeEach, describe, expect, it } from "vitest";
import {
  contractIssues,
  createEngine,
  createStore,
  LAYERS,
  MissingRequiredPorts,
  runInScratch,
} from "@model-builder/core";
import gridEditor, {
  applyDraft,
  editCount,
  EMPTY_DRAFT,
  getDraft,
  getUi,
  gridIdOf,
  hasEdits,
  nextGridResultId,
  osmIdOf,
  pointOf,
  resetDraft,
  resetUi,
  setDraft,
  setUi,
  transformerList,
  type Draft,
} from "./index";

/** The node these cases run as — the module's own id, which is what a host uses in test mode. */
const NODE = gridEditor.module.id;

/** A fresh draft each case: the module's draft lives outside React, so it has to be cleared by hand. */
beforeEach(() => resetDraft());

/** A two-building, two-transformer grid — the shape `grid-generation` produces. */
function grid(): {
  buildings: GeoJSON.FeatureCollection;
  transformers: GeoJSON.FeatureCollection;
  lines: GeoJSON.FeatureCollection;
} {
  return {
    buildings: {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { osm_id: "b1", grid_result_id: 10 },
          geometry: { type: "Polygon", coordinates: [[[8.60, 49.40], [8.61, 49.40], [8.61, 49.41], [8.60, 49.40]]] },
        },
        {
          type: "Feature",
          properties: { osm_id: "b2", grid_result_id: 20 },
          geometry: { type: "Polygon", coordinates: [[[8.62, 49.40], [8.63, 49.40], [8.63, 49.41], [8.62, 49.40]]] },
        },
      ],
    },
    transformers: {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { grid_result_id: 10, rated_power_kva: 400 },
          geometry: { type: "Point", coordinates: [8.605, 49.405] },
        },
        {
          type: "Feature",
          properties: { grid_result_id: 20, rated_power_kva: 400 },
          geometry: { type: "Point", coordinates: [8.625, 49.405] },
        },
      ],
    },
    lines: { type: "FeatureCollection", features: [] },
  };
}

describe("the grid-editor declaration", () => {
  it("is consistent with the contract", () => {
    expect(contractIssues(gridEditor)).toEqual([]);
  });

  it("reads and writes exactly the grid ports — the same output as grid-generation", () => {
    expect([...gridEditor.module.params.map((param) => param.port)].sort()).toEqual(["buildings", "transformers"]);
    expect([...gridEditor.module.produces].sort()).toEqual(["buildings", "transformers"]);
  });

  it("declares no affect edge — it reads and writes the same ports", () => {
    expect(gridEditor.module.affect).toEqual({});
  });

  it("draws on the catalogue's grid layers, and makes the transformers clickable", () => {
    expect(gridEditor.module.layers).toEqual([
      { id: LAYERS.buildings },
      { id: LAYERS.cables },
      { id: LAYERS.transformers },
      { id: "grid-editor-choice", above: LAYERS.transformers },
    ]);
    expect(gridEditor.module.interactive).toBe(LAYERS.transformers);
  });

  it("seals the whole adjustment as one transaction, and is an interactive step", () => {
    expect(gridEditor.module.seal).toBe("at-completion");
    expect(gridEditor.module.auto).toBeUndefined();
  });
});

describe("the pure edit logic", () => {
  it("returns the store's own collections when nothing is collected", () => {
    const data = grid();
    const effective = applyDraft(data, EMPTY_DRAFT);
    // Identity on purpose: an un-edited module draws exactly the generated grid, no rebuilt lines or refits.
    expect(effective.buildings).toBe(data.buildings);
    expect(effective.transformers).toBe(data.transformers);
  });

  it("reconnects a building to another transformer", () => {
    const draft: Draft = { ...EMPTY_DRAFT, assignments: { b1: 20 } };
    const effective = applyDraft(grid(), draft);
    const b1 = effective.buildings?.features.find((f) => osmIdOf(f) === "b1");

    expect(gridIdOf(b1)).toBe(20);
    // The untouched building keeps its transformer.
    expect(gridIdOf(effective.buildings?.features.find((f) => osmIdOf(f) === "b2"))).toBe(20);
  });

  it("moves a transformer to a new position", () => {
    const draft: Draft = { ...EMPTY_DRAFT, moved: { 10: [8.7, 49.5] } };
    const effective = applyDraft(grid(), draft);
    const moved = effective.transformers?.features.find((f) => gridIdOf(f) === 10);

    expect(moved?.geometry).toEqual({ type: "Point", coordinates: [8.7, 49.5] });
  });

  it("removes a transformer", () => {
    const effective = applyDraft(grid(), { ...EMPTY_DRAFT, removed: [10] });
    expect(effective.transformers?.features.map(gridIdOf)).toEqual([20]);
  });

  it("adds a transformer with the ids and shape the generator uses", () => {
    const draft: Draft = { ...EMPTY_DRAFT, added: [{ gridResultId: -1, coordinates: [8.6, 49.4], kva: 630 }] };
    const effective = applyDraft(grid(), draft);
    const added = effective.transformers?.features.find((f) => gridIdOf(f) === -1);

    expect(added?.properties?.osm_id).toBe("user/1");
    expect(added?.properties?.rated_power_kva).toBe(630);
    expect(added?.geometry).toEqual({ type: "Point", coordinates: [8.6, 49.4] });
  });

  it("counts the edits it holds", () => {
    expect(hasEdits(EMPTY_DRAFT)).toBe(false);
    expect(editCount(EMPTY_DRAFT)).toBe(0);
    const draft: Draft = { assignments: { b1: 20 }, moved: {}, added: [], removed: [10] };
    expect(hasEdits(draft)).toBe(true);
    expect(editCount(draft)).toBe(2);
  });

  it("reads a feature's building id and transformer id from either spelling", () => {
    expect(osmIdOf({ properties: { osm_id: "b1" } })).toBe("b1");
    expect(osmIdOf({ id: 7 })).toBe("7");
    expect(osmIdOf({ properties: {} })).toBeNull();
    expect(gridIdOf({ properties: { grid_result_id: 10 } })).toBe(10);
    expect(gridIdOf({ properties: { transformer_id: "20" } })).toBe(20);
    expect(gridIdOf({ properties: {} })).toBeNull();
  });

  it("takes a feature's point, a polygon's centre for the footprint", () => {
    expect(pointOf({ type: "Point", coordinates: [8.6, 49.4] })).toEqual([8.6, 49.4]);
    expect(pointOf({ type: "Polygon", coordinates: [[[8.0, 49.0], [9.0, 49.0], [9.0, 50.0], [8.0, 49.0]]] })).toEqual([
      8.5, 49.5,
    ]);
    expect(pointOf(null)).toBeNull();
  });
});

describe("the id helper and the transformer list", () => {
  it("derives a fresh id below every transformer the store and the draft hold", () => {
    expect(nextGridResultId(grid(), EMPTY_DRAFT)).toBe(-1);
    const draft: Draft = { ...EMPTY_DRAFT, added: [{ gridResultId: -3, coordinates: [0, 0], kva: 400 }] };
    expect(nextGridResultId(grid(), draft)).toBe(-4);
  });

  it("lists the store's transformers with their size", () => {
    expect(transformerList(grid())).toEqual([
      { id: 10, kva: 400 },
      { id: 20, kva: 400 },
    ]);
  });
});

describe("the interaction state", () => {
  beforeEach(() => resetUi());

  it("starts neutral, takes a mode, and resets", () => {
    expect(getUi().mode).toBeNull();
    setUi({ ...getUi(), mode: "add", kva: 630 });
    expect(getUi().mode).toBe("add");
    expect(getUi().kva).toBe(630);
    resetUi();
    expect(getUi().mode).toBeNull();
    expect(getUi().kva).toBe(400);
  });
});

describe("the grid-editor run", () => {
  it("commits the whole adjustment in one transaction, then forgets it", async () => {
    const store = createStore({ ...grid() });
    const engine = createEngine(store);

    setDraft({ ...EMPTY_DRAFT, assignments: { b1: 20 } });
    await engine.runModule(gridEditor.module, { id: NODE, moduleId: NODE });

    expect(gridIdOf(store.data.buildings?.features.find((f) => osmIdOf(f) === "b1"))).toBe(20);
    expect(store.log).toHaveLength(1);
    expect(store.log[0].primary.map((op) => op.path).sort()).toEqual(["/buildings"]);
    // Consumed: the draft is empty again, so a later continue cannot re-commit it.
    expect(getDraft()).toEqual(EMPTY_DRAFT);
  });

  it("records a zero-diff run when nothing was collected", async () => {
    const store = createStore({ ...grid() });
    const engine = createEngine(store);

    await engine.runModule(gridEditor.module, { id: NODE, moduleId: NODE });

    expect(store.log).toHaveLength(1);
    expect(store.log[0].primary).toHaveLength(0);
  });

  it("refuses to run before a grid exists", async () => {
    const { error } = await runInScratch({ ...gridEditor, mock: { buildings: grid().buildings } });

    expect(error).toBeInstanceOf(MissingRequiredPorts);
  });
});
