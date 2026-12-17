# Model resolution: daily (solve-time aggregation)

**Status:** IMPLEMENTED — shipped on `feat/model-resolution-daily`, PR #447 into `dev` (2026-12-17).
**Result:** the picker (`auto`/`1h`/`8h`/`24h`) ships in both builders. `auto` resolves by span — a single
quarter or less stays hourly, up to a year goes 8 h, a year or more daily — and MEME aggregates the Calliope
solve; the base `resolution` stays 60 and the input series stay hourly. All three bands were validated on live
runs (models 82/84/83). Two defects surfaced while validating and are fixed in the same branch: a daily export
dates its snapshots without a time, which silently emptied every time-series table of such a model, and a hook
below `BuilderFrame`'s early returns crashed the builder when a saved model was opened.
**Code this governs:** `internal/payload/payload.go` (the `AggregationResolution` field, `aggregationResolution`,
`autoResolution`), `internal/meme/aggregation.go` (`WithTimeAggregation`), `internal/jobs/dispatch_meme.go`
(the Calliope-only application), `internal/result/service/result_parser.go`
(`parseTimestamp` + `parseTimestampFromRow`); Model Builder `frontend/src/features/model-builder/core/ports.ts`,
`…/modules/model-start/index.tsx`, `…/save/saveModel.ts`, `…/shell/BuilderShell.tsx`; configurator
`…/configurator/store/modelStore.ts`, `…/types/area-select.ts`, `…/hooks/useAreaSelect.ts`,
`…/hooks/useAreaSelect/helpers/modelSettings.ts`, `…/region-selector/components/SidebarPanel.tsx`;
`frontend/src/locales/{en,de,es,nl}.json`.

Issue: https://github.com/enerplanet/enerplanet/issues/446
Branch: `feat/model-resolution-daily` (merged as PR #447)
Trigger: request to change EnerPlanET model generation from hourly (60 min) to
daily. MEME dev's guidance: a resolution coarser than 60 min "should work via a
simple change".

## Decision

**Option B — keep hourly input, aggregate the SOLVE to daily.** BuEM demand and
PV profiles stay at 60 min; the model's *solve* is aggregated to daily via MEME's
`experiment.time_aggregation.resample` (`"24H"`). The existing `resolution`
field stays the base (input) axis at 60; the model carries a **separate**
aggregation-resolution field for the solve step.

The change is **additive**: the model offers a resolution choice — `auto`
(default), `1 h`, `8 h`, `24 h`. The hourly path is unchanged when `1 h` is
chosen.

### Auto resolution (the default)

`auto` picks the finest rung of the ladder whose step count stays under a cap,
from the model's duration:

- Ladder (minutes): `1h = 60`, `8h = 480`, `24h = 1440`.
- **Cap: 500 calculation steps** (the one tunable number — chosen so a full-year
  model lands on daily (366 steps), a quarter on 8 h (271), a ~3-week model or
  shorter on hourly).

| Model duration        | auto picks | ≈ steps |
|-----------------------|------------|---------|
| ≤ ~20 days            | 1 h        | ≤ 500   |
| ~20 days – ~166 days  | 8 h        | ≤ 500   |
| > ~166 days (a year)  | 24 h       | ≤ 500   |

Rule: `for r in ladder: if steps(duration, r) <= cap: return r` (steps =
`floor(span_minutes / r) + 1`, MEME's convention). Both `8 h` and `24 h` divide a
day, so every rung is clean (no partial final step, no diurnal aliasing).

Rejected — Option A (whole model at daily, `resolution=1440` end-to-end):
requires BuEM and PV to emit daily (BuEM is hour-based today; unverified), would
silently drop every building's demand (`demand_series.go` skips series whose
resolution != the model's), and still needs the T1K mapping change. More surface,
unverified dependencies.

## Current state of the chain

Single integer `resolution` (minutes), hardcoded to 60 at both frontend save
seams; backend already accepts and propagates it.

- Backend: `models.resolution` → `payload.getResolution`
  (`backend/internal/payload/payload.go:120`) → `CalculationPayload.Resolution`,
  which feeds FOUR consumers at once: the MEME time axis, BuEM building demand,
  PV profiles, and series windowing.
- `CreateModel`/`UpdateModel` accept any `*int`, no allowed-value validation
  (`backend/internal/model/handler/model.go:142`).
- MEME job is built by T1K's `enerplanet-to-meme` mapping
  (`github.com/enerplanet/T1K@.../config/enerplanet-to-meme.json:316`):
  `resolution → model.time.resolution` via
  `{"lookup": {"pairs": [[15,"15min"],[30,"30min"],[60,"1H"]]}}`.
  T1K's `lookup` is **strict by default** (`internal/convert/lookup.go:13`): a
  value with no pair errors — `"no pair for number 1440"` — so any non-{15,30,60}
  value kills the run inside the translator, before MEME is called.
- `backend/internal/meme/translate.go` holds a correct minute→pandas-frequency
  function but is **dead code**; only the T1K `TranslatePayload` path is wired
  (`internal/jobs/dispatch_meme.go:220`, `dispatch_meme_pypsa.go:524`).
- MEME already ships the aggregation path: `experiment.time_aggregation`
  (`method: resample`, `resolution`) → Calliope `config.init.resample`
  (`dependencies/meme/docs/capabilities.md`,
  `docs/reference/capability-reference.md:122`). This is the "simple change".

## Changes needed

### Model-builder (`frontend/src/features/model-builder`)

- No resolution picker exists. `modules/model-start/index.tsx:33`
  (`RESOLUTION = 60`) forces the port; `run()` re-forces it (line 243).
- `save/saveModel.ts:99` hardcodes `resolution: 60` in the payload; `save/gateway.ts`
  declares it. The existing store `resolution` port is therefore never sent.
- TODO: add a picker for the *aggregation* resolution offering **auto (default),
  1 h, 8 h, 24 h** — model-start sidebar, or a small settings module; the
  `example-interactive` module already has a working picker
  (`RESOLUTIONS = [1,5,15,30,60]`) to model on; wire the chosen value into the
  payload as a new field; keep the base `resolution` port at 60 and update the
  `saveNode.ts` / `saveModel.ts` comments (the "backend ignores the port" claim is
  wrong).

### Legacy configurator (`frontend/src/features/configurator`)

- `region-selector/components/SidebarPanel.tsx:487-502` — SegmentedControl offers
  only `{60,"60 min"}` (comment: the 30-min option was removed).
- `hooks/useAreaSelect.ts:389` — hardcodes `resolution: 60` in the saved payload
  despite the store's `setResolution`.
- `store/modelStore.ts` keeps `resolution` + `setResolution`; load and
  `settingsChanged` already handle it. i18n keys exist (`simulation.resolution`,
  `simulation.resolutionHint`).
- TODO: add the resolution options **alongside** the existing 60 min in the
  SegmentedControl (auto default + 1 h/8 h/24 h); send the chosen value
  (same new field as the model-builder) instead of the hardcoded 60.

### Backend + T1K/MEME

- Add the aggregation-resolution field to `CalculationPayload` (extend
  `payload.go`); thread it from the model row. The frontend sends the chosen
  option; the backend resolves `auto` to minutes from the model's from/to dates
  (single source of truth) and stores the resolved minutes so a run is
  reproducible if the auto policy changes.
- Emit MEME `experiment.time_aggregation` (`{method:"resample", resolution:"8H"}`
  etc.) from the mapping or a Go post-translate pass next to `withoutUnmetDemand`
  (`backend/internal/meme/t1k.go`) — per the repo rule, behavioural changes go in
  a Go pass, not by editing the published mapping. If the mapping must change, it
  lives in the pinned `github.com/enerplanet/T1K` Go module → T1K release +
  go.mod bump.
- `auto`'s ladder + cap (500) are the one place to tune; keep them in a single
  backend constant.

## Open questions

- Confirm with the MEME dev that `time_aggregation.resample → "24H"` is the
  intended knob (vs. changing `model.time.resolution` itself) and that Calliope
  0.7's `config.init.resample` accepts a daily step in one hop.
- Name/units of the new field (e.g. `aggregation_resolution` minutes? or a
  schedule token like `hourly|daily`?).
- Where the aggregation choice lives per model vs per run.

## Verification plan (to be filled when work starts)

- FE: unit test the payload carries the aggregation field; both features' suites
  (`vitest run src/features/model-builder`, configurator tests), `tsc -b`,
  `vite build`, `npm run i18n:check`.
- BE: T1K translate test asserting `experiment.time_aggregation` in the job;
  `go build ./...`, `go test ./internal/meme/... ./internal/payload/...`.
- End-to-end: run a real model at daily and read the MEME job + result bundle.

## Implementation (built)

The wire/storage format is a string token `config.aggregationResolution` =
`"auto" | "1h" | "8h" | "24h"`. The base `resolution` column and `CalculationPayload.Resolution`
stay 60; a new `CalculationPayload.AggregationResolution` (minutes, 0 = none) carries the
resolved solve step, and the T1K mapping is untouched (base stays 60 → `model.time.resolution`
"1H"). No migration: the token rides in the existing `config` JSON, like `mode`/`cookingCarrier`.

Backend:
- `internal/payload/payload.go` — `AggregationResolution` field; ladder `{60,480,1440}`, cap
  `autoStepCap = 500`, `autoResolution`/`aggregationResolution` (token → minutes; absent/unknown
  → auto).
- `internal/meme/aggregation.go` (new) — `WithTimeAggregation(job, minutes)` sets
  `experiment.time_aggregation = {method:"resample", resolution:"<n>H"}`; a no-op at ≤ 60.
- `internal/jobs/dispatch_meme.go` — applies it on the **Calliope leg only** (PyPSA rejects
  `time_aggregation`).

Frontend (model-builder): `core/ports.ts` (type + port), `modules/model-start/index.tsx`
(picker + `auto` default + commit), `save/saveModel.ts` (`config.aggregationResolution`).

Frontend (configurator): `store/modelStore.ts` (field/setter/default), `types/area-select.ts`,
`hooks/useAreaSelect.ts` (bind/state/actions/save/load/settingsChanged),
`helpers/modelSettings.ts` (`aggregationFromConfig` + `settingsChanged`),
`region-selector/components/SidebarPanel.tsx` (SegmentedControl auto/1h/8h/24h).

i18n: `simulation.resolutionOptions.*` and `modelBuilder.model-start.resolution.*` in en/de/es/nl.

### Verified
- BE: `go build ./...` ok; `go test ./internal/{payload,meme,jobs}/...` green; `go vet` clean.
- FE: `tsc -b` exit 0; `vite build` ok; `npm run i18n:check` green; model-builder (1025 pass) and
  configurator (170 pass) suites green. Only failure is the **pre-existing** `seedContract.test.ts`
  variant-flow drift (fails on the clean tree too).

### Open / follow-ups
- **PyPSA power-flow leg at a coarse step is unverified.** The leg reads the Calliope CSVs (now at
  the aggregated step) but its own job keeps `model.time.resolution` "1H"; a daily model + power
  flow may mismatch. Out of scope here — confirm before shipping the power flow on aggregated models.
- Configurator label `simulation.resolution` still reads "Resolution (minutes)"; fine but slightly
  off next to an "Auto" option.
- Confirm with the MEME dev that `time_aggregation.resample` is the intended knob (still open on the
  issue).
