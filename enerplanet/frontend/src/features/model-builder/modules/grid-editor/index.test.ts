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
  addedOrdinal,
  applyDraft,
  connectionLines,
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
  transformerChips,
  transformerList,
  type Draft,
} from "./index";

/** The node these cases run as — the module's own id, which is what a host uses in test mode. */
const NODE = gridEditor.module.id;

/** A fresh draft and interaction state each case: both live outside React, so they have to be cleared by hand. */
beforeEach(() => {
  resetDraft();
  resetUi();
});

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

  it("takes a feature's point, and a polygon's area centroid for the footprint", () => {
    expect(pointOf({ type: "Point", coordinates: [8.6, 49.4] })).toEqual([8.6, 49.4]);
    // A triangle's area centroid is its vertex mean: ((8+9+9)/3, (49+49+50)/3).
    const centre = pointOf({ type: "Polygon", coordinates: [[[8.0, 49.0], [9.0, 49.0], [9.0, 50.0], [8.0, 49.0]]] });
    expect(centre?.[0]).toBeCloseTo(26 / 3, 9);
    expect(centre?.[1]).toBeCloseTo(148 / 3, 9);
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

  it("numbers a client-added transformer among the draft's adds, and only those", () => {
    const added = [{ gridResultId: -3, coordinates: [0, 0] as [number, number], kva: 400 }];
    expect(addedOrdinal(-3, added)).toBe(1);
    // A generated one, or a negative id the draft no longer holds.
    expect(addedOrdinal(10, added)).toBeNull();
    expect(addedOrdinal(-9, added)).toBeNull();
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

describe("the editor's connection lines", () => {
  /** A grid with genuine generated cables: grid 10 is cabled, grid 20 is not. */
  function cabledGrid() {
    const data = grid();
    data.lines = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { grid_result_id: 10, cable_type: "NYY_4_16" },
          geometry: { type: "LineString", coordinates: [[8.6, 49.4], [8.605, 49.405]] },
        },
      ],
    };
    return data;
  }

  it("links every building the generated cables do not reach", () => {
    const lines = connectionLines(grid(), EMPTY_DRAFT, getUi());
    expect(lines.features.map((f) => f.properties?.grid_result_id).sort()).toEqual([10, 20]);
  });

  it("leaves a building its generated cable already serves to the generated lines", () => {
    const lines = connectionLines(cabledGrid(), EMPTY_DRAFT, getUi());
    expect(lines.features.map((f) => f.properties?.grid_result_id)).toEqual([20]);
  });

  it("shows the connection the draft moved, even onto a transformer already cabled", () => {
    // Both grids cabled, so nothing else is drawn and the moved link is the only one.
    const data = grid();
    data.lines = {
      type: "FeatureCollection",
      features: [
        { type: "Feature", properties: { grid_result_id: 10 }, geometry: { type: "LineString", coordinates: [[8.6, 49.4], [8.605, 49.405]] } },
        { type: "Feature", properties: { grid_result_id: 20 }, geometry: { type: "LineString", coordinates: [[8.62, 49.4], [8.625, 49.405]] } },
      ],
    };
    const draft: Draft = { ...EMPTY_DRAFT, assignments: { b1: 20 } };

    const lines = connectionLines(data, draft, getUi());
    expect(lines.features).toHaveLength(1);
    expect(lines.features[0].properties?.grid_result_id).toBe(20);
  });

  it("draws a link for a building the draft connects to an added transformer", () => {
    const data = cabledGrid();
    data.lines = {
      type: "FeatureCollection",
      features: [
        { type: "Feature", properties: { grid_result_id: 10 }, geometry: { type: "LineString", coordinates: [[8.6, 49.4], [8.605, 49.405]] } },
        { type: "Feature", properties: { grid_result_id: 20 }, geometry: { type: "LineString", coordinates: [[8.62, 49.4], [8.625, 49.405]] } },
      ],
    };
    const draft: Draft = {
      ...EMPTY_DRAFT,
      assignments: { b1: -1 },
      added: [{ gridResultId: -1, coordinates: [8.61, 49.41], kva: 630 }],
    };

    const lines = connectionLines(data, draft, getUi());
    expect(lines.features).toHaveLength(1);
    expect(lines.features[0].properties?.grid_result_id).toBe(-1);
    // The link ends at the added transformer's own point.
    expect((lines.features[0].geometry as GeoJSON.LineString).coordinates[1]).toEqual([8.61, 49.41]);
  });

  it("follows a moved transformer — its cabled buildings get ties to the new point", () => {
    // Grid 10's building IS cabled, but the cable ends at the old spot once the transformer moves.
    const draft: Draft = { ...EMPTY_DRAFT, moved: { 10: [8.7, 49.5] } };
    const lines = connectionLines(cabledGrid(), draft, getUi());

    const moved = lines.features.find((f) => f.properties?.grid_result_id === 10);
    expect(moved).toBeDefined();
    expect((moved?.geometry as GeoJSON.LineString).coordinates[1]).toEqual([8.7, 49.5]);
  });
});

describe("the transformer chips", () => {
  it("stamps every transformer with the glyph the shared layer renders", () => {
    const chips = transformerChips(grid().transformers);
    expect(chips?.features).toHaveLength(2);
    expect(chips?.features.every((f) => f.properties?.grid_editor_glyph === "grid-editor-transformer")).toBe(true);
  });

  it("passes an absent collection straight through", () => {
    expect(transformerChips(undefined)).toBeUndefined();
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
