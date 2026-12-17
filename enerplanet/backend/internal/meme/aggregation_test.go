package meme

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestWithTimeAggregation_resamplesAndPreservesExperiment(t *testing.T) {
	job := []byte(`{"experiment":{"mode":"plan","objective":"min_cost","solver":{"name":"highs"}}}`)
	out, err := WithTimeAggregation(job, 480)
	require.NoError(t, err)

	var got struct {
		Experiment struct {
			Mode            string `json:"mode"`
			Objective       string `json:"objective"`
			TimeAggregation *struct {
				Method     string `json:"method"`
				Resolution string `json:"resolution"`
			} `json:"time_aggregation"`
		} `json:"experiment"`
	}
	require.NoError(t, json.Unmarshal(out, &got))
	require.NotNil(t, got.Experiment.TimeAggregation)
	assert.Equal(t, "resample", got.Experiment.TimeAggregation.Method)
	assert.Equal(t, "8H", got.Experiment.TimeAggregation.Resolution)
	// The mapping's own experiment fields survive the merge.
	assert.Equal(t, "plan", got.Experiment.Mode)
	assert.Equal(t, "min_cost", got.Experiment.Objective)
}

func TestWithTimeAggregation_hourlyIsNoop(t *testing.T) {
	job := []byte(`{"experiment":{"mode":"plan"}}`)
	out, err := WithTimeAggregation(job, 60)
	require.NoError(t, err)
	assert.JSONEq(t, string(job), string(out))
}

func TestWithTimeAggregation_createsExperimentWhenAbsent(t *testing.T) {
	out, err := WithTimeAggregation([]byte(`{"model":{}}`), 1440)
	require.NoError(t, err)
	assert.Contains(t, string(out), `"time_aggregation"`)
	assert.Contains(t, string(out), `"24H"`)
}

// The spine: a real T1K-translated job (not a synthetic one) gains the
// aggregation while keeping the mapping's own experiment fields.
func TestWithTimeAggregation_onTranslatedJob(t *testing.T) {
	translated, err := TranslatePayload(elOnlyPayload())
	require.NoError(t, err)

	out, err := WithTimeAggregation(translated.Job, 1440)
	require.NoError(t, err)

	var top struct {
		Experiment map[string]json.RawMessage `json:"experiment"`
	}
	require.NoError(t, json.Unmarshal(out, &top))
	var ta struct {
		Method     string `json:"method"`
		Resolution string `json:"resolution"`
	}
	require.NoError(t, json.Unmarshal(top.Experiment["time_aggregation"], &ta))
	assert.Equal(t, "resample", ta.Method)
	assert.Equal(t, "24H", ta.Resolution)
	// The mapping's own experiment fields survive the merge.
	assert.Contains(t, string(top.Experiment["solver"]), "highs")
}
