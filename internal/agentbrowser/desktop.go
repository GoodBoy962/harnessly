package agentbrowser

import (
	"context"
	"errors"
	"strings"
	"sync"

	"github.com/coder/websocket"
	"github.com/ly-solutions/harnessly/internal/cdp"
)

// DesktopScheme is the CDP endpoint of an attached profile whose Chrome is the desktop app's browser helper on the
// person's computer. No port of that computer is open: the app's page carries the browser's CDP messages over a
// WebSocket to the runtime (Serve), and the runtime talks to it as to any attached Chrome.
const DesktopScheme = "desktop:"

// ErrDesktopOffline is what a call to a desktop profile gets while no app of that computer is connected.
var ErrDesktopOffline = errors.New("the browser on this computer is not connected: open the desktop app and turn on its browser in Settings → Browser")

// DesktopTunnels holds the connected desktop apps by their device id.
type DesktopTunnels struct {
	mu    sync.Mutex
	links map[string]*desktopLink
}

type desktopLink struct {
	ws      *websocket.Conn
	mu      sync.Mutex
	current *desktopSession
}

// desktopSession is one CDP client of a desktop browser. The helper has one pipe, so the newest client takes it over and
// the one before reads ErrClosed; message ids of cdp.Conn are random, so a late answer to the old client is ignored.
type desktopSession struct {
	link *desktopLink
	in   chan []byte
	done chan struct{}
	once sync.Once
}

func newDesktopTunnels() *DesktopTunnels { return &DesktopTunnels{links: map[string]*desktopLink{}} }

// DesktopDevice is the device id of a desktop endpoint, or "" for any other.
func DesktopDevice(endpoint string) string {
	device, ok := strings.CutPrefix(endpoint, DesktopScheme)
	if !ok || !profileID.MatchString(device) {
		return ""
	}
	return device
}

// Connected tells whether the app of this device is connected now.
func (t *DesktopTunnels) Connected(device string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.links[device] != nil
}

// Serve carries the device's browser over ws until either side closes. A second connection of the same device (a
// reloaded page, another window) replaces the first.
func (t *DesktopTunnels) Serve(ctx context.Context, device string, ws *websocket.Conn) error {
	ws.SetReadLimit(cdp.MaxMessage)
	link := &desktopLink{ws: ws}
	t.mu.Lock()
	old := t.links[device]
	t.links[device] = link
	t.mu.Unlock()
	if old != nil {
		old.closeSession(nil)
		_ = old.ws.Close(websocket.StatusGoingAway, "replaced by a newer connection")
	}
	defer func() {
		t.mu.Lock()
		if t.links[device] == link {
			delete(t.links, device)
		}
		t.mu.Unlock()
		link.closeSession(nil)
	}()
	for {
		kind, msg, err := ws.Read(ctx)
		if err != nil {
			return err
		}
		if kind != websocket.MessageText {
			continue
		}
		link.mu.Lock()
		s := link.current
		link.mu.Unlock()
		if s == nil {
			continue
		}
		select {
		case s.in <- msg:
		case <-s.done:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

// Dial opens a CDP client of the device's browser.
func (t *DesktopTunnels) Dial(_ context.Context, device string) (cdp.Transport, error) {
	t.mu.Lock()
	link := t.links[device]
	t.mu.Unlock()
	if link == nil {
		return nil, ErrDesktopOffline
	}
	s := &desktopSession{link: link, in: make(chan []byte, 64), done: make(chan struct{})}
	link.mu.Lock()
	old := link.current
	link.current = s
	link.mu.Unlock()
	if old != nil {
		old.close()
	}
	return s, nil
}

// closeSession closes the current client when it is s (any when s is nil).
func (l *desktopLink) closeSession(s *desktopSession) {
	l.mu.Lock()
	cur := l.current
	if cur != nil && (s == nil || cur == s) {
		l.current = nil
	} else {
		cur = nil
	}
	l.mu.Unlock()
	if cur != nil {
		cur.close()
	}
}

func (s *desktopSession) close() { s.once.Do(func() { close(s.done) }) }

func (s *desktopSession) Read(ctx context.Context) ([]byte, error) {
	select {
	case msg := <-s.in:
		return msg, nil
	case <-s.done:
		return nil, cdp.ErrClosed
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *desktopSession) Write(ctx context.Context, b []byte) error {
	select {
	case <-s.done:
		return cdp.ErrClosed
	default:
	}
	if err := s.link.ws.Write(ctx, websocket.MessageText, b); err != nil {
		s.link.closeSession(s)
		return cdp.ErrClosed
	}
	return nil
}

func (s *desktopSession) Close() error { s.link.closeSession(s); s.close(); return nil }

// dialAttached connects to an attached profile's Chrome: a CDP address, or a desktop app's browser.
func (m *Manager) dialAttached(ctx context.Context, endpoint string, handler cdp.EventHandler) (*cdp.Conn, error) {
	if strings.HasPrefix(endpoint, DesktopScheme) {
		device := DesktopDevice(endpoint)
		if device == "" {
			return nil, errors.New("invalid desktop browser endpoint")
		}
		t, err := m.desktop.Dial(ctx, device)
		if err != nil {
			return nil, err
		}
		return cdp.New(t, handler), nil
	}
	return cdp.Dial(ctx, endpoint, handler)
}

// Desktop is the registry of the desktop apps' browsers.
func (m *Manager) Desktop() *DesktopTunnels { return m.desktop }
