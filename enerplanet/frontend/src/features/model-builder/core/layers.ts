/**
 * The map's layer catalogue: the names geometry goes on, and the order they stack in.
 *
 * A module draws onto a *named* layer, and the name is how it finds the layer again. The catalogue exists so
 * two modules never disagree about what a layer is called or where it sits: a module either uses a name from
 * here, or brings its own and says what it sits above.
 *
 * The map is a projection of the store, not a record of its own. Every layer below is derived from ports, so
 * replay and invalidation reach the map by *rebuilding* it rather than by replaying draws — which is why a
 * draw is not a transaction and never enters the log. `availability` is the one exception: it is live site
 * data (the current state of the database), drawn once by the frame when the map is created and never history.
 */

import type { LayerOptions, MapService } from "./view";

/** The layers every module may draw on, bottom to top in the order written here. */
export const LAYERS = {
  /** Live 3D-data availability for the site. The frame's own base layer: not store-derived, not in history. */
  availability: "data-availability",
  /** The model area, the rings the whole model is built inside. */
  area: "area-draw-polygons",
  /** The buildings in play. */
  buildings: "buildings",
  /** The low-voltage cables between them. */
  cables: "lines",
  /** The medium-voltage cables. */
  mvCables: "mvLines",
  /** The transformers / substations. */
  transformers: "transformers",
} as const;

/** A layer id the catalogue knows. */
export type LayerId = (typeof LAYERS)[keyof typeof LAYERS];

/** The catalogue's order, bottom to top — the one place the stack is decided. */
export const LAYER_ORDER: readonly LayerId[] = [
  LAYERS.availability,
  LAYERS.area,
  LAYERS.buildings,
  LAYERS.cables,
  LAYERS.mvCables,
  LAYERS.transformers,
];

/** Whether this id is a layer the catalogue names, rather than one a module brought itself. */
export function isCatalogueLayer(id: string): id is LayerId {
  return (Object.values(LAYERS) as readonly string[]).includes(id);
}

/**
 * The whole stack, bottom to top, as the catalogue orders it: `present` placed by `LAYER_ORDER`, and every
 * layer a module brought itself placed directly above the layer its own claim says it sits above.
 *
 * The frame sets this, so the order stops depending on which step drew last — which was the real rule before,
 * since the only other caller of `setLayerOrder` appended its own layers on top.
 *
 * Total by construction: a layer on the stack that neither the catalogue nor a claim places is appended rather
 * than dropped, because `setLayerOrder` requires EVERY layer named exactly once and dropping one throws.
 */
export function stackOrder(present: readonly string[], claims: readonly LayerClaim[]): string[] {
  const order: string[] = LAYER_ORDER.filter((id) => present.includes(id));

  for (const claim of claims) {
    // A name two modules share is allowed (they are never mounted together), so a layer is placed once.
    if (isCatalogueLayer(claim.id) || !present.includes(claim.id) || order.includes(claim.id)) continue;
    const anchor = claim.above === undefined ? -1 : order.indexOf(claim.above);
    // No anchor — a claim the contract has already refused — goes on top: a module's own annotation hiding
    // under a base layer is the worse failure of the two.
    order.splice(anchor === -1 ? order.length : anchor + 1, 0, claim.id);
  }

  for (const id of present) if (!order.includes(id)) order.push(id);
  return order;
}

/**
 * The base layer's colour: the indigo the legacy configurator uses for its "3D city data available" regions.
 * It lives here because the FRAME draws this layer at map creation, while a module may still label what it
 * shows — the two must not be able to disagree about what the overlay looks like.
 */
export const AVAILABILITY_COLOR = "#6366f1";

/**
 * One layer a module draws on. A catalogue name needs nothing more; a layer of the module's own has to say
 * what it sits above, so the stack stays deterministic however many modules are placed.
 */
export interface LayerClaim {
  /** The layer's id — a `LAYERS` value, or a name of the module's own. */
  readonly id: string;
  /** Where a name the catalogue does not know belongs: directly above this layer. */
  readonly above?: string;
}

/** The layer ids a module claims, in the order it declared them. */
export function ownedLayers(module: { layers?: readonly LayerClaim[] }): string[] {
  return (module.layers ?? []).map((claim) => claim.id);
}

/**
 * Empty a layer and put this geometry on it, creating the layer if needed — the one call a redraw makes.
 *
 * A redraw has to be idempotent: a host may call a module's `draw()` on every store change, and features
 * appended without a clear would accumulate instead of replacing. `setFeatures` makes that structural rather
 * than something each author has to remember.
 */
export function setFeatures(
  map: MapService,
  id: string,
  collection: GeoJSON.FeatureCollection | undefined,
  options?: LayerOptions,
): void {
  map.createLayer(id, options);
  map.clearLayer(id);
  if (collection === undefined || collection.features.length === 0) return;
  map.addFeatures(id, collection);
}

/**
 * The whole order with `mine` on top of everything else, every other layer keeping its place beneath.
 *
 * A module never sets the order to *just* its own layers: the stack holds what other steps drew, and naming a
 * partial list is an error the provider raises. It is also not the module's business to decide the order —
 * this helper plus the declaration is all it does, and the frame takes it over completely.
 */
export function orderWithLayersOnTop(current: readonly string[], mine: readonly string[]): string[] {
  return [...current.filter((layer) => !mine.includes(layer)), ...mine];
}
