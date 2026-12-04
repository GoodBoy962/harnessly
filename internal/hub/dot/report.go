package dot

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/ly-solutions/harnessly/internal/safego"
)

// RunIDPrefix marks a Dot worker run among the runs whose reports reach the hub as automations.result.
const RunIDPrefix = "dr_"

// Outcomes a worker reports through the machine agent's /automations/report.
const (
	OutcomeQuiet  = "quiet"  // already done or cancelled: close without a word to the person
	OutcomeUrgent = "urgent" // the person must know now: a push besides the line in the Dot chat
)

// machineReport is the automations.result event of a machine agent: the worker's report relayed by the agent of the
// machine it ran on (internal/agent/local.go automationReport).
type machineReport struct {
	RunID       string `json:"runId"`
	ResultToken string `json:"resultToken"`
	Summary     string `json:"summary"`
	Outcome     string `json:"outcome"`
	Body        string `json:"body"`
	Error       string `json:"error"`
}

// IsRun says whether a run id is a Dot worker's.
func IsRun(runID string) bool { return strings.HasPrefix(runID, RunIDPrefix) }

// MachineReport takes a worker's report relayed by a machine agent. It answers whether the report was Dot's (then
// nobody else should take it); the work runs off the link's goroutine.
func (s *Service) MachineReport(machineID string, raw json.RawMessage) bool {
	var e machineReport
	if json.Unmarshal(raw, &e) != nil || !IsRun(e.RunID) {
		return false
	}
	if e.ResultToken == "" {
		return true
	}
	safego.Go("dot report", func() {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := s.takeMachineReport(ctx, machineID, e); err != nil {
			s.d.Log.Warn("dot report not taken", "machine", machineID, "run", e.RunID, "error", err)
		}
	})
	return true
}

func (s *Service) takeMachineReport(ctx context.Context, machineID string, e machineReport) error {
	var ranOn string
	err := s.d.DB.QueryRow(ctx, `SELECT machine_id FROM dot_worker_runs WHERE id = ?`, e.RunID).Scan(&ranOn)
	if errors.Is(err, sql.ErrNoRows) {
		return errors.New("unknown run")
	}
	if err != nil {
		return err
	}
	// Only the machine the run was started on may report it: another machine of the hub holding a stolen token
	// cannot speak for it.
	if ranOn != machineID {
		return errors.New("report from another machine")
	}
	_, err = s.HandleReport(ctx, ReportOf(e.RunID, e.ResultToken, e.Summary, e.Outcome, e.Body, e.Error))
	return err
}

// ReportOf is the worker report a machine agent's relayed fields stand for.
func ReportOf(runID, token, summary, outcome, body, errText string) WorkerReport {
	outcome = strings.ToLower(strings.TrimSpace(outcome))
	return WorkerReport{
		RunID:       runID,
		ResultToken: token,
		Quiet:       outcome == OutcomeQuiet,
		Urgent:      outcome == OutcomeUrgent,
		Body:        strings.TrimSpace(summary),
		StepNote:    clip(strings.TrimSpace(body), 2000),
		Error:       clip(strings.TrimSpace(errText), 2000),
	}
}

func clip(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}
