# Model resolution — live validation checklist

**Status:** IMPLEMENTED — executed 2026-12-17. All three auto bands confirmed on live runs (82 Q1 → 60,
84 Jan–Jul → 480, 83 year → 1440), and 81 vs 82 (byte-identical configs) measured the step-count/time ratio.
**Code this governs:** see `closed/model-resolution-daily.md`.

Branch `feat/model-resolution-daily` · issue #446. Backend + frontend are LIVE on the local
stack; this doc is the click-through to confirm it works end to end.

## 0. Stack state (done by me)

- **Backend**: hot-patched. The container's `/app/server` sha256 equals a fresh build of this
  branch — verified. (A `docker compose ... --force-recreate energy-backend` reverts it; tell me
  and I'll re-patch.)
- **Frontend**: vite on :3000 serves the new code (verified `aggregationResolution` in the served
  module). Hard-reload (Ctrl+Shift+R) before testing, in case a tab holds the old bundle.
- No migration is involved — the choice rides in `config.aggregationResolution`.

## 1. What to test

The model's **solve** resolution (the input demand/weather stay hourly). Options: `Auto`
(default), `1 h`, `8 h`, `24 h`. `Auto` picks the step from the period:

| period | Auto resolves to |
|---|---|
| ≤ ~3 weeks | 1 h |
| ~3 weeks – ~5.5 months | 8 h |
| longer (a year) | 24 h |

## 2. Steps

### A. Model Builder (the new picker)

1. **YOU**: start a new model. On the **Model start** step, between the period buttons and the
   region dropdown, a **Resolution** row appears with **Auto · 1 h · 8 h · 24 h**, with **Auto**
   highlighted.
   - *FAIL signature*: no Resolution row, or only "60 min".
2. **YOU**: pick period **Q1–Q4** (a full year), leave **Auto**, and finish the flow + save.
3. **ME**: after you save, I read `docker logs energy-backend` for
   `solve aggregated to 1440-minute steps` (should appear on the run) and inspect the stored
   bundle's Calliope `model.yaml` for `resample` / `timesteps: 24h`.
4. **YOU**: run the model (Run model / Calliope) and open the results.
   - *Expected*: the run completes; charts render over the year (≈365 points, not 8760).
   - *FAIL signature*: run fails with `time_aggregation is not supported` (would mean the
     injection reached the PyPSA leg) or `no pair for number 1440` (would mean the base axis
     changed — it must not).

### B. Legacy configurator (the same choice, in the sidebar)

1. **YOU**: open the configurator. In the sidebar's Simulation settings, the **Resolution**
   control now shows **Auto · 1 h · 8 h · 24 h** (previously a single "60 min").
   - *FAIL signature*: still only "60 min".
2. **YOU**: set a date range spanning most of a year, leave **Auto**, save.
3. **ME**: same check as A3 (log line + `model.yaml` `resample`).

### C. Hourly path unchanged (regression)

1. **YOU**: new model, pick the **Test** period (2 days), leave **Auto** (resolves to 1 h) — or
   explicitly pick **1 h** — and run it.
2. **ME**: the log shows **no** `solve aggregated` line and the job carries **no**
   `time_aggregation`; the run behaves exactly as before.

## 3. What I read (my side, per step)

- Run log: `docker logs --tail 200 energy-backend 2>&1 | grep -E "solve aggregated|time_aggregation|no pair"`
- Job check: the stored bundle under `/app/storage/data/model_<id>_*/files/run_0/input/` — the
  Calliope `model.yaml` shows `resample:` / `timesteps: <step>` when aggregated.
- Model row: `docker exec postgres psql -U postgres -d spatialai -tAc "SELECT config->>'aggregationResolution' FROM models WHERE id=<id>"` — should read `auto` (or the explicit token).

## 4. Sign-off

- [ ] Model Builder shows the Auto/1h/8h/24h picker, Auto default
- [ ] Configurator shows the same options
- [ ] A year model at Auto runs and aggregates to daily (log + model.yaml)
- [ ] A 1h / test model is unchanged (no aggregation)
- [ ] Results charts render correctly at the coarse step

## Notes / known gaps

- **PyPSA power-flow leg at a coarse step is unverified** — don't run "Power flow" on a
  daily-aggregated model yet; the leg reads the aggregated Calliope CSVs but its own job keeps
  the hourly axis. Flagged as a follow-up, not covered here.
- Configurator label still reads "Resolution (minutes)"; minor.
