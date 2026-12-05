package dot

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// Sorting first, work second: a sorted event rated 4 or more gets the work step on a stronger model, which
// rewrites the sorting's message instead of posting a second one; an event rated lower gets none.
func TestSortedEventGetsTheWorkStepOnItsOwnMessage(t *testing.T) {
	s, links, _, _ := setupDot(t)
	links.online["m1"] = true
	ctx := context.Background()
	report := func(i int, rep WorkerReport) *Message {
		t.Helper()
		if err := s.DispatchQueued(ctx); err != nil {
			t.Fatal(err)
		}
		if len(links.calls) <= i {
			t.Fatalf("no dispatch %d", i)
		}
		p := links.calls[i]
		rep.RunID, _ = p["runId"].(string)
		rep.ResultToken, _ = p["resultToken"].(string)
		msg, err := s.HandleReport(ctx, rep)
		if err != nil {
			t.Fatal(err)
		}
		return msg
	}
	ev, _ := json.Marshal(BusDeltaContext{EventID: "e1", Type: "chat.message", Source: "tgaccount", Actor: "Мама",
		Summary: "Что за спектакль в субботу?", Facts: map[string]string{"chat": "private"}})
	if _, err := s.QueueRun(ctx, "u1", TriggerDelta, SourceExternal, "tg:e1", "", string(ev)); err != nil {
		t.Fatal(err)
	}
	sorted := report(0, WorkerReport{Body: "Мама спрашивает про спектакль в субботу.", Importance: 4, ImportanceWhy: "Ждёт близкий человек"})
	if sorted == nil || sorted.ID == "" {
		t.Fatalf("sorting posted nothing: %+v", sorted)
	}
	if err := s.DispatchQueued(ctx); err != nil {
		t.Fatal(err)
	}
	if len(links.calls) != 2 {
		t.Fatalf("work step not dispatched: %d calls", len(links.calls))
	}
	if links.calls[0]["model"] != "haiku" || links.calls[1]["model"] != "sonnet" {
		t.Fatalf("models: sorting %v, work %v", links.calls[0]["model"], links.calls[1]["model"])
	}
	work := report(1, WorkerReport{Body: "Мама спрашивает про «Цветы для Элджернона»: это спектакль в РАМТе, Соня и Антон писали о нём.",
		Importance: 4, ImportanceWhy: "Ждёт близкий человек"})
	if work == nil || work.ID != sorted.ID {
		t.Fatalf("work step did not rewrite the sorting's message: %+v vs %s", work, sorted.ID)
	}
	msgs, err := s.ListMessages(ctx, "u1", 50)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, m := range msgs {
		if m.Role == RoleDot {
			n++
			if !strings.Contains(m.Body, "РАМТ") {
				t.Fatalf("feed keeps the sorting's text: %q", m.Body)
			}
		}
	}
	if n != 1 {
		t.Fatalf("one event, %d items", n)
	}
	// The work step does not queue another one; a minor event gets none.
	ev2, _ := json.Marshal(BusDeltaContext{EventID: "e2", Type: "chat.message", Source: "tgaccount", Summary: "ок"})
	if _, err := s.QueueRun(ctx, "u1", TriggerDelta, SourceExternal, "tg:e2", "", string(ev2)); err != nil {
		t.Fatal(err)
	}
	report(2, WorkerReport{Body: "Мелочь.", Importance: 2, ImportanceWhy: "FYI"})
	if err := s.DispatchQueued(ctx); err != nil {
		t.Fatal(err)
	}
	if len(links.calls) != 3 {
		t.Fatalf("extra runs: %d", len(links.calls))
	}
}
