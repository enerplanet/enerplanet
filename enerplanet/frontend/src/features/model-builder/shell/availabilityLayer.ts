/**
 * The availability base layer's content: the shapes the frame draws beneath everything the steps draw.
 *
 * It comes from the region list the picker uses — the SAME endpoint, the same `has_3d` flag, and the same boundary
 * the backend has already cut to the 3D footprint (`ApplyCoverage`) — so the overlay and the picker's "3D" marker
 * cannot disagree about where data is available. A module never draws this layer: the frame does, because the
 * availability of a site is a fact about the database rather than a projection of the model.
 *
 * Exported, like `regionSource.ts`'s own mapping, so the filter is testable without a service.
 */

import type { RegionOption } from "../modules/model-start";

/** The collection the base layer takes: one feature per region that has 3D data and a shape to show for it. */
export function availabilityFeatures(regions: readonly RegionOption[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: regions.flatMap((candidate) =>
      candidate.has3d === true && candidate.boundary != null && candidate.boundary.geometry != null
        ? [
            {
              type: "Feature" as const,
              properties: { label: candidate.label },
              // Only covered regions carry a boundary, and for those the backend has already intersected it with
              // the 3D footprint — so this geometry IS "where 3D data is available".
              geometry: candidate.boundary.geometry,
            },
          ]
        : [],
    ),
  };
}
