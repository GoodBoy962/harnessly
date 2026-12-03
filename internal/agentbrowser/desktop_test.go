package agentbrowser

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/ly-solutions/harnessly/internal/cdp"
)

// desktopServer stands for the runtime's desktop route: each WebSocket is the app of device.
func desktopServer(t *testing.T, m *Manager, device string) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		_ = m.Desktop().Serve(r.Context(), device, ws)
	}))
	t.Cleanup(server.Close)
	return "ws" + strings.TrimPrefix(server.URL, "http")
}

func waitConnected(t *testing.T, m *Manager, device string, want bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for m.Desktop().Connected(device) != want {
		if time.Now().After(deadline) {
			t.Fatalf("connected = %v, want %v", !want, want)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// fakeApp answers Browser.getVersion with its name, as the app's browser would through the page.
func fakeApp(ctx context.Context, t *testing.T, url, name string) *websocket.Conn {
	t.Helper()
	ws, _, err := websocket.Dial(ctx, url, nil)
	must(t, err)
	go func() {
		for {
			_, msg, err := ws.Read(ctx)
			if err != nil {
				return
			}
			var call struct {
				ID     json.RawMessage `json:"id"`
				Method string          `json:"method"`
			}
			if json.Unmarshal(msg, &call) != nil {
				continue
			}
			reply, _ := json.Marshal(map[string]any{"id": call.ID, "result": map[string]string{"product": name}})
			_ = ws.Write(ctx, websocket.MessageText, reply)
		}
	}()
	return ws
}

func product(ctx context.Context, t *testing.T, c *cdp.Conn) (string, error) {
	t.Helper()
	raw, err := c.Call(ctx, "Browser.getVersion", nil, "")
	if err != nil {
		return "", err
	}
	var v struct{ Product string }
	_ = json.Unmarshal(raw, &v)
	return v.Product, nil
}

func TestDesktopTunnel(t *testing.T) {
	m := New(Config{DataDir: t.TempDir()})
	defer m.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	endpoint := DesktopScheme + "mac1"
	if _, err := m.dialAttached(ctx, endpoint, nil); !errors.Is(err, ErrDesktopOffline) {
		t.Fatalf("offline dial: %v", err)
	}
	if _, err := m.dialAttached(ctx, DesktopScheme+"../x", nil); err == nil {
		t.Fatal("bad device accepted")
	}
	url := desktopServer(t, m, "mac1")
	first := fakeApp(ctx, t, url, "first")
	waitConnected(t, m, "mac1", true)

	a, err := m.dialAttached(ctx, endpoint, nil)
	must(t, err)
	go func() { _ = a.Run(ctx) }()
	if got, err := product(ctx, t, a); err != nil || got != "first" {
		t.Fatalf("first client: %q %v", got, err)
	}
	// A newer client takes the helper's single pipe over; the older one is closed, not left to hang.
	b, err := m.dialAttached(ctx, endpoint, nil)
	must(t, err)
	go func() { _ = b.Run(ctx) }()
	if got, err := product(ctx, t, b); err != nil || got != "first" {
		t.Fatalf("second client: %q %v", got, err)
	}
	if _, err := product(ctx, t, a); err == nil {
		t.Fatal("replaced client still answered")
	}
	// A reconnected app (a reloaded page) replaces the old connection and closes its client.
	second := fakeApp(ctx, t, url, "second")
	defer second.CloseNow()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := product(ctx, t, b); err != nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("client of the replaced app still answers")
		}
		time.Sleep(20 * time.Millisecond)
	}
	c, err := m.dialAttached(ctx, endpoint, nil)
	must(t, err)
	go func() { _ = c.Run(ctx) }()
	if got, err := product(ctx, t, c); err != nil || got != "second" {
		t.Fatalf("after reconnect: %q %v", got, err)
	}
	_ = first.CloseNow()
	_ = second.Close(websocket.StatusNormalClosure, "")
	waitConnected(t, m, "mac1", false)
	if _, err := product(ctx, t, c); err == nil {
		t.Fatal("client of a gone app still answered")
	}
}

func TestDesktopProfile(t *testing.T) {
	dir := t.TempDir()
	s := OpenProfiles(dir, "")
	p, err := s.EnsureDesktop("mac1", "  Studio's\nMacBook  ")
	must(t, err)
	if p.ID != "desktop-mac1" || p.Kind != "attached" || p.CDP != "desktop:mac1" || p.Name != "Browser on Studio's MacBook" {
		t.Fatalf("profile: %+v", p)
	}
	again, err := s.EnsureDesktop("mac1", "Other name")
	must(t, err)
	if again.Name != p.Name || again.CreatedAt != p.CreatedAt {
		t.Fatalf("second connection changed the profile: %+v", again)
	}
	other, err := s.EnsureDesktop("mac2", "Studio's MacBook")
	must(t, err)
	if other.Name != "Browser on Studio's MacBook (2)" {
		t.Fatalf("same computer name: %q", other.Name)
	}
	if _, err := s.EnsureDesktop(strings.Repeat("x", 60), "Mac"); err == nil {
		t.Fatal("too long device id accepted")
	}
	// The registry stays readable after a desktop profile is written.
	if reopened := OpenProfiles(dir, ""); reopened.Err() != nil {
		t.Fatal(reopened.Err())
	}

	m := New(Config{DataDir: dir, LookupProfile: s.Lookup, ProfileOf: func(string) string { return p.ID }})
	defer m.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	if st := m.ReadyFor(ctx, "chat"); st.State != "error" || !strings.Contains(st.Error, "desktop app") {
		t.Fatalf("offline status: %+v", st)
	}
	app := fakeApp(ctx, t, desktopServer(t, m, "mac1"), "app")
	defer app.CloseNow()
	waitConnected(t, m, "mac1", true)
	if st := m.ReadyFor(ctx, "chat"); st.State != "up" {
		t.Fatalf("online status: %+v", st)
	}
}
