/**
 * `core/layers.ts` — the catalogue, the order helper, and the one call a redraw makes.
 *
 * These moved here from `grid-generation`, which used to own them: the order is not one module's business, and
 * a second module touching the stack is exactly what the catalogue exists to stop.
 */

import { describe, expect, it } from "vitest";
import {
  LAYER_ORDER,
  LAYERS,
  isCatalogueLayer,
  orderWithLayersOnTop,
  ownedLayers,
  setFeatures,
  stackOrder,
} from "./layers";
import { createMapStack } from "./mapStack";
import type { MapService } from "./view";

/** The stack behind a service that only ever draws — the half of `MapService` these helpers touch. */
function drawing(stack: ReturnType<typeof createMapStack>): MapService {
  return stack as unknown as MapService;
}

/** One point, as the collection a layer takes. */
function point(x: number): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [x, 49.3] } }],
  };
}

describe("the layer catalogue", () => {
  it("names every layer, bottom to top", () => {
    expect(LAYER_ORDER).toEqual([
      "data-availability",
      "area-draw-polygons",
      "buildings",
      "lines",
      "mvLines",
      "transformers",
    ]);
  });

  it("lists every layer exactly once — an order that repeated one would throw at the provider", () => {
    expect(new Set(LAYER_ORDER).size).toBe(LAYER_ORDER.length);
  });

  it("tells a catalogue name from one a module brought itself", () => {
    expect(isCatalogueLayer(LAYERS.buildings)).toBe(true);
    expect(isCatalogueLayer("roof-potential")).toBe(false);
  });

  it("reads a module's claims, in the order it declared them", () => {
    const claims = [{ id: LAYERS.area }, { id: "roof-potential", above: LAYERS.buildings }];
    expect(ownedLayers({ layers: claims })).toEqual(["area-draw-polygons", "roof-potential"]);
    expect(ownedLayers({})).toEqual([]);
  });
});

describe("orderWithLayersOnTop", () => {
  const AREA = LAYERS.area;
  const MINE: readonly string[] = [LAYERS.buildings, LAYERS.cables, LAYERS.mvCables, LAYERS.transformers];

  it("keeps another module's layer, with ours on top", () => {
    expect(orderWithLayersOnTop([AREA], MINE)).toEqual([AREA, ...MINE]);
  });

  it("does not name our own layers twice when they are already on the stack", () => {
    expect(orderWithLayersOnTop([MINE[0] as string, AREA, MINE[3] as string], MINE)).toEqual([AREA, ...MINE]);
  });

  it("is just our own order when nothing else is on the stack", () => {
    expect(orderWithLayersOnTop([], MINE)).toEqual(MINE);
  });
});

describe("stackOrder", () => {
  it("puts the catalogue's layers in the catalogue's order, whatever order they arrived in", () => {
    expect(stackOrder([LAYERS.transformers, LAYERS.availability, LAYERS.buildings], [])).toEqual([
      LAYERS.availability,
      LAYERS.buildings,
      LAYERS.transformers,
    ]);
  });

  it("places a module's own layer directly above the one it says it sits above", () => {
    const claims = [{ id: "buildings-configured", above: LAYERS.buildings }];

    expect(stackOrder([LAYERS.area, LAYERS.buildings, "buildings-configured"], claims)).toEqual([
      LAYERS.area,
      LAYERS.buildings,
      "buildings-configured",
    ]);
  });

  it("names every layer on the stack exactly once — a duplicate or a dropped one makes the provider throw", () => {
    const order = stackOrder([LAYERS.area, "stray", LAYERS.buildings], [{ id: "stray", above: LAYERS.buildings }]);

    expect(order).toHaveLength(3);
    expect(new Set(order).size).toBe(order.length);
  });

  it("places a name two modules share only once", () => {
    const claims = [
      { id: "shared", above: LAYERS.area },
      { id: "shared", above: LAYERS.area },
    ];

    expect(stackOrder([LAYERS.area, "shared"], claims)).toEqual([LAYERS.area, "shared"]);
  });

  it("appends a layer nothing places rather than dropping it", () => {
    expect(stackOrder([LAYERS.area, "stray"], [])).toEqual([LAYERS.area, "stray"]);
  });
});

describe("setFeatures", () => {
  it("replaces a layer's content rather than appending, so a redraw cannot accumulate", () => {
    const stack = createMapStack();
    setFeatures(drawing(stack), LAYERS.buildings, point(8.5));
    setFeatures(drawing(stack), LAYERS.buildings, point(8.6));
    expect(stack.featuresOf(LAYERS.buildings)).toHaveLength(1);
  });

  it("creates the layer and empties it when there is nothing to draw", () => {
    const stack = createMapStack();
    setFeatures(drawing(stack), LAYERS.area, undefined);
    expect(stack.featuresOf(LAYERS.area)).toEqual([]);
    expect(stack.getLayerOrder()).toContain(LAYERS.area);
  });

  it("carries the layer's own options through, so what a layer looks like can be declared once", () => {
    const stack = createMapStack();
    setFeatures(drawing(stack), LAYERS.buildings, undefined, {
      extrusion: { fallback: 8, color: "#3b82f6" },
    });
    expect(stack.optionsOf(LAYERS.buildings)?.extrusion?.fallback).toBe(8);
  });
});
