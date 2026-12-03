package agentbrowser

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// TestDesktopChrome drives a real Chrome through the desktop tunnel: the test plays the app's page, relaying the
// runtime's WebSocket to the browser as the page relays it to the helper's pipe.
func TestDesktopChrome(t *testing.T) {
	addr := lifecycleExternalChrome(t)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, addr+"/json/version", nil)
	res, err := http.DefaultClient.Do(req)
	must(t, err)
	var version struct{ WebSocketDebuggerURL string }
	must(t, json.NewDecoder(res.Body).Decode(&version))
	_ = res.Body.Close()

	dir := t.TempDir()
	s := OpenProfiles(dir, "")
	p, err := s.EnsureDesktop("mac1", "Mac")
	must(t, err)
	m := New(Config{DataDir: dir, LookupProfile: s.Lookup, ProfileOf: func(string) string { return p.ID }})
	defer m.Close()

	browser, _, err := websocket.Dial(ctx, version.WebSocketDebuggerURL, nil)
	must(t, err)
	browser.SetReadLimit(-1)
	defer browser.CloseNow()
	page, _, err := websocket.Dial(ctx, desktopServer(t, m, "mac1"), nil)
	must(t, err)
	page.SetReadLimit(-1)
	defer page.CloseNow()
	relay := func(from, to *websocket.Conn) {
		for {
			kind, msg, err := from.Read(ctx)
			if err != nil || to.Write(ctx, kind, msg) != nil {
				return
			}
		}
	}
	go relay(page, browser)
	go relay(browser, page)
	waitConnected(t, m, "mac1", true)

	i, err := m.InstanceFor(ctx, "chat")
	must(t, err)
	if i.Profile().ID != p.ID || i.Profile().Kind != "attached" {
		t.Fatalf("profile: %+v", i.Profile())
	}
	tab, err := i.NewTab(ctx, "chat", "agent", "about:blank")
	must(t, err)
	if got := string(evaluate(t, i, tab.ID, "6*7")); got != "42" {
		t.Fatalf("evaluate through the tunnel: %s", got)
	}
	must(t, m.CloseConversation(ctx, "chat"))
}
