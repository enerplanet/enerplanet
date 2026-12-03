/** `symbols`'s spec: the glyph lane's id and the icon layer it builds, without a map. */
import { describe, expect, it } from "vitest";
import type { LayerSpecification } from "maplibre-gl";

import { POINT_FILTER, symbolIdOf, symbolLayer } from "./symbols";

/** The symbol layer's shape, loosened so the union of MapLibre layer types stops fighting the assertions. */
type LooseLayer = {
  id: string;
  type: string;
  source: string;
  filter: unknown;
  layout: Record<string, unknown>;
};

describe("the glyph lane", () => {
  it("names a layer's symbol lane after the layer", () => {
    expect(symbolIdOf("buildings")).toBe("mb-layer-buildings-symbol");
  });

  it("draws the icon from the named property, at points only", () => {
    const layer = symbolLayer("t", "mb-source-t", { iconFrom: "icon", glyphs: { a: "🔥" } }) as unknown as LooseLayer;

    expect(layer).toMatchObject({ id: "mb-layer-t-symbol", type: "symbol", source: "mb-source-t" });
    expect(layer.filter).toEqual(POINT_FILTER);
    // `icon-image` reads the property, so one layer serves every glyph in the set.
    expect(layer.layout).toMatchObject({ "icon-image": ["get", "icon"], "icon-allow-overlap": true });
  });

  it("leaves a symbol layer outside the clickable lanes", () => {
    // A glyph lane must never be the interactive layer, or a click on a chip would not pick its building.
    const spec = symbolLayer("t", "s", { iconFrom: "icon", glyphs: {} });
    expect((spec as LayerSpecification).id).not.toContain("fill");
  });
});
