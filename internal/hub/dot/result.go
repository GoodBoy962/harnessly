package dot

import (
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
)

var telegramThreadRE = regexp.MustCompile(`^-?[0-9]{1,20}$`)
var resultWidgetID = regexp.MustCompile(`^dot-[0-9a-f]{16}$`)

// Result carries display data for one typed card in the Dot feed.
type ResultTopic struct {
	Title string   `json:"title"`
	Lines []string `json:"lines"`
}

type Result struct {
	Topics    []ResultTopic `json:"topics,omitempty"`
	Kind      string        `json:"kind"`
	Title     string        `json:"title,omitempty"`
	Subtitle  string        `json:"subtitle,omitempty"`
	Text      string        `json:"text,omitempty"`
	URL       string        `json:"url,omitempty"`
	From      string        `json:"from,omitempty"`
	To        string        `json:"to,omitempty"`
	Departure string        `json:"departure,omitempty"`
	Arrival   string        `json:"arrival,omitempty"`
	Duration  string        `json:"duration,omitempty"`
	Value     string        `json:"value,omitempty"`
	Status    string        `json:"status,omitempty"`
	Stages    []string      `json:"stages,omitempty"`
	Stage     int           `json:"stage,omitempty"`
	Points    []float64     `json:"points,omitempty"`
	Recipient string        `json:"recipient,omitempty"`
	ChatID    string        `json:"chatId,omitempty"`
	Choices   []string      `json:"choices,omitempty"`
	WidgetID  string        `json:"widgetId,omitempty"`
}

func cleanResult(in *Result) *Result {
	if in == nil {
		return nil
	}
	r := *in
	switch r.Kind {
	case "ticket", "deal", "issue", "mr", "metric", "alert", "doc", "message", "choice", "widget", "digest":
	default:
		return nil
	}
	if r.Kind == "widget" && !resultWidgetID.MatchString(r.WidgetID) {
		return nil
	}
	for _, field := range []*string{&r.Title, &r.Subtitle, &r.From, &r.To, &r.Departure, &r.Arrival, &r.Duration, &r.Value, &r.Status, &r.Recipient, &r.ChatID, &r.WidgetID} {
		*field = clip(strings.TrimSpace(*field), 240)
	}
	r.Text = clip(strings.TrimSpace(r.Text), 4000)
	if u, err := url.Parse(r.URL); err != nil || len(r.URL) > 2000 || u.Scheme != "https" || u.Host == "" || u.User != nil {
		r.URL = ""
	}
	cleanList := func(values []string, limit int) []string {
		out := make([]string, 0, min(len(values), limit))
		for _, v := range values[:min(len(values), limit)] {
			if v = clip(strings.TrimSpace(v), 180); v != "" {
				out = append(out, v)
			}
		}
		return out
	}
	r.Stages = cleanList(r.Stages, 8)
	r.Choices = cleanList(r.Choices, 4)
	r.Topics = nil
	if r.Kind == "digest" {
		for _, topic := range in.Topics[:min(len(in.Topics), 8)] {
			title := clip(strings.TrimSpace(topic.Title), 100)
			lines := cleanList(topic.Lines, 8)
			if title != "" && len(lines) > 0 {
				r.Topics = append(r.Topics, ResultTopic{Title: title, Lines: lines})
			}
		}
	}
	r.Points = r.Points[:min(len(r.Points), 64)]
	r.Stage = max(0, min(r.Stage, len(r.Stages)-1))
	return &r
}

func decodeResult(raw string) *Result {
	var result Result
	if raw == "" || json.Unmarshal([]byte(raw), &result) != nil {
		return nil
	}
	return cleanResult(&result)
}

func applyResultActions(rep *WorkerReport) {
	if rep.Result == nil || rep.Result.Kind != "message" || rep.Result.Text == "" {
		return
	}
	if rep.Attachment == nil {
		rep.Attachment = &Attachment{Kind: "draft", Title: rep.Result.Recipient, Preview: rep.Result.Text}
		if telegramThreadRE.MatchString(rep.Result.ChatID) {
			rep.Attachment.Meta = map[string]string{"telegramChat": rep.Result.ChatID}
			rep.Actions = append(rep.Actions, ActionButton{ID: "send_tg", Kind: "send_tg", Label: "Отправить", Primary: true, DoneText: "Отправлено"})
		}
	}
	editable := false
	for _, action := range rep.Actions {
		editable = editable || action.Kind == "edit"
	}
	if !editable {
		rep.Actions = append(rep.Actions, ActionButton{ID: "edit_draft", Kind: "edit", Label: "Изменить"})
	}
}
