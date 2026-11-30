/**
 * The region source's mapping: the one field the legacy badge needs (`has_3d`) must survive the
 * backend-spelling → option rename, or the picker can never mark a region with 3D city data.
 */
import { describe, expect, it } from "vitest";

import { toOption } from "./regionSource";

/** One backend entry, with the override the case cares about. */
const entry = (extra: Record<string, unknown> = {}) => ({
  country_code: "DE",
  state_code: "BW",
  bbox: { west: 7.5, south: 47.5, east: 10.5, north: 49.8 },
  region: { name: "Baden-Württemberg" },
  ...extra,
});

describe("the region source's entry → option mapping", () => {
  it("carries the backend's has_3d through as has3d", () => {
    expect(toOption(entry({ has_3d: true })).has3d).toBe(true);
  });

  it("omits has3d when the backend offers no 3D data, rather than writing a false", () => {
    expect("has3d" in toOption(entry({ has_3d: false }))).toBe(false);
    expect("has3d" in toOption(entry())).toBe(false);
  });

  it("still names the region and frames it", () => {
    const option = toOption(entry({ has_3d: true }));

    expect(option.label).toBe("Baden-Württemberg");
    expect(option.country).toBe("DE");
    expect(option.state).toBe("BW");
    expect(option.bounds).toEqual([7.5, 47.5, 10.5, 49.8]);
  });

  it("carries the region boundary through when the backend gives one", () => {
    const boundary = {
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[[6.9, 50.9], [7, 50.9], [7, 51], [6.9, 50.9]]] },
    };

    expect(toOption(entry({ boundary })).boundary).toEqual(boundary);
  });

  it("omits boundary when the backend gives none, rather than writing a null", () => {
    expect("boundary" in toOption(entry())).toBe(false);
  });

  it("falls back to the state for a region with no name of its own", () => {
    expect(toOption(entry({ region: undefined })).label).toBe("BW");
  });
});
