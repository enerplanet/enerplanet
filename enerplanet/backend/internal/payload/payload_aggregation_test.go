package payload

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

func day(y, m, d int) time.Time { return time.Date(y, time.Month(m), d, 0, 0, 0, 0, time.UTC) }

// The auto ladder: a ~3-week model stays hourly, a quarter goes 8h, a year goes
// daily — the boundaries the issue pins.
func TestAutoResolution(t *testing.T) {
	cases := []struct {
		name string
		from time.Time
		to   time.Time
		want int
	}{
		{"two days stays hourly", day(2023, 1, 1), day(2023, 1, 2), 60},
		{"20 days stays hourly", day(2023, 1, 1), day(2023, 1, 21), 60},
		{"21 days goes 8h", day(2023, 1, 1), day(2023, 1, 22), 480},
		{"a quarter goes 8h", day(2023, 1, 1), day(2023, 3, 31), 480},
		{"a year goes daily", day(2023, 1, 1), day(2023, 12, 31), 1440},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, autoResolution(spanMinutes(tc.from, tc.to)))
		})
	}
}

func TestAggregationResolutionTokens(t *testing.T) {
	from, to := day(2023, 1, 1), day(2023, 12, 31) // a year: auto would be 1440
	for token, want := range map[string]int{
		"1h":  60,
		"8h":  480,
		"24h": 1440,
		"auto": 1440,
		"":     1440, // absent token defaults to auto
		"wat":  1440, // unknown token defaults to auto
	} {
		assert.Equal(t, want, aggregationResolution(map[string]interface{}{"aggregationResolution": token}, from, to), "token %q", token)
	}
	assert.Equal(t, 1440, aggregationResolution(map[string]interface{}{}, from, to), "absent key")
}
