/**
 * The glyph lane, engine-side spec only: the id a module layer's symbol layer takes, and the MapLibre layer
 * that draws one icon per feature. Kept free of the DOM and MapLibre's runtime so it can be tested — the canvas
 * (`mapCanvas.tsx`) rasterises the chips and installs them as map images.
 */

import type { FilterSpecification, LayerSpecification } from "maplibre-gl";
import type { SymbolOptions } from "@model-builder/core";

/** The glyph layer that follows a module layer's fill, line and circle. */
export const symbolIdOf = (layerId: string): string => `mb-layer-${layerId}-symbol`;

/** The default chip size in CSS pixels — matches the canvas's raster scale of 2. */
export const DEFAULT_GLYPH_SIZE = 24;

/** Points only: a glyph sits at a feature's point, so a polygon must hand over its own centroid. */
export const POINT_FILTER: FilterSpecification = ["==", ["geometry-type"], "Point"];

/** The glyph layer for one module layer; each feature's icon is read from the property it names. */
export function symbolLayer(id: string, source: string, symbol: SymbolOptions): LayerSpecification {
  return {
    id: symbolIdOf(id),
    type: "symbol",
    source,
    filter: POINT_FILTER,
    layout: {
      "icon-image": ["get", symbol.iconFrom],
      // The chip image is added at pixelRatio 2, so a size of 1 displays it at its nominal CSS size.
      "icon-size": 1,
      "icon-allow-overlap": true,
      "icon-anchor": "center",
      "icon-padding": 0,
    },
  };
}
