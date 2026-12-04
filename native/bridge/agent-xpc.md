# Harnessly Agent XPC

The GUI user LaunchAgent advertises `ru.harnessly.desktop.agent`. The app uses
`NSXPCConnection(machServiceName:options: [])`, exports `HLAppBrowser`, then calls
`HLAgentControl.attachWithReply:` after resuming the connection. The Agent is the
only listener and calls the app on that connection. Both peers set the code-signing
requirement before resuming the connection. The requirement pins the peer's
identifier and the shared Developer ID team under the Apple generic anchor.
The peers reject ad hoc signing.

`invoke:reply:` and `updateWorkspace:reply:` accept UTF-8 JSON in `NSData`.
The [schema](agent-xpc.schema.json) defines the messages. Run
`node tools/native-agent-xpc.mjs --write` to regenerate the Rust and ObjC types.

The app selects the browser profile from the call's workspace UUID. The hub
supplies the conversation ID outside of the tool arguments and the app scopes
its tab selection and ownership checks to that conversation. It checks
the deadline and workspace again just before input. It returns an MCP tool
result in `result`, or a structured refusal in `error`. If a connection drops
after the Agent sent a call, the outcome may be unknown. Both endpoints must
avoid replaying input on reconnect. A key identifies one call and must stay
bound to its original method, arguments and deadline within its workspace.

When needed the Agent opens the app with `--agent-background`, without
activation. The app establishes XPC before any call is forwarded. Browser calls
remain subject to workspace permissions and the person's control in the panel.

`upsert` binds a local workspace UUID to a hub origin and returns a public key
and the device name, OS and architecture. Pair through the hub's authenticated
`POST /api/me/devices`, then report the returned ID using `pair` and the same
origin. Repeating `upsert` gives the same key and the device ID if already known.
The private key and three permissions are managed by the Agent. `activate`
pauses old-space GUI input. `remove` clears the workspace pairing and permissions.
Both actions acknowledge with an empty result object.
