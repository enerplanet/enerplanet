package meme

import (
	"encoding/json"
	"fmt"
)

// WithTimeAggregation resamples the solve to a coarser step (minutes) while the
// input axis and series stay hourly. A step of 60 or less is a no-op, and the
// caller must apply it on the Calliope leg only: PyPSA rejects time_aggregation.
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

// pandasFrequency renders minutes as the pandas frequency MEME expects (480 -> "8H").
func pandasFrequency(minutes int) string {
	if minutes%60 == 0 {
		return fmt.Sprintf("%dH", minutes/60)
	}
	return fmt.Sprintf("%dmin", minutes)
}
