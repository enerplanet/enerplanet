/** `area-draw`'s availability slot: the areas come from the source, and a failure is reported as one. */
import { describe, expect, it } from "vitest";
import { availabilityState, loadAreas, setAvailabilitySource, type AvailableArea } from "./availability";

/** A region-shaped area; only that it round-trips matters here. */
const SQUARE: AvailableArea = {
  label: "Nordrhein-Westfalen",
  geometry: {
    type: "Polygon",
    coordinates: [[[6.9, 50.9], [7, 50.9], [7, 51], [6.9, 51], [6.9, 50.9]]],
  },
};

describe("area-draw's availability slot", () => {
  it("offers the areas the source answers with", async () => {
    setAvailabilitySource({ listAreas: () => Promise.resolve([SQUARE]) });

    await loadAreas();

    expect(availabilityState()).toEqual({ areas: [SQUARE], loading: false, failed: false });
  });

  it("reports a failed load as a failure, not an empty area list", async () => {
    setAvailabilitySource({ listAreas: () => Promise.reject(new Error("backend down")) });

    await loadAreas();

    expect(availabilityState()).toEqual({ areas: [], loading: false, failed: true });
  });

  it("asks as soon as a source is installed, rather than waiting for the map to mount", async () => {
    // Child effects run before the parent's, so the mount-time load must ask the shell to install the source.
    let asked = 0;
    setAvailabilitySource({
      listAreas: () => {
        asked += 1;
        return Promise.resolve([SQUARE]);
      },
    });

    expect(asked).toBe(1);

    await Promise.resolve();
    await Promise.resolve();
    expect(availabilityState().areas).toEqual([SQUARE]);
  });

  it("asks the source once, so a second region mounting does not ask again", async () => {
    let calls = 0;
    setAvailabilitySource({
      listAreas: () => {
        calls += 1;
        return Promise.resolve([SQUARE]);
      },
    });
    expect(calls).toBe(1); // the install asked

    // A (re)mount pulls again; the load is already owed and answered, so it must not ask a second time.
    await loadAreas();
    await loadAreas();

    expect(calls).toBe(1);
    expect(availabilityState().areas).toEqual([SQUARE]);
  });

  it("says nothing is loading when no source is installed", async () => {
    setAvailabilitySource(null);

    await loadAreas();

    expect(availabilityState()).toEqual({ areas: [], loading: false, failed: false });
  });
});
