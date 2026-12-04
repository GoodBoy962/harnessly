package mcprecipe

import (
	"encoding/json"
	"testing"
	"time"
)

func TestObservabilityMetricHysteresis(t *testing.T) {
	now := time.Date(2026, 12, 4, 17, 0, 0, 0, time.UTC)
	m := Metric{Path: "data.1", Above: 7, ResetBelow: 4, Cooldown: "5m"}
	var memo json.RawMessage
	for _, step := range []struct {
		sample string
		offset time.Duration
		count  int
	}{
		{"5", 0, 1}, {"5", time.Minute, 0}, {"7", 2 * time.Minute, 1},
		{"6", 3 * time.Minute, 0}, {"3", 4 * time.Minute, 0}, {"8", 5 * time.Minute, 0},
		{"8", 8 * time.Minute, 1}, {"8", 9 * time.Minute, 0},
	} {
		got, err := m.evaluate(map[string]any{"data": []any{0, step.sample}}, &memo, now.Add(step.offset))
		if err != nil || len(got) != step.count {
			t.Fatalf("at %v got %#v: %v", step.offset, got, err)
		}
	}
	m.Path = "value"
	memo = nil
	if got, err := m.evaluate("value\n9", &memo, now); err != nil || len(got) != 1 {
		t.Fatalf("HogQL scalar: %#v %v", got, err)
	}
	if got, err := m.evaluate("value\n9", &memo, now.Add(time.Minute)); err != nil || len(got) != 0 {
		t.Fatalf("unchanged HogQL scalar: %#v %v", got, err)
	}
}

func TestObservabilityLogGroupStableID(t *testing.T) {
	parse := func(text string) map[string]any {
		result, err := logGroups(" occurrences | service.name | signature\n---+---+---\n" + text)
		if err != nil {
			t.Fatal(err)
		}
		return result.([]any)[0].(map[string]any)
	}
	a, b := parse("2 | app | invalid token #"), parse("5 | app | invalid token #")
	if a["id"] != b["id"] || b["occurrences"] != 5 {
		t.Fatalf("group identity depends on occurrence count: %v, %v", a, b)
	}
}
