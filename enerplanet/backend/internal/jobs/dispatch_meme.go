package jobs

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/hibiken/asynq"
	"gorm.io/gorm"

	"spatialhub_backend/internal/meme"
	"spatialhub_backend/internal/models"
	"spatialhub_backend/internal/payload"
	"spatialhub_backend/internal/store/memerun"
	modelstore "spatialhub_backend/internal/store/model"
	tentacronclient "spatialhub_backend/internal/tentacron"

	commonModels "platform.local/common/pkg/models"
	"platform.local/platform/logger"
)

// TypeDispatchMeme is the asynq task type for the backend's native MEME
// dispatch (the first real caller of the T1K seam).
const TypeDispatchMeme = "dispatch_meme"

// TentaCron target names for a MEME run. The framework set is fixed per target
// (a TentaCron request selects a target by name, never a URL), so running fewer
// frameworks needs its own target: `meme-calliope` is Calliope only, `meme-pypsa`
// is PyPSA only. No combined `pypsa,calliope` target exists: its PyPSA leg emits
// no lines.csv, never calls pf(), and the ingest discards its single snapshot.
const (
	memeTargetCalliopeOnly = "meme-calliope"
	memeTargetPyPSAOnly    = "meme-pypsa"
)

// MemeTargetFor maps a requested framework set to the TentaCron target that
// serves it. There are only two targets: lone "pypsa" picks the PyPSA leg; anything
// else (including absent) runs the Calliope default.
func MemeTargetFor(frameworks string) string {
	if strings.TrimSpace(frameworks) == "pypsa" {
		return memeTargetPyPSAOnly
	}
	return memeTargetCalliopeOnly
}

// memePollBudget is how long a MEME dispatch may stay alive waiting for the
// job. It exceeds TentaCron's meme target poll timeout (40m), so TentaCron
// reports a timeout before this side gives up, and stays below the asynq task
// timeout (60m, model_service_calculation.go).
const memePollBudget = 45 * time.Minute

// memeIdempotencyKey is the Idempotency-Key sent with a fresh MEME submit so a
// resubmit (e.g. a retry racing the persist) returns the stored TentaCron job
// instead of enqueuing a duplicate. TentaCron keys on key+payload, and the
// payload is unchanged across re-solves of the same model, so the key MUST vary
// per solve for a user re-solve to produce a NEW TentaCron job. The discriminator
// is run-scoped: model.CalculationStartedAt is set fresh by StartCalculation on
// every start (infrastructure/common/pkg/models/model.go), so the key carries
// startedAt.UnixMilli() when set, else falls back to the bare per-model key (the
// first-solve / no-run-recorded case).
func memeIdempotencyKey(modelID uint, startedAt *time.Time) string {
	if startedAt != nil {
		return fmt.Sprintf("model_%d_%d", modelID, startedAt.UnixMilli())
	}
	return fmt.Sprintf("model_%d", modelID)
}

// memeRunStore is the persistence surface for a model's TentaCron MEME job id.
// Satisfied by *memerun.Store; faked in tests.
type memeRunStore interface {
	Save(modelID uint, runID, status string) error
	UpdateStatus(modelID uint, status, errMsg string) error
	Get(modelID uint) (*models.ModelMemeRun, error)
}

// DispatchMemePayload mirrors the run_buem payload pattern but only needs the
// identity of the model: the model is loaded fresh so its config, country and
// dates are current at dispatch time (matching how StartCalculation resolved
// them for the legacy webservice path).
type DispatchMemePayload struct {
	ModelID uint   `json:"model_id"`
	UserID  string `json:"user_id"`
	// Target is the TentaCron target (i.e. the framework set) to dispatch to:
	// memeTargetCalliopeOnly (default) or memeTargetPyPSAOnly. Empty means the
	// Calliope default, so an older payload keeps its meaning.
	Target string `json:"target,omitempty"`
}

// modelDemandResolver resolves a model's BuEM series; DemandResolver
// implements it.
type modelDemandResolver interface {
	Resolve(ctx context.Context, modelID uint) (resolvedWays, error)
}

// modelPVResolver is implemented by PVResolver.
type modelPVResolver interface {
	Attach(ctx context.Context, model *commonModels.Model, calc payload.CalculationPayload) error
}

// HandleDispatchMeme is the backend's native MEME calculation path: it builds
// the model's calculation payload, translates it to a MEME job via the T1K
// seam, submits it over TentaCron's "meme" target, and persists the result zip.
//
// TentaCron is itself the durable single-instance SQLite queue (ADR-0002) and
// polls MEME to completion (response.mode: poll, ADR-0004); the produced job
// bytes are set via meme.TranslatePayload (the T1K seam) and never unmarshaled
// into internal/meme/job.go's lossy typed Job struct. This handler therefore:
//   - submits freshly (only when no run is recorded, or the recorded run is in a
//     terminal completed|failed state) with a RUN-SCOPED Idempotency-Key, so a
//     user-initiated re-solve (StartCalculation) creates a NEW TentaCron job
//     instead of reusing an old one; an in-flight (running) run is resumed by id
//     so a dispatch retry never duplicates a MEME enqueue;
//   - long-polls by id on memePollBudget (NOT the 60s default opTimeout);
//   - reads the raw result via GET /v1/requests/{id}/result (binary zip);
//   - stores it through the swap-pable ResultZipStore.
func HandleDispatchMeme(
	ctx context.Context,
	t *asynq.Task,
	db *gorm.DB,
	tc *tentacronclient.Client,
	runs memeRunStore,
	resolver modelDemandResolver,
	seriesReader demandSeriesReader,
	pvResolver modelPVResolver,
	priceStore gridPriceStore,
	store ResultZipStore,
	enq IngestMemeEnqueuer,
	maxMemoryMB int,
) (retErr error) {
	log := logger.ForComponent("job:dispatch_meme")

	defer func() {
		if r := recover(); r != nil {
			log.Errorf("PANIC in HandleDispatchMeme: %v", r)
			retErr = fmt.Errorf("panic in dispatch_meme: %v", r)
		}
	}()

	var p DispatchMemePayload
	if err := json.Unmarshal(t.Payload(), &p); err != nil {
		return fmt.Errorf("failed to unmarshal dispatch_meme payload: %w", err)
	}

	// Any dispatch failure must leave the model in a terminal 'failed' state, or
	// it sits in a run status forever (the ingest handler is the only other writer,
	// and it never runs when dispatch fails early).
	defer func() {
		if retErr != nil {
			markModelFailed(db, p.ModelID, retErr)
		}
	}()

	var model commonModels.Model
	if err := db.First(&model, p.ModelID).Error; err != nil {
		return fmt.Errorf("failed to fetch model %d: %w", p.ModelID, err)
	}
	markModelBuildings(db, p.ModelID)

	// 1. Build the calculation payload from the stored model, with the BuEM
	//    series of its current config: a save resolves them in the background,
	//    and a run started before that finishes would read none.
	ways, err := resolver.Resolve(ctx, model.ID)
	if err != nil {
		return modelstore.ServiceFailed(modelstore.ServiceBuem, fmt.Errorf("resolve BuEM series of model %d: %w", p.ModelID, err))
	}
	built, err := payload.BuildCalculationPayload(&model)
	if err != nil {
		return fmt.Errorf("build calculation payload for model %d: %w", p.ModelID, err)
	}
	if err := attachModelDemandSeries(seriesReader, &model, built); err != nil {
		return err
	}
	var prices *gridPrices
	aggMinutes := 0
	if calc, ok := built.(payload.CalculationPayload); ok {
		aggMinutes = calc.AggregationResolution
		covered := dropFurtherWayDemand(calc.Topology, ways.further)
		if n := dropUnheatedHeat(calc.Topology, ways.notHeated); n > 0 {
			log.Warnf("model %d: removed the heat technology of %d buildings that are not heated", p.ModelID, n)
		}
		warning, err := checkDemandCoverage(calc.Topology, covered)
		if err != nil {
			return modelstore.ServiceFailed(modelstore.ServiceCity2TABULA, fmt.Errorf("model %d: %w", p.ModelID, err))
		}
		if err := checkHeatCoverage(calc.Topology, covered); err != nil {
			return modelstore.ServiceFailed(modelstore.ServiceBuem, fmt.Errorf("model %d: %w", p.ModelID, err))
		}
		if warning != nil {
			log.Warnf("model %d: %d of %d buildings have no BuEM series and run on their yearly demand", p.ModelID, warning.Fallback, warning.Total)
		}
		setModelWarning(db, p.ModelID, warning)
		if err := pvResolver.Attach(ctx, &model, calc); err != nil {
			return modelstore.ServiceFailed(modelstore.ServicePV, err)
		}
		def, err := priceStore.Default(calc.Country)
		if err != nil {
			return fmt.Errorf("model %d: %w", p.ModelID, err)
		}
		resolved, err := mergeGridPrices(def, json.RawMessage(model.Config))
		if err != nil {
			return fmt.Errorf("model %d: %w", p.ModelID, err)
		}
		applyGridPrices(calc.Topology, resolved)
		prices = &resolved
		if calc.Mode == "operate" {
			if err := sizeHeatTechs(calc.Topology); err != nil {
				return fmt.Errorf("model %d: %w", p.ModelID, err)
			}
			if err := checkOperateSizes(calc.Topology); err != nil {
				return fmt.Errorf("model %d: %w", p.ModelID, err)
			}
		}
	}
	calcBytes, err := json.Marshal(built)
	if err != nil {
		return fmt.Errorf("marshal calculation payload for model %d: %w", p.ModelID, err)
	}

	// 2. Translate the payload into a MEME job via the T1K seam.
	translated, err := meme.TranslatePayload(calcBytes)
	if err != nil {
		return fmt.Errorf("translate payload to MEME job for model %d: %w", p.ModelID, err)
	}
	// Aggregate the solve to the model's chosen step (Calliope only: PyPSA
	// rejects time_aggregation). The base axis and inline series stay hourly.
	jobBytes, err := meme.WithTimeAggregation(translated.Job, aggMinutes)
	if err != nil {
		return fmt.Errorf("apply time aggregation to MEME job for model %d: %w", p.ModelID, err)
	}
	if aggMinutes > 60 {
		log.Infof("model %d: solve aggregated to %d-minute steps", p.ModelID, aggMinutes)
	}
	if err := checkMemeSize(jobBytes, maxMemoryMB); err != nil {
		return modelstore.ServiceFailed(modelstore.ServiceMemeSize, fmt.Errorf("model %d: %w", p.ModelID, err))
	}

	// 3. Resolve the TentaCron job id. No run recorded OR a TERMINAL run ->
	//    fresh submit with a run-scoped Idempotency-Key (guarantees a NEW job);
	//    a still-alive (running) run -> resume by id, never resubmit.
	var memeJob any
	if err := json.Unmarshal(jobBytes, &memeJob); err != nil {
		return fmt.Errorf("decode translated MEME job for model %d: %w", p.ModelID, err)
	}

	rec, err := runs.Get(p.ModelID)
	if err != nil {
		return fmt.Errorf("load MEME run for model %d: %w", p.ModelID, err)
	}
	jobID := ""
	submittedNow := false
	target := p.Target
	if target == "" {
		target = memeTargetCalliopeOnly
	}
	// A re-dispatched Calliope leg invalidates any recorded PyPSA leg: the old
	// power flow was derived from the PREVIOUS Calliope results, so it must not
	// stay shown against the new ones — and the dashboard must offer the
	// "Run power flow" action again (populatePyPSALegStatus keys off this row).
	// The pypsa leg is a derived add-on with no independent value once its base
	// moved, so the row is dropped. Best-effort: a failure to clear it must not
	// fail the Calliope dispatch.
	if target == memeTargetCalliopeOnly {
		if err := memerun.NewStore(db).DeleteLeg(p.ModelID, models.MemeLegPyPSA); err != nil {
			log.Errorf("model %d: failed to clear the pypsa leg on calliope re-dispatch: %v", p.ModelID, err)
		}
	}
	switch {
	case rec == nil || models.MemeRunFinished(rec.Status):
		// Fresh submit. Either no run is recorded (first solve) or the recorded
		// run already reached a TERMINAL state (completed|failed). A terminal
		// run can only be reached here via a USER-INITIATED re-solve (the
		// StartCalculation path re-dispatches through this job); it must
		// FRESH-submit a new MEME solve, never resume the old one. The
		// run-scoped idempotency key (baked from model.CalculationStartedAt,
		// which StartCalculation sets fresh on every start) guarantees
		// TentaCron creates a NEW request/job for this solve.
		jobID, err = tc.SubmitMeme(ctx, target, memeJob, memeIdempotencyKey(model.ID, model.CalculationStartedAt))
		if err != nil {
			return modelstore.ServiceFailed(modelstore.ServiceMeme, fmt.Errorf("meme dispatch via TentaCron for model %d: %w", p.ModelID, err))
		}
		if err := runs.Save(p.ModelID, jobID, "running"); err != nil {
			log.Errorf("model %d: failed to persist MEME TentaCron job %s: %v", p.ModelID, jobID, err)
		}
		if prices != nil {
			if err := priceStore.RecordUsed(p.ModelID, *prices); err != nil {
				log.Errorf("model %d: failed to record grid prices %+v: %v", p.ModelID, *prices, err)
			}
		}
		submittedNow = true
		log.Infof("model %d: submitted MEME job to TentaCron id=%s", p.ModelID, jobID)
	default:
		// A run is recorded and still alive (non-terminal, i.e. running):
		// resume it by id, never resubmit (a dispatch retry after a transient
		// post-submit hiccup). No new MEME job is enqueued.
		jobID = rec.RunID
		log.Infof("model %d: resuming existing MEME TentaCron job id=%s (no resubmit)", p.ModelID, jobID)
	}
	markModelRunning(db, p.ModelID)

	// 4. Long-poll by id on the meme budget, then read the raw zip via /result.
	//    A MEME solve failure must take the run to the TERMINAL 'failed' state
	//    so a user re-solve is allowed; otherwise the run stays
	//    'running' forever and a dispatch retry resume-by-id re-fetches the same
	//    failed TentaCron job.
	if err := tc.AwaitResultByID(ctx, jobID, memePollBudget); err != nil {
		_ = runs.UpdateStatus(p.ModelID, models.MemeRunStatusFailed, err.Error())
		return modelstore.ServiceFailed(modelstore.ServiceMeme, fmt.Errorf("meme job %s via TentaCron for model %d: %w", jobID, p.ModelID, err))
	}
	resultZip, err := tc.FetchResultByID(ctx, jobID)
	if err != nil {
		_ = runs.UpdateStatus(p.ModelID, models.MemeRunStatusFailed, err.Error())
		return modelstore.ServiceFailed(modelstore.ServiceMeme, fmt.Errorf("fetch MEME result for model %d: %w", p.ModelID, err))
	}

	// 5. Store the zip under the storage/data convention.
	filename := fmt.Sprintf("sim_%d.zip", model.ID)
	path, err := store.SaveZIP(ctx, model.ID, filename, resultZip)
	if err != nil {
		_ = runs.UpdateStatus(p.ModelID, models.MemeRunStatusFailed, err.Error())
		return fmt.Errorf("store MEME result zip for model %d: %w", p.ModelID, err)
	}

	// The solve succeeded; from here the model is reading results, so a later
	// ingest failure is not shown as a failed simulation.
	markModelProcessing(db, p.ModelID)

	// 6. Enqueue the ingest: parse the stored zip via Coati into the
	//    R2 tables. Dispatch's job ends here: the terminal 'completed'/'failed'
	//    transition is owned by the ingest handler (completed on parse success,
	//    failed with the parse error on failure), so dispatch must NOT pre-mark
	//    'completed' before the parse has run.
	if err := enq.EnqueueIngestMeme(ctx, IngestMemeResultPayload{ModelID: p.ModelID, UserID: p.UserID, ZipPath: path}); err != nil {
		_ = runs.UpdateStatus(p.ModelID, models.MemeRunStatusFailed, err.Error())
		return fmt.Errorf("enqueue ingest_meme_result for model %d: %w", p.ModelID, err)
	}
	log.Infof("model %d: enqueued MEME result ingest for stored zip %s, terminal status owned by the ingest", model.ID, path)

	if submittedNow {
		log.Infof("model %d: MEME dispatch complete, result saved to %s (%d bytes)", model.ID, path, len(resultZip))
	}
	return nil
}

// checkMemeSize refuses a job whose estimated solve memory exceeds maxMemoryMB,
// so a model the server cannot solve fails at once with its size instead of
// being killed inside MEME. A maxMemoryMB of 0 sets no limit; the estimate is
// logged either way.
func checkMemeSize(job []byte, maxMemoryMB int) error {
	size, err := meme.EstimateSize(job)
	if err != nil {
		return err
	}
	logger.ForComponent("job:dispatch_meme").Infof("MEME job: %d combinations, %d timesteps, estimated %d MB", size.Combinations, size.Timesteps, size.MemoryMB)
	if maxMemoryMB > 0 && size.MemoryMB > maxMemoryMB {
		return fmt.Errorf("estimated solve memory %d MB (%d combinations, %d timesteps) exceeds the %d MB limit per MEME job", size.MemoryMB, size.Combinations, size.Timesteps, maxMemoryMB)
	}
	return nil
}
