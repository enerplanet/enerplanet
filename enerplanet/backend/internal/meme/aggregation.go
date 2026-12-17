package meme

import (
	"encoding/json"
	"fmt"
)

// WithTimeAggregation sets experiment.time_aggregation on a translated MEME job
// so the solve runs on a coarser step (minutes) than the hourly input, via
// MEME's resample. The model's time axis and inline series stay hourly; only
// the solve is aggregated.
//
// Only the Calliope targets support time_aggregation (PyPSA rejects it), so the
// caller must apply this on the Calliope leg only. A step of 60 or less is a
// no-op: the base axis is already hourly, so the job is returned unchanged.
//
// The value is merged into the job's existing experiment object, so the T1K
// mapping's other experiment fields (mode, objective, solver) are preserved.
func WithTimeAggregation(job []byte, minutes int) ([]byte, error) {
	if minutes <= 60 {
		return job, nil
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(job, &top); err != nil {
		return nil, fmt.Errorf("meme: decode job for time aggregation: %w", err)
	}
	var experiment map[string]json.RawMessage
	if raw, ok := top["experiment"]; ok {
		if err := json.Unmarshal(raw, &experiment); err != nil {
			return nil, fmt.Errorf("meme: decode job experiment for time aggregation: %w", err)
		}
	}
	if experiment == nil {
		experiment = map[string]json.RawMessage{}
	}
	ta, err := json.Marshal(map[string]string{
		"method":     "resample",
		"resolution": pandasFrequency(minutes),
	})
	if err != nil {
		return nil, fmt.Errorf("meme: encode time aggregation: %w", err)
	}
	experiment["time_aggregation"] = ta
	encoded, err := json.Marshal(experiment)
	if err != nil {
		return nil, fmt.Errorf("meme: encode job experiment: %w", err)
	}
	top["experiment"] = encoded
	out, err := json.Marshal(top)
	if err != nil {
		return nil, fmt.Errorf("meme: encode job: %w", err)
	}
	return out, nil
}

// pandasFrequency renders a step length in minutes as the pandas frequency
// string MEME expects (e.g. 480 -> "8H").
func pandasFrequency(minutes int) string {
	if minutes%60 == 0 {
		return fmt.Sprintf("%dH", minutes/60)
	}
	return fmt.Sprintf("%dmin", minutes)
}
