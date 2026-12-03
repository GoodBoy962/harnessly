//! The page's side of the agent's browser on this computer (browser_helper.rs, HRN-1901): the schema's
//! `browser.helper.*` methods and the `harnessly:browser-helper` event of the window that asked last.
//!
//! The person turns it on in the page (Settings → Browser); the choice and this computer's id stay in config.json, so
//! the next start of the app starts the browser again when the page asks for its state.

use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Manager, Webview};

use crate::browser_helper::{self, Event, Helper, State};
use crate::Shell;

pub struct Browser {
    helper: Helper,
    /// The webview that gets the browser's events: the page that asked for the state or turned it on last.
    owner: Arc<Mutex<Option<String>>>,
}

impl Browser {
    pub fn new(root: std::path::PathBuf) -> Self {
        Browser { helper: Helper::new(root), owner: Arc::new(Mutex::new(None)) }
    }

    pub fn stop(&self) {
        self.helper.stop();
    }
}

/// Whether this computer can run the browser at all: the page shows the setting only then.
pub fn available() -> bool {
    cfg!(unix) && browser_helper::archive().is_some()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    available: bool,
    enabled: bool,
    state: &'static str,
    downloaded: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    device: String,
    computer: String,
}

fn status(app: &AppHandle) -> Status {
    let shell = app.state::<Shell>();
    let cfg = shell.config();
    let (state, downloaded, error) = app.state::<Browser>().helper.snapshot();
    Status {
        available: available(),
        enabled: cfg.browser_helper,
        state: state.name(),
        downloaded,
        error,
        device: device_id(&shell),
        computer: computer_name(),
    }
}

/// This computer's id for the runtime's profile of its browser: made once and kept in config.json.
fn device_id(shell: &Shell) -> String {
    if let Some(id) = shell.config().device_id.filter(|id| valid_device(id)) {
        return id;
    }
    let id = new_device_id();
    shell.update_config(|cfg| cfg.device_id = Some(id.clone()));
    id
}

pub fn valid_device(id: &str) -> bool {
    (8..=48).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn new_device_id() -> String {
    use sha2::{Digest, Sha256};
    let mut seed = [0u8; 16];
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        use std::io::Read;
        let _ = f.read_exact(&mut seed);
    }
    let mut h = Sha256::new();
    h.update(seed);
    h.update(format!("{:?}{}", std::time::SystemTime::now(), std::process::id()));
    h.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// The computer's name as the person knows it, for the profile's name in the runtime ("Browser on Studio's MacBook").
fn computer_name() -> String {
    #[cfg(target_os = "macos")]
    if let Ok(out) = std::process::Command::new("scutil").arg("--get").arg("ComputerName").output() {
        let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if out.status.success() && !name.is_empty() {
            return name;
        }
    }
    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        // SAFETY: buf is writable for its whole length, and gethostname writes at most that much.
        if unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } == 0 {
            let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
            let name = String::from_utf8_lossy(&buf[..end]);
            let name = name.trim_end_matches(".local").trim();
            if !name.is_empty() {
                return name.to_string();
            }
        }
    }
    String::new()
}

fn tell(app: &AppHandle, owner: &Mutex<Option<String>>, detail: String) {
    let Some(label) = owner.lock().unwrap().clone() else { return };
    let Some(page) = app.get_webview(&label) else { return };
    let _ = page.eval(format!("window.dispatchEvent(new CustomEvent('harnessly:browser-helper',{{detail:{detail}}}))"));
}

fn start(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let (handle, owner) = (app.clone(), browser.owner.clone());
    browser.helper.start(Arc::new(move |event| {
        let detail = match event {
            Event::State => serde_json::to_string(&serde_json::json!({ "status": status(&handle) })),
            Event::Records(messages) => serde_json::to_string(&serde_json::json!({ "messages": messages })),
        };
        if let Ok(detail) = detail {
            tell(&handle, &owner, detail);
        }
    }));
}

fn own(app: &AppHandle, webview: &Webview) {
    *app.state::<Browser>().owner.lock().unwrap() = Some(webview.label().to_string());
}

/// The browser's state; this page gets its events from now on. A browser the person turned on starts here, after the
/// app's start, so the app itself opens as fast as without it.
#[tauri::command]
pub fn browser_helper_status(app: AppHandle, webview: Webview) -> Status {
    own(&app, &webview);
    if available() && app.state::<Shell>().config().browser_helper && app.state::<Browser>().helper.snapshot().0 == State::Off {
        start(&app);
    }
    status(&app)
}

/// Turns the browser on (downloading it the first time) or off. On again after a crash starts it again.
#[tauri::command]
pub fn browser_helper_enable(app: AppHandle, webview: Webview, enabled: bool) -> Result<Status, String> {
    if enabled && !available() {
        return Err("the browser is not available on this computer".into());
    }
    own(&app, &webview);
    app.state::<Shell>().update_config(|cfg| cfg.browser_helper = enabled);
    let browser = app.state::<Browser>();
    if enabled {
        if browser.helper.snapshot().0 == State::Failed {
            browser.helper.stop();
        }
        start(&app);
    } else {
        browser.helper.stop();
    }
    Ok(status(&app))
}

/// One CDP message to the browser.
#[tauri::command]
pub fn browser_helper_send(app: AppHandle, message: String) -> Result<(), String> {
    app.state::<Browser>().helper.send(&message)
}

#[cfg(test)]
mod tests {
    #[test]
    fn device_ids_suit_the_runtime() {
        let id = super::new_device_id();
        assert!(super::valid_device(&id), "{id}");
        assert_ne!(id, super::new_device_id());
        assert!(!super::valid_device("../etc"));
        assert!(!super::valid_device("short"));
    }
}
