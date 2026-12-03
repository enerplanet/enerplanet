/**
 * The `technologies` module — what each building is heated and supplied by.
 *
 * The one step with no fetch: assignments are written onto the building's feature. An interactive node — the
 * user assigns a type to every building at once (`source: "user"`), edits ONE building from the sidebar slot the
 * map click fills, or lets the expected-fit autoresolve fill heat (`source: "estimated"`). One heat supply per
 * building. The catalogue is an injected slot.
 *
 * Heat is the one thing this step owns that another step also owns: removing a building's last heat supply means
 * "this building has no heating" — a DEMAND statement. `building-demand` REPLACES the whole heat map on every
 * run, so a bare zero would be wiped; the module therefore writes the zero into `buildingParams` AND keeps a
 * ledger (`demandOverrides`: the producer's `base` and our `overwrite`) so it can re-apply after a demand change
 * and reverse on demand (the Reset heat button).
 *
 * The gestures COLLECT and commit nothing: the FRAME's continue (the shell's `ContinueButton`) is the step's one
 * commit, and it calls `run`, which knows nothing about this component. So what the panel collected lives OUTSIDE
 * React (`held` below), and the panel publishes its readiness for that press on the shared channel
 * (`core/readiness.ts`) — the store cannot answer it, because it holds nothing until the press.
 */

import { useEffect, useState, useSyncExternalStore, type FC } from "react";
import {
  clearContinueReady,
  defineModule,
  LAYERS,
  setContinueReady,
  setFeatures,
  type BuilderModule,
  type BuildingParams,
  type DemandOverride,
  type MapClick,
  type MapService,
  type ModelData,
  type ModuleViewProps,
  type TechAssignment,
  type ValidationIssue,
} from "@model-builder/core";
import { useTranslation } from "@spatialhub/i18n";
import {
  catalogueState,
  defaultParams,
  defaultProduct,
  expectedFitTech,
  HEAT_SUPPLY_TYPES,
  productType,
  productsOfType,
  useCatalogue,
  vectorsOfType,
} from "./catalogue";

/** The setting the autoresolve toggle writes, on the module's behalf. Absent means ON — see `applyDraft`. */
const AUTORESOLVE = "autoresolve";

/** What the module collected, and the node it was collected for. It lives here, not in the component, because
 *  `run()` is called by the FRAME's continue, which cannot see this component's state. */
interface Draft {
  nodeId: string | null;
  /** The mass-assign types, each applied to every building ("Add all"); adding accumulates rather than replaces,
   *  so a heat chosen for all is not lost when another type is added to all afterwards. */
  bulkTypes: string[];
  /** The autoresolve toggle, or `null` when the user has not touched it. */
  autoresolve: boolean | null;
  /** The building the sidebar slot is showing (from the map click). */
  picked: string | null;
  /** Per-building additions, keyed by osm id. */
  adds: Map<string, string[]>;
  /** Per-building removals, keyed by osm id. */
  removes: Map<string, string[]>;
  /** Buildings whose heat (and its demand) the user is reversing — the Reset heat gesture. */
  resets: Set<string>;
}

/** A draft bound to one node holding nothing. */
function blankDraft(nodeId: string | null): Draft {
  return {
    nodeId,
    bulkTypes: [],
    autoresolve: null,
    picked: null,
    adds: new Map(),
    removes: new Map(),
    resets: new Set(),
  };
}

const held: Draft = blankDraft(null);

/** The draft a component for a node this one is NOT about should read: nothing. */
const EMPTY: Draft = blankDraft(null);

/** Listeners for `held` — the pair the sidebar reads it through, so a gesture re-renders the panel. */
const listeners = new Set<() => void>();
let version = 0;

function announce(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

/** Subscribe to the draft. The shape `useSyncExternalStore` wants, mirroring `core/readiness.ts`. */
function subscribeHeld(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A change token for `useSyncExternalStore` — the snapshot that says "read the draft again". */
function heldVersion(): number {
  return version;
}

/** Drop everything and rebind to `nodeId` — nothing collected on one node may reach another (the module is
 *  placed twice with the variant block). */
function rebind(nodeId: string | null): void {
  const blank = blankDraft(nodeId);
  held.nodeId = blank.nodeId;
  held.bulkTypes = blank.bulkTypes;
  held.autoresolve = blank.autoresolve;
  held.picked = blank.picked;
  held.adds = blank.adds;
  held.removes = blank.removes;
  held.resets = blank.resets;
}

/** Bind the draft to `nodeId`, dropping anything collected for another node. */
function bindTo(nodeId: string): void {
  if (held.nodeId !== nodeId) rebind(nodeId);
}

/** Drop anything collected and bind the draft to `nodeId` — a node change collects nothing. */
function clearHeld(nodeId: string): void {
  rebind(nodeId);
  announce();
}

/** Take what is held and leave nothing behind. */
function takeHeld(): Draft {
  const snapshot: Draft = {
    nodeId: held.nodeId,
    bulkTypes: [...held.bulkTypes],
    autoresolve: held.autoresolve,
    picked: held.picked,
    adds: new Map(held.adds),
    removes: new Map(held.removes),
    resets: new Set(held.resets),
  };
  rebind(null);
  announce();
  return snapshot;
}

/** Collect `type` as a mass-assign for `nodeId` — the "Add all" gesture. Types accumulate: a later "Add all" adds
 *  to the earlier ones rather than replacing them. */
export function holdType(nodeId: string, type: string): void {
  bindTo(nodeId);
  if (!held.bulkTypes.includes(type)) held.bulkTypes = [...held.bulkTypes, type];
  announce();
}

/** Collect the autoresolve toggle for `nodeId`. */
export function holdAutoresolve(nodeId: string, on: boolean): void {
  bindTo(nodeId);
  held.autoresolve = on;
  announce();
}

/** Show `osmId` in the sidebar slot (or none, when the click missed). The map click is what fills it. */
export function pickBuilding(nodeId: string, osmId: string | null): void {
  bindTo(nodeId);
  held.picked = osmId;
  announce();
}

/** Add a technology to one building — a per-building gesture that wins over the bulk and the fill. */
export function addTechnology(nodeId: string, osmId: string, techId: string): void {
  bindTo(nodeId);
  const adds = held.adds.get(osmId) ?? [];
  if (!adds.includes(techId)) held.adds.set(osmId, [...adds, techId]);
  announce();
}

/** Remove a technology from one building. Removing its last heat supply makes the building heatless. */
export function removeTechnology(nodeId: string, osmId: string, techId: string): void {
  bindTo(nodeId);
  const removes = held.removes.get(osmId) ?? [];
  if (!removes.includes(techId)) held.removes.set(osmId, [...removes, techId]);
  announce();
}

/** Reverse a heatless building: bring its demand back and let the expected-fit resolve it. */
export function resetHeat(nodeId: string, osmId: string): void {
  bindTo(nodeId);
  held.removes.delete(osmId);
  held.resets.add(osmId);
  announce();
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

/** The id a clicked map feature is keyed by — `osm_id`, then the feature id. */
function clickedId(properties: Readonly<Record<string, unknown>>): string | null {
  const id = properties.osm_id ?? properties.id;
  if (typeof id === "number") return String(id);
  return typeof id === "string" && id.length > 0 ? id : null;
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

/** An assignment for `techId`, flagged with how it got there, or undefined for a type we cannot place. Follows the
 *  legacy: the assignment carries the catalogue product and its DEFAULT constraints, so the save writes a `techs`
 *  entry the backend reads and the building configurator can later adjust. */
function markFor(techId: string, source: TechAssignment["source"]): TechAssignment | undefined {
  const vectors = vectorsOfType(techId);
  if (vectors === undefined) return undefined;
  const product = defaultProduct(catalogueState().products, techId);
  const params: Record<string, unknown> =
    product === undefined ? { product: techId } : { product: product.key, ...defaultParams(product) };
  return { techId, ...vectors, source, params };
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

/** The class a building's demand was estimated from — what the expected-fit table is keyed on. */
function fClassOf(
  params: Readonly<ModelData>["buildingParams"],
  osmId: string,
  feature: GeoJSON.Feature,
): string | undefined {
  return params?.electricity?.[osmId]?.fClass ?? stringOf(feature.properties?.building_type);
}

/** The glyph layer's name: one chip per building, naming what it is supplied by. */
const GLYPH_LAYER = "building-technologies";

/** The chip drawn for each technology type — a canvas-rendered emoji, so nothing ships and no glyphs font is
 *  needed (MapLibre's own text lane renders emoji as tofu on the fonts host we can reach). */
const GLYPHS: Record<string, string> = {
  gas_boiler: "🔥",
  electric_boilers: "⚡",
  air_source_heat_pump: "♨️",
  ground_source_heat_pump: "🌡️",
  pv_supply: "☀️",
  battery_storage: "🔋",
  air_conditioner: "❄️",
};

/** Which assignment a building's chip shows when it holds several: the heat supply first (heat is what this step
 *  is for), the rest in a fixed order — so the same model always draws the same chip. */
const GLYPH_ORDER: readonly string[] = [
  "gas_boiler",
  "electric_boilers",
  "air_source_heat_pump",
  "ground_source_heat_pump",
  "pv_supply",
  "battery_storage",
  "air_conditioner",
];

/** The technologies a building shows, in the fixed order — every one with a glyph, heat first. Empty when the
 *  building holds nothing we can draw. */
function orderedGlyphs(assignments: readonly TechAssignment[] | undefined): string[] {
  const present = new Set(
    (assignments ?? []).map((assignment) => assignment.techId).filter((techId) => GLYPHS[techId] !== undefined),
  );
  const ordered = GLYPH_ORDER.filter((techId) => present.has(techId));
  for (const techId of present) if (!ordered.includes(techId)) ordered.push(techId);
  return ordered;
}

/** A representative point for a building — the centre of its bounding box, so a polygon places one chip. A symbol
 *  layer draws points only, and building footprints arrive as polygons. */
function representativePoint(geometry: GeoJSON.Geometry | undefined): [number, number] | undefined {
  if (geometry === undefined) return undefined;
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  let seen = false;
  const visit = (node: unknown): void => {
    if (!Array.isArray(node)) return;
    if (typeof node[0] === "number" && typeof node[1] === "number") {
      const [lon, lat] = node as [number, number];
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
      seen = true;
      return;
    }
    for (const child of node) visit(child);
  };
  visit((geometry as { coordinates?: unknown }).coordinates);
  return seen ? [(west + east) / 2, (south + north) / 2] : undefined;
}

/** The glyph layer's contents: one point per building carrying its chip key, and the glyph rows the chips draw. */
export interface GlyphLayer {
  features: GeoJSON.Feature[];
  glyphs: Record<string, readonly string[]>;
}

/** The glyph layer's contents: one point per building — its technologies drawn side by side — plus the glyph set
 *  the renderer rasterises. Pure; the `map` region draws it from the draft, so it is a projection, never a record. */
export function glyphLayer(data: Readonly<ModelData>): GlyphLayer {
  const features: GeoJSON.Feature[] = [];
  const glyphs: Record<string, readonly string[]> = {};

  for (const building of data.buildings?.features ?? []) {
    const id = osmIdOf(building);
    if (id === undefined) continue;
    const techs = orderedGlyphs(data.technologies?.[id]);
    if (techs.length === 0) continue;
    const point = representativePoint(building.geometry);
    if (point === undefined) continue;

    // One image per combination, keyed by the ordered technology ids; the chip draws the row it names.
    const key = techs.join("|");
    glyphs[key] = techs.map((techId) => GLYPHS[techId] as string);
    features.push({
      type: "Feature",
      properties: { icon: key },
      geometry: { type: "Point", coordinates: point },
    });
  }

  return { features, glyphs };
}

/** Whether two ledgers hold the same records. */
function sameOverrides(
  a: Readonly<Record<string, DemandOverride>>,
  b: Readonly<Record<string, DemandOverride>>,
): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(
    (key) => b[key] !== undefined && a[key].base === b[key].base && a[key].overwrite === b[key].overwrite,
  );
}

/** What the draft resolves to: the assignments, the demand it leaves behind, the ledger, and the settings. */
interface Applied {
  technologies: Record<string, TechAssignment[]>;
  buildingParams: ModelData["buildingParams"];
  demandOverrides: Record<string, DemandOverride>;
  advancedParams: ModelData["advancedParams"];
  /** Whether `buildingParams` differs from the store — so a no-op commit need not touch it. */
  heatChanged: boolean;
  /** Whether `demandOverrides` differs from the store. */
  overridesChanged: boolean;
}

/**
 * Lay the draft over the store. One pure function of `(data, draft)`, used by BOTH the FRAME's continue (which
 * commits it) and the sidebar (which judges readiness against it before the press), so they cannot disagree.
 *
 * Order matters, and `assign` decides it: the per-building gestures are applied LAST so they win over the bulk
 * and the expected-fit fill ("a per-building choice is never overwritten by a bulk one").
 */
function applyDraft(data: Readonly<ModelData>, draft: Draft): Applied {
  const buildings = data.buildings?.features ?? [];
  const storeHeat = data.buildingParams?.heat ?? {};
  const storeOverrides = data.demandOverrides ?? {};
  const autoresolveOn = (draft.autoresolve ?? data.advancedParams?.[AUTORESOLVE]) !== false;

  const technologies: Record<string, TechAssignment[]> = { ...(data.technologies ?? {}) };
  const heat: Record<string, BuildingParams> = { ...storeHeat };
  const demandOverrides: Record<string, DemandOverride> = {};
  let heatChanged = false;

  for (const feature of buildings) {
    const osmId = osmIdOf(feature);
    if (osmId === undefined) continue;

    const existing = storeOverrides[osmId];
    const currentDemand = storeHeat[osmId]?.yearlyKwh ?? 0;
    const reset = draft.resets.has(osmId);
    // What building-demand last wrote: refreshed when the store no longer holds our overwrite (it recomputed).
    const base =
      existing === undefined
        ? currentDemand
        : currentDemand !== existing.overwrite
          ? currentDemand
          : existing.base;
    // Heatless iff the user took the supply away — explicitly, or it was taken before — and nothing supplies it.
    const removedHeat = (draft.removes.get(osmId) ?? []).some((techId) =>
      HEAT_SUPPLY_TYPES.includes(techId),
    );
    // The demand this building will have: the producer's, our overwrite, or the producer's again while reversing.
    const demand = reset ? base : existing !== undefined ? existing.overwrite : currentDemand;

    // 1. the store's own list, 2. the bulk gesture, 3. the expected-fit fill (forced for a reset), then the
    // per-building gestures — removals first, then additions, so a per-building pick has the last word.
    let list = [...(data.technologies?.[osmId] ?? [])];
    for (const type of draft.bulkTypes) {
      const bulk = markFor(type, "user");
      if (bulk !== undefined) list = assign(list, bulk);
    }
    if ((autoresolveOn || reset) && demand > 0 && !hasHeatSupply(list)) {
      const fit = expectedFitTech(fClassOf(data.buildingParams, osmId, feature), demand);
      const fill = fit === undefined ? undefined : markFor(fit.techId, "estimated");
      if (fill !== undefined) list = assign(list, fill);
    }
    for (const techId of draft.removes.get(osmId) ?? []) {
      list = list.filter((assignment) => assignment.techId !== techId);
    }
    for (const techId of draft.adds.get(osmId) ?? []) {
      const add = markFor(techId, "user");
      if (add !== undefined) list = assign(list, add);
    }
    technologies[osmId] = list;

    const heatless = !reset && !hasHeatSupply(list) && (removedHeat || existing !== undefined);
    if (heatless) {
      demandOverrides[osmId] = { base, overwrite: 0 };
      if (heat[osmId] !== undefined && heat[osmId].yearlyKwh !== 0) {
        heat[osmId] = { ...heat[osmId], yearlyKwh: 0, peakKw: 0 };
        heatChanged = true;
      }
    } else if (existing !== undefined && heat[osmId] !== undefined && heat[osmId].yearlyKwh !== existing.base) {
      // Reversed, or a heat supply was added back: put the producer's value where it was.
      heat[osmId] = { ...heat[osmId], yearlyKwh: existing.base };
      heatChanged = true;
    }
  }

  return {
    technologies,
    buildingParams: heatChanged ? { ...(data.buildingParams ?? {}), heat } : data.buildingParams,
    demandOverrides,
    advancedParams:
      draft.autoresolve === null
        ? data.advancedParams
        : { ...(data.advancedParams ?? {}), [AUTORESOLVE]: draft.autoresolve },
    heatChanged,
    overridesChanged: !sameOverrides(demandOverrides, storeOverrides),
  };
}

/** The projected model: the store with the applied draft laid over it — what readiness is judged against. */
function projected(data: Readonly<ModelData>, applied: Applied): Readonly<ModelData> {
  return {
    ...data,
    technologies: applied.technologies,
    buildingParams: applied.buildingParams,
    demandOverrides: applied.overridesChanged ? applied.demandOverrides : data.demandOverrides,
  };
}

/** The module's own surface, re-exported so a host installs a source through the module's entry point. */
export { setCatalogueSource } from "./catalogue";

const module = defineModule({
  id: "technologies",
  name: "Technologies",

  // The grid (assignments hang off its buildings and transformers), the demand it resolves, the settings port
  // the toggle writes, and the ledger the heat overrides live in.
  params: [
    { port: "buildings", required: true },
    { port: "transformers", required: true },
    { port: "buildingParams", required: true },
    { port: "technologies" },
    { port: "advancedParams" },
    { port: "demandOverrides" },
  ],
  // It also writes `buildingParams` now: making a building heatless is a demand statement. The save node needs
  // no change — it folds `buildingParams` exactly as before, so the model carries the overwritten (0) demand.
  produces: ["technologies", "advancedParams", "buildingParams", "demandOverrides"],

  // Both edges are real: a new grid or a changed demand means these technologies were chosen for a model that no
  // longer exists. The ledger (`demandOverrides`) is deliberately NOT an output here: it is internal bookkeeping
  // that self-heals on the next run (it is rebuilt fresh and notices a demand recompute), and declaring it would
  // let a `buildingParams`-only commit cascade-remove it, since the invalidator drops affected ports a commit
  // does not itself write.
  affect: { buildings: ["technologies"], buildingParams: ["technologies"] },

  // The sidebar panel, plus the `map` region whose click fills its slot. No `overlay`: the slot is inline.
  layout: ["map", "sidebar"],

  // The grid's buildings become clickable while this is the focused step, so a click can name a building.
  interactive: LAYERS.buildings,

  // The glyph layer sits above the grid's own buildings; it is NOT the interactive layer, so a click still picks
  // a building rather than a chip. It is drawn from the module's `map` region — not by the frame's `draw` — so the
  // chips follow the DRAFT as the user edits (the frame only ever sees the committed store). This claim is still
  // what stacks the layer.
  layers: [{ id: GLYPH_LAYER, above: LAYERS.buildings }],

  run: (ctx) => {
    const draft = takeHeld();
    const data = ctx.store;

    // Read what this writes (anti-clobber), and the demand it resolves.
    const buildings = ctx.read("buildings");
    ctx.read("buildingParams");
    ctx.read("technologies");
    ctx.read("advancedParams");
    ctx.read("demandOverrides");
    if (buildings === undefined) return; // the flow gate keeps this from happening

    const applied = applyDraft(data, draft);

    ctx.commit({
      technologies: applied.technologies,
      // Only the ports that changed: a no-op Continue must not rewrite the demand or the ledger.
      ...(applied.heatChanged ? { buildingParams: applied.buildingParams } : {}),
      ...(applied.overridesChanged ? { demandOverrides: applied.demandOverrides } : {}),
      ...(applied.advancedParams === undefined ? {} : { advancedParams: applied.advancedParams }),
    });
  },

  validate: (ctx) => issuesFor(ctx.store),
});

/**
 * The `map` region: it opens the pick from a click, and it draws the glyph layer.
 *
 * The frame draws the map as a projection of the STORE, so it cannot show the draft. This region is mounted only
 * while this is the active step, and it re-renders on every draft change — so drawing the chips here (from the
 * store with the applied draft laid over it) is the minimal way to make them follow the user's edits. Off the
 * step the layer simply keeps its last content. Which layer takes clicks is the frame's, from `interactive`.
 */
const MapRegion: FC<{
  map: MapService;
  nodeId: string;
  data: Readonly<ModelData>;
  technologies: Record<string, TechAssignment[]>;
}> = ({ map, nodeId, data, technologies }) => {
  useEffect(() => {
    const stop = map.onElementClick((click: MapClick) => {
      const id = click.feature === undefined ? null : clickedId(click.feature.properties);
      pickBuilding(nodeId, id);
    });
    return stop;
  }, [map, nodeId]);

  // No dependency list: the chip set is a fresh value each render, and re-drawing the chips is cheap and
  // idempotent (`setFeatures` clears-then-adds). `onTop` keeps them above the building fill the frame raises last.
  useEffect(() => {
    const chips = glyphLayer({ ...data, technologies });
    setFeatures(
      map,
      GLYPH_LAYER,
      { type: "FeatureCollection", features: chips.features },
      { onTop: true, symbol: { iconFrom: "icon", glyphs: chips.glyphs, size: 26, background: "rgba(17, 24, 39, 0.72)" } },
    );
  });

  return null;
};

/** The carriers a technology converts, as a label — or undefined for a type we cannot place. */
function vectorsLabel(techId: string): string | undefined {
  const vectors = vectorsOfType(techId);
  if (vectors === undefined) return undefined;
  return vectors.inputVector === undefined
    ? vectors.outputVector
    : `${vectors.inputVector} → ${vectors.outputVector}`;
}

/** A per-building assignment row: identity left, the ✕ right. */
const AssignmentRow: FC<{ assignment: TechAssignment; estimatedLabel: string; onRemove: () => void }> = ({
  assignment,
  estimatedLabel,
  onRemove,
}) => (
  <li className="flex items-center justify-between gap-3 rounded-lg border border-border px-2 py-1.5">
    <span className="min-w-0">
      <span className="block truncate text-sm">{assignment.techId}</span>
      {vectorsLabel(assignment.techId) !== undefined && (
        <span className="block font-mono text-[0.65rem] text-muted-foreground">
          {vectorsLabel(assignment.techId)}
          {assignment.source === "estimated" && ` · ${estimatedLabel}`}
        </span>
      )}
    </span>
    <button
      type="button"
      onClick={onRemove}
      aria-label={`${estimatedLabel} ${assignment.techId}`}
      className="shrink-0 rounded-md border border-border px-2 py-0.5 text-xs hover:bg-muted"
    >
      ✕
    </button>
  </li>
);

const Component: FC<ModuleViewProps> = ({ region, data, nodeId, map }) => {
  const { t } = useTranslation();
  const { products, failed } = useCatalogue();
  // The draft is `held`, above: a gesture writes it there (not into a `useState` the frame's continue could never
  // read), and this subscription is what re-renders the panel when it moves.
  useSyncExternalStore(subscribeHeld, heldVersion);
  // The two dropdown picks are pure UI choices, not committed — the buttons are what collect them into `held`.
  const [bulkChoice, setBulkChoice] = useState("");
  const [slotChoice, setSlotChoice] = useState("");

  // A node change drops what was collected; nothing collected on one node may reach another.
  useEffect(() => {
    clearHeld(nodeId);
  }, [nodeId]);

  // Reading the draft through a node guard, so a leftover from another node cannot show through.
  const scoped = held.nodeId === nodeId ? held : EMPTY;
  const applied = applyDraft(data, scoped);

  const types = Array.from(new Set(products.map(productType))).sort();
  const typeLabel = (type: string): string =>
    defaultProduct(productsOfType(products, type), type)?.alias ?? type;

  const buildings = data.buildings?.features ?? [];
  const assigned = buildings.filter((feature) => {
    const id = osmIdOf(feature);
    return id !== undefined && (applied.technologies[id] ?? []).length > 0;
  }).length;

  const picked = scoped.picked;
  const pickedList = picked === null ? [] : applied.technologies[picked] ?? [];
  const pickedHeatless = picked !== null && applied.demandOverrides[picked] !== undefined;

  // Readiness: whether a press would leave the step finished, judged against the PENDING model — the store with
  // the draft laid over it — because the store holds nothing until the press. Published from the SIDEBAR only,
  // keyed on primitives so a re-render cannot loop.
  const waiting = issuesFor(projected(data, applied))[0]?.message;
  const ready = waiting === undefined;

  useEffect(() => {
    if (region !== "sidebar") return undefined;
    setContinueReady(nodeId, ready ? { ready: true } : { ready: false, ...(waiting === undefined ? {} : { waiting }) });
    return () => clearContinueReady(nodeId);
  }, [region, nodeId, ready, waiting]);

  if (region === "map") {
    return map === undefined ? null : (
      <MapRegion map={map} nodeId={nodeId} data={data} technologies={applied.technologies} />
    );
  }
  if (region !== "sidebar") return null;

  return (
    <div className="flex h-full flex-col gap-4 overflow-auto">
      <div className="shrink-0">
        <h3 className="text-base font-semibold">{t("modelBuilder.technologies.title")}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{t("modelBuilder.technologies.description")}</p>
      </div>

      <p className="shrink-0 text-sm">
        {t("modelBuilder.technologies.assigned", "{{assigned}} of {{total}} buildings", {
          assigned,
          total: buildings.length,
        })}
      </p>

      {/* Mass assignment: one row — a type and "Add all" — so the sidebar's room goes to one building. */}
      <div className="shrink-0 border-t border-border pt-3">
        <h4 className="text-sm font-medium">{t("modelBuilder.technologies.assign")}</h4>
        {types.length === 0 ? (
          <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
            {failed ? t("modelBuilder.technologies.unavailable") : t("modelBuilder.technologies.loading")}
          </p>
        ) : (
          <div className="mt-2 flex items-center gap-2">
            <select
              value={bulkChoice}
              onChange={(event) => setBulkChoice(event.target.value)}
              aria-label={t("modelBuilder.technologies.selectType")}
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-1 text-sm"
            >
              <option value="">{t("modelBuilder.technologies.selectType")}</option>
              {types.map((type) => (
                <option key={type} value={type}>
                  {typeLabel(type)}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => holdType(nodeId, bulkChoice)}
              disabled={bulkChoice === ""}
              className="shrink-0 rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t("modelBuilder.technologies.assignAll")}
            </button>
          </div>
        )}
      </div>

      {/* Auto heat: the expected-fit fill, on by default. */}
      <div className="shrink-0">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={(scoped.autoresolve ?? data.advancedParams?.[AUTORESOLVE]) !== false}
            onChange={() =>
              holdAutoresolve(nodeId, (scoped.autoresolve ?? data.advancedParams?.[AUTORESOLVE]) === false)
            }
            className="h-4 w-4"
          />
          {t("modelBuilder.technologies.autoresolve")}
        </label>
        <p className="mt-1 text-xs text-muted-foreground">{t("modelBuilder.technologies.autoresolveHint")}</p>
      </div>

      {/* The per-building slot — empty until a building is clicked on the map. */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 border-t border-border pt-3">
        <h4 className="shrink-0 text-sm font-medium">{t("modelBuilder.technologies.byBuilding")}</h4>

        {picked === null ? (
          <p className="text-xs text-muted-foreground">{t("modelBuilder.technologies.slotEmpty")}</p>
        ) : (
          <>
            <p className="shrink-0 font-mono text-xs text-muted-foreground">{picked}</p>

            {pickedHeatless && (
              <div className="shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/5 p-2">
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  {t("modelBuilder.technologies.heatlessWarning")}
                </p>
                <button
                  type="button"
                  onClick={() => resetHeat(nodeId, picked)}
                  className="mt-1.5 rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted"
                >
                  {t("modelBuilder.technologies.resetHeat")}
                </button>
              </div>
            )}

            {pickedList.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("modelBuilder.technologies.noneHere")}</p>
            ) : (
              <ul className="min-h-0 space-y-1 overflow-auto">
                {pickedList.map((assignment) => (
                  <AssignmentRow
                    key={assignment.techId}
                    assignment={assignment}
                    estimatedLabel={t("modelBuilder.technologies.estimated")}
                    onRemove={() => removeTechnology(nodeId, picked, assignment.techId)}
                  />
                ))}
              </ul>
            )}

            <div className="mt-1 flex shrink-0 items-center gap-2">
              <select
                value={slotChoice}
                onChange={(event) => setSlotChoice(event.target.value)}
                aria-label={t("modelBuilder.technologies.selectType")}
                className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-1 text-sm"
              >
                <option value="">{t("modelBuilder.technologies.selectType")}</option>
                {types.map((type) => (
                  <option key={type} value={type}>
                    {typeLabel(type)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => addTechnology(nodeId, picked, slotChoice)}
                disabled={slotChoice === ""}
                className="shrink-0 rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t("modelBuilder.technologies.add")}
              </button>
            </div>
          </>
        )}

        <p className="shrink-0 text-xs text-muted-foreground">{t("modelBuilder.technologies.noSelectionHint")}</p>
      </div>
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
