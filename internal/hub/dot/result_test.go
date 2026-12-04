package dot

import (
	"context"
	"testing"
	"time"
)

func TestDotResultRoundTrip(t *testing.T) {
	s, _, _, _ := setupDot(t)
	ctx := context.Background()
	report := WorkerReport{}
	applyReportArtifacts(&report, []map[string]any{{"kind": "dot_result", "result": map[string]any{
		"kind": "ticket", "title": "Example Air", "from": "DPS", "to": "SIN", "url": "javascript:alert(1)",
	}}}, time.Now())
	if report.Result == nil || report.Result.Kind != "ticket" || report.Result.URL != "" {
		t.Fatalf("unexpected result: %+v", report.Result)
	}
	msg, err := s.AppendMessage(ctx, Message{UserID: "u1", Role: RoleDot, Body: "Нашёл рейс.", Result: report.Result})
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.getMessage(ctx, "u1", msg.ID)
	if err != nil || got.Result == nil || got.Result.From != "DPS" || got.Result.To != "SIN" {
		t.Fatalf("stored result: %+v (%v)", got.Result, err)
	}
	items, err := s.ListMessages(ctx, "u1", 10)
	if err != nil || len(items) != 1 || items[0].Result == nil {
		t.Fatalf("feed: %+v (%v)", items, err)
	}
}

func TestDotDraftResultKeepsSendingExplicit(t *testing.T) {
	report := WorkerReport{Result: &Result{Kind: "message", Recipient: "Test Recipient", Text: "Draft", ChatID: "123"}}
	applyResultActions(&report)
	if report.Attachment == nil || len(report.Actions) != 2 || report.Actions[0].Kind != "send_tg" ||
		report.Attachment.Meta["telegramChat"] != "123" || report.Actions[0].Done {
		t.Fatalf("draft action missing: %+v", report)
	}
}
