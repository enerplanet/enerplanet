/**
 * `model-start` — the workflow's entry node: creates the model session (identity, metadata, region).
 *
 * Layout regions: `sidebar` (the form — name, period, region), `map` (frames the chosen region).
 * `seal: "per-commit"`.
 */

import { useEffect, useState } from "react";
import {
  clearContinueReady,
  defineModule,
  setContinueReady,
  type AggregationResolution,
  type BuilderModule,
  type ModelData,
  type ModuleCtx,
  type ModuleViewProps,
  type ValidationIssue,
} from "@model-builder/core";
import { useTranslation } from "@spatialhub/i18n";
import { hold, takeDraft, useDraft } from "./draft";
import { optionFor, optionsFor, regionKey, useRegions } from "./regions";

/** The module's region slot, re-exported so a host installs a source through the module's entry point. */
export { setRegionSource } from "./regions";
export type { RegionOption, RegionSource } from "./regions";

// The values a gesture collects live in `draft.ts`, outside React, and `run` reads them there: the frame's continue
// is what calls `run`, and it knows nothing about this component's state. Re-exported so the module's entry point
// stays the one place a caller reaches its collected values through.
export { hold } from "./draft";

/** The model's resolution in minutes — fixed at 60; any other value is replaced on save. */
const RESOLUTION = 60;

/** The solve resolution the user picks; `auto` scales to the period. Saved as `config.aggregationResolution`. */
export const DEFAULT_AGGREGATION_RESOLUTION: AggregationResolution = "auto";

/**
 * The solve-resolution choices, in order. `label` is a literal i18n key (never a
 * template, so the i18n scanner still sees these keys).
 */
export const AGGREGATION_OPTIONS = [
  { value: "auto", label: "modelBuilder.model-start.resolution.auto" },
  { value: "1h", label: "modelBuilder.model-start.resolution.h1" },
  { value: "8h", label: "modelBuilder.model-start.resolution.h8" },
  { value: "24h", label: "modelBuilder.model-start.resolution.h24" },
] as const satisfies readonly { value: AggregationResolution; label: string }[];

// Re-exported so the frame subscribes to the region list through the module's entry, never by reaching into its
// files: the frame installs the source and draws the availability base layer from the same list this step picks in.
export { useRegions } from "./regions";

/** The calendar year scenario dates carry — a non-leap year, so the days line up with the 365-day series. */
export const SCENARIO_DATE_YEAR = 2023;

/**
 * The quarters the user picks between, as month-day bounds onto `SCENARIO_DATE_YEAR`.
 * `label` is a literal i18n key (never a template, so the i18n scanner still sees these keys).
 */
const PERIOD_PARTS = [
  { key: "q1", start: "01-01", end: "03-31", label: "modelBuilder.model-start.period.q1" },
  { key: "q2", start: "04-01", end: "06-30", label: "modelBuilder.model-start.period.q2" },
  { key: "q3", start: "07-01", end: "09-30", label: "modelBuilder.model-start.period.q3" },
  { key: "q4", start: "10-01", end: "12-31", label: "modelBuilder.model-start.period.q4" },
] as const;

/** A quarter key from the table above — `q1`…`q4`. */
export type PeriodKey = (typeof PERIOD_PARTS)[number]["key"];

/** The two quarters a chosen period spans. A single quarter is `{ start: k, end: k }`. */
export interface PeriodRange {
  start: PeriodKey;
  end: PeriodKey;
}

/** The table entry for a quarter key, or `undefined` for a key that names no quarter. */
function partFor(key: string): (typeof PERIOD_PARTS)[number] | undefined {
  return PERIOD_PARTS.find((candidate) => candidate.key === key);
}

/** The `fromDate`/`toDate` a range spans, both bounds onto the scenario year; `undefined` if a key names no quarter. */
export function periodDates(fromKey: string, toKey: string): { fromDate: string; toDate: string } | undefined {
  const from = partFor(fromKey);
  const to = partFor(toKey);
  if (from === undefined || to === undefined) return undefined;
  const [first, last] =
    PERIOD_PARTS.indexOf(from) <= PERIOD_PARTS.indexOf(to) ? [from, to] : [to, from];
  return { fromDate: `${SCENARIO_DATE_YEAR}-${first.start}`, toDate: `${SCENARIO_DATE_YEAR}-${last.end}` };
}

/**
 * The "test" span: two days of the scenario year. A model this short still runs the real engines, but finishes
 * in seconds instead of the minutes a season takes — which is what lets a session produce results live.
 */
export const TEST_PERIOD = {
  fromDate: `${SCENARIO_DATE_YEAR}-01-01`,
  toDate: `${SCENARIO_DATE_YEAR}-01-02`,
} as const;

/** Whether the stored dates are exactly the test span — what marks the test option as chosen. */
export function isTestPeriod(fromDate: string | undefined, toDate: string | undefined): boolean {
  return fromDate === TEST_PERIOD.fromDate && toDate === TEST_PERIOD.toDate;
}

/** The quarters a stored period covers, derived from `fromDate`/`toDate`; `undefined` if they land on no quarter's bounds. */
export function quartersIn(fromDate: string | undefined, toDate: string | undefined): PeriodRange | undefined {
  if (fromDate === undefined || toDate === undefined) return undefined;
  const start = PERIOD_PARTS.find((candidate) => `${SCENARIO_DATE_YEAR}-${candidate.start}` === fromDate);
  const end = PERIOD_PARTS.find((candidate) => `${SCENARIO_DATE_YEAR}-${candidate.end}` === toDate);
  if (start === undefined || end === undefined) return undefined;
  if (PERIOD_PARTS.indexOf(start) > PERIOD_PARTS.indexOf(end)) return undefined;
  return { start: start.key, end: end.key };
}

/**
 * The range a click produces: a clicked endpoint collapses to that quarter; a second click spans the two; anything else starts a new single quarter.
 */
export function nextRange(current: PeriodRange | undefined, clicked: PeriodKey): PeriodRange {
  if (current !== undefined && (clicked === current.start || clicked === current.end)) {
    return { start: clicked, end: clicked };
  }
  if (current !== undefined && current.start === current.end) {
    const anchor = PERIOD_PARTS.findIndex((candidate) => candidate.key === current.start);
    const target = PERIOD_PARTS.findIndex((candidate) => candidate.key === clicked);
    return anchor <= target
      ? { start: current.start, end: clicked }
      : { start: clicked, end: current.start };
  }
  return { start: clicked, end: clicked };
}

/** Parse an ISO `YYYY-MM-DD` as a local date, so `Intl` formats the day the bound names and not a UTC shift. */
function parseScenarioDate(iso: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (match === null) return undefined;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** The period as the user reads it — the months it covers (`Intl`), no year; `undefined` when unset. */
export function periodPreview(
  fromDate: string | undefined,
  toDate: string | undefined,
  locale: string,
): string | undefined {
  const from = fromDate === undefined ? undefined : parseScenarioDate(fromDate);
  const to = toDate === undefined ? undefined : parseScenarioDate(toDate);
  if (from === undefined || to === undefined) return undefined;

  const month = new Intl.DateTimeFormat(locale, { month: "long" });
  return fromDate === toDate || month.format(from) === month.format(to)
    ? month.format(from)
    : `${month.format(from)} – ${month.format(to)}`;
}

/** The legacy's defaults for the three settings no step produces; `null` prices mean *not set*. */
export const DEFAULT_COOKING_CARRIER = "electric" as const;
export const DEFAULT_RUN_MODE = "plan" as const;
export const NO_OWN_PRICES = { import_ct_per_kwh: null, export_ct_per_kwh: null };

/** A region's bounds as a rectangle — the geometry the map service frames. */
function boundsGeometry(bounds: [number, number, number, number]): {
  type: "Polygon";
  coordinates: [number, number][][];
} {
  const [west, south, east, north] = bounds;
  return {
    type: "Polygon",
    coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
  };
}

/** What is missing, or wrong, for a model to start. */
export function issuesFor(projection: Readonly<ModelData>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const name = projection.modelName;

  if (name === undefined || name.trim().length === 0) {
    issues.push({ port: "modelName", message: "The model needs a name." });
  }

  if (projection.fromDate === undefined || projection.toDate === undefined) {
    issues.push({
      port: "fromDate",
      message: "The model needs a period: pick a quarter or a range of quarters.",
    });
  } else if (projection.fromDate > projection.toDate) {
    issues.push({ port: "fromDate", message: "The period starts after it ends." });
  }

  if (projection.region === undefined) {
    issues.push({ port: "region", message: "Choose the region the model is drawn in." });
  }

  return issues;
}

/** Fill the legacy's defaults for the settings no step produces, only where nothing is there yet. */
function seedDefaults(ctx: ModuleCtx, proposed: Partial<ModelData>): void {
  if (ctx.read("cookingCarrier") === undefined) proposed.cookingCarrier = DEFAULT_COOKING_CARRIER;
  if (ctx.read("mode") === undefined) proposed.mode = DEFAULT_RUN_MODE;
  if (ctx.read("electricityPrices") === undefined) proposed.electricityPrices = NO_OWN_PRICES;
}

const module = defineModule({
  id: "model-start",
  name: "Model start",

  // The module's whole store surface: identity + metadata, requiring nothing (it is the entry node).
  // `workspaceId`/`userId` are declared but never written — the session seeds them.
  // `cookingCarrier`/`mode`/`electricityPrices` are seeded with the legacy's defaults in `run()`.
  params: [
    { port: "modelName" },
    { port: "fromDate" },
    { port: "toDate" },
    { port: "resolution" },
    { port: "aggregationResolution" },
    { port: "region" },
    { port: "workspaceId" },
    { port: "userId" },
    { port: "cookingCarrier" },
    { port: "mode" },
    { port: "electricityPrices" },
  ],
  produces: ["modelName", "fromDate", "toDate", "resolution", "aggregationResolution", "region", "cookingCarrier", "mode", "electricityPrices"],

  // Nothing feeds this module, so nothing can invalidate its work.
  affect: {},

  // Independent fields: each commit stands alone with field-level undo.
  seal: "per-commit",

  layout: ["sidebar", "map"],

  run: (ctx) => {
    const collected = takeDraft();
    const proposed: Partial<ModelData> = {};

    // Read before you write, and commit only what changes; proposing nothing still seals a zero-diff run.
    if (collected.modelName !== undefined) {
      const current = ctx.read("modelName");
      const trimmed = collected.modelName.trim();
      const name = trimmed.length > 0 ? trimmed : "Untitled model";
      if (name !== current) proposed.modelName = name;
    }

    if (collected.fromDate !== undefined) {
      const current = ctx.read("fromDate");
      if (collected.fromDate !== current) proposed.fromDate = collected.fromDate;
    }

    if (collected.toDate !== undefined) {
      const current = ctx.read("toDate");
      if (collected.toDate !== current) proposed.toDate = collected.toDate;
    }

    // 60 is the only supported step; written only when it differs, so an untouched form stays a zero-diff run.
    const resolution = ctx.read("resolution");
    if (resolution !== RESOLUTION) proposed.resolution = RESOLUTION;

    // The solve resolution: a collected choice wins; otherwise the default seeds an empty port.
    const chosenAgg = collected.aggregationResolution;
    const currentAgg = ctx.read("aggregationResolution");
    if (chosenAgg !== undefined) {
      if (chosenAgg !== currentAgg) proposed.aggregationResolution = chosenAgg;
    } else if (currentAgg === undefined) {
      proposed.aggregationResolution = DEFAULT_AGGREGATION_RESOLUTION;
    }

    if (collected.region !== undefined) {
      ctx.read("region");
      proposed.region = collected.region;
    }

    // The legacy's defaults for the settings no step produces.
    seedDefaults(ctx, proposed);

    ctx.commit(proposed);
  },

  validate: (ctx: ModuleCtx) => issuesFor(ctx.store),
});

const Component: React.FC<ModuleViewProps> = ({ region, data, nodeId, map }) => {
  const { t, i18n } = useTranslation();
  // What the form has collected and the flow has not committed. In `draft.ts` rather than here, because the frame's
  // continue is what calls `run`: a collected value that only lived in this component could never be committed.
  const collected = useDraft();
  // The region is a local pending value for the select's display only — what commits is the draft, like the name.
  const [typedRegion, setTypedRegion] = useState<string | null>(null);

  const { regions, loading, failed } = useRegions();

  // The frame can move the session to another node mid-edit. Nothing collected on one node may reach another,
  // so a node change drops the draft and clears what was collected locally.
  useEffect(() => {
    hold(nodeId);
    setTypedRegion(null);
  }, [nodeId]);

  // What the form shows now — the draft laid over the store — and whether a Continue would have everything to
  // commit. The frame's button reads that answer off the readiness channel: only the module can judge it, because
  // the store stays empty until the press.
  const pending: Readonly<ModelData> = { ...data, ...collected };
  const waiting = issuesFor(pending)[0]?.message;
  const ready = waiting === undefined;

  // The region the map frames: the one being CHOSEN, not the one the store holds. `optionFor` returns the option
  // from the region list itself, so the reference is stable and this effect fires when the selection changes,
  // not on every render.
  const selected = optionFor(regions, pending.region);

  useEffect(() => {
    if (region !== "sidebar") return undefined;
    setContinueReady(nodeId, ready ? { ready: true } : { ready: false, ...(waiting === undefined ? {} : { waiting }) });
    return () => clearContinueReady(nodeId);
  }, [region, nodeId, ready, waiting]);

  // The map follows the region being CHOSEN, not the one committed — an effect on the draft laid over the store,
  // so picking a region frames it into view. Load and undo still frame the stored one, because the draft is empty
  // then. Framing on the STORE left the map still through the whole choice: every gesture collects now, and the
  // Continue that commits also leaves the step — so the camera would have moved exactly when the user had stopped
  // needing it, which is the one moment the availability shading is not worth looking at either.
  useEffect(() => {
    if (region !== "map" || map === undefined || selected === undefined) return;
    map.fitTo(boundsGeometry(selected.bounds));
  }, [region, map, selected]);

  // Where 3D data is available is the FRAME's base layer now (`LAYERS.availability`, drawn from this same region
  // list when the map is created), so this step draws no part of it. That is the point: it is what the user judges
  // a region against, so it has to be on the map while they are choosing, and to still be there afterwards.

  // ── map: framing the chosen region and the availability overlay are the whole work (above); nothing renders.
  if (region === "map") return null;

  // ── sidebar: the form. Every gesture COLLECTS into the draft and commits nothing; the frame's continue is the
  // step's one commit, which is what makes the readiness channel's answer meaningful.

  // The quarters the form shows — derived from what is on screen, so an uncommitted pick highlights as it should.
  const committed = quartersIn(pending.fromDate, pending.toDate);

  // Whether the form is showing the test span.
  const testChosen = isTestPeriod(pending.fromDate, pending.toDate);

  // What the preview says: the test span names itself, a period shows its months, unset shows nothing.
  const periodText = isTestPeriod(pending.fromDate, pending.toDate)
    ? t("modelBuilder.model-start.period.test")
    : periodPreview(pending.fromDate, pending.toDate, i18n.language);

  // The buttons a range spans, by table index; an unset period selects none. A single quarter spans one.
  const rangeStart = committed === undefined ? -1 : PERIOD_PARTS.findIndex((part) => part.key === committed.start);
  const rangeEnd = committed === undefined ? -1 : PERIOD_PARTS.findIndex((part) => part.key === committed.end);

  /** Choosing a region collects it in the draft — as the name is collected. The frame's continue commits it. */
  const chooseRegion = (key: string): void => {
    const chosen = regions.find((candidate) => regionKey(candidate) === key);
    setTypedRegion(key);
    // The empty option is "nothing chosen": it drops the collected region and collects nothing, because a model
    // must be drawn in some region. The store's own region is the continue's to change, never this control's.
    hold(nodeId, {
      region: chosen === undefined ? undefined : { country: chosen.country, state: chosen.state },
    });
  };

  /** Picking a period collects it too: the click is turned into a range by `nextRange`. */
  const choosePeriod = (key: PeriodKey): void => {
    const next = nextRange(committed, key);
    const dates = periodDates(next.start, next.end);
    if (dates !== undefined) hold(nodeId, dates);
  };

  /** The test span collects like a period. */
  const chooseTestPeriod = (): void => {
    hold(nodeId, { ...TEST_PERIOD });
  };

  // The options to offer: the loaded list plus the stored region when it has left the list.
  const stored = data.region;
  const options = optionsFor(regions, stored);

  return (
    <div className="flex h-full flex-col gap-4 overflow-auto">
      <div className="shrink-0">
        <h3 className="text-base font-semibold">{t("modelBuilder.model-start.title")}</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("modelBuilder.model-start.description")}
        </p>
      </div>

      <div className="shrink-0 space-y-2">
        <label className="text-sm text-muted-foreground" htmlFor="model-start-name">
          {t("modelBuilder.model-start.nameLabel")}
        </label>
        <input
          id="model-start-name"
          value={String(pending.modelName ?? "")}
          onChange={(event) => hold(nodeId, { modelName: event.target.value })}
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
        />
      </div>

      <div className="shrink-0 space-y-2">
        <p className="text-sm text-muted-foreground">{t("modelBuilder.model-start.period.label")}</p>
        {/* Reads the store, so it names the period the model holds; `aria-live` so a screen reader hears changes. */}
        <p className="text-sm font-medium text-foreground" aria-live="polite">
          {periodText ?? t("modelBuilder.model-start.period.none")}
        </p>
        <div
          className="flex flex-wrap gap-1"
          role="group"
          aria-label={t("modelBuilder.model-start.period.label")}
        >
          {PERIOD_PARTS.map((part, index) => {
            // A quarter is selected when the range covers it: one for a single quarter, two or more for a span.
            const chosen = rangeStart !== -1 && index >= rangeStart && index <= rangeEnd;
            return (
              <button
                key={part.key}
                type="button"
                aria-pressed={chosen}
                onClick={() => choosePeriod(part.key)}
                className={`h-7 cursor-pointer rounded-md border border-border px-2 text-xs font-medium transition-colors ${
                  chosen
                    ? "border-primary bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                {t(part.label)}
              </button>
            );
          })}

          {/* The test span: the real engines, seconds of wall clock — the option that lets a session show results live. */}
          <button
            type="button"
            aria-pressed={testChosen}
            onClick={chooseTestPeriod}
            className={`h-7 cursor-pointer rounded-md border border-dashed px-2 text-xs font-medium transition-colors ${
              testChosen
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            {t("modelBuilder.model-start.period.test")}
          </button>
        </div>
      </div>

      <div className="shrink-0 space-y-2">
        <p className="text-sm text-muted-foreground">{t("modelBuilder.model-start.resolution.label")}</p>
        <div
          className="flex flex-wrap gap-1"
          role="group"
          aria-label={t("modelBuilder.model-start.resolution.label")}
        >
          {AGGREGATION_OPTIONS.map((option) => {
            // Reads the draft laid over the store, so an uncommitted pick highlights at once.
            const chosen = (pending.aggregationResolution ?? DEFAULT_AGGREGATION_RESOLUTION) === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={chosen}
                onClick={() => hold(nodeId, { aggregationResolution: option.value })}
                className={`h-7 cursor-pointer rounded-md border border-border px-2 text-xs font-medium transition-colors ${
                  chosen
                    ? "border-primary bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                {t(option.label)}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">{t("modelBuilder.model-start.resolution.hint")}</p>
      </div>

      <div className="shrink-0 space-y-2">
        <label className="text-sm text-muted-foreground" htmlFor="model-start-region">
          {t("modelBuilder.model-start.regionLabel")}
        </label>
        {loading ? (
          <p className="text-xs text-muted-foreground">
            {t("modelBuilder.model-start.regionsLoading")}
          </p>
        ) : (
          <>
            {failed ? (
              <p className="text-xs text-muted-foreground">
                {t("modelBuilder.model-start.regionsUnavailable")}
              </p>
            ) : null}
            {/* No dropdown on a failed load unless the model already holds a region. */}
            {failed && options.length === 0 ? null : (
              <select
                id="model-start-region"
                value={typedRegion ?? (stored === undefined ? "" : regionKey(stored))}
                onChange={(event) => chooseRegion(event.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="">{t("modelBuilder.model-start.regionNone")}</option>
                {options.map((candidate) => (
                  <option key={regionKey(candidate)} value={regionKey(candidate)}>
                    {/* A native <option> can host no badge, so a region with 3D data carries the marker in its own
                        label — the legacy's per-row "3D" pill, spelled out for a control that has no tooltip. */}
                    {candidate.has3d
                      ? `${candidate.label} · ${t("modelBuilder.model-start.region3d")}`
                      : candidate.label}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
      </div>

      <p className="shrink-0 border-t border-border pt-3 text-xs text-muted-foreground">
        {t("modelBuilder.model-start.rulesHint")}
      </p>
    </div>
  );
};

const builderModule: BuilderModule = {
  module,
  Component,
  // No test data: this module requires nothing, so its test store is empty — the state a model starts in.
};

export default builderModule;
