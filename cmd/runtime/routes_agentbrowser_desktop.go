package main

import (
	"net/http"

	"github.com/coder/websocket"
	"github.com/ly-solutions/harnessly/internal/agentbrowser"
	"github.com/ly-solutions/harnessly/internal/gate"
	"github.com/ly-solutions/harnessly/internal/sameorigin"
)

// The desktop app's page carries the CDP of the app's browser helper (Chromium on the person's computer) over this
// WebSocket: ?device= is the app's own id, ?name= the computer's name for the profile. The browser shows up as the
// profile "Browser on <computer>", which the agent's chrome_* tools use like any attached Chrome.
func agentBrowserDesktopRoutes(d deps, a *agentbrowser.ProfileAccess) []gate.Route {
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if sameorigin.Refuse(w, r) {
			return
		}
		if !d.SessionOK(r) {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if !a.Manager.Enabled() {
			http.Error(w, "Agent browser is disabled", http.StatusServiceUnavailable)
			return
		}
		if err := a.Store.Err(); err != nil {
			http.Error(w, err.Error(), http.StatusServiceUnavailable)
			return
		}
		device := r.URL.Query().Get("device")
		if agentbrowser.DesktopDevice(agentbrowser.DesktopScheme+device) == "" || len(device) > 48 {
			http.Error(w, "Invalid device", http.StatusBadRequest)
			return
		}
		if _, err := a.Store.EnsureDesktop(device, r.URL.Query().Get("name")); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer ws.CloseNow()
		_ = a.Manager.Desktop().Serve(r.Context(), device, ws)
	})
	return []gate.Route{{Match: func(r *http.Request) bool { return pathIs(r, "/api/agent-browser/desktop") }, Handler: handler}}
}
