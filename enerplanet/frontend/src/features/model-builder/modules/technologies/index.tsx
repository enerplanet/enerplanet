/**
 * The `technologies` module — what each building is heated and supplied by.
 *
 * The one step with no fetch: assignments are written onto the building's feature. An interactive node — the
 * user assigns a type to every building (`source: "user"`), or the expected-fit autoresolve fills heat
 * (`source: "estimated"`). One heat supply per building. The catalogue is an injected slot.
 *
 * The gestures COLLECT and commit nothing: the FRAME's continue (the shell's `ContinueButton`) is the step's one
 * commit, and it calls `run`, which knows nothing about this component. So what the panel collected lives OUTSIDE
 * React (`held` below), and the panel publishes its readiness for that press on the shared channel
 * (`core/readiness.ts`) — the store cannot answer it, because it holds nothing until the press.
 */

import { useEffect, useSyncExternalStore } from "react";
import {
  clearContinueReady,
  defineModule,
  setContinueReady,
  type BuilderModule,
  type ModelData,
  type ModuleViewProps,
  type TechAssignment,
  type ValidationIssue,
} from "@model-builder/core";
import { useTranslation } from "@spatialhub/i18n";
import {
  defaultProduct,
  expectedFitTech,
  HEAT_SUPPLY_TYPES,
  productType,
  productsOfType,
  useCatalogue,
  vectorsOfType,
} from "./catalogue";

/** The setting the autoresolve toggle writes, on the module's behalf. Absent means ON — see `buildFor`. */
const AUTORESOLVE = "autoresolve";

/** The module's own model: what its controls collected, and the node they were collected for. It lives here, not
 *  in the component, because `run()` is called by the FRAME's continue, which cannot see this component's state. */
const held: { nodeId: string | null; types: string[]; autoresolve: boolean | null } = {
  nodeId: null,
  types: [],
  autoresolve: null,
};

/** Listeners for `held` — the pair the sidebar reads it through, so a gesture re-renders the panel. */
const listeners = new Set<() => void>();
let version = 0;

function announce(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

/** Subscribe to the draft. The shape `useSyncExternalStore` wants, mirroring `core/readiness.ts`. */
export function subscribeHeld(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A change token for `useSyncExternalStore` — the snapshot that says "read the draft again". */
export function heldVersion(): number {
  return version;
}

/** Collect `type` as the module's one chosen type for `nodeId`. A new pick replaces the last (`noSelectionHint`:
 *  "one technology per type is applied to every building"), so the panel shows one highlight at a time. */
export function holdType(nodeId: string, type: string): void {
  if (held.nodeId !== nodeId) {
    held.nodeId = nodeId;
    held.autoresolve = null;
  }
  held.types = [type];
  announce();
}

/** Collect the autoresolve toggle for `nodeId`, dropping anything held for a different node. */
export function holdAutoresolve(nodeId: string, on: boolean): void {
  if (held.nodeId !== nodeId) {
    held.nodeId = nodeId;
    held.types = [];
  }
  held.autoresolve = on;
  announce();
}

/** Drop anything collected and bind the draft to `nodeId` — a node change collects nothing, and nothing collected
 *  on one node may reach another. */
function clearHeld(nodeId: string): void {
  held.nodeId = nodeId;
  held.types = [];
  held.autoresolve = null;
  announce();
}

/** Take what is held and leave nothing behind. */
function takeHeld(): { types: string[]; autoresolve: boolean | null } {
  const values = { types: held.types, autoresolve: held.autoresolve };
  held.types = [];
  held.autoresolve = null;
  held.nodeId = null;
  announce();
  return values;
}

/** The building's id — how every vector's params and assignments are keyed. */
export function osmIdOf(feature: GeoJSON.Feature): string | undefined {
  const id = feature.properties?.osm_id ?? feature.id;
  if (typeof id === "number") return String(id);
  return typeof id === "string" && id.trim().length > 0 ? id : undefined;
}

/** A string from a feature property, or undefined. */
function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/** Does this building already have a heat supply? */
export function hasHeatSupply(assignments: readonly TechAssignment[] | undefined): boolean {
  return (assignments ?? []).some((assignment) => HEAT_SUPPLY_TYPES.includes(assignment.techId));
}

/** Add an assignment, honouring the one-heat-per-building rule; a repeat or a second heat supply is a no-op. */
export function assign(
  existing: readonly TechAssignment[] | undefined,
  next: TechAssignment,
): TechAssignment[] {
  const current = [...(existing ?? [])];
  if (current.some((assignment) => assignment.techId === next.techId)) return current;
  if (HEAT_SUPPLY_TYPES.includes(next.techId) && hasHeatSupply(current)) return current;
  return [...current, next];
}

/** What this module stands behind: every building with heat demand has a heat supply. */
export function issuesFor(projection: Readonly<ModelData>): ValidationIssue[] {
  const buildings = projection.buildings;
  const heat = projection.buildingParams?.heat;
  if (buildings === undefined || heat === undefined) return [];

  const wanted = buildings.features.filter((feature) => {
    const id = osmIdOf(feature);
    if (id === undefined) return false;
    return (heat[id]?.yearlyKwh ?? 0) > 0 && !hasHeatSupply(projection.technologies?.[id]);
  });

  if (wanted.length === 0) return [];
  return [{ port: "technologies", message: `${wanted.length} building(s) have heat demand but no supply.` }];
}

/** Apply each collected type to every building — the "assign to all" gesture. */
function applyToAll(
  buildings: GeoJSON.FeatureCollection,
  types: readonly string[],
  next: Record<string, TechAssignment[]>,
): void {
  for (const type of types) {
    const vectors = vectorsOfType(type);
    if (vectors === undefined) continue;
    for (const feature of buildings.features) {
      const osmId = osmIdOf(feature);
      if (osmId === undefined) continue;
      next[osmId] = assign(next[osmId], { techId: type, ...vectors, source: "user" });
    }
  }
}

/** The expected-fit pass: heat for every building that has demand and nothing supplying it. */
function autoresolveHeat(
  buildings: GeoJSON.FeatureCollection,
  params: Readonly<ModelData>["buildingParams"],
  next: Record<string, TechAssignment[]>,
): void {
  for (const feature of buildings.features) {
    const osmId = osmIdOf(feature);
    if (osmId === undefined || hasHeatSupply(next[osmId])) continue;

    const fit = expectedFitTech(fClassOf(params, osmId, feature), params?.heat?.[osmId]?.yearlyKwh);
    if (fit === undefined) continue;

    const vectors = vectorsOfType(fit.techId);
    if (vectors === undefined) continue;
    next[osmId] = assign(next[osmId], { techId: fit.techId, ...vectors, source: "estimated" });
  }
}

/** What the assignments would become if the draft were committed — the pending model readiness is judged against.
 *  Built the same way `run` builds its commit (the same collected type and autoresolve), so the frame's continue
 *  turns green exactly when a press would resolve the step, even though the store holds nothing until then. */
function projectedTechnologies(data: Readonly<ModelData>): Record<string, TechAssignment[]> {
  const next: Record<string, TechAssignment[]> = { ...(data.technologies ?? {}) };
  const buildings = data.buildings;
  if (buildings === undefined) return next;
  applyToAll(buildings, held.types, next);
  // ON unless it has been turned OFF: supplying every building that has heat demand is what this step is for, so
  // the expected-fit pass is the default rather than an opt-in. An explicit `false` (this toggle, committed) still
  // wins.
  if ((held.autoresolve ?? data.advancedParams?.[AUTORESOLVE]) !== false) {
    autoresolveHeat(buildings, data.buildingParams, next);
  }
  return next;
}

/** The module's own surface, re-exported so a host installs a source through the module's entry point. */
export { setCatalogueSource } from "./catalogue";

const module = defineModule({
  id: "technologies",
  name: "Technologies",

  // The grid (assignments hang off its buildings and transformers), the demand it resolves, and the settings port the toggle writes.
  params: [
    { port: "buildings", required: true },
    { port: "transformers", required: true },
    { port: "buildingParams", required: true },
    { port: "technologies" },
    { port: "advancedParams" },
  ],
  produces: ["technologies", "advancedParams"],

  // Both edges are real: a new grid or transformer assignment means these technologies were chosen for a network that no longer exists.
  affect: { buildings: ["technologies"], buildingParams: ["technologies"] },

  layout: ["sidebar"],

  run: (ctx) => {
    const collected = takeHeld();
    const buildings = ctx.read("buildings");
    const params = ctx.read("buildingParams");
    const advanced = ctx.read("advancedParams");
    const current = ctx.read("technologies") ?? {};

    if (buildings === undefined || params === undefined) return; // the flow gate keeps this from happening

    const next: Record<string, TechAssignment[]> = { ...current };

    // 1. What the user asked for, then 2. the expected-fit fill.
    applyToAll(buildings, collected.types, next);

    const autoresolve = (collected.autoresolve ?? advanced?.[AUTORESOLVE]) !== false;
    if (autoresolve === true) autoresolveHeat(buildings, params, next);

    // The toggle is a setting, so it lives in the settings port — read above, so this rewrite is licensed.
    const settings =
      collected.autoresolve === null
        ? advanced
        : { ...(advanced ?? {}), [AUTORESOLVE]: collected.autoresolve };

    ctx.commit({
      technologies: next,
      ...(settings === undefined ? {} : { advancedParams: settings }),
    });
  },

  validate: (ctx) => issuesFor(ctx.store),
});

/** The class a building's demand was estimated from — what the expected-fit table is keyed on. */
function fClassOf(
  params: Readonly<ModelData>["buildingParams"],
  osmId: string,
  feature: GeoJSON.Feature,
): string | undefined {
  return params?.electricity?.[osmId]?.fClass ?? stringOf(feature.properties?.building_type);
}

/** One catalogue type: what it converts, and the button that applies it to every building. */
const TypeRow: React.FC<{
  alias: string;
  vectors: ReturnType<typeof vectorsOfType>;
  assignLabel: string;
  /** This type is the one collected for the whole grid, waiting on the module's Continue. */
  selected: boolean;
  onAssign: () => void;
}> = ({ alias, vectors, assignLabel, selected, onAssign }) => (
  <li className="flex items-center justify-between gap-3">
    <span className="min-w-0">
      <span className="block truncate text-sm">{alias}</span>
      {vectors !== undefined && (
        <span className="block font-mono text-[0.65rem] text-muted-foreground">
          {vectors.inputVector === undefined
            ? vectors.outputVector
            : `${vectors.inputVector} → ${vectors.outputVector}`}
        </span>
      )}
    </span>
    <button
      type="button"
      onClick={onAssign}
      aria-pressed={selected}
      className={`shrink-0 rounded-lg border px-2 py-1 text-xs hover:bg-muted ${
        selected ? "border-primary bg-primary/10 font-medium" : "border-border"
      }`}
    >
      {assignLabel}
    </button>
  </li>
);

const Component: React.FC<ModuleViewProps> = ({ region, data, nodeId }) => {
  const { t } = useTranslation();
  const { products, failed } = useCatalogue();
  // The draft is `held`, above: a gesture writes it there (not into a `useState` the frame's continue could never
  // read), and this subscription is what re-renders the panel when it moves.
  useSyncExternalStore(subscribeHeld, heldVersion);

  // A node change drops what was collected; nothing collected on one node may reach another.
  useEffect(() => {
    clearHeld(nodeId);
  }, [nodeId]);

  const assigned = Object.values(data.technologies ?? {}).reduce(
    (total, list) => total + (list.length > 0 ? 1 : 0),
    0,
  );
  const total = data.buildings?.features.length ?? 0;
  // On screen: what was collected here, or what the model holds. The draft is bound to this node, so a leftover
  // from a different node cannot show through before the effect above has run.
  const selectedType = held.nodeId === nodeId ? held.types[0] : undefined;
  const typedAutoresolve = held.nodeId === nodeId ? held.autoresolve : null;
  const autoresolve = (typedAutoresolve ?? data.advancedParams?.[AUTORESOLVE]) !== false;

  // The types the catalogue actually has products for, in a stable order.
  const types = Array.from(new Set(products.map(productType))).sort();

  /** One click: *collect* this type for the whole grid. The frame's continue is what commits it. */
  const assignEverywhere = (type: string): void => {
    holdType(nodeId, type);
  };

  const toggleAutoresolve = (): void => {
    holdAutoresolve(nodeId, !autoresolve);
  };

  // Readiness: whether a press would leave the step finished. Judged against the PENDING model — the store with
  // the collected type and toggle laid over it — because the store holds nothing until the press, so a verdict
  // over it could never turn green. Published from the SIDEBAR instance only, keyed on primitives so a re-render
  // cannot loop.
  const pending: Readonly<ModelData> = { ...data, technologies: projectedTechnologies(data) };
  const waiting = issuesFor(pending)[0]?.message;
  const ready = waiting === undefined;

  useEffect(() => {
    if (region !== "sidebar") return undefined;
    setContinueReady(nodeId, ready ? { ready: true } : { ready: false, ...(waiting === undefined ? {} : { waiting }) });
    return () => clearContinueReady(nodeId);
  }, [region, nodeId, ready, waiting]);

  return (
    <div className="flex h-full flex-col gap-4 overflow-auto">
      <div className="shrink-0">
        <h3 className="text-base font-semibold">{t("modelBuilder.technologies.title")}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{t("modelBuilder.technologies.description")}</p>
      </div>

      <p className="shrink-0 text-sm">
        {t("modelBuilder.technologies.assigned", "{{assigned}} of {{total}} buildings", {
          assigned,
          total,
        })}
      </p>

      <label className="flex shrink-0 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={autoresolve}
          onChange={toggleAutoresolve}
          className="h-4 w-4"
        />
        {t("modelBuilder.technologies.autoresolve")}
      </label>
      <p className="shrink-0 text-xs text-muted-foreground">{t("modelBuilder.technologies.autoresolveHint")}</p>

      <div className="flex min-h-0 flex-1 flex-col gap-2 border-t border-border pt-3">
        <h4 className="shrink-0 text-sm font-medium">{t("modelBuilder.technologies.assign")}</h4>

        {types.length === 0 ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            {failed ? t("modelBuilder.technologies.unavailable") : t("modelBuilder.technologies.loading")}
          </p>
        ) : (
          <ul className="min-h-0 space-y-1 overflow-auto">
            {types.map((type) => (
              <TypeRow
                key={type}
                alias={defaultProduct(productsOfType(products, type), type)?.alias ?? type}
                vectors={vectorsOfType(type)}
                assignLabel={t("modelBuilder.technologies.assignAll")}
                selected={selectedType === type}
                onAssign={() => assignEverywhere(type)}
              />
            ))}
          </ul>
        )}
      </div>

      {/* No button: the gestures above collect into the draft, and the frame's continue is the step's one commit. */}

      <p className="shrink-0 border-t border-border pt-3 text-xs text-muted-foreground">
        {t("modelBuilder.technologies.noSelectionHint")}
      </p>
    </div>
  );
};

const builderModule: BuilderModule = {
  module,
  Component,
  // The test data: a grid, a demand figure with heat, and the settings the module writes.
  mock: {
    buildings: {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { osm_id: "b1", building_type: "residential", area_m2: 120 },
          geometry: { type: "Point", coordinates: [8.6, 49.4] },
        },
      ],
    },
    transformers: { type: "FeatureCollection", features: [] },
    buildingParams: {
      electricity: { b1: { fClass: "residential", yearlyKwh: 12_000, peakKw: 4 } },
      heat: { b1: { fClass: "residential", yearlyKwh: 10_800, peakKw: 0 } },
    },
  },
};

export default builderModule;
