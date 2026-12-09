/**
 * `grid-editor` — adjust the grid `grid-generation` made, on top of it.
 *
 * Same outputs as the generator (it reads the grid ports and writes them back), but the user drives the change:
 * reconnect buildings to a different transformer, move a transformer, add one, remove one. Client-side only — the
 * edits are pure GeoJSON/topology changes to the store, so the whole adjustment is one transaction the frame's
 * Continue commits. `run()` is the only write path; the regions collect into a module-level draft.
 *
 * Two deliberate scope limits, honest rather than half-done:
 *  - **No cable re-routing.** Reconnecting a building changes which transformer supplies it (`grid_result_id`),
 *    which is what the power-flow topology reads; the low-voltage cable polylines the generator produced are
 *    left as they are — a client cannot road-route them the way pylovo does. What the editor DOES draw (on its
 *    own layer) is the connections IT moved, and any building on a transformer the generated cables do not reach
 *    (a transformer the user added): straight links, so a reconnect is visible rather than silent.
 *  - **Reads and writes the SAME ports** as `grid-generation` (a *transformer* step, not an independent re-maker):
 *    the frame draws every placed module in flow order, so placed after the generator this module's `draw` wins.
 *
 * How the user works: pick a mode in the sidebar, then act on the map. `reconnect` selects buildings (the
 * buildings layer takes the click) and joins them to a transformer chosen in the sidebar; `move`/`remove` click a
 * transformer (the transformers layer takes the click); `add` captures a point through the map's own `requestPoint`.
 *
 * Regions: `map`, `sidebar`, `bottom`, `overlay`.
 */

import { useEffect, useRef, useSyncExternalStore, type FC } from "react";
import {
  defineModule,
  LAYERS,
  setFeatures,
  type BuilderModule,
  type LayerExtrusion,
  type MapClick,
  type MapService,
  type ModelData,
  type ModuleViewProps,
  type OverlayControl,
  type SymbolOptions,
} from "@model-builder/core";
import { useTranslation } from "@spatialhub/i18n";

/** A transformer the user adds. `gridResultId` is negative: a client-made id cannot clash with the positive ids
 *  pylovo assigns. It is derived from the store below, so it is unique across a session and deterministic. */
export interface TransformerSeed {
  gridResultId: number;
  coordinates: [number, number];
  kva: number;
}

/**
 * Everything the user has collected since the last commit. Held outside React (below) because `run()` — not a
 * render — commits it, and the map's pure `draw` reads it too.
 */
export interface Draft {
  /** building osm id → the transformer `grid_result_id` that now supplies it. */
  assignments: Record<string, number>;
  /** transformer `grid_result_id` → its new `[lon, lat]`. */
  moved: Record<number, [number, number]>;
  /** transformers to add. */
  added: TransformerSeed[];
  /** transformer `grid_result_id`s to remove. */
  removed: number[];
}

/** Nothing collected yet — the value a fresh node starts from. */
export const EMPTY_DRAFT: Draft = { assignments: {}, moved: {}, added: [], removed: [] };

/** Whether the draft would change anything — `run()` on an empty draft is a deliberate no-op. */
export function hasEdits(draft: Draft): boolean {
  return (
    Object.keys(draft.assignments).length > 0 ||
    Object.keys(draft.moved).length > 0 ||
    draft.added.length > 0 ||
    draft.removed.length > 0
  );
}

/** How many individual edits the draft holds — the count the sidebar and the bottom strip show. */
export function editCount(draft: Draft): number {
  return (
    Object.keys(draft.assignments).length +
    Object.keys(draft.moved).length +
    draft.added.length +
    draft.removed.length
  );
}

// ── The draft store. Module-level, not React state: `run()` and the pure `draw` both read it, and the regions
//    subscribe so a collected edit repaints. A new object each change, so `useSyncExternalStore` sees it move.

let draft: Draft = EMPTY_DRAFT;
const draftListeners = new Set<() => void>();

/** The draft as it stands — read by `draw`, the regions and `run()`. */
export function getDraft(): Draft {
  return draft;
}

/** Replace the draft (a gesture collects into a new one) and wake every region. */
export function setDraft(next: Draft): void {
  draft = next;
  for (const listener of [...draftListeners]) listener();
}

/** Forget the edits — what `run()` does once they are committed. */
export function resetDraft(): void {
  if (!hasEdits(draft)) return;
  draft = EMPTY_DRAFT;
  for (const listener of [...draftListeners]) listener();
}

function subscribeDraft(listener: () => void): () => void {
  draftListeners.add(listener);
  return () => draftListeners.delete(listener);
}

/** The draft, subscribed — so a region repaints when an edit is collected. */
export function useDraft(): Draft {
  return useSyncExternalStore(subscribeDraft, getDraft, getDraft);
}

// ── The interaction state: which mode is armed, what is selected, and the transient pick of a move. Also
//    module-level, for the same reason — the map's click listener reads it with no render.

/** The four edits the user can make. One is armed at a time; `null` is "doing nothing, just looking". */
export type Mode = "reconnect" | "move" | "add" | "remove";

interface Ui {
  mode: Mode | null;
  /** `reconnect`: the buildings waiting to be joined to `target`, by osm id. */
  chosen: string[];
  /** `reconnect`: the transformer the chosen buildings will join. */
  target: number | null;
  /** `move`: the transformer whose new position the next point-pick will take. */
  moving: number | null;
  /** `add`: the size the next placed transformer is given. */
  kva: number;
  /** `reconnect`: which half of the two-step pick is live — buildings first, then the target transformer. */
  stage: "buildings" | "transformer";
}

const KVA_OPTIONS = [100, 250, 400, 630, 800, 1000, 1250] as const;

const EMPTY_UI: Ui = { mode: null, chosen: [], target: null, moving: null, kva: 400, stage: "buildings" };

let ui: Ui = EMPTY_UI;
const uiListeners = new Set<() => void>();

/** The interaction state as it stands — read by the map's click listener, `draw`, and the regions. */
export function getUi(): Ui {
  return ui;
}

/** Replace the interaction state and wake every region. */
export function setUi(next: Ui): void {
  ui = next;
  for (const listener of [...uiListeners]) listener();
}

/** Return to the neutral state — a step change, or after a commit. */
export function resetUi(): void {
  setUi(EMPTY_UI);
}

function subscribeUi(listener: () => void): () => void {
  uiListeners.add(listener);
  return () => uiListeners.delete(listener);
}

/** The interaction state, subscribed. */
export function useUi(): Ui {
  return useSyncExternalStore(subscribeUi, getUi, getUi);
}

// ── Pure helpers, exported so the tests pin them directly.

/** The id a building is keyed by — `osm_id`, then the GeoJSON id. */
export function osmIdOf(
  feature: { properties?: Record<string, unknown> | null; id?: string | number } | undefined,
): string | null {
  const id = feature?.properties?.osm_id ?? feature?.id;
  if (typeof id === "number") return String(id);
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** The transformer id a feature carries — `grid_result_id`, then `transformer_id`. */
export function gridIdOf(
  feature: { properties?: Record<string, unknown> | null } | undefined,
): number | null {
  const raw = feature?.properties?.grid_result_id ?? feature?.properties?.transformer_id;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * A feature's position as a single point — a Point as itself, else the polygon's AREA centroid. This is the
 * same point pylovo builds a building's connection from (`_geometry_point` → `shapely.centroid`), so a link the
 * editor draws ends where an original one does; a bounding-box centre does not, for an irregular footprint.
 */
export function pointOf(geometry: GeoJSON.Geometry | null | undefined): [number, number] | null {
  if (geometry === null || geometry === undefined) return null;
  if (geometry.type === "Point") return geometry.coordinates as [number, number];
  if (geometry.type === "Polygon") return polygonAreaCentroid(geometry.coordinates)?.point ?? null;
  if (geometry.type === "MultiPolygon") {
    let area = 0;
    let sx = 0;
    let sy = 0;
    for (const polygon of geometry.coordinates) {
      const part = polygonAreaCentroid(polygon);
      if (part === null) continue;
      area += part.area;
      sx += part.point[0] * part.area;
      sy += part.point[1] * part.area;
    }
    return area > 0 ? [sx / area, sy / area] : null;
  }
  return null;
}

/** A polygon's net area and area centroid — the outer ring minus its holes, as shapely's `.centroid` computes. */
function polygonAreaCentroid(
  rings: readonly (readonly (readonly number[])[])[] | undefined,
): { area: number; point: [number, number] } | null {
  const outer = ringAreaCentroid(rings?.[0]);
  if (outer === null || rings === undefined) return null;

  let area = outer.area;
  let sx = outer.point[0] * outer.area;
  let sy = outer.point[1] * outer.area;
  for (let i = 1; i < rings.length; i += 1) {
    const hole = ringAreaCentroid(rings[i]);
    if (hole === null) continue;
    area -= hole.area;
    sx -= hole.point[0] * hole.area;
    sy -= hole.point[1] * hole.area;
  }
  if (area <= 0) return outer;
  return { area, point: [sx / area, sy / area] };
}

/** A ring's area and its area centroid, in the ring's own (lon/lat) plane — planar, as shapely's is. */
function ringAreaCentroid(
  ring: readonly (readonly number[])[] | undefined,
): { area: number; point: [number, number] } | null {
  const count = ring?.length ?? 0;
  if (ring === undefined || count < 3) return null;

  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < count; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % count];
    const x0 = a?.[0];
    const y0 = a?.[1];
    const x1 = b?.[0];
    const y1 = b?.[1];
    if (typeof x0 !== "number" || typeof y0 !== "number" || typeof x1 !== "number" || typeof y1 !== "number") {
      return null;
    }
    const cross = x0 * y1 - x1 * y0;
    twiceArea += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (twiceArea === 0) return null;

  // 6A = 3·(2A); the signed area keeps the division sign-correct.
  return { area: Math.abs(twiceArea) / 2, point: [cx / (3 * twiceArea), cy / (3 * twiceArea)] };
}

/** The next client-made transformer id: below every id the store or the draft already holds, so it never clashes. */
export function nextGridResultId(data: Readonly<ModelData>, draft: Draft): number {
  const ids = [
    ...(data.transformers?.features ?? []).map(gridIdOf),
    ...draft.added.map((seed) => seed.gridResultId),
  ].filter((id): id is number => id !== null);
  return Math.min(0, ...ids) - 1;
}

/**
 * A client-added transformer's place among the draft's adds, 1-based — `null` for a generated transformer, or an
 * id the draft does not hold. Client-made ids are negative on purpose; the ordinal is what the user reads instead.
 */
export function addedOrdinal(id: number, added: readonly TransformerSeed[]): number | null {
  if (id >= 0) return null;
  const at = added.findIndex((seed) => seed.gridResultId === id);
  return at === -1 ? null : at + 1;
}

/** Add `value` to the list, or take it out if it is already there. */
function toggle(list: readonly string[], value: string): string[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

/** The buildings with the draft's reassignments applied; the store's own collection when nothing is reassigned. */
function reassigned(
  buildings: GeoJSON.FeatureCollection | undefined,
  assignments: Readonly<Record<string, number>>,
): GeoJSON.FeatureCollection | undefined {
  if (buildings === undefined || Object.keys(assignments).length === 0) return buildings;

  let touched = false;
  const features = buildings.features.map((feature) => {
    const osm = osmIdOf(feature);
    const target = osm === null ? undefined : assignments[osm];
    if (target === undefined || gridIdOf(feature) === target) return feature;
    touched = true;
    return { ...feature, properties: { ...feature.properties, grid_result_id: target } };
  });

  return touched ? { ...buildings, features } : buildings;
}

/** A transformer the user added, as the grid feature `grid-generation` would produce. */
function addedFeature(seed: TransformerSeed): GeoJSON.Feature {
  return {
    type: "Feature",
    properties: {
      grid_result_id: seed.gridResultId,
      osm_id: `user/${Math.abs(seed.gridResultId)}`,
      rated_power_kva: seed.kva,
    },
    geometry: { type: "Point", coordinates: seed.coordinates },
  };
}

/** The transformers with the draft's removals, moves and additions applied. */
function editedTransformers(
  transformers: GeoJSON.FeatureCollection | undefined,
  draft: Draft,
): GeoJSON.FeatureCollection | undefined {
  const noRemovals = draft.removed.length === 0;
  const noMoves = Object.keys(draft.moved).length === 0;
  const noAdds = draft.added.length === 0;
  if (noRemovals && noMoves && noAdds) return transformers;

  const removed = new Set(draft.removed);
  const kept = (transformers?.features ?? []).filter((feature) => {
    const id = gridIdOf(feature);
    return id === null || !removed.has(id);
  });
  const moved = kept.map((feature) => {
    const id = gridIdOf(feature);
    const to = id === null ? undefined : draft.moved[id];
    if (to === undefined) return feature;
    return { ...feature, geometry: { type: "Point" as const, coordinates: to } };
  });

  return { type: "FeatureCollection", features: [...moved, ...draft.added.map(addedFeature)] };
}

/**
 * The grid the draft describes: `buildings` with the reassignments applied, `transformers` with the removals,
 * moves and additions applied. A collection the draft does NOT touch is returned as the store's, so a module
 * placed with no edits draws exactly the generated grid. `lines` is left as generated (see the header).
 */
export function applyDraft(
  data: Readonly<ModelData>,
  draft: Draft,
): { buildings: GeoJSON.FeatureCollection | undefined; transformers: GeoJSON.FeatureCollection | undefined } {
  return {
    buildings: reassigned(data.buildings, draft.assignments),
    transformers: editedTransformers(data.transformers, draft),
  };
}

/** The transformers in the store, as `{ id, kva }` — the options the sidebar's target picker offers. */
export function transformerList(data: Readonly<ModelData>): { id: number; kva: number | null }[] {
  return (data.transformers?.features ?? []).flatMap((feature) => {
    const id = gridIdOf(feature);
    if (id === null) return [];
    const kva = feature.properties?.rated_power_kva;
    return [{ id, kva: typeof kva === "number" ? kva : null }];
  });
}

/** The volume the buildings stand up as, and the amber of the module's own selection layer. */
const BUILDINGS_EXTRUSION: LayerExtrusion = { fallback: 8, color: "#3b82f6" };

/** The selection/preview layer — this module's own name, drawn above the grid's transformers (`onTop`). */
const CHOICE_LAYER = "grid-editor-choice";

/** The selection colour: amber, distinct from the grid's blue buildings and the transformer violet. */
const CHOICE_COLOR = "#f59e0b";

/**
 * The transformers read as transformers, not bare points: the shared `transformers` layer gets a glyph chip, a
 * little bigger than a dot, in a colour of its own. The glyph's NAME is namespaced on purpose — the provider keys
 * chips by name in ONE map-wide image table, so two modules must not claim the same name.
 */
const TRANSFORMER_COLOR = "#6d28d9";
const TRANSFORMER_GLYPH_PROPERTY = "grid_editor_glyph";
const TRANSFORMER_GLYPH_NAME = "grid-editor-transformer";
const TRANSFORMER_SYMBOL: SymbolOptions = {
  iconFrom: TRANSFORMER_GLYPH_PROPERTY,
  glyphs: { [TRANSFORMER_GLYPH_NAME]: "⚡" },
  size: 30,
  background: TRANSFORMER_COLOR,
};

/** The transformers with the glyph key stamped on, so the layer's symbol lane can draw each as a transformer. */
export function transformerChips(
  transformers: GeoJSON.FeatureCollection | undefined,
): GeoJSON.FeatureCollection | undefined {
  if (transformers === undefined) return undefined;
  return {
    ...transformers,
    features: transformers.features.map((feature) => ({
      ...feature,
      properties: { ...feature.properties, [TRANSFORMER_GLYPH_PROPERTY]: TRANSFORMER_GLYPH_NAME },
    })),
  };
}

/** Every transformer the DRAFT describes — removals and moves applied, additions included — by `grid_result_id`. */
function transformerGeometry(data: Readonly<ModelData>, draft: Draft): Map<number, GeoJSON.Feature> {
  const byId = new Map<number, GeoJSON.Feature>();
  for (const feature of editedTransformers(data.transformers, draft)?.features ?? []) {
    const id = gridIdOf(feature);
    if (id !== null) byId.set(id, feature);
  }
  return byId;
}

/** The straight LV link from a building to its transformer — the editor's own view of the connection. */
function connectionFeature(from: [number, number], to: [number, number], gridResultId: number): GeoJSON.Feature {
  return {
    type: "Feature",
    properties: { grid_result_id: gridResultId, grid_editor_connection: true },
    geometry: { type: "LineString", coordinates: [from, to] },
  };
}

/**
 * The LV connections the editor draws: a link for every building whose connection the editor moved (the draft's
 * reassignments, and the live pick), and for every building that sits on a transformer the generated cables do
 * NOT reach — one the user added (no cable at all), or one that was moved (its cable ends at the old spot). A
 * building still on an unmoved, cabled transformer is left to the generated `lines`; this module does not redraw
 * routing it did not create.
 */
export function connectionLines(
  data: Readonly<ModelData>,
  draft: Draft,
  ui: Ui,
): GeoJSON.FeatureCollection {
  const transformers = transformerGeometry(data, draft);

  // The grid ids the generated cables already serve: a building on one of these needs no drawn link.
  const cabled = new Set<number>();
  for (const feature of data.lines?.features ?? []) {
    const id = gridIdOf(feature);
    if (id !== null) cabled.add(id);
  }

  const features: GeoJSON.Feature[] = [];

  for (const building of data.buildings?.features ?? []) {
    const osm = osmIdOf(building);
    if (osm === null) continue;

    const edited = osm in draft.assignments;
    const live = ui.mode === "reconnect" && ui.target !== null && ui.chosen.includes(osm);
    const targetId = edited ? draft.assignments[osm] : live ? ui.target : gridIdOf(building);
    if (targetId === null || targetId === undefined) continue;

    // Drawn when the editor moved the connection, when the target itself moved (its generated cable now ends at
    // the old spot), or when the target has no generated cable to show it.
    const moved = targetId in draft.moved;
    if (!edited && !live && !moved && cabled.has(targetId)) continue;

    const transformer = transformers.get(targetId);
    const from = pointOf(building.geometry);
    const to = transformer === undefined ? null : pointOf(transformer.geometry);
    if (from === null || to === null) continue;

    features.push(connectionFeature(from, to, targetId));
  }

  return { type: "FeatureCollection", features };
}

/** What the selection layer shows: the buildings chosen for a reconnect, the transformers marked to move
 *  (`moving`) or remove (in the draft), and the LV connections the editor moved or added. */
function choiceCollection(data: Readonly<ModelData>, draft: Draft, ui: Ui): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];

  const chosen = new Set(ui.chosen);
  for (const feature of data.buildings?.features ?? []) {
    const osm = osmIdOf(feature);
    if (osm !== null && chosen.has(osm)) features.push(feature);
  }

  const removed = new Set(draft.removed);
  for (const feature of data.transformers?.features ?? []) {
    const id = gridIdOf(feature);
    if (id !== null && (removed.has(id) || id === ui.moving || id === ui.target)) features.push(feature);
  }

  // The editor's own view of the connections it moved, or that the generated cables cannot show.
  features.push(...connectionLines(data, draft, ui).features);

  return { type: "FeatureCollection", features };
}

const module = defineModule({
  id: "grid-editor",
  name: "Grid editor",

  // The grid it adjusts. Both required: there is nothing to edit before a grid exists.
  params: [
    { port: "buildings", required: true },
    { port: "transformers", required: true },
  ],
  produces: ["buildings", "transformers"],

  // No affect edge: it reads and writes the same ports, and forward invalidation is the CONSUMERS' to declare
  // (`building-demand` says `buildings → buildingParams`). An edge here would only make the step stale on itself.
  affect: {},

  // One transaction for the whole adjustment: the ports only make sense together.
  seal: "at-completion",

  // Optional editing: it can never be incomplete, so it never gates the flow.
  layout: ["map", "sidebar", "bottom", "overlay"],

  // The catalogue layers the grid lives on, plus the module's own selection layer above the transformers. The
  // LAST module to draw a shared layer in flow order wins — this one, when it is placed after `grid-generation`.
  layers: [
    { id: LAYERS.buildings },
    { id: LAYERS.cables },
    { id: LAYERS.transformers },
    { id: CHOICE_LAYER, above: LAYERS.transformers },
  ],
  interactive: LAYERS.transformers,

  // A projection of the store-under-the-draft: the adjusted grid, so the map shows the edits as they are made.
  // The frame redraws this on every store change; the `map` region redraws it when the draft or the UI moves.
  draw: (map, data) => {
    const effective = applyDraft(data, draft);
    setFeatures(map, LAYERS.buildings, effective.buildings, { extrusion: BUILDINGS_EXTRUSION });
    setFeatures(map, LAYERS.cables, data.lines);
    // The transformers get a glyph chip and a colour of their own: bigger than a bare point, and readable as a
    // transformer at a glance. A shared layer, so this restyles them wherever the step is placed.
    setFeatures(map, LAYERS.transformers, transformerChips(effective.transformers), {
      color: TRANSFORMER_COLOR,
      symbol: TRANSFORMER_SYMBOL,
    });
    setFeatures(map, CHOICE_LAYER, choiceCollection(data, draft, ui), { color: CHOICE_COLOR, onTop: true });
  },

  run: (ctx) => {
    if (!hasEdits(draft)) {
      // A bare run still records that the step ran — a zero-diff transaction.
      ctx.commit({});
      return;
    }

    // Read before writing (anti-clobber); both ports are the ones this run rewrites.
    ctx.read("buildings");
    ctx.read("transformers");

    const effective = applyDraft(ctx.store, draft);
    ctx.commit({
      ...(effective.buildings === undefined ? {} : { buildings: effective.buildings }),
      ...(effective.transformers === undefined ? {} : { transformers: effective.transformers }),
    });

    // Consumed: continuing again without another edit must not re-commit them.
    resetDraft();
    resetUi();
  },

  validate: () => [],
});

// ── The regions. Each is its own component (the module renders once per declared region).

/** What each mode is called, and what to do in it — the copy is the whole affordance. */
const MODE_LABEL: Record<Mode, string> = {
  reconnect: "modelBuilder.grid-editor.mode.reconnect",
  move: "modelBuilder.grid-editor.mode.move",
  add: "modelBuilder.grid-editor.mode.add",
  remove: "modelBuilder.grid-editor.mode.remove",
};

const MODE_HINT: Record<Mode, string> = {
  reconnect: "modelBuilder.grid-editor.hint.reconnect",
  move: "modelBuilder.grid-editor.hint.move",
  add: "modelBuilder.grid-editor.hint.add",
  remove: "modelBuilder.grid-editor.hint.remove",
};

/** `reconnect` is two map picks in a row: the buildings, then the transformer they go to. */
const RECONNECT_HINT: Record<"buildings" | "transformer", string> = {
  buildings: "modelBuilder.grid-editor.reconnect.pickBuildings",
  transformer: "modelBuilder.grid-editor.reconnect.pickTransformer",
};

/**
 * How a transformer reads to the user: `#12` for a generated one, `New transformer 1` for one the user added —
 * a client-made id is negative on purpose and is not something to show.
 */
function useTransformerName(): (id: number) => string {
  const { t } = useTranslation();
  const draft = useDraft();
  return (id: number): string => {
    const ordinal = addedOrdinal(id, draft.added);
    return ordinal === null
      ? t("modelBuilder.grid-editor.transformer.generated", "#{{id}}", { id })
      : t("modelBuilder.grid-editor.transformer.new", "New transformer {{n}}", { n: ordinal });
  };
}

/**
 * The map: installs the click dispatch and the point-picks for the armed mode, keeps the map showing the
 * store-under-the-draft, and floats a small card naming the mode. The heavy controls live in the sidebar.
 */
const MapRegion: FC<{ map: MapService; data: Readonly<ModelData>; overlay: OverlayControl }> = ({
  map,
  data,
  overlay,
}) => {
  const { t } = useTranslation();
  const ui = useUi();
  const draft = useDraft();
  const name = useTransformerName();

  // Which catalogue layer takes the click this mode needs: reconnect selects buildings first, then the target
  // transformer; move/remove pick a transformer. `add` needs no layer — it uses the map's own point capture.
  useEffect(() => {
    const layer =
      ui.mode === "reconnect" && ui.stage === "buildings" ? LAYERS.buildings : LAYERS.transformers;
    map.setInteractiveLayer(layer);
  }, [map, ui.mode, ui.stage]);

  // Clicks. Subscribed once: the listener reads the live module state, not a render's closure.
  useEffect(() => {
    const stop = map.onElementClick((click: MapClick) => {
      const current = getUi();
      if (current.mode === "reconnect") {
        // Two steps, both on the map: pick the buildings, then pick the transformer they go to.
        if (current.stage === "buildings") {
          const osm = osmIdOf(click.feature);
          if (osm !== null) setUi({ ...current, chosen: toggle(current.chosen, osm) });
        } else {
          const target = gridIdOf(click.feature);
          if (target !== null) setUi({ ...current, target });
        }
        return;
      }

      const id = gridIdOf(click.feature);
      if (id === null) return;

      if (current.mode === "remove") {
        const next = getDraft();
        const removed = next.removed.includes(id)
          ? next.removed.filter((value) => value !== id)
          : [...next.removed, id];
        setDraft({ ...next, removed });
      } else if (current.mode === "move") {
        setUi({ ...current, moving: id });
      }
    });
    return stop;
  }, [map]);

  // `add`: capture one point and collect a transformer there, at the sidebar's chosen size.
  useEffect(() => {
    if (ui.mode !== "add") return;
    let cancelled = false;
    map
      .requestPoint()
      .then((feature) => {
        if (cancelled) return;
        const coordinates = pointOf(feature.geometry);
        if (coordinates === null) return;
        const next = getDraft();
        setDraft({
          ...next,
          added: [...next.added, { gridResultId: nextGridResultId(data, next), coordinates, kva: getUi().kva }],
        });
        setUi({ ...getUi(), mode: null });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      map.cancelCapture();
    };
    // `data` is deliberately not a dependency: the capture is armed once per `add`, not per store change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, ui.mode]);

  // `move`: once a transformer is picked, capture the point it goes to.
  useEffect(() => {
    if (ui.moving === null) return;
    const target = ui.moving;
    let cancelled = false;
    map
      .requestPoint()
      .then((feature) => {
        if (cancelled) return;
        const coordinates = pointOf(feature.geometry);
        if (coordinates === null) return;
        const next = getDraft();
        setDraft({ ...next, moved: { ...next.moved, [target]: coordinates } });
        setUi({ ...getUi(), moving: null });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      map.cancelCapture();
    };
  }, [map, ui.moving]);

  // The map is a projection of the store-under-the-draft; the frame redraws it on a store change, this keeps it
  // current while the draft or the selection moves.
  useEffect(() => {
    module.draw?.(map, data);
  }, [map, data, draft, ui]);

  if (ui.mode === null) return null;

  const hint = ui.mode === "reconnect" ? RECONNECT_HINT[ui.stage] : MODE_HINT[ui.mode];

  return (
    <div className="pointer-events-auto flex max-h-full max-w-xs flex-col gap-2 overflow-auto rounded-lg border border-border bg-card/95 p-4 shadow-sm">
      <h3 className="shrink-0 text-base font-semibold">{t(MODE_LABEL[ui.mode])}</h3>
      <p className="shrink-0 text-sm text-muted-foreground">{t(hint)}</p>

      {ui.mode === "reconnect" && ui.chosen.length > 0 && (
        <p className="shrink-0 text-sm">
          {t("modelBuilder.grid-editor.chosen", "{{count}} building(s) selected", { count: ui.chosen.length })}
        </p>
      )}
      {ui.mode === "reconnect" && ui.target !== null && (
        <p className="shrink-0 text-sm">{name(ui.target)}</p>
      )}

      <button
        type="button"
        onClick={() => setUi(EMPTY_UI)}
        className="shrink-0 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted"
      >
        {t("modelBuilder.grid-editor.mode.stop", "Stop")}
      </button>

      <button
        type="button"
        onClick={() => overlay.open()}
        className="shrink-0 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted"
      >
        {t("modelBuilder.grid-editor.reviewEdits", "Review edits")}
      </button>
    </div>
  );
};

/** A mode button; the armed one is filled. */
const ModeButton: FC<{ label: string; active: boolean; onClick: () => void }> = ({ label, active, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={
      active
        ? "rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
        : "rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted"
    }
  >
    {label}
  </button>
);

/** A labelled count of one grid collection. */
const Count: FC<{ label: string; value: number }> = ({ label, value }) => (
  <div className="flex items-baseline justify-between gap-3">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="text-sm font-medium tabular-nums">{value}</dd>
  </div>
);

/** The sidebar: the mode picker, the reconnect target, the add size, and discard/review. */
const SidebarRegion: FC<{ data: Readonly<ModelData>; overlay: OverlayControl }> = ({ data, overlay }) => {
  const { t } = useTranslation();
  const ui = useUi();
  const draft = useDraft();
  const pending = editCount(draft);
  const name = useTransformerName();

  // Leaving the step forgets what was collected. The sidebar is mounted for the whole step, so its unmount is the
  // step ending — clearing here (not on mount) is what keeps the overlay's own mount from wiping the edits.
  useEffect(
    () => () => {
      resetDraft();
      resetUi();
    },
    [],
  );

  const modes: Mode[] = ["reconnect", "move", "add", "remove"];

  return (
    <div className="flex h-full flex-col gap-4 overflow-auto">
      <div className="shrink-0">
        <h3 className="text-base font-semibold">{t("modelBuilder.grid-editor.title")}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{t("modelBuilder.grid-editor.description")}</p>
      </div>

      <div className="shrink-0 space-y-2">
        <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {t("modelBuilder.grid-editor.mode.heading", "Edit")}
        </div>
        <div className="flex flex-wrap gap-2">
          {modes.map((mode) => (
            <ModeButton
              key={mode}
              label={t(MODE_LABEL[mode])}
              active={ui.mode === mode}
              onClick={() => setUi({ ...EMPTY_UI, kva: ui.kva, mode: ui.mode === mode ? null : mode })}
            />
          ))}
        </div>
        {ui.mode !== null && <p className="text-sm text-muted-foreground">{t(MODE_HINT[ui.mode])}</p>}
      </div>

      {ui.mode === "reconnect" && (
        <div className="shrink-0 space-y-2">
          <p className="text-sm text-muted-foreground">{t(RECONNECT_HINT[ui.stage])}</p>
          {ui.stage === "buildings" ? (
            <>
              <p className="text-sm">
                {t("modelBuilder.grid-editor.chosen", "{{count}} building(s) selected", { count: ui.chosen.length })}
              </p>
              <button
                type="button"
                disabled={ui.chosen.length === 0}
                onClick={() => setUi({ ...ui, stage: "transformer" })}
                className="w-full rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t("modelBuilder.grid-editor.reconnect.continue", "Continue")}
              </button>
            </>
          ) : (
            <div className="space-y-2">
              {ui.target !== null && <p className="text-sm">{name(ui.target)}</p>}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setUi({ ...ui, stage: "buildings", target: null })}
                  className="flex-1 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted"
                >
                  {t("modelBuilder.grid-editor.reconnect.back", "Back")}
                </button>
                <button
                  type="button"
                  disabled={ui.target === null}
                  onClick={() => {
                    const target = ui.target;
                    if (target === null) return;
                    const assignments = { ...draft.assignments };
                    for (const osm of ui.chosen) assignments[osm] = target;
                    setDraft({ ...draft, assignments });
                    setUi({ ...ui, chosen: [], target: null, stage: "buildings" });
                  }}
                  className="flex-1 rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {t("modelBuilder.grid-editor.reconnect.apply", "Connect")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {ui.mode === "add" && (
        <div className="shrink-0 space-y-2">
          <label className="text-sm text-muted-foreground" htmlFor="grid-editor-kva">
            {t("modelBuilder.grid-editor.kva", "Transformer size")}
          </label>
          <select
            id="grid-editor-kva"
            value={ui.kva}
            onChange={(event) => setUi({ ...ui, kva: Number(event.target.value) })}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
          >
            {KVA_OPTIONS.map((kva) => (
              <option key={kva} value={kva}>
                {t("modelBuilder.grid-editor.kvaUnit", "{{kva}} kVA", { kva })}
              </option>
            ))}
          </select>
        </div>
      )}

      <dl className="space-y-2">
        <Count
          label={t("modelBuilder.grid-editor.buildings", "buildings")}
          value={data.buildings?.features.length ?? 0}
        />
        <Count
          label={t("modelBuilder.grid-editor.transformers", "transformers")}
          value={data.transformers?.features.length ?? 0}
        />
      </dl>

      <div className="mt-auto flex shrink-0 flex-col gap-2 border-t border-border pt-3">
        <p className="text-sm text-muted-foreground">
          {pending > 0
            ? t("modelBuilder.grid-editor.unit", "{{count}} edit(s), not yet committed", { count: pending })
            : t("modelBuilder.grid-editor.idle", "The grid is as generated. Continue to keep it.")}
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => overlay.open()}
            className="flex-1 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted"
          >
            {t("modelBuilder.grid-editor.reviewEdits", "Review edits")}
          </button>
          <button
            type="button"
            disabled={pending === 0 && ui.mode === null}
            onClick={() => {
              resetDraft();
              resetUi();
            }}
            className="flex-1 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t("modelBuilder.grid-editor.reset", "Discard")}
          </button>
        </div>
      </div>
    </div>
  );
};

/** The `bottom` strip: the counts, and how many edits are waiting for the frame's Continue. */
const BottomRegion: FC<{ data: Readonly<ModelData> }> = ({ data }) => {
  const { t } = useTranslation();
  const pending = editCount(useDraft());
  const ui = useUi();

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      <span className="flex items-baseline gap-1.5">
        <span className="font-mono text-xs text-muted-foreground">
          {t("modelBuilder.grid-editor.buildings", "buildings")}
        </span>
        <span className="text-foreground">{data.buildings?.features.length ?? 0}</span>
      </span>
      <span className="flex items-baseline gap-1.5">
        <span className="font-mono text-xs text-muted-foreground">
          {t("modelBuilder.grid-editor.transformers", "transformers")}
        </span>
        <span className="text-foreground">{data.transformers?.features.length ?? 0}</span>
      </span>
      <span className="text-muted-foreground">
        {ui.mode !== null
          ? t(MODE_HINT[ui.mode])
          : pending > 0
            ? t("modelBuilder.grid-editor.unit", "{{count}} edit(s), not yet committed", { count: pending })
            : t("modelBuilder.grid-editor.none", "No edits yet.")}
      </span>
    </div>
  );
};

/** The overlay: every collected edit, listed, with the frame's Continue as the commit. */
const OverlayRegion: FC<{ data: Readonly<ModelData>; overlay: OverlayControl }> = ({ data, overlay }) => {
  const { t } = useTranslation();
  const draft = useDraft();
  const name = useTransformerName();

  const kvaOf = (id: number): number | null =>
    transformerList(data).find((item) => item.id === id)?.kva ?? null;

  const lines: string[] = [
    ...Object.entries(draft.assignments).map(([osm, target]) =>
      t("modelBuilder.grid-editor.review.assign", "Building {{osm}} → {{target}}", { osm, target: name(target) }),
    ),
    ...Object.entries(draft.moved).map(([id]) =>
      t("modelBuilder.grid-editor.review.move", "{{name}} moved", { name: name(Number(id)) }),
    ),
    ...draft.added.map((seed) =>
      t("modelBuilder.grid-editor.review.add", "{{name}} added — {{kva}} kVA", {
        name: name(seed.gridResultId),
        kva: seed.kva,
      }),
    ),
    ...draft.removed.map((id) => {
      const kva = kvaOf(id);
      return t("modelBuilder.grid-editor.review.remove", "{{name}} removed{{kva}}", {
        name: name(id),
        kva: kva === null ? "" : ` (${t("modelBuilder.grid-editor.kvaUnit", "{{kva}} kVA", { kva })})`,
      });
    }),
  ];

  return (
    <div className="flex h-full flex-col gap-4 overflow-auto">
      <div className="flex shrink-0 items-start justify-between gap-4">
        <div>
          <h3 className="text-lg font-semibold">{t("modelBuilder.grid-editor.overlay.title", "Adjust the grid")}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("modelBuilder.grid-editor.overlay.hint", "Reconnect buildings, move, add or remove transformers.")}
          </p>
        </div>
        <button
          type="button"
          onClick={() => overlay.close()}
          className="shrink-0 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted"
        >
          {t("modelBuilder.grid-editor.overlay.close", "Close")}
        </button>
      </div>

      {lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("modelBuilder.grid-editor.none", "No edits yet.")}</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {lines.map((line) => (
            <li key={line} className="border-b border-border/60 pb-1">
              {line}
            </li>
          ))}
        </ul>
      )}

      <p className="shrink-0 border-t border-border pt-3 text-xs text-muted-foreground">
        {t("modelBuilder.grid-editor.overlay.shellHint", "Press Continue to commit these edits to the grid.")}
      </p>
    </div>
  );
};

const Component: FC<ModuleViewProps> = ({ region, data, map, overlay, nodeId }) => {
  // A step change drops what was collected here — this node's edits never leak onto another's. Keyed on a real
  // CHANGE, not the mount: the frame mounts a region only when it is shown (the overlay mounts on open), so a
  // mount-time reset would wipe the edits the moment the user asks to review them.
  const lastNode = useRef(nodeId);
  useEffect(() => {
    if (lastNode.current === nodeId) return;
    lastNode.current = nodeId;
    resetDraft();
    resetUi();
  }, [nodeId]);

  if (region === "map" && map !== undefined && overlay !== undefined) {
    return <MapRegion map={map} data={data} overlay={overlay} />;
  }
  if (region === "sidebar" && overlay !== undefined) {
    return <SidebarRegion data={data} overlay={overlay} />;
  }
  if (region === "bottom") {
    return <BottomRegion data={data} />;
  }
  if (region === "overlay" && overlay !== undefined) {
    return <OverlayRegion data={data} overlay={overlay} />;
  }
  return null;
};

const builderModule: BuilderModule = {
  module,
  Component,
  // The grid the module edits in isolation: the required pair, one building on one transformer.
  mock: {
    buildings: {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { osm_id: "b1", grid_result_id: 10 },
          geometry: {
            type: "Polygon",
            coordinates: [[[8.6, 49.4], [8.61, 49.4], [8.61, 49.41], [8.6, 49.4]]],
          },
        },
      ],
    },
    transformers: {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { grid_result_id: 10, rated_power_kva: 400 },
          geometry: { type: "Point", coordinates: [8.605, 49.405] },
        },
      ],
    },
  },
};

export default builderModule;
