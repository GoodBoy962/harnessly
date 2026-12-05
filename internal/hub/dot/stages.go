package dot

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

// Metis sorts first and works second (docs/hub/metis-two-steps.md). The sorting step is the cheap run of an
// event (haiku): does it matter, who waits, can Metis help, its importance with why. Only an event it rates at
// WorkStepFloor or above gets the work step: the same event again on a stronger model with the whole environment of
// the chat, looking for context and links in other chats, the lakehouse, the tracker and memory (the reference: an
// own message about «Цветы для Элджернона» answered from two other chats, РАМТ). The work step rewrites the sorting's
// message, so the feed keeps one item per event, and the sorting's text stays when the work step fails.

// WorkStepFloor is the importance from which a sorted event gets the work step.
const WorkStepFloor = 4

func workStage(run WorkerRun) bool {
	var e BusDeltaContext
	return json.Unmarshal([]byte(run.PromptContext), &e) == nil && e.Stage == "work"
}

// sortedMessage is the id of the sorting's message a work step rewrites; "" for any other run.
func sortedMessage(run WorkerRun) string {
	var e BusDeltaContext
	if run.TriggerKind != TriggerDelta || json.Unmarshal([]byte(run.PromptContext), &e) != nil || e.Stage != "work" {
		return ""
	}
	return e.Sorted
}

// queueWorkStep queues the work step of a sorted event whose message rates at WorkStepFloor or more.
func (s *Service) queueWorkStep(ctx context.Context, run WorkerRun, msg Message) {
	if run.TriggerKind != TriggerDelta || run.SafetyMode != SafetyReadOnlyDraft || msg.Importance < WorkStepFloor || msg.ID == "" {
		return
	}
	var e BusDeltaContext
	if json.Unmarshal([]byte(run.PromptContext), &e) != nil || e.Stage != "" {
		return
	}
	e.Stage, e.Sorted = "work", msg.ID
	e.Sorting = clip(fmt.Sprintf("важность %d: %s. %s", msg.Importance, msg.ImportanceWhy, msg.Body), 1200)
	raw, err := json.Marshal(e)
	if err != nil {
		return
	}
	if _, err := s.QueueRun(ctx, run.UserID, TriggerDelta, run.SourceKind, run.DedupeKey+":work", run.WatchItemID, string(raw)); err != nil {
		s.d.Log.Warn("dot work step not queued", "run", run.ID, "error", err)
	}
}

// rewriteSorted puts the work step's text, card and buttons on the sorting's message.
func (s *Service) rewriteSorted(ctx context.Context, m Message) error {
	att, _ := json.Marshal(m.Attachment)
	if m.Attachment == nil {
		att = []byte("null")
	}
	acts, _ := json.Marshal(m.Actions)
	res, _ := json.Marshal(m.Result)
	if m.Result == nil {
		res = []byte("")
	}
	r, err := s.d.DB.Exec(ctx, `UPDATE dot_messages SET body = ?, step_note = ?, attachment_json = ?, actions_json = ?,
		result_json = ?, importance = ?, importance_why = ?, area = ?, worker_chat_id = ?, worker_machine_id = ?
		WHERE id = ? AND user_id = ?`,
		m.Body, m.StepNote, string(att), string(acts), string(res), m.Importance, m.ImportanceWhy, m.Area,
		m.WorkerChatID, m.WorkerMachineID, m.ID, m.UserID)
	if err != nil {
		return err
	}
	if n, _ := r.RowsAffected(); n == 0 {
		return fmt.Errorf("sorted message %s is gone", m.ID)
	}
	return nil
}

// stagePrompt is what the run is told of its step.
func stagePrompt(run WorkerRun) string {
	var e BusDeltaContext
	if run.TriggerKind != TriggerDelta || json.Unmarshal([]byte(run.PromptContext), &e) != nil {
		return ""
	}
	if e.Stage == "work" {
		return "Это шаг работы: сортировка уже решила, что событие важно (" + strings.TrimSpace(e.Sorting) + "). " +
			"Теперь найди всё, что поможет человеку: контекст и связи в других переписках (harnessly connectors → connector read по другим чатам и поиск), " +
			"лейкхаус, CRM, трекер, память. Как с «Цветами для Элджернона»: ответ нашёлся в двух других чатах, и Метис их связал. " +
			"Итог заменит сообщение сортировки: напиши его целиком, с черновиком или действием, если они уместны."
	}
	return fmt.Sprintf("Это шаг сортировки, он должен быть быстрым: сверь факт одной-тремя командами, реши, важно ли, кто ждёт и может ли Метис помочь (контекст, связь, черновик, действие), поставь --importance и --why. "+
		"Глубокий поиск связей по другим чатам и данным не делай: при важности %d и выше хаб сам запустит шаг работы с полным поиском. "+
		"Если Метис может помочь контекстом из других мест (как со своим вопросом маме про спектакль), ставь важность не ниже %d.", WorkStepFloor, WorkStepFloor)
}
