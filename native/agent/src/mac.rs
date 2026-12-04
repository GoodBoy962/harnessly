use crate::protocol::Group;
use crate::wire::{BrowserCall, Failure, Refusal, RefusalCode, Reply, WorkspaceUpdate, VERSION};
use crate::workspace::Registry;
use serde_json::{json, Value};
use std::ffi::{c_char, CStr, CString};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use tokio::runtime::Runtime;

struct Process {
    _runtime: Runtime,
    registry: Arc<Registry>,
}

static PROCESS: OnceLock<Process> = OnceLock::new();

#[no_mangle]
extern "C" fn hl_agent_start(root: *const c_char) -> bool {
    if PROCESS.get().is_some() {
        return true;
    }
    let Ok(root) = read_string(root) else {
        return false;
    };
    let Ok(runtime) = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
    else {
        return false;
    };
    let Ok(registry) = Registry::open(PathBuf::from(root), runtime.handle().clone()) else {
        return false;
    };
    PROCESS
        .set(Process {
            _runtime: runtime,
            registry,
        })
        .is_ok()
}

#[no_mangle]
extern "C" fn hl_agent_update(request: *const c_char) -> *mut c_char {
    let reply: Value = match read_string(request)
        .ok()
        .and_then(|raw| serde_json::from_str::<WorkspaceUpdate>(&raw).ok())
    {
        Some(update) => match PROCESS
            .get()
            .ok_or(RefusalCode::UiUnavailable)
            .and_then(|process| process.registry.update(update))
        {
            Ok(result) => json!({"version": VERSION, "result": result}),
            Err(code) => {
                json!({"version": VERSION, "error": {"code": code, "message": "Workspace update refused"}})
            }
        },
        None => {
            json!({"version": VERSION, "error": {"code": "invalid_request", "message": "Malformed workspace update"}})
        }
    };
    CString::new(reply.to_string()).unwrap().into_raw()
}

#[no_mangle]
extern "C" fn hl_agent_free(response: *mut c_char) {
    if !response.is_null() {
        // The Swift caller returns the exact pointer once, after copying the response.
        unsafe { drop(CString::from_raw(response)) };
    }
}

fn read_string(value: *const c_char) -> Result<String, ()> {
    if value.is_null() {
        return Err(());
    }
    // Swift passes a nul-terminated string valid for the duration of this call.
    unsafe { CStr::from_ptr(value) }
        .to_str()
        .map(str::to_owned)
        .map_err(|_| ())
}

#[no_mangle]
extern "C" fn hl_agent_spaces() -> *mut c_char {
    let value = PROCESS
        .get()
        .map(|process| process.registry.display())
        .unwrap_or_default();
    CString::new(value.to_string()).unwrap().into_raw()
}

#[no_mangle]
extern "C" fn hl_agent_pause(paused: bool) {
    if let Some(process) = PROCESS.get() {
        process.registry.pause(paused);
    }
}

#[no_mangle]
extern "C" fn hl_agent_grant(request: *const c_char) -> bool {
    let Some(process) = PROCESS.get() else {
        return false;
    };
    let Ok(input) = read_string(request) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<Value>(&input) else {
        return false;
    };
    let Some(id) = value["id"].as_str() else {
        return false;
    };
    let Some(enabled) = value["enabled"].as_bool() else {
        return false;
    };
    let group = match value["kind"].as_str() {
        Some("browser") => Group::Browser,
        Some("computer") => Group::Computer,
        Some("files") => Group::Files,
        _ => return false,
    };
    let folders = serde_json::from_value(value["folders"].clone()).unwrap_or_default();
    process
        .registry
        .local_grant(id, group, enabled, folders)
        .is_ok()
}

#[no_mangle]
extern "C" fn hl_agent_can_dispatch(
    space: *const c_char,
    is_browser: bool,
    generation: u64,
) -> bool {
    let Ok(space) = read_string(space) else {
        return false;
    };
    let group = if is_browser {
        Group::Browser
    } else {
        Group::Computer
    };
    PROCESS
        .get()
        .is_some_and(|process| process.registry.may_dispatch(&space, group, generation))
}

extern "C" {
    fn hl_app_browser(
        input: *const c_char,
        workspace: *const c_char,
        deadline_ms: u64,
        generation: u64,
    ) -> *mut c_char;
    fn hl_app_computer(input: *const c_char, deadline_ms: u64, generation: u64) -> *mut c_char;
    fn hl_app_free(output: *mut c_char);
}

pub fn invoke(request: BrowserCall, group: Group, generation: u64) -> Option<Reply> {
    let input = CString::new(serde_json::to_string(&request).ok()?).ok()?;
    let workspace = CString::new(request.workspace_id).ok()?;
    // The Swift adapters copy the input and give ownership of the response to Rust.
    let output = unsafe {
        match group {
            Group::Browser => hl_app_browser(
                input.as_ptr(),
                workspace.as_ptr(),
                request.deadline_unix_ms,
                generation,
            ),
            Group::Computer => {
                hl_app_computer(input.as_ptr(), request.deadline_unix_ms, generation)
            }
            Group::Files => return None,
        }
    };
    if output.is_null() {
        return Some(Reply::Failure(Failure {
            version: VERSION,
            error: Refusal {
                code: RefusalCode::OutcomeUnknown,
                message: "No reply from the desktop backend".into(),
            },
        }));
    }
    let reply = read_string(output)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok());
    unsafe { hl_app_free(output) };
    reply
}
