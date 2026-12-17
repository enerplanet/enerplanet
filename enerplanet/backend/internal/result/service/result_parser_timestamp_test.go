package resultservice

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

// A daily (24H) resample emits bare dates, with no time component.
func TestParseTimestamp_acceptsDailyBareDate(t *testing.T) {
	want := time.Date(2023, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, s := range []string{"2023-01-01", "2023-01-01T00:00:00", "2023-01-01 00:00:00", "2023-01-01T00:00:00Z"} {
		ts, ok := parseTimestamp(s)
		assert.True(t, ok, "should parse %q", s)
		assert.Equal(t, want, ts.UTC(), s)
	}
}

// parseTimestampFromRow carries the same gap on the PyPSA voltage/power path.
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
