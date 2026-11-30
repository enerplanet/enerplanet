/**
 * The data-availability slot — the areas a host says have 3D data available, drawn under the model area.
 *
 * The list lives here, outside React, so a load can be started from the install (see `modules/README.md`).
 * This module imports no backend: the frame installs a source, exactly as it does for the grid engine.
 */

import { useEffect, useSyncExternalStore } from "react";

/** One area the host says has data. */
export interface AvailableArea {
  /** The region's name — for a label or a test, never the identity. */
  label: string;
  /** The area's outline in EPSG:4326 lon/lat — the map draws exactly this. */
  geometry: GeoJSON.Geometry;
}

/**
 * What this module needs from a host: the areas where data is available. The host decides what counts as
 * available (the legacy map draws the regions City2TABULA holds 3D data for); the module only draws it.
 */
export interface AvailabilitySource {
  listAreas(): Promise<readonly AvailableArea[]>;
}

/** What the map knows right now. */
export interface AvailabilityState {
  areas: readonly AvailableArea[];
  /** True until the first answer lands: the map cannot say "no data" before it has asked. */
  loading: boolean;
  /** True when the load itself failed — a different claim from an empty area list. */
  failed: boolean;
}

let source: AvailabilitySource | null = null;
let state: AvailabilityState = { areas: [], loading: false, failed: false };
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: AvailabilityState): void {
  state = next;
  for (const listener of [...listeners]) listener();
}

/** Install the source. The frame calls this at startup, the way it installs the grid engine. */
export function setAvailabilitySource(next: AvailabilitySource | null): void {
  source = next;
  // A new source may answer differently, so what the old one returned is no longer ours to show.
  inFlight = null;
  publish({ areas: [], loading: next !== null, failed: false });

  // Installing a source is what asks for the areas: the map mounts before the shell's install effect runs.
  if (next !== null) void loadAreas();
}

/** Load the areas, once per source — deduplicated while in flight and a no-op once one has landed. */
export function loadAreas(): Promise<void> {
  if (!state.loading) return Promise.resolve();
  if (inFlight !== null) return inFlight;

  const installed = source;
  if (installed === null) {
    publish({ areas: [], loading: false, failed: false });
    return Promise.resolve();
  }

  inFlight = installed
    .listAreas()
    .then((areas) => publish({ areas, loading: false, failed: false }))
    .catch(() => publish({ areas: [], loading: false, failed: true }))
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

/** Subscribe to the map's state — the shape `useSyncExternalStore` wants, exported so it can be tested. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The map's state right now. */
export function availabilityState(): AvailabilityState {
  return state;
}

/** The map's state, loading the areas on first mount. */
export function useAvailability(): AvailabilityState {
  const snapshot = useSyncExternalStore(subscribe, availabilityState);
  useEffect(() => {
    void loadAreas();
  }, []);
  return snapshot;
}
