/**
 * Reading a placement's own commit. A re-run appends a successor for the same placement id, so the newest
 * commit is the one the placement stands behind — reading the first would report what it wrote once, not now.
 */
import { describe, expect, it } from "vitest";
import type { Transaction } from "./diff";
import { lastActionOf, replay, writtenPortsOf } from "./replay";
import { createStore, type Store } from "./store";

const NODE = { id: "5-area-draw", moduleId: "area-draw" };

/** A store with one sealed commit for `NODE` writing `port`. */
function storeWith(port: string, value: unknown): Store {
  const store = createStore({});
  store.applyTransaction([{ op: "replace", path: `/${port}`, prev: undefined, next: value }], [], {
    node: NODE,
  });
  return store;
}

describe("reading a placement's own commit", () => {
  it("returns undefined for a placement that has not run", () => {
    expect(lastActionOf(createStore({}).log, NODE.id)).toBeUndefined();
  });

  it("returns the placement's commit", () => {
    const store = storeWith("coordinates", [1]);

    expect(lastActionOf(store.log, NODE.id)?.revision).toBe(1);
  });

  it("returns the NEWEST commit when a re-run appended a successor", () => {
    const store = storeWith("coordinates", [1]);
    store.applyTransaction([{ op: "replace", path: "/coordinates", prev: [1], next: [2] }], [], {
      node: NODE,
    });

    // Two commits carry the placement id; the later one is the state it stands behind.
    expect(lastActionOf(store.log, NODE.id)?.revision).toBe(2);
  });

  it("reads every port the placement wrote, across all its commits", () => {
    const store = storeWith("coordinates", [[[1, 2]]]);
    store.applyTransaction([{ op: "replace", path: "/buildings", prev: undefined, next: {} }], [], {
      node: NODE,
    });

    // The successor's port and the earlier commit's both belong to the placement.
    expect(writtenPortsOf(store.log, NODE.id)).toEqual(["coordinates", "buildings"]);
  });

  it("keeps a port a later commit only cascaded away — the placement still put it there", () => {
    const store = storeWith("coordinates", [[[1, 2]]]);
    // A successor with an EMPTY primary: nothing written, something invalidated. The placement's earlier
    // write is still its contribution, and that is what a staleness report has to name.
    store.applyTransaction([], [{ op: "remove", path: "/coordinates", prev: [[[1, 2]]] }], { node: NODE });

    expect(writtenPortsOf(store.log, NODE.id)).toEqual(["coordinates"]);
  });

  it("ignores commits belonging to other placements", () => {
    const store = storeWith("coordinates", [1]);
    store.applyTransaction([{ op: "replace", path: "/region", prev: undefined, next: {} }], [], {
      node: { id: "6-grid", moduleId: "grid-generation" },
    });

    expect(lastActionOf(store.log, NODE.id)?.revision).toBe(1);
  });
});

describe("replay to a revision", () => {
  it("rebuilds the state as it stood at that revision", () => {
    const store = storeWith("coordinates", [1]);
    store.applyTransaction([{ op: "replace", path: "/coordinates", prev: [1], next: [2] }], [], {
      node: NODE,
    });

    expect(replay(store.initial, store.log, 1)).toEqual({ coordinates: [1] });
    expect(replay(store.initial, store.log, 2)).toEqual({ coordinates: [2] });
  });

  it("applies a commit's cascade as part of that revision", () => {
    const start: [number, number][][] = [[[1, 2]]];
    const store = createStore({
      coordinates: start,
      buildings: { type: "FeatureCollection", features: [] },
    });
    store.applyTransaction(
      [{ op: "replace", path: "/coordinates", prev: start, next: [[3, 4]] }],
      [{ op: "remove", path: "/buildings", prev: { type: "FeatureCollection", features: [] } }],
      { node: NODE },
    );

    expect(replay(store.initial, store.log, 1)).toEqual({ coordinates: [[3, 4]] });
  });
});

/** A log whose commits are hand-built, so ordering is explicit rather than implied by the store. */
function manualLog(): Transaction[] {
  const commit = (revision: number, nodeId: string): Transaction => ({
    revision,
    node: { id: nodeId, moduleId: "area-draw" },
    primary: [{ op: "replace", path: "/coordinates", prev: undefined, next: revision }],
    cascade: [],
  });
  return [commit(1, "5-area-draw"), commit(2, "6-grid"), commit(3, "5-area-draw")];
}

describe("lastActionOf over a hand-built log", () => {
  it("takes the last commit carrying the id, regardless of position in the log", () => {
    expect(lastActionOf(manualLog(), "5-area-draw")?.revision).toBe(3);
    expect(lastActionOf(manualLog(), "6-grid")?.revision).toBe(2);
    expect(lastActionOf(manualLog(), "absent")).toBeUndefined();
  });
});
