use std::{
    path::PathBuf,
    sync::mpsc::channel,
    thread,
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Webview, Window};
use tauri_runtime_cef::WebviewCefExt;
use url::Url;
use uuid::Uuid;

use crate::{
    Result,
    cdp::{Cdp, InputOwner},
};

pub fn start(
    app: &AppHandle,
    hub: Url,
    ui: Webview,
    panel: Webview,
    cdp: Cdp,
    owner: InputOwner,
    proof: PathBuf,
) -> Result<()> {
    let second_window = Window::builder(app, "profile-check")
        .title("Second profile")
        .inner_size(640.0, 480.0)
        .build()?;
    let second = crate::hub_view(
        &second_window,
        "hub-ui-b",
        hub.clone(),
        Uuid::new_v4(),
        640.0,
        480.0,
    )?;
    let first = Cdp::new(ui)?;
    let second = Cdp::new(second)?;
    let app = app.clone();
    thread::spawn(move || {
        match run(&hub, first, second, panel, cdp, owner)
            .and_then(|()| Ok(std::fs::write(proof, b"passed\n")?))
        {
            Ok(()) => {
                println!("CEF smoke passed");
                app.exit(0);
            }
            Err(error) => {
                eprintln!("CEF smoke failed: {error}");
                app.exit(1);
            }
        }
    });
    Ok(())
}

fn wait<T>(label: &str, mut check: impl FnMut() -> Result<Option<T>>) -> Result<T> {
    let deadline = Instant::now() + Duration::from_secs(18);
    loop {
        if let Some(result) = check()? {
            return Ok(result);
        }
        if Instant::now() >= deadline {
            return Err(format!("Timed out waiting for {label}").into());
        }
        thread::sleep(Duration::from_millis(100));
    }
}

// Smoke tests evaluate only fixed fixture code. Real browser operations use the
// DOMSnapshot, Page and Input methods in Cdp.
fn eval(cdp: &Cdp, session: Option<&str>, expression: &str) -> Result<Value> {
    let response = cdp.command(session, "Runtime.evaluate", json!({
        "expression": expression, "returnByValue": true, "awaitPromise": true, "userGesture": true
    }))?;
    if let Some(error) = response.get("exceptionDetails") {
        return Err(format!("Fixture script failed: {error}").into());
    }
    Ok(response["result"]["value"].clone())
}

fn run(hub: &Url, a: Cdp, b: Cdp, panel: Webview, browser: Cdp, owner: InputOwner) -> Result<()> {
    for profile in [&a, &b] {
        let signal = wait("page-initiated handshake and iframe checks", || {
            let status = eval(profile, None, "window.fixtureResult || null")?;
            Ok((!status.is_null()).then_some(status))
        })
        .map_err(|error| {
            let state = eval(
                profile,
                None,
                r#"({
                url: location.href,
                ready: document.readyState,
                bridge: typeof window.harnessly,
                tauri: typeof window.__TAURI_INTERNALS__,
                ipc: typeof window.ipc,
                frames: window.fixtureState,
                handshake: window.fixtureHandshake
            })"#,
            );
            format!("{error}; document state: {state:?}")
        })?;
        let expected = json!({
            "protocol": 2, "mainIpc": "object",
            "same": ["undefined", "undefined"],
            "opaque": ["undefined", "undefined", true],
            "cross": ["undefined", "undefined"],
        });
        if signal != expected {
            return Err(format!("Unexpected bridge or frame isolation: {signal}").into());
        }
    }
    eval(
        &a,
        None,
        "document.cookie = 'profile=a; path=/'; localStorage.profile = 'a'",
    )?;
    eval(
        &b,
        None,
        "document.cookie = 'profile=b; path=/'; localStorage.profile = 'b'",
    )?;
    for (profile, expected) in [(&a, "a"), (&b, "b")] {
        let state = eval(
            profile,
            None,
            "Promise.all([fetch('/cookie').then(r => r.text()), localStorage.profile])",
        )?;
        if state != json!([format!("profile={expected}"), expected]) {
            return Err(
                format!("Profile {expected} exposed another profile's state: {state}").into(),
            );
        }
    }
    println!("Passed: hub handshake, frame boundaries, same-origin profile isolation");

    browser.open(&hub.join("/panel")?)?;
    wait("browser panel", || {
        let value = eval(&browser, None, "document.title")?;
        Ok((value == "Panel").then_some(()))
    })?;
    if eval(
        &browser,
        None,
        "[typeof harnessly, typeof ipc, document.cookie]",
    )? != json!(["undefined", "undefined", ""])
    {
        return Err("The browser panel inherited the hub bridge or profile".into());
    }
    let snapshot = browser.snapshot(None)?;
    if !snapshot["strings"]
        .as_array()
        .is_some_and(|strings| strings.contains(&json!("Panel fixture")))
    {
        return Err("The browser snapshot did not include fixture text".into());
    }
    let document = browser.document()?;
    browser.click(&owner, &document, 120.0, 60.0)?;
    browser.type_text(&owner, &document, "Input from Rust")?;
    if eval(&browser, None, "document.querySelector('input').value")? != "Input from Rust" {
        return Err("CDP input was not received by the panel".into());
    }

    browser.command(None, "Target.setDiscoverTargets", json!({"discover": true}))?;
    let target = wait("OOPIF target", || {
        let targets = browser.command(None, "Target.getTargets", json!({}))?;
        let target = targets["targetInfos"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|target| {
                target["type"] == "iframe"
                    && target["url"]
                        .as_str()
                        .is_some_and(|url| url.ends_with("/oopif"))
            });
        Ok(target
            .and_then(|target| target["targetId"].as_str())
            .map(str::to_owned))
    })?;
    let session = browser.command(
        None,
        "Target.attachToTarget",
        json!({"targetId": target, "flatten": true}),
    )?;
    let session = session["sessionId"]
        .as_str()
        .ok_or("Missing OOPIF CDP session")?;
    if !browser.snapshot(Some(session))?["strings"]
        .as_array()
        .is_some_and(|strings| strings.contains(&json!("Cross-site frame")))
    {
        return Err("The OOPIF snapshot did not include fixture text".into());
    }
    browser.command(
        None,
        "Target.detachFromTarget",
        json!({"sessionId": session}),
    )?;

    eval(
        &browser,
        None,
        "window.open('/popup', '_blank', 'width=400,height=300'); true",
    )?;
    wait("native popup", || {
        let (tx, rx) = channel();
        panel.with_cef_webview(move |webview| {
            let _ = tx.send(
                webview
                    .popups()
                    .iter()
                    .any(|popup| popup.opener().is_some()),
            );
        })?;
        Ok(rx.recv_timeout(Duration::from_secs(4))?.then_some(()))
    })?;
    println!("Passed: child browser, Rust CDP open/snapshot/click/type, OOPIF and popup");

    #[cfg(target_os = "macos")]
    {
        let window = panel.window();
        let event_window = window.clone();
        let (tx, rx) = channel();
        window.run_on_main_thread(move || {
            let _ = tx.send(
                crate::takeover::post_test_click(&event_window).map_err(|error| error.to_string()),
            );
        })?;
        rx.recv_timeout(Duration::from_secs(4))??;
        wait("human takeover", || {
            Ok(owner.generation().is_err().then_some(()))
        })?;
        match browser.type_text(&owner, &document, "blocked") {
            Err(error) if error.to_string().starts_with("needs_permission:") => {}
            _ => return Err("Agent input passed after the native mouse event".into()),
        }
        owner.agent();
        owner.generation()?;
        browser.snapshot(None)?;
        println!("Passed: native AppKit click revokes agent input");
    }
    Ok(())
}
