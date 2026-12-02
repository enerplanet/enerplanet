/** `availabilityLayer` — which regions the frame's base layer draws. */

import { describe, expect, it } from "vitest";
import { availabilityFeatures } from "./availabilityLayer";
import type { RegionOption } from "../modules/model-start";

const SOME_BOUNDS: [number, number, number, number] = [8, 49, 9, 50];

/** A region with a boundary to draw, marked or not with 3D data. */
function region(label: string, has3d?: boolean, geometry?: GeoJSON.Geometry): RegionOption {
  return {
    country: "DE",
    state: label,
    label,
    bounds: SOME_BOUNDS,
    ...(has3d === undefined ? {} : { has3d }),
    ...(geometry === undefined
      ? {}
      : { boundary: { type: "Feature", properties: {}, geometry } as GeoJSON.Feature }),
  };
}

const POINT: GeoJSON.Geometry = { type: "Point", coordinates: [8.5, 49.3] };

describe("availabilityFeatures", () => {
  it("draws the regions with 3D data, and only those", () => {
    const collection = availabilityFeatures([region("A", true, POINT), region("B"), region("C", true, POINT)]);

    expect(collection.features.map((feature) => feature.properties?.label)).toEqual(["A", "C"]);
  });

  it("skips a region flagged for 3D data that carries no shape — there is nothing to draw", () => {
    // The flag and the boundary come from the same answer, but only one of them is drawable.
    expect(availabilityFeatures([region("A", true)]).features).toEqual([]);
    expect(availabilityFeatures([region("B", true, POINT)]).features).toHaveLength(1);
  });

  it("is an empty collection — not a failure — when nothing has 3D data", () => {
    expect(availabilityFeatures([region("A"), region("B")]).features).toEqual([]);
  });

  it("carries the boundary through untouched: the backend has already cut it to the 3D footprint", () => {
    const collection = availabilityFeatures([region("A", true, POINT)]);

    expect(collection.features[0]?.geometry).toEqual(POINT);
  });
});
