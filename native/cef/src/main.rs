mod cdp;

#[cfg(target_os = "macos")]
mod takeover;

#[cfg(feature = "smoke")]
mod smoke;

use std::{error::Error, path::PathBuf};
use tauri::{
    LogicalPosition, LogicalSize, Manager, Rect, Webview, WebviewUrl, Window, WindowEvent,
    ipc::CapabilityBuilder,
    webview::{NewWindowResponse, WebviewBuilder},
};
use tauri_runtime_cef::{AsCefWebviewAttributes, Cef, SandboxPolicy};
use url::Url;
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

#[tauri::command]
fn bridge_ready() -> serde_json::Value {
    serde_json::json!({
        "protocol": 2,
        "shell": {
            "kind": "tauri",
            "version": env!("CARGO_PKG_VERSION"),
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
        },
        "methods": [],
        "events": [],
    })
}

fn hub_url(value: &str) -> Result<Url> {
    let url = Url::parse(value)?;
    let secure =
        url.scheme() == "https" || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1"));
    if !secure || !url.username().is_empty() || url.password().is_some() {
        return Err("The hub must be an HTTPS URL (HTTP is limited to loopback)".into());
    }
    Ok(url)
}

fn hub_view(
    window: &Window,
    label: &str,
    hub: Url,
    profile: Uuid,
    width: f64,
    height: f64,
) -> Result<Webview> {
    let origin = hub.origin();
    let origin_string = origin.ascii_serialization();
    let navigation_origin = origin.clone();
    window.add_capability(
        CapabilityBuilder::new(label)
            .local(false)
            .webview(label)
            .remote(format!("{origin_string}/*"))
            .permission("allow-bridge-ready"),
    )?;
    let script = include_str!("bridge.js").replace(
        "__HARNESSLY_HUB_ORIGIN__",
        &serde_json::to_string(&origin_string)?,
    );
    let mut builder = WebviewBuilder::<tauri::DynRuntime>::new(label, WebviewUrl::External(hub))
        .on_navigation(move |url| is_web_url(url) && url.origin() == navigation_origin)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .initialization_script(script)
        .disable_drag_drop_handler()
        .devtools(false)
        .data_store_identifier(*profile.as_bytes())
        .position(LogicalPosition::new(0.0, 0.0))
        .size(LogicalSize::new(width, height));
    builder
        .runtime_specific_attributes_mut()
        .as_cef_webview_attributes_mut()
        .ok_or("Expected CEF attributes")?
        .ipc_origin = Some(origin);
    Ok(window.add_child(builder)?)
}

fn panel_view(window: &Window, profile: Uuid, x: f64, width: f64, height: f64) -> Result<Webview> {
    let builder = WebviewBuilder::new(
        "panel-browser",
        WebviewUrl::External(Url::parse("about:blank")?),
    )
    .on_navigation(|url| is_web_url(url) || url.as_str() == "about:blank")
    .on_new_window(|url, _| {
        if is_web_url(&url) {
            NewWindowResponse::Allow
        } else {
            NewWindowResponse::Deny
        }
    })
    .disable_drag_drop_handler()
    .devtools(false)
    .data_store_identifier(*profile.as_bytes())
    .position(LogicalPosition::new(x, 0.0))
    .size(LogicalSize::new(width, height));
    Ok(window.add_child(builder)?)
}

fn is_web_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
}

fn hub_width(width: f64) -> f64 {
    width * 2.0 / 3.0
}

fn child_bounds(x: f64, width: f64, height: f64) -> Rect {
    Rect {
        position: LogicalPosition::new(x, 0.0).into(),
        size: LogicalSize::new(width, height).into(),
    }
}

fn open_shell(app: &tauri::AppHandle, hub: Url, profile: Uuid) -> Result<(Webview, Webview)> {
    let window = Window::builder(app, "desktop")
        .title("Harnessly")
        .inner_size(1200.0, 800.0)
        .min_inner_size(800.0, 500.0)
        .build()?;
    let ui = hub_view(&window, "hub-ui", hub, profile, 800.0, 800.0)?;
    let panel = panel_view(&window, Uuid::new_v4(), 800.0, 400.0, 800.0)?;
    window.on_window_event({
        let window = window.clone();
        let ui = ui.clone();
        let panel = panel.clone();
        move |event| {
            if let WindowEvent::Resized(size) = event
                && let Ok(scale) = window.scale_factor()
            {
                let size = size.to_logical::<f64>(scale);
                let ui_width = hub_width(size.width);
                let _ = ui.set_bounds(child_bounds(0.0, ui_width, size.height));
                let _ =
                    panel.set_bounds(child_bounds(ui_width, size.width - ui_width, size.height));
            }
        }
    });
    Ok((ui, panel))
}

fn entry() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let value = args
        .next()
        .ok_or("Usage: harnessly-cef <hub URL> [panel URL]")?;
    let hub = hub_url(&value)?;
    let panel_url = args.next().map(|value| Url::parse(&value)).transpose()?;
    let app_cache = std::env::var_os("HARNESSLY_CEF_CACHE").map(PathBuf::from);
    let mut runtime = Cef::default()
        .sandbox(SandboxPolicy::Required)
        .command_line_arg("site-per-process", None::<String>);
    if let Some(path) = app_cache {
        runtime = runtime.root_cache_path(path);
    }
    tauri::Builder::default()
        .runtime(runtime)
        .invoke_handler(tauri::generate_handler![bridge_ready])
        .on_menu_event(|app, event| {
            if let Some(owner) = app.try_state::<cdp::InputOwner>() {
                match event.id().as_ref() {
                    "return-browser" => owner.agent(),
                    "take-browser" => owner.human(),
                    _ => {}
                }
            }
        })
        .setup(move |app| {
            let (ui, panel) = open_shell(app.handle(), hub.clone(), Uuid::new_v4())?;
            let owner = cdp::InputOwner::default();
            #[cfg(target_os = "macos")]
            takeover::install(&panel.window(), owner.clone())?;
            app.manage(owner.clone());
            let browser_menu = tauri::menu::SubmenuBuilder::new(app, "Browser")
                .text("take-browser", "Take control")
                .text("return-browser", "Return control to agent")
                .build()?;
            app.set_menu(
                tauri::menu::MenuBuilder::new(app)
                    .item(&browser_menu)
                    .build()?,
            )?;
            let cdp = cdp::Cdp::new(panel.clone())?;
            #[cfg(feature = "smoke")]
            if let Some(proof) = std::env::var_os("HARNESSLY_CEF_SMOKE") {
                smoke::start(app.handle(), hub, ui, panel, cdp, owner, proof.into())?;
                return Ok(());
            }
            drop(ui);
            if let Some(url) = panel_url {
                if !is_web_url(&url) {
                    return Err("The panel requires an HTTP(S) URL".into());
                }
                std::thread::spawn(move || {
                    if let Err(error) = cdp.open(&url) {
                        eprintln!("Could not open panel: {error}");
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

#[tauri_runtime_cef::cef_entry_point]
fn main() {
    if let Err(error) = entry() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
