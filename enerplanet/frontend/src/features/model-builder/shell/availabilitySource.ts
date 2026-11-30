/**
 * The availability source the frame installs: PyLovo's available regions, filtered to the ones City2TABULA
 * holds 3D data for.
 *
 * The module declares the slot and never learns which source it has. The region boundary the backend returns
 * for a `has_3d` region has already been cut to the 3D footprint (`ApplyCoverage`), so the shapes drawn here
 * are exactly "where 3D data is available" — the same overlay the legacy configurator draws, from the same
 * cache as the region picker (`shell/regionSource.ts`).
 */

import { pylovoService } from "@/features/configurator/services/pylovoService";

import type { AvailabilitySource, AvailableArea } from "../modules/area-draw";

/** One entry of the backend's answer, in the endpoint's own spelling. */
interface AvailableRegionEntry {
  country_code: string;
  state_code?: string;
  /** The backend's flag for City2TABULA 3D coverage; only these carry a 3D footprint. */
  has_3d?: boolean;
  /** The region's boundary — for a `has_3d` region this is the cut footprint intersection. */
  boundary?: GeoJSON.Feature;
  region?: { name: string };
}

export const backendAvailabilitySource: AvailabilitySource = {
  async listAreas(): Promise<readonly AvailableArea[]> {
    const response = await pylovoService.getAvailableRegions();

    // The legacy's own hook treats anything but `success` as a failure so its query layer can retry.
    if (response.status !== "success") {
      throw new Error(`the region list answered status '${response.status}'`);
    }

    const areas: AvailableArea[] = [];
    for (const entry of response.regions as AvailableRegionEntry[]) {
      // Mirror the legacy map: draw only the regions that have 3D data, and only where we have a shape for them.
      if (entry.has_3d !== true || entry.boundary == null || entry.boundary.geometry == null) continue;
      const state = entry.state_code ?? "";
      areas.push({
        // A region with no name of its own falls back to its code rather than an empty label.
        label: entry.region?.name ?? (state.length > 0 ? state : entry.country_code),
        geometry: entry.boundary.geometry,
      });
    }
    return areas;
  },
};
