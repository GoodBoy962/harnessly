# Harnessly CEF prototype

This macOS arm64 target loads an HTTPS hub in CEF. It uses Rust 1.95.0,
Tauri 3.0.0-alpha.6, the matching CLI and a maintained copy of
tauri-runtime-cef 3.0.0-alpha.7. Cargo.lock pins the CEF distribution
through cef and cef-dll-sys at 154.5.0+154.0.34.

The fork starts at upstream commit `81bfb7ca8f1a17be1e48c9b0d167c77b2137f9d3`.
It makes both Tauri IPC transports opt in by webview, native main frame and
exact origin. The panel and popups have no IPC capability. On macOS, the stock bundler
builds an independent helper with its own renderer hook. The patch in
`vendor/` lets the bundler use the application binary for the helper
bundles before signing them. Its `cef_entry_point` runs the renderer from
the same runtime fork and keeps the transport policy in one place. Hub-controlled
content that must not have top-frame access needs an opaque sandbox or a
different origin, as required by the browser's same-origin model.

From this directory on Apple Silicon with macOS 14 or newer:

```sh
vendor/install-tauri-cli.sh
TAURI_CEF_HELPER_USE_APP_BINARY=1 cargo tauri build --bundles app \
  --config '{"bundle":{"macOS":{"signingIdentity":"-"}}}' -- --locked
'target/release/bundle/macos/Harnessly CEF.app/Contents/MacOS/harnessly-cef' \
  https://hub.example.com https://example.com
```

The CI build enables the `smoke` feature and verifies the ad hoc signature and
nested CEF code before launching the app. Its HTTP fixture checks the bridge
handshake, iframe and profile isolation, browser panel, CDP, OOPIF, popup and
native takeover. The smoke artifact is for CI use.
