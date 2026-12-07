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
 *    which is what the power-flow topology reads, but the low-voltage cable polylines are left as generated — a
 *    client cannot road-route them the way pylovo does.
 *  - **Reads and writes the SAME ports** as `grid-generation` (a *transformer* step, not an independent re-maker):
 *    the frame draws every placed module in flow order, so placed after the generator this module's `draw` wins.
 *
 * Regions: `map`, `sidebar`, `bottom`, `overlay`.
 */

import { useSyncExternalStore, type FC } from "react";
import {
  defineModule,
  LAYERS,
  setFeatures,
  type BuilderModule,
  type LayerExtrusion,
  type ModelData,
  type ModuleViewProps,
} from "@model-builder/core";
import { useTranslation } from "@spatialhub/i18n";

/** A transformer the user adds. `gridResultId` is negative: a client-made id cannot clash with the positive ids
 *  pylovo assigns, and it is stable across a re-render. */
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
const listeners = new Set<() => void>();

function announce(): void {
  for (const listener of [...listeners]) listener();
}

/** The draft as it stands — read by `draw`, the regions and `run()`. */
export function getDraft(): Draft {
  return draft;
}

/** Replace the draft (a gesture collects into a new one) and wake every region. */
export function setDraft(next: Draft): void {
  draft = next;
  announce();
}

/** Forget the edits — what `run()` does once they are committed. */
export function resetDraft(): void {
  if (!hasEdits(draft)) return;
  draft = EMPTY_DRAFT;
  announce();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The draft, subscribed — so a region repaints when an edit is collected. */
export function useDraft(): Draft {
  return useSyncExternalStore(subscribe, getDraft, getDraft);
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

/** A feature's position as a single point — a Point as itself, a polygon as its bounding-box centre. */
export function pointOf(geometry: GeoJSON.Geometry | null | undefined): [number, number] | null {
  if (geometry === null || geometry === undefined) return null;
  if (geometry.type === "Point") return geometry.coordinates as [number, number];
  if (geometry.type === "Polygon") return ringCentre(geometry.coordinates[0]);
  if (geometry.type === "MultiPolygon") return ringCentre(geometry.coordinates[0]?.[0]);
  return null;
}

function ringCentre(ring: readonly (readonly number[])[] | undefined): [number, number] | null {
  if (ring === undefined || ring.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [x, y] of ring) {
    if (typeof x !== "number" || typeof y !== "number") continue;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX)) return null;
  return [(minX + maxX) / 2, (minY + maxY) / 2];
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

/** The buildings in play stand up in the highlight blue, as they do in `grid-generation`. */
const BUILDINGS_EXTRUSION: LayerExtrusion = { fallback: 8, color: "#3b82f6" };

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

  // The catalogue layers the grid lives on. The LAST module to draw them in flow order wins — this one, when it
  // is placed after `grid-generation`.
  layers: [{ id: LAYERS.buildings }, { id: LAYERS.cables }, { id: LAYERS.transformers }],
  interactive: LAYERS.transformers,

  // A projection of the store-under-the-draft: the adjusted grid, so the map shows the edits as they are made.
  draw: (map, data) => {
    const effective = applyDraft(data, draft);
    setFeatures(map, LAYERS.buildings, effective.buildings, { extrusion: BUILDINGS_EXTRUSION });
    setFeatures(map, LAYERS.cables, data.lines);
    setFeatures(map, LAYERS.transformers, effective.transformers);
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
  },

  validate: () => [],
});

/** A labelled count of one grid collection. */
const Count: FC<{ label: string; value: number }> = ({ label, value }) => (
  <div className="flex items-baseline justify-between gap-3">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="text-sm font-medium tabular-nums">{value}</dd>
  </div>
);

const Component: FC<ModuleViewProps> = ({ region, data }) => {
  const { t } = useTranslation();
  const pending = editCount(useDraft());

  const buildings = data.buildings?.features.length ?? 0;
  const transformers = data.transformers?.features.length ?? 0;
  const unit = t("modelBuilder.grid-editor.unit", "{{count}} edit(s), not yet committed", { count: pending });

  if (region === "bottom") {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="flex items-baseline gap-1.5">
          <span className="font-mono text-xs text-muted-foreground">{t("modelBuilder.grid-editor.buildings", "buildings")}</span>
          <span className="text-foreground">{buildings}</span>
        </span>
        <span className="flex items-baseline gap-1.5">
          <span className="font-mono text-xs text-muted-foreground">{t("modelBuilder.grid-editor.transformers", "transformers")}</span>
          <span className="text-foreground">{transformers}</span>
        </span>
        <span className="text-muted-foreground">
          {pending > 0 ? unit : t("modelBuilder.grid-editor.none", "No edits yet.")}
        </span>
      </div>
    );
  }

  if (region === "map") {
    return (
      <div className="pointer-events-auto flex max-h-full max-w-xs flex-col gap-2 overflow-auto rounded-lg border border-border bg-card/95 p-4 shadow-sm">
        <h3 className="shrink-0 text-base font-semibold">{t("modelBuilder.grid-editor.map.title", "Adjust the grid")}</h3>
        <ul className="shrink-0 space-y-1 text-sm">
          <li className="flex items-baseline justify-between gap-4">
            <span className="text-muted-foreground">{t("modelBuilder.grid-editor.buildings", "buildings")}</span>
            <span>{buildings}</span>
          </li>
          <li className="flex items-baseline justify-between gap-4">
            <span className="text-muted-foreground">{t("modelBuilder.grid-editor.transformers", "transformers")}</span>
            <span>{transformers}</span>
          </li>
        </ul>
      </div>
    );
  }

  if (region === "overlay") {
    return (
      <div className="flex h-full flex-col gap-4 overflow-auto">
        <div>
          <h3 className="text-lg font-semibold">{t("modelBuilder.grid-editor.overlay.title", "Adjust the grid")}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("modelBuilder.grid-editor.overlay.hint", "Reconnect buildings, move, add or remove transformers.")}
          </p>
        </div>
        <dl className="space-y-2">
          <Count label={t("modelBuilder.grid-editor.buildings", "buildings")} value={buildings} />
          <Count label={t("modelBuilder.grid-editor.transformers", "transformers")} value={transformers} />
        </dl>
      </div>
    );
  }

  // ── sidebar: the summary. The editing tools arrive with the map interactions.
  return (
    <div className="flex h-full flex-col gap-4 overflow-auto">
      <div className="shrink-0">
        <h3 className="text-base font-semibold">{t("modelBuilder.grid-editor.title")}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{t("modelBuilder.grid-editor.description")}</p>
      </div>

      <dl className="space-y-2">
        <Count label={t("modelBuilder.grid-editor.buildings", "buildings")} value={buildings} />
        <Count label={t("modelBuilder.grid-editor.transformers", "transformers")} value={transformers} />
      </dl>

      <p className="shrink-0 text-sm text-muted-foreground">
        {pending > 0 ? unit : t("modelBuilder.grid-editor.idle", "The grid is as generated. Continue to keep it.")}
      </p>
    </div>
  );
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
