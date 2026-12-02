/**
 * `area-draw` — the model area, drawn on the map.
 *
 * Turns a map interaction into a store port: the drawn rings are `coordinates`, which everything downstream
 * is built inside. Regions: `map` (the draw interaction), `sidebar` (the polygon list and actions). `affect`
 * is empty — nothing feeds this module.
 */

import { useEffect, useRef, useState } from "react";
import {
  defineModule,
  fingerprint,
  LAYERS,
  setContinueReady,
  clearContinueReady,
  setFeatures,
  type BuilderModule,
  type Coordinates,
  type ModelData,
  type ModuleCtx,
  type ModuleViewProps,
  type ValidationIssue,
} from "@model-builder/core";
import { useTranslation } from "@spatialhub/i18n";
import { getDraft, setDraft, useDraft } from "./draft";
import { useAvailability } from "./availability";

// Re-exported so the shell installs the slot through the module's entry, never by reaching into its files.
export { setAvailabilitySource } from "./availability";
export type { AvailabilitySource, AvailableArea } from "./availability";

// The drawn area goes on the catalogue's area layer — this module named it in `layers` below. The availability
// overlay is the frame's own base layer (`LAYERS.availability`): this module still draws it here, but drawing it
// once at map creation is the frame's job in the next step of this refactor.
const AVAILABILITY_LAYER = LAYERS.availability;

/** The overlay's colour: the indigo the legacy configurator uses for its "3D city data available" regions. */
const AVAILABILITY_COLOR = "#6366f1";

/** Mean Earth radius (IUGG), in kilometres — the sphere `areaKm2` measures on. */
const EARTH_RADIUS_KM = 6371.0088;

/** The two port values are the same area — compared the way the engine compares them. */
function sameArea(a: Coordinates, b: Coordinates | undefined): boolean {
  return fingerprint(a) === fingerprint(b);
}

/** The area of these rings, in km², on a sphere (ring winding ignored). */
export function areaKm2(rings: Coordinates): number {
  let total = 0;
  for (const ring of rings) {
    let sum = 0;
    for (let i = 0; i < ring.length; i += 1) {
      const from = ring[i];
      const to = ring[(i + 1) % ring.length];
      if (from === undefined || to === undefined) continue;
      const [lon1, lat1] = from;
      const [lon2, lat2] = to;
      sum += ((lon2 - lon1) * Math.PI) / 180 * (Math.sin((lat1 * Math.PI) / 180) + Math.sin((lat2 * Math.PI) / 180));
    }
    total += Math.abs(sum / 2) * EARTH_RADIUS_KM * EARTH_RADIUS_KM;
  }
  return total;
}

/** The drawn rings as one MultiPolygon to frame, or `undefined` when there is nothing worth framing. */
export function areaGeometry(rings: Coordinates | undefined): GeoJSON.MultiPolygon | undefined {
  const drawn = (rings ?? []).filter((ring) => ring.length >= 3);
  if (drawn.length === 0) return undefined;
  return { type: "MultiPolygon", coordinates: drawn.map((ring) => [ring]) } as GeoJSON.MultiPolygon;
}

/** The drawn rings as the one FeatureCollection the area layer takes. */
function ringsCollection(rings: Coordinates): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: rings.map((ring) => ({
      type: "Feature" as const,
      properties: {},
      geometry: { type: "Polygon" as const, coordinates: [ring] },
    })),
  };
}

/** Whether anything downstream of the area exists to lose. The grid is what `coordinates` feeds. */
function hasGrid(data: Readonly<ModelData>): boolean {
  return (
    data.buildings !== undefined ||
    data.transformers !== undefined ||
    data.lines !== undefined ||
    data.mvLines !== undefined ||
    data.grids !== undefined
  );
}

/** Whether applying this draft would destroy something — the whole grid, which `coordinates` feeds. */
export function needsConfirmation(data: Readonly<ModelData>, draft: Coordinates): boolean {
  if (sameArea(draft, data.coordinates)) return false;
  return hasGrid(data);
}

/** What is missing, or wrong, for a model built in this area. */
function issuesFor(projection: Readonly<ModelData>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (projection.region === undefined) {
    issues.push({ port: "region", message: "Choose the region the model is drawn in." });
  }

  const rings = projection.coordinates;
  if (rings === undefined || rings.length === 0) {
    issues.push({ port: "coordinates", message: "The model needs an area to be built in." });
  } else if (rings.some((ring) => ring.length < 3)) {
    issues.push({ port: "coordinates", message: "A polygon needs at least three points." });
  }

  return issues;
}

const module = defineModule({
  id: "area-draw",
  name: "Area draw",

  // An area is drawn inside a region, so the flow may not run this before one has been chosen.
  params: [{ port: "region", required: true }, { port: "coordinates" }],
  produces: ["coordinates"],

  affect: {},

  // One gesture, one transaction: the whole ring list lands together or not at all.
  seal: "per-commit",

  layout: ["sidebar", "map"],

  // The one layer this module draws on, and the one that takes clicks — the area is what the user works on.
  layers: [{ id: LAYERS.area }],
  interactive: LAYERS.area,

  // What this module puts on the map. Pure, so a host can draw it whenever the store moves rather than only while
  // this module happens to be mounted. It draws the DRAFT, not `data.coordinates`: what is on the map is what has
  // been drawn so far, applied or not.
  draw: (map) => {
    setFeatures(map, LAYERS.area, ringsCollection(getDraft()));
  },

  run: (ctx) => {
    // The commit is the frame's continue: what lands is the draft the card holds, read at the press. The draft
    // follows the store until the user draws, so an untouched step proposes nothing.
    const drawn = getDraft();

    // Read before you write, and commit only what changed. An EMPTY list is a real answer — removing every row
    // clears the area — so it is compared like any other, never refused.
    const current = ctx.read("coordinates");
    if (sameArea(drawn, current)) return;

    ctx.commit({ coordinates: drawn });
  },

  validate: (ctx: ModuleCtx) => issuesFor(ctx.store),
});

const Component: React.FC<ModuleViewProps> = ({ region, data, nodeId, map }) => {
  const { t } = useTranslation();
  // The draft lives outside React (`draft.ts`): this module renders once per region, so two `useState`s would fight over the layer.
  const draft = useDraft();
  const availability = useAvailability();
  const [drawing, setDrawing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The draw chain outlives a render — each polygon arms the next — so it reads the translator through a ref.
  const tRef = useRef(t);
  tRef.current = t;

  const applied = data.coordinates ?? [];
  const pending = !sameArea(draft, applied);

  /** Drop one drawn polygon — the row's own control, so there is no "undo last" to reason about. */
  const removeAt = (index: number): void => {
    setDraft(getDraft().filter((_, at) => at !== index));
  };

  // Readiness: whether a press would commit the draft. Nothing drawn answers with why, and a draft that would
  // destroy the existing grid answers with the warning until it is confirmed. Published from the SIDEBAR instance
  // only (a module renders once per region), keyed on primitives so a re-render cannot loop.
  const confirms = needsConfirmation(data, draft);
  const ready = pending && (!confirms || confirmed);
  const waiting = !pending
    ? t("modelBuilder.area-draw.nothing")
    : confirms && !confirmed
      ? t(
          "modelBuilder.area-draw.confirmBody",
          "Applying this removes the existing grid ({{count}} buildings).",
          { count: data.buildings?.features.length ?? 0 },
        )
      : undefined;

  useEffect(() => {
    if (region !== "sidebar") return undefined;
    setContinueReady(nodeId, ready ? { ready: true } : { ready: false, ...(waiting === undefined ? {} : { waiting }) });
    return () => clearContinueReady(nodeId);
  }, [region, nodeId, ready, waiting]);

  // The draft follows the store; a node change throws the local state away with it. Both regions run this harmlessly.
  useEffect(() => {
    setDraft(data.coordinates ?? []);
    setConfirmed(false);
    setDrawing(false);
    setError(null);
  }, [nodeId, data.coordinates]);

  // A confirmation belongs to the draft it was asked about.
  useEffect(() => {
    setConfirmed(false);
  }, [draft]);

  // Where data is available, drawn under the model area. Declared before the area effect so the layer is
  // created first and the drawn area (the interactive one) reads on top. Only the `map` region writes it.
  useEffect(() => {
    if (region !== "map" || map === undefined) return;
    map.createLayer(AVAILABILITY_LAYER, { color: AVAILABILITY_COLOR });
    map.clearLayer(AVAILABILITY_LAYER);
    const areas = availability.areas;
    if (areas.length === 0) return;
    map.addFeatures(AVAILABILITY_LAYER, {
      type: "FeatureCollection",
      features: areas.map((area) => ({
        type: "Feature" as const,
        properties: { label: area.label },
        geometry: area.geometry,
      })),
    });
  }, [map, region, availability.areas]);

  // What is drawn is on the map — the draft, not the applied area. Only the `map` region does this.
  useEffect(() => {
    if (region !== "map" || map === undefined) return;
    module.draw?.(map, data);
    map.setInteractiveLayer(LAYERS.area);
  }, [map, region, data, draft]);

  // Where the model is, framed once, when its area first exists. Only the `map` instance does this.
  const framed = useRef(false);
  useEffect(() => {
    if (region !== "map" || map === undefined || framed.current) return;
    const area = areaGeometry(data.coordinates);
    if (area === undefined) return;
    framed.current = true;
    map.fitTo(area);
  }, [map, region, data.coordinates]);

  /** The drawn area is this module's, so this module takes it off when it leaves. The availability overlay goes
   *  with it for now, since this module is still what draws it — the frame owns that layer in the next step. */
  useEffect(() => {
    if (region !== "map" || map === undefined) return undefined;
    return () => {
      map.removeLayer(LAYERS.area);
      map.removeLayer(AVAILABILITY_LAYER);
    };
  }, [map, region]);

  /**
   * Ask the map for a polygon, put it in the draft, and arm the map again for the next one. The draw button is
   * gone, so the trigger is programmatic: `drawOnce` is fired when the step's canvas arrives, and every completed
   * polygon fires it again — which is what lets several areas be drawn one after another with nothing to press.
   *
   * A cancelled capture arms again too (Escape is "drop this one, keep drawing", not "stop drawing"), and so does
   * a ring too small to be an area, which is reported. Only a real failure ends the chain: a canvas that is not
   * there must not be re-armed forever. Leaving the step needs no unwind — the next arm fails on a canvas that is
   * gone, which is a real failure and ends the chain there.
   */
  const drawOnce = async (): Promise<void> => {
    if (map === undefined) {
      // Never a silent no-op, and never arm a canvas that is not there.
      setError(tRef.current("modelBuilder.area-draw.mapMissing"));
      return;
    }
    setDrawing(true);
    setError(null);
    try {
      const drawn = await map.requestPolygon();
      const ring = drawn.geometry?.type === "Polygon" ? drawn.geometry.coordinates[0] ?? [] : [];
      if (ring.length < 3) {
        // The map handed back something that is not an area. Say so rather than appearing to ignore the click.
        setError(tRef.current("modelBuilder.area-draw.ringTooSmall"));
      } else {
        // Appends: the model may be built in several polygons. Read the store, since this outlives its render.
        setDraft([...getDraft(), [...ring] as [number, number][]]);
      }
    } catch (thrown) {
      // A cancelled capture is a normal outcome — Escape, or a close with too few corners — so only a real failure shows.
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      if (!/cancel/i.test(message)) {
        setError(message);
        setDrawing(false);
        return;
      }
    }
    void drawOnce();
  };

  // Armed on arrival; every later arm comes from the draw itself. Keyed on the canvas so a re-render of the step
  // does not stack a second chain on top of the one already running.
  useEffect(() => {
    if (region !== "map" || map === undefined) return;
    void drawOnce();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one chain per canvas, extended by its own next link
  }, [region, map]);

  // ── map: the draw interaction, and the area itself. A floating card over the real map.
  if (region === "map") {
    return (
      <div className="pointer-events-auto flex max-h-full max-w-md flex-col gap-3 overflow-auto rounded-lg border border-border bg-card/95 p-4 shadow-sm">
        <h3 className="shrink-0 text-base font-semibold">{t("modelBuilder.area-draw.mapTitle")}</h3>
        <p className="shrink-0 text-sm text-muted-foreground">{t("modelBuilder.area-draw.mapHint")}</p>
        <p className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          <span
            className="inline-block h-2.5 w-2.5 rounded-sm"
            style={{ backgroundColor: AVAILABILITY_COLOR }}
            aria-hidden
          />
          {t("modelBuilder.area-draw.availabilityHint")}
        </p>

        {/* No draw button: the canvas is armed on arrival and re-armed by every polygon it hands back. */}
        {map === undefined ? (
          <p className="shrink-0 text-sm text-destructive">
            {t("modelBuilder.area-draw.mapMissing")}
          </p>
        ) : (
          <>
            <p className="shrink-0 text-sm text-muted-foreground">
              {t("modelBuilder.area-draw.drawnCount", "Drawn: {{count}}", { count: draft.length })}
            </p>
            {drawing && (
              <p className="shrink-0 text-sm text-muted-foreground">{t("modelBuilder.area-draw.drawing")}</p>
            )}
          </>
        )}

        {error !== null && <p className="shrink-0 text-sm text-destructive">{error}</p>}

        <p className="shrink-0 text-xs text-muted-foreground">
          {pending ? t("modelBuilder.area-draw.unapplied") : t("modelBuilder.area-draw.applied")}
        </p>
      </div>
    );
  }

  // ── sidebar: the drawn polygons and the actions the frame's continue does not own.
  return (
    <div className="flex h-full flex-col gap-4 overflow-auto">
      <div className="shrink-0">
        <h3 className="text-base font-semibold">{t("modelBuilder.area-draw.title")}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{t("modelBuilder.area-draw.description")}</p>
      </div>

      <div className="shrink-0 space-y-1">
        <p className="text-sm text-muted-foreground">{t("modelBuilder.area-draw.polygons")}</p>
        {draft.length === 0 ? (
          <p className="text-sm text-amber-600 dark:text-amber-400">
            {t("modelBuilder.area-draw.nothing")}
          </p>
        ) : (
          <ul className="space-y-1 text-sm">
            {draft.map((ring, index) => (
              <li key={index} className="flex items-center gap-3 border-b border-border/60 pb-1">
                {/* Index left, size centred, its removal on the right: the row IS the table. */}
                <span className="w-6 shrink-0 font-mono text-xs text-muted-foreground">
                  {t("modelBuilder.area-draw.polygon", "{{index}}.", { index: index + 1 })}
                </span>
                <span className="flex-1 text-center font-mono text-xs">
                  {t("modelBuilder.area-draw.area", "{{area}} km²", { area: areaKm2([ring]).toFixed(2) })}
                </span>
                <button
                  type="button"
                  onClick={() => removeAt(index)}
                  aria-label={t("modelBuilder.area-draw.remove")}
                  className="shrink-0 rounded-md border border-border px-2 py-0.5 text-xs leading-none hover:bg-muted"
                >
                  &#10005;
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="shrink-0 text-sm">
        <span className="text-muted-foreground">{t("modelBuilder.area-draw.total")}: </span>
        {t("modelBuilder.area-draw.area", "{{area}} km²", { area: areaKm2(draft).toFixed(2) })}
      </p>

      {/* A draft that would destroy the grid asks HERE; once it is confirmed the frame's continue commits it. There
          is no Apply button of this module's own — the continue is the commit. */}
      {confirms && !confirmed && (
        <div className="shrink-0 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
          <p className="text-destructive">
            {t("modelBuilder.area-draw.confirmBody", "Applying this removes the existing grid ({{count}} buildings).", {
              count: data.buildings?.features.length ?? 0,
            })}
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmed(true)}
              className="rounded-lg border border-destructive/40 px-3 py-1.5 text-sm text-destructive hover:bg-destructive/10"
            >
              {t("modelBuilder.area-draw.confirmApply")}
            </button>
            <button
              type="button"
              onClick={() => setDraft(applied)}
              className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-muted"
            >
              {t("modelBuilder.area-draw.confirmCancel")}
            </button>
          </div>
        </div>
      )}

      <p className="shrink-0 border-t border-border pt-3 text-xs text-muted-foreground">
        {t("modelBuilder.area-draw.rulesHint")}
      </p>
    </div>
  );
};

const builderModule: BuilderModule = {
  module,
  Component,
  // The seed for test mode: a region (its only required port), so the module can run on its own. No area — starting empty is its job.
  mock: {
    region: { country: "DE", state: "BW" },
  },
};

export default builderModule;
