//! The agent's browser on this computer (HRN-1901): Chromium as a separate process, so `chrome_*` tools of the agent
//! work here as on the machine. WKWebView stays the app's own view; this browser is off until the person turns it on.
//!
//! - Nothing is downloaded or started while it is off: the app's size and memory stay as they are.
//! - On, it downloads Chrome for Testing once (the build the runtime pins, its sha256 checked) beside the app's config,
//!   and starts it headless with `--remote-debugging-pipe`: no port of the computer is opened.
//! - A crash of the browser ends only its process; the app shows the state and the person or the page starts it again.
//!
//! The page carries the browser's CDP to the runtime (`/api/agent-browser/desktop`), which drives it as an attached
//! profile. This file knows nothing of tauri; browser_helper_bridge.rs gives it to the page.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The Chrome for Testing build of the runtime's provisioner (internal/agentbrowser/provision/download.go).
pub const VERSION: &str = "157.0.8103.38";

pub struct Archive {
    pub platform: &'static str,
    pub sha256: &'static str,
    pub binary: &'static str,
}

/// The archive of this computer, or None where the helper does not run (Windows has no pipe of this kind here).
pub fn archive() -> Option<Archive> {
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    archive_for(os, arch)
}

pub fn archive_for(os: &str, arch: &str) -> Option<Archive> {
    match (os, arch) {
        ("macos", "aarch64") => Some(Archive {
            platform: "mac-arm64",
            sha256: "3406b38b52b7d341d74450eb7b369be038c9fec9894c8b8a9e9e9f97333caf2f",
            binary: "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        }),
        ("macos", "x86_64") => Some(Archive {
            platform: "mac-x64",
            sha256: "c6fcc2869b0d5a421e880d7bcdabe96e4261c4100e125fc4e4daf6346474efa6",
            binary: "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        }),
        ("linux", "x86_64") => Some(Archive {
            platform: "linux64",
            sha256: "8cdeb344e9b2cefe59f4aea8d1d93d5d93054c03cde217665c16fc1f62e72a66",
            binary: "chrome-linux64/chrome",
        }),
        _ => None,
    }
}

pub fn download_url(a: &Archive) -> String {
    format!("https://storage.googleapis.com/chrome-for-testing-public/{VERSION}/{p}/chrome-{p}.zip", p = a.platform)
}

/// The browser's arguments: the same as the runtime's own browser host gives Chrome, headless.
pub fn chrome_args(profile: &Path) -> Vec<String> {
    let mut args: Vec<String> = [
        "--remote-debugging-pipe",
        "--no-first-run",
        "--no-default-browser-check",
        "--password-store=basic",
        "--use-mock-keychain",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        "--disable-background-timer-throttling",
        "--disable-dev-shm-usage",
        "--disable-blink-features=AutomationControlled",
        "--headless=new",
        "--no-startup-window",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    args.insert(1, format!("--user-data-dir={}", profile.display()));
    args
}

/// Reads the NUL-terminated records the browser writes to its pipe. More than one comes back when they are already
/// buffered, so the page gets them in one call.
pub fn read_records<R: Read>(r: &mut BufReader<R>, limit: usize) -> std::io::Result<Option<Vec<String>>> {
    let mut out = Vec::new();
    loop {
        let mut buf = Vec::new();
        let n = r.by_ref().take(limit as u64 + 1).read_until(0, &mut buf)?;
        if n == 0 {
            return Ok(if out.is_empty() { None } else { Some(out) });
        }
        if buf.last() != Some(&0) {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "CDP record too long or cut short"));
        }
        buf.pop();
        out.push(String::from_utf8_lossy(&buf).into_owned());
        // Only what is already read: asking the pipe for more would wait for the browser's next message.
        if !r.buffer().contains(&0) {
            return Ok(Some(out));
        }
    }
}

pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    let mut f = fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

pub const MAX_RECORD: usize = 64 << 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Off,
    Downloading,
    Starting,
    Running,
    Failed,
}

impl State {
    pub fn name(self) -> &'static str {
        match self {
            State::Off => "off",
            State::Downloading => "downloading",
            State::Starting => "starting",
            State::Running => "running",
            State::Failed => "failed",
        }
    }
}

pub enum Event {
    /// The state changed (or the download moved on).
    State,
    /// CDP records from the browser.
    Records(Vec<String>),
}

pub type Sink = Arc<dyn Fn(Event) + Send + Sync>;

struct Inner {
    state: State,
    downloaded: u64,
    error: Option<String>,
    child: Option<Child>,
    input: Option<Arc<Mutex<fs::File>>>,
}

/// One browser per app. start/stop may come from any thread; a run that was stopped or replaced (its generation is old)
/// changes nothing when it finishes.
pub struct Helper {
    root: PathBuf,
    inner: Arc<Mutex<Inner>>,
    generation: Arc<AtomicU64>,
}

impl Helper {
    /// root holds the downloaded build, the browser's profile and its log.
    pub fn new(root: PathBuf) -> Self {
        Helper {
            root,
            inner: Arc::new(Mutex::new(Inner { state: State::Off, downloaded: 0, error: None, child: None, input: None })),
            generation: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn snapshot(&self) -> (State, u64, Option<String>) {
        let inner = self.inner.lock().unwrap();
        (inner.state, inner.downloaded, inner.error.clone())
    }

    /// Starts the browser in the background (downloading it first if needed); a running one is left as it is.
    pub fn start(&self, sink: Sink) {
        self.start_with(sink, None)
    }

    /// start with a browser of the caller's (the tests' fake one): no download then.
    pub fn start_with(&self, sink: Sink, binary: Option<PathBuf>) {
        {
            let mut inner = self.inner.lock().unwrap();
            if matches!(inner.state, State::Downloading | State::Starting | State::Running) {
                return;
            }
            inner.state = State::Starting;
            inner.error = None;
        }
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        sink(Event::State);
        let (root, inner, current) = (self.root.clone(), self.inner.clone(), self.generation.clone());
        std::thread::spawn(move || {
            let live = || current.load(Ordering::SeqCst) == generation;
            let result = match binary {
                Some(b) => Ok(b),
                None => install(&root, &|downloaded| {
                    if live() {
                        let mut i = inner.lock().unwrap();
                        i.state = State::Downloading;
                        i.downloaded = downloaded;
                        drop(i);
                        sink(Event::State);
                    }
                    live()
                }),
            }
            .and_then(|binary| {
                if !live() {
                    return Err("stopped".into());
                }
                inner.lock().unwrap().state = State::Starting;
                sink(Event::State);
                launch(&binary, &root)
            });
            match result {
                Ok((child, input, output)) => {
                    let mut i = inner.lock().unwrap();
                    if !live() {
                        drop(i);
                        stop_child(child);
                        return;
                    }
                    i.state = State::Running;
                    i.child = Some(child);
                    i.input = Some(Arc::new(Mutex::new(input)));
                    drop(i);
                    sink(Event::State);
                    read_loop(output, &sink);
                    // The pipe closed: the browser exited or crashed. Only its own process is gone.
                    let mut i = inner.lock().unwrap();
                    if live() {
                        i.input = None;
                        let reason = i.child.take().map(|mut c| match c.wait() {
                            Ok(status) => format!("the browser stopped ({status})"),
                            Err(e) => format!("the browser stopped: {e}"),
                        });
                        i.state = State::Failed;
                        i.error = reason;
                        drop(i);
                        sink(Event::State);
                    }
                }
                Err(err) => {
                    if live() {
                        let mut i = inner.lock().unwrap();
                        i.state = State::Failed;
                        i.error = Some(err);
                        drop(i);
                        sink(Event::State);
                    }
                }
            }
        });
    }

    /// Stops the browser (and a download under way); its profile and the downloaded build stay.
    pub fn stop(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        let child = {
            let mut i = self.inner.lock().unwrap();
            i.state = State::Off;
            i.error = None;
            i.input = None;
            i.child.take()
        };
        if let Some(child) = child {
            stop_child(child);
        }
    }

    /// Writes one CDP record to the browser.
    pub fn send(&self, record: &str) -> Result<(), String> {
        if record.contains('\0') || record.len() > MAX_RECORD {
            return Err("bad CDP record".into());
        }
        let input = self.inner.lock().unwrap().input.clone().ok_or("the browser is not running")?;
        let mut f = input.lock().unwrap();
        f.write_all(record.as_bytes()).and_then(|_| f.write_all(&[0])).map_err(|e| format!("the browser pipe: {e}"))
    }
}

fn read_loop(output: fs::File, sink: &Sink) {
    let mut r = BufReader::with_capacity(1 << 16, output);
    while let Ok(Some(records)) = read_records(&mut r, MAX_RECORD) {
        sink(Event::Records(records));
    }
}

/// The build under root, downloading and checking it the first time. progress gets the bytes so far and answers
/// whether to go on.
pub fn install(root: &Path, progress: &dyn Fn(u64) -> bool) -> Result<PathBuf, String> {
    let a = archive().ok_or("the browser is not available on this computer")?;
    install_from(root, &a, &download_url(&a), progress)
}

pub fn install_from(root: &Path, a: &Archive, url: &str, progress: &dyn Fn(u64) -> bool) -> Result<PathBuf, String> {
    let dir = root.join(VERSION);
    let binary = dir.join(a.binary);
    if binary.is_file() {
        return Ok(binary);
    }
    fs::create_dir_all(root).map_err(|e| format!("cannot create {}: {e}", root.display()))?;
    let zip = root.join(format!("chrome-{}.zip.part", a.platform));
    let _ = fs::remove_file(&zip);
    // The system's curl: the app carries no HTTP client of its own for a download it may never make.
    let mut curl = Command::new("curl")
        .args(["-fsSL", "--retry", "2", "--proto", "=https", "-o"])
        .arg(&zip)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cannot run curl: {e}"))?;
    let status = loop {
        if let Some(status) = curl.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if !progress(fs::metadata(&zip).map(|m| m.len()).unwrap_or(0)) {
            let _ = curl.kill();
            let _ = curl.wait();
            let _ = fs::remove_file(&zip);
            return Err("stopped".into());
        }
        std::thread::sleep(Duration::from_millis(300));
    };
    if !status.success() {
        let mut why = String::new();
        if let Some(mut e) = curl.stderr.take() {
            let _ = e.read_to_string(&mut why);
        }
        let _ = fs::remove_file(&zip);
        return Err(format!("download failed: {}", why.trim()));
    }
    let sum = sha256_file(&zip).map_err(|e| e.to_string())?;
    if sum != a.sha256 {
        let _ = fs::remove_file(&zip);
        return Err(format!("the downloaded browser does not match its checksum ({sum})"));
    }
    let tmp = root.join(format!("{VERSION}.part"));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    // ditto keeps the app bundle's links and signature as they are; unzip elsewhere.
    let unpacked = if cfg!(target_os = "macos") {
        Command::new("ditto").arg("-x").arg("-k").arg(&zip).arg(&tmp).status()
    } else {
        Command::new("unzip").arg("-q").arg(&zip).arg("-d").arg(&tmp).status()
    };
    let _ = fs::remove_file(&zip);
    match unpacked {
        Ok(s) if s.success() => {}
        Ok(s) => return Err(format!("cannot unpack the browser ({s})")),
        Err(e) => return Err(format!("cannot unpack the browser: {e}")),
    }
    let _ = fs::remove_dir_all(&dir);
    fs::rename(&tmp, &dir).map_err(|e| e.to_string())?;
    if !binary.is_file() {
        return Err("the browser archive has no browser".into());
    }
    Ok(binary)
}

#[cfg(unix)]
fn launch(binary: &Path, root: &Path) -> Result<(Child, fs::File, fs::File), String> {
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::process::CommandExt;

    fn pipe() -> Result<(OwnedFd, OwnedFd), String> {
        let mut fds = [0; 2];
        // SAFETY: fds has room for the two descriptors pipe writes.
        if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
            return Err(format!("pipe: {}", std::io::Error::last_os_error()));
        }
        for fd in fds {
            // SAFETY: fd was just returned by pipe; the app's other children must not inherit it.
            unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) };
        }
        // SAFETY: both descriptors are open and owned by nobody else.
        Ok(unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) })
    }
    let profile = root.join("profile");
    fs::create_dir_all(&profile).map_err(|e| e.to_string())?;
    let log = fs::File::create(root.join("browser.log")).map_err(|e| e.to_string())?;
    let (to_chrome_r, to_chrome_w) = pipe()?;
    let (from_chrome_r, from_chrome_w) = pipe()?;
    let (cr, cw) = (to_chrome_r.as_raw_fd(), from_chrome_w.as_raw_fd());
    let mut cmd = Command::new(binary);
    cmd.args(chrome_args(&profile))
        .stdin(Stdio::null())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log);
    // SAFETY: only async-signal-safe calls between fork and exec. The browser reads CDP on fd 3 and writes on fd 4;
    // dup2 clears close-on-exec on the copies. Its own process group lets stop end its helpers with it.
    unsafe {
        cmd.pre_exec(move || {
            if libc::setpgid(0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            // The pipe may already sit on fd 3 or 4 (dup2 onto itself would keep close-on-exec), so copy both ends
            // out of the way first.
            let (r, w) = (libc::fcntl(cr, libc::F_DUPFD, 10), libc::fcntl(cw, libc::F_DUPFD, 10));
            if r < 0 || w < 0 || libc::dup2(r, 3) < 0 || libc::dup2(w, 4) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            libc::close(r);
            libc::close(w);
            Ok(())
        });
    }
    let child = cmd.spawn().map_err(|e| format!("cannot start the browser: {e}"))?;
    drop(to_chrome_r);
    drop(from_chrome_w);
    Ok((child, fs::File::from(to_chrome_w), fs::File::from(from_chrome_r)))
}

#[cfg(not(unix))]
fn launch(_: &Path, _: &Path) -> Result<(Child, fs::File, fs::File), String> {
    Err("the browser is not available on this computer".into())
}

fn stop_child(mut child: Child) {
    #[cfg(unix)]
    {
        let pid = child.id() as i32;
        // SAFETY: a signal to the browser's own process group (setpgid in launch).
        unsafe { libc::kill(-pid, libc::SIGTERM) };
        for _ in 0..30 {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        // SAFETY: as above.
        unsafe { libc::kill(-pid, libc::SIGKILL) };
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn records_come_back_whole_and_together() {
        let mut r = BufReader::new(Cursor::new(b"{\"id\":1}\0{\"id\":2}\0".to_vec()));
        assert_eq!(read_records(&mut r, MAX_RECORD).unwrap(), Some(vec!["{\"id\":1}".to_string(), "{\"id\":2}".to_string()]));
        assert_eq!(read_records(&mut r, MAX_RECORD).unwrap(), None);
        let mut cut = BufReader::new(Cursor::new(b"{\"id\":1}\0{\"id\"".to_vec()));
        assert_eq!(read_records(&mut cut, MAX_RECORD).unwrap(), Some(vec!["{\"id\":1}".to_string()]));
        assert!(read_records(&mut cut, MAX_RECORD).is_err());
        let mut long = BufReader::new(Cursor::new(b"0123456789\0".to_vec()));
        assert!(read_records(&mut long, 4).is_err());
    }

    #[test]
    fn archives_match_the_runtime_pin() {
        let mac = archive_for("macos", "aarch64").unwrap();
        assert_eq!(
            download_url(&mac),
            "https://storage.googleapis.com/chrome-for-testing-public/157.0.8103.38/mac-arm64/chrome-mac-arm64.zip"
        );
        assert!(archive_for("macos", "x86_64").unwrap().binary.starts_with("chrome-mac-x64/"));
        assert!(archive_for("windows", "x86_64").is_none());
        let pin = include_str!("../../internal/agentbrowser/provision/download.go");
        assert!(pin.contains(&format!("\"{VERSION}\"")), "VERSION differs from the runtime's pin");
        for os_arch in [("macos", "aarch64"), ("macos", "x86_64"), ("linux", "x86_64")] {
            let a = archive_for(os_arch.0, os_arch.1).unwrap();
            assert!(pin.contains(a.sha256), "{} checksum differs from the runtime's pin", a.platform);
        }
    }

    #[test]
    fn the_browser_gets_a_pipe_and_no_port() {
        let args = chrome_args(Path::new("/p"));
        assert!(args.contains(&"--remote-debugging-pipe".to_string()));
        assert!(args.contains(&"--user-data-dir=/p".to_string()));
        assert!(!args.iter().any(|a| a.starts_with("--remote-debugging-port")));
    }

    #[test]
    fn a_wrong_checksum_is_refused() {
        let root = std::env::temp_dir().join(format!("hl-helper-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let src = root.join("src.zip");
        fs::write(&src, b"not a browser").unwrap();
        let a = Archive { platform: "test", sha256: "00", binary: "chrome" };
        let err = install_from(&root.join("store"), &a, &format!("file://{}", src.display()), &|_| true).unwrap_err();
        // curl refuses file:// by --proto=https before any checksum: a download only ever comes over https.
        assert!(err.contains("download failed"), "{err}");
        let _ = fs::remove_dir_all(&root);
    }

    /// A fake browser on the pipe: it echoes each record back, then exits when asked. The app outlives it.
    #[cfg(unix)]
    #[test]
    fn a_crash_of_the_browser_ends_only_the_browser() {
        use std::sync::mpsc;
        let root = std::env::temp_dir().join(format!("hl-helper-run-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let fake = root.join("fake-chrome");
        // Reads records on fd 3, answers on fd 4, as Chrome does with --remote-debugging-pipe.
        fs::write(
            &fake,
            "#!/bin/bash\nwhile IFS= read -r -d '' rec <&3; do\n  [ \"$rec\" = crash ] && kill -9 $$\n  printf '%s\\0' \"echo:$rec\" >&4\ndone\n",
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&fake, fs::Permissions::from_mode(0o755)).unwrap();

        let helper = Helper::new(root.clone());
        let (tx, rx) = mpsc::channel::<Option<Vec<String>>>();
        let tx = Mutex::new(tx);
        helper.start_with(
            Arc::new(move |e| {
                let _ = tx.lock().unwrap().send(match e {
                    Event::Records(r) => Some(r),
                    Event::State => None,
                });
            }),
            Some(fake.clone()),
        );
        let wait_state = |want: State| {
            for _ in 0..100 {
                if helper.snapshot().0 == want {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            panic!("state {:?}, want {want:?}", helper.snapshot());
        };
        wait_state(State::Running);
        helper.send("{\"id\":1}").unwrap();
        let got = loop {
            if let Some(r) = rx.recv_timeout(Duration::from_secs(5)).unwrap() {
                break r;
            }
        };
        assert_eq!(got, vec!["echo:{\"id\":1}".to_string()]);
        helper.send("crash").unwrap();
        wait_state(State::Failed);
        assert!(helper.snapshot().2.unwrap().contains("stopped"));
        assert!(helper.send("{}").is_err());
        // It starts again after the crash.
        helper.start_with(Arc::new(|_| {}), Some(fake.clone()));
        wait_state(State::Running);
        helper.stop();
        assert_eq!(helper.snapshot().0, State::Off);
        let _ = fs::remove_dir_all(&root);
    }
}
