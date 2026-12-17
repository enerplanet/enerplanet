package resultservice

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

// A model resampled to a daily (24H) step has its snapshot calendar emitted as
// bare dates, with no time component, so the timestep must parse without one.
// Before this was accepted, every time-series row of a daily model was skipped
// and only the non-time-series tables (capacities, costs) ingested — a model
// that "completed" with empty carrier/system balance results.
func TestParseTimestamp_acceptsDailyBareDate(t *testing.T) {
	want := time.Date(2023, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, s := range []string{"2023-01-01", "2023-01-01T00:00:00", "2023-01-01 00:00:00", "2023-01-01T00:00:00Z"} {
		ts, ok := parseTimestamp(s)
		assert.True(t, ok, "should parse %q", s)
		assert.Equal(t, want, ts.UTC(), s)
	}
}

// The PyPSA voltage/power streaming path parses the row's leading timestamp
// through parseTimestampFromRow; it must accept the same layouts, or a daily
// model ingests nothing there while its line-loading table still fills.
func TestParseTimestampFromRow_acceptsDailyBareDate(t *testing.T) {
	want := time.Date(2023, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, s := range []string{"2023-01-01", "2023-01-01 00:00:00", "2023-01-01T00:00:00"} {
		ts, ok := parseTimestampFromRow([]string{s, "1.0"})
		assert.True(t, ok, "should parse %q", s)
		assert.Equal(t, want, ts.UTC(), s)
	}
	_, ok := parseTimestampFromRow(nil)
	assert.False(t, ok)
}
