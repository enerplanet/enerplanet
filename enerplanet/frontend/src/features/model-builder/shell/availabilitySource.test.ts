/**
 * The availability source's region → area mapping: only the regions City2TABULA holds 3D data for are
 * drawn, and only when the backend gave a shape for them — the same filter the legacy map applies.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAvailableRegions = vi.fn();
vi.mock("@/features/configurator/services/pylovoService", () => ({
  pylovoService: { getAvailableRegions: () => getAvailableRegions() },
}));

const { backendAvailabilitySource } = await import("./availabilitySource");

/** One backend entry, with the override the case cares about. */
const entry = (extra: Record<string, unknown> = {}) => ({
  country_code: "DE",
  state_code: "NW",
  has_3d: true,
  boundary: {
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [[[6.9, 50.9], [7, 50.9], [7, 51], [6.9, 50.9]]] },
  },
  region: { name: "Nordrhein-Westfalen" },
  ...extra,
});

beforeEach(() => {
  getAvailableRegions.mockReset();
});

describe("the availability source's region → area mapping", () => {
  it("returns only the regions with 3D data", async () => {
    getAvailableRegions.mockResolvedValue({
      status: "success",
      regions: [entry(), entry({ state_code: "BW", has_3d: false, region: { name: "Baden-Württemberg" } })],
    });

    const areas = await backendAvailabilitySource.listAreas();

    expect(areas).toHaveLength(1);
    expect(areas[0].label).toBe("Nordrhein-Westfalen");
  });

  it("drops a 3D region the backend gave no boundary for", async () => {
    getAvailableRegions.mockResolvedValue({ status: "success", regions: [entry({ boundary: undefined })] });

    expect(await backendAvailabilitySource.listAreas()).toEqual([]);
  });

  it("falls back to the state for a region with no name of its own", async () => {
    getAvailableRegions.mockResolvedValue({ status: "success", regions: [entry({ region: undefined })] });

    expect((await backendAvailabilitySource.listAreas())[0].label).toBe("NW");
  });

  it("throws when the list is not a success, so the slot reports a failure", async () => {
    getAvailableRegions.mockResolvedValue({ status: "error", regions: [] });

    await expect(backendAvailabilitySource.listAreas()).rejects.toThrow();
  });
});
