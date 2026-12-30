//! Managed local FastAPI backend lifecycle & automatic first-run bootstrapper.
//!
//! 1. If `127.0.0.1:8742` is already listening, attaches immediately (`state = "ready"`).
//! 2. Locates `backend/app/main.py` (dev workspace OR bundled Tauri resource dir).
//! 3. Locates an existing Python venv with `uvicorn` (dev `.venv`, sibling `resona-amt/.venv`,
//!    or persistent `~/.resona-studio/venv`).
//! 4. On a brand-new user's machine (no venv yet), runs a one-time silent background setup
//!    into `~/.resona-studio/venv` (preferring `uv`, falling back to `python -m venv` + `pip`)
//!    without EVER writing into the bundled `backend/` directory (which is read-only under
//!    Windows `.msi` `Program Files`, macOS signed `.app` bundles, and Linux AppImages).
//! 5. Captures full bootstrap & Uvicorn output to `~/.resona-studio/logs/` and surfaces real
//!    error diagnostics to the UI.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

pub const DEFAULT_PORT: u16 = 8742;
const MAX_LOG_BYTES: u64 = 512 * 1024;

#[derive(Clone, Serialize)]
pub struct BackendStatus {
    pub state: String, // "starting" | "bootstrapping" | "ready" | "error"
    pub message: String,
    pub url: String,
}

struct BackendInner {
    status: BackendStatus,
    child: Option<Child>,
    running: bool,
}

pub struct BackendState {
    pub url: String,
    port: u16,
    resource_dir: Option<PathBuf>,
    inner: Arc<Mutex<BackendInner>>,
}

impl BackendState {
    pub fn start_in_background(resource_dir: Option<PathBuf>) -> Self {
        let port = DEFAULT_PORT;
        let url = format!("http://127.0.0.1:{port}");
        let already_up = is_port_open(port);

        let initial_status = if already_up {
            BackendStatus {
                state: "ready".into(),
                message: "Connected to local Resona Studio engine.".into(),
                url: url.clone(),
            }
        } else {
            BackendStatus {
                state: "starting".into(),
                message: "Starting local Resona Studio engine...".into(),
                url: url.clone(),
            }
        };

        let inner = Arc::new(Mutex::new(BackendInner {
            status: initial_status,
            child: None,
            running: !already_up,
        }));

        if !already_up {
            let inner_bg = Arc::clone(&inner);
            let url_bg = url.clone();
            let res_bg = resource_dir.clone();
            std::thread::spawn(move || {
                run_backend_lifecycle(port, url_bg, res_bg, inner_bg);
            });
        }

        Self {
            url,
            port,
            resource_dir,
            inner,
        }
    }

    pub fn get_status(&self) -> BackendStatus {
        self.inner
            .lock()
            .map(|g| g.status.clone())
            .unwrap_or_else(|_| BackendStatus {
                state: "error".into(),
                message: "Backend state unavailable.".into(),
                url: self.url.clone(),
            })
    }

    pub fn retry(&self) -> BackendStatus {
        if is_port_open(self.port) {
            set_status(
                &self.inner,
                "ready",
                "Connected to local Resona Studio engine.",
                &self.url,
            );
            return self.get_status();
        }

        let should_spawn = if let Ok(mut guard) = self.inner.lock() {
            if guard.running || guard.status.state != "error" {
                false
            } else {
                if let Some(mut child) = guard.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                guard.running = true;
                guard.status = BackendStatus {
                    state: "starting".into(),
                    message: "Retrying local Resona Studio engine setup...".into(),
                    url: self.url.clone(),
                };
                true
            }
        } else {
            false
        };

        if should_spawn {
            let inner_bg = Arc::clone(&self.inner);
            let url_bg = self.url.clone();
            let res_bg = self.resource_dir.clone();
            let port = self.port;
            std::thread::spawn(move || {
                run_backend_lifecycle(port, url_bg, res_bg, inner_bg);
            });
        }

        self.get_status()
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(mut child) = guard.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            guard.running = false;
        }
    }
}

impl Drop for BackendState {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn set_status(inner: &Arc<Mutex<BackendInner>>, state: &str, message: impl Into<String>, url: &str) {
    if let Ok(mut guard) = inner.lock() {
        guard.status = BackendStatus {
            state: state.into(),
            message: message.into(),
            url: url.into(),
        };
    }
}

fn mark_finished(inner: &Arc<Mutex<BackendInner>>) {
    if let Ok(mut guard) = inner.lock() {
        guard.running = false;
    }
}

fn run_backend_lifecycle(
    port: u16,
    url: String,
    resource_dir: Option<PathBuf>,
    inner: Arc<Mutex<BackendInner>>,
) {
    let Some(backend_dir) = locate_backend_dir(resource_dir.as_deref()) else {
        set_status(
            &inner,
            "error",
            "Could not locate bundled Resona Studio backend files. Reinstall the app or set RESONA_STUDIO_BACKEND_DIR.",
            &url,
        );
        mark_finished(&inner);
        return;
    };

    let py_exe = match resolve_or_bootstrap_python(&backend_dir, &inner, &url) {
        Ok(p) => p,
        Err(msg) => {
            set_status(&inner, "error", msg, &url);
            mark_finished(&inner);
            return;
        }
    };

    set_status(
        &inner,
        "starting",
        "Launching local FastAPI audio & engraving server...",
        &url,
    );
    let backend_log = studio_backend_log_path();
    let frontend_dist = locate_frontend_dist_dir(resource_dir.as_deref(), &backend_dir);
    match spawn_uvicorn(
        &py_exe,
        &backend_dir,
        frontend_dist.as_deref(),
        port,
        backend_log.as_deref(),
    ) {
        Ok(child) => {
            if let Ok(mut guard) = inner.lock() {
                guard.child = Some(child);
            }
            for _ in 0..160 {
                if is_port_open(port) {
                    set_status(&inner, "ready", "Local engine ready.", &url);
                    mark_finished(&inner);
                    return;
                }
                let exited_status = inner
                    .lock()
                    .ok()
                    .and_then(|mut g| g.child.as_mut().and_then(|c| c.try_wait().ok().flatten()));
                if let Some(status) = exited_status {
                    let detail = backend_log
                        .as_deref()
                        .and_then(read_log_error_tail)
                        .unwrap_or_else(|| format!("process exited with {status}"));
                    let log_hint = format_log_hint(backend_log.as_deref());
                    set_status(
                        &inner,
                        "error",
                        format!("Local Python engine exited during startup: {detail}{log_hint}"),
                        &url,
                    );
                    mark_finished(&inner);
                    return;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            let detail = backend_log
                .as_deref()
                .and_then(read_log_error_tail)
                .map(|d| format!(" ({d})"))
                .unwrap_or_default();
            let log_hint = format_log_hint(backend_log.as_deref());
            set_status(
                &inner,
                "error",
                format!(
                    "Local studio engine did not respond on port {port}{detail}. Check that port {port} is free.{log_hint}"
                ),
                &url,
            );
            mark_finished(&inner);
        }
        Err(err) => {
            set_status(
                &inner,
                "error",
                format!("Failed to launch local Python engine: {err}"),
                &url,
            );
            mark_finished(&inner);
        }
    }
}

fn is_port_open(port: u16) -> bool {
    TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(180),
    )
    .is_ok()
}

fn user_home_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

fn studio_data_dir() -> Option<PathBuf> {
    if let Ok(data_dir) = std::env::var("RESONA_STUDIO_DATA_DIR") {
        return Some(PathBuf::from(data_dir));
    }
    user_home_dir().map(|h| h.join(".resona-studio"))
}

fn studio_venv_dir() -> Option<PathBuf> {
    studio_data_dir().map(|d| d.join("venv"))
}

fn studio_bin_dir() -> Option<PathBuf> {
    studio_data_dir().map(|d| d.join("bin"))
}

fn studio_logs_dir() -> Option<PathBuf> {
    studio_data_dir().map(|d| d.join("logs"))
}

fn studio_pycache_dir() -> Option<PathBuf> {
    studio_data_dir().map(|d| d.join("pycache"))
}

fn studio_bootstrap_log_path() -> Option<PathBuf> {
    studio_logs_dir().map(|d| d.join("bootstrap.log"))
}

fn studio_backend_log_path() -> Option<PathBuf> {
    studio_logs_dir().map(|d| d.join("backend.log"))
}

fn venv_python_path(venv_dir: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        venv_dir.join("Scripts").join("python.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        venv_dir.join("bin").join("python")
    }
}

fn locate_backend_dir(resource_dir: Option<&Path>) -> Option<PathBuf> {
    if let Ok(env_dir) = std::env::var("RESONA_STUDIO_BACKEND_DIR") {
        let p = PathBuf::from(env_dir);
        if p.join("app").join("main.py").exists() {
            return Some(p);
        }
    }

    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd.clone());
        if let Some(p) = cwd.parent() {
            roots.push(p.to_path_buf());
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent().map(Path::to_path_buf);
        for _ in 0..5 {
            if let Some(dir) = cur {
                roots.push(dir.clone());
                cur = dir.parent().map(Path::to_path_buf);
            } else {
                break;
            }
        }
    }
    if let Some(res) = resource_dir {
        roots.push(res.to_path_buf());
        roots.push(res.join("_up_"));
    }

    for r in roots {
        let candidate = r.join("backend");
        if candidate.join("app").join("main.py").exists() {
            return Some(candidate);
        }
        if r.join("app").join("main.py").exists() {
            return Some(r);
        }
    }
    None
}

fn locate_frontend_dist_dir(resource_dir: Option<&Path>, backend_dir: &Path) -> Option<PathBuf> {
    if let Ok(env_dir) = std::env::var("RESONA_STUDIO_FRONTEND_DIR") {
        let p = PathBuf::from(env_dir);
        if p.join("index.html").exists() {
            return Some(p);
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(parent) = backend_dir.parent() {
        candidates.push(parent.join("frontend").join("dist"));
    }
    if let Some(res) = resource_dir {
        candidates.push(res.join("frontend").join("dist"));
        candidates.push(res.join("_up_").join("frontend").join("dist"));
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent().map(Path::to_path_buf);
        for _ in 0..4 {
            if let Some(dir) = cur {
                candidates.push(dir.join("frontend").join("dist"));
                cur = dir.parent().map(Path::to_path_buf);
            } else {
                break;
            }
        }
    }

    for cand in candidates {
        if cand.join("index.html").exists() {
            return Some(cand);
        }
    }
    None
}

/// Filter colon-separated path entries so any path inside `appdir` is dropped while
/// preserving legitimate host paths (such as custom CUDA library directories).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn filter_appdir_path_list(val: &str, appdir: &str) -> Option<String> {
    let trimmed_appdir = appdir.trim_end_matches('/');
    if trimmed_appdir.is_empty() {
        return Some(val.to_string());
    }
    let kept: Vec<&str> = val
        .split(':')
        .filter(|entry| {
            let e = entry.trim();
            !e.is_empty()
                && e != trimmed_appdir
                && !e.starts_with(&format!("{trimmed_appdir}/"))
        })
        .collect();
    if kept.is_empty() {
        None
    } else {
        Some(kept.join(":"))
    }
}

/// Remove AppImage-injected library & runtime overrides before spawning external host tools
/// (`curl`, `tar`, `uv`, `python3`, `uvicorn`) so they never link against Ubuntu 22.04
/// `.so` libraries bundled inside `$APPDIR/usr/lib` on Arch, Fedora, or newer Ubuntu hosts.
pub fn sanitize_appimage_env(cmd: &mut Command) {
    #[cfg(target_os = "linux")]
    {
        let Some(appdir_os) = std::env::var_os("APPDIR") else {
            return;
        };
        let appdir = appdir_os.to_string_lossy();
        if appdir.trim().is_empty() {
            return;
        }

        const PATH_LIST_VARS: &[&str] = &[
            "LD_LIBRARY_PATH",
            "LD_PRELOAD",
            "GTK_PATH",
            "GST_PLUGIN_SYSTEM_PATH_1_0",
            "GST_PLUGIN_PATH_1_0",
            "GIO_EXTRA_MODULES",
            "GSETTINGS_SCHEMA_DIR",
        ];
        for key in PATH_LIST_VARS {
            if let Ok(val) = std::env::var(key) {
                match filter_appdir_path_list(&val, &appdir) {
                    Some(cleaned) => {
                        cmd.env(key, cleaned);
                    }
                    None => {
                        cmd.env_remove(key);
                    }
                }
            }
        }

        const SINGLE_PATH_VARS: &[&str] = &[
            "PYTHONHOME",
            "GDK_PIXBUF_MODULE_FILE",
            "GTK_EXE_PREFIX",
            "GTK_DATA_PREFIX",
        ];
        let trimmed_appdir = appdir.trim_end_matches('/');
        for key in SINGLE_PATH_VARS {
            if let Ok(val) = std::env::var(key) {
                if val == trimmed_appdir || val.starts_with(&format!("{trimmed_appdir}/")) {
                    cmd.env_remove(key);
                }
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = cmd;
    }
}

fn configure_no_window(cmd: &mut Command) {
    cmd.stdin(Stdio::null());
    sanitize_appimage_env(cmd);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

fn configure_hidden(cmd: &mut Command) {
    configure_no_window(cmd);
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
}

fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if matches!(chars.peek(), Some('[')) {
                chars.next();
                for nc in chars.by_ref() {
                    if ('@'..='~').contains(&nc) {
                        break;
                    }
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn extract_error_tail(stderr: &str, stdout: &str) -> String {
    let combined = if !stderr.trim().is_empty() { stderr } else { stdout };
    let cleaned = strip_ansi(combined);
    let lines: Vec<&str> = cleaned
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if lines.is_empty() {
        return "command returned a non-zero exit code".into();
    }
    // Prefer the last explicit error/exception line if present near the end
    for line in lines.iter().rev().take(12) {
        let low = line.to_ascii_lowercase();
        if low.starts_with("error:")
            || low.contains("permission denied")
            || low.contains("access is denied")
            || low.contains("modulenotfounderror")
            || low.contains("importerror")
            || low.contains("runtimeerror")
            || low.contains("oserror")
            || low.contains("caused by:")
            || low.contains("failed to")
        {
            return truncate_chars(line, 220);
        }
    }
    truncate_chars(lines[lines.len() - 1], 220)
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let taken: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{taken}...")
    } else {
        taken
    }
}

fn format_log_hint(log_path: Option<&Path>) -> String {
    match log_path {
        Some(p) => format!(" (Log: {})", p.display()),
        None => String::new(),
    }
}

fn append_log(log_path: Option<&Path>, header: &str, body: &str) {
    let Some(path) = log_path else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() > MAX_LOG_BYTES {
            let _ = fs::write(path, b"");
        }
    }
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "\n=== [{ts}] {header} ===");
        if !body.trim().is_empty() {
            let _ = writeln!(file, "{}", body.trim_end());
        }
    }
}

fn read_log_error_tail(path: &Path) -> Option<String> {
    let content = fs::read_to_string(path).ok()?;
    if content.trim().is_empty() {
        return None;
    }
    Some(extract_error_tail(&content, ""))
}

fn run_logged_command(
    cmd: &mut Command,
    log_path: Option<&Path>,
    label: &str,
) -> Result<(), String> {
    configure_no_window(cmd);
    let output = match cmd.output() {
        Ok(o) => o,
        Err(err) => {
            append_log(log_path, &format!("{label} [spawn error]"), &err.to_string());
            return Err(format!("{label} could not start: {err}"));
        }
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let mut combined = String::new();
    if !stdout.trim().is_empty() {
        combined.push_str("[stdout]\n");
        combined.push_str(stdout.trim_end());
        combined.push('\n');
    }
    if !stderr.trim().is_empty() {
        combined.push_str("[stderr]\n");
        combined.push_str(stderr.trim_end());
        combined.push('\n');
    }
    append_log(
        log_path,
        &format!("{label} [exit: {}]", output.status),
        &combined,
    );
    if output.status.success() {
        Ok(())
    } else {
        Err(extract_error_tail(&stderr, &stdout))
    }
}

/// Parse `[project]` -> `dependencies = [...]` from a `pyproject.toml` file so the `pip`
/// fallback can install dependencies from a read-only `backend/` directory without ever
/// invoking `setuptools` or creating `*.egg-info` / `build/` inside the install folder.
fn parse_pyproject_dependencies(toml_content: &str) -> Result<Vec<String>, String> {
    let mut in_project = false;
    let mut collecting = false;
    let mut array_buf = String::new();

    for raw_line in toml_content.lines() {
        let stripped = strip_toml_comment(raw_line);
        let trimmed = stripped.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !collecting && trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_project = trimmed == "[project]";
            continue;
        }
        if !in_project {
            continue;
        }
        if !collecting {
            if let Some(rest) = trimmed.strip_prefix("dependencies") {
                let rest = rest.trim_start();
                if let Some(after_eq) = rest.strip_prefix('=') {
                    let after_eq = after_eq.trim_start();
                    if let Some(after_bracket) = after_eq.strip_prefix('[') {
                        collecting = true;
                        if let Some(before_close) = find_closing_bracket(after_bracket) {
                            array_buf.push_str(before_close);
                            break;
                        }
                        array_buf.push_str(after_bracket);
                        array_buf.push('\n');
                    }
                }
            }
        } else {
            if let Some(before_close) = find_closing_bracket(trimmed) {
                array_buf.push_str(before_close);
                break;
            }
            array_buf.push_str(trimmed);
            array_buf.push('\n');
        }
    }

    if !collecting {
        return Err("Could not find [project].dependencies in backend/pyproject.toml".into());
    }

    let mut deps = Vec::new();
    let mut chars = array_buf.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '"' || c == '\'' {
            let quote = c;
            let mut item = String::new();
            while let Some(nc) = chars.next() {
                if nc == '\\' && quote == '"' {
                    if let Some(esc) = chars.next() {
                        item.push(esc);
                    }
                } else if nc == quote {
                    break;
                } else {
                    item.push(nc);
                }
            }
            let cleaned = item.trim();
            if !cleaned.is_empty() {
                deps.push(cleaned.to_string());
            }
        }
    }

    if deps.is_empty() {
        return Err("No dependencies listed in backend/pyproject.toml".into());
    }
    Ok(deps)
}

fn strip_toml_comment(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut in_quote: Option<char> = None;
    let mut escaped = false;
    for c in line.chars() {
        match in_quote {
            Some(q) => {
                out.push(c);
                if q == '"' && c == '\\' && !escaped {
                    escaped = true;
                } else {
                    if c == q && !escaped {
                        in_quote = None;
                    }
                    escaped = false;
                }
            }
            None => {
                if c == '#' {
                    break;
                }
                if c == '"' || c == '\'' {
                    in_quote = Some(c);
                }
                out.push(c);
            }
        }
    }
    out
}

fn find_closing_bracket(s: &str) -> Option<&str> {
    let mut in_quote: Option<char> = None;
    let mut escaped = false;
    for (idx, c) in s.char_indices() {
        match in_quote {
            Some(q) => {
                if q == '"' && c == '\\' && !escaped {
                    escaped = true;
                } else {
                    if c == q && !escaped {
                        in_quote = None;
                    }
                    escaped = false;
                }
            }
            None => {
                if c == '"' || c == '\'' {
                    in_quote = Some(c);
                } else if c == ']' {
                    return Some(&s[..idx]);
                }
            }
        }
    }
    None
}

fn write_pip_requirements_from_pyproject(
    pyproject_path: &Path,
    dest_dir: &Path,
) -> Result<PathBuf, String> {
    let content = fs::read_to_string(pyproject_path)
        .map_err(|e| format!("Could not read {}: {e}", pyproject_path.display()))?;
    let deps = parse_pyproject_dependencies(&content)?;
    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Could not create {}: {e}", dest_dir.display()))?;
    let req_path = dest_dir.join("backend-requirements.txt");
    let body = format!("{}\n", deps.join("\n"));
    fs::write(&req_path, body)
        .map_err(|e| format!("Could not write {}: {e}", req_path.display()))?;
    Ok(req_path)
}

fn python_has_uvicorn(py: &Path) -> bool {
    let mut cmd = Command::new(py);
    cmd.args(["-c", "import uvicorn, fastapi"]);
    configure_hidden(&mut cmd);
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

fn command_succeeds(prog: &str, args: &[&str]) -> bool {
    let mut cmd = Command::new(prog);
    cmd.args(args);
    configure_hidden(&mut cmd);
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

fn path_command_succeeds(prog: &Path, args: &[&str]) -> bool {
    let mut cmd = Command::new(prog);
    cmd.args(args);
    configure_hidden(&mut cmd);
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

/// Locate an existing `uv` binary or download the standalone ~15 MB `uv` binary into
/// `~/.resona-studio/bin/` so end users never have to install Python manually.
fn ensure_uv_binary(
    inner: &Arc<Mutex<BackendInner>>,
    url: &str,
    log_path: Option<&Path>,
) -> Option<PathBuf> {
    let uv_name = if cfg!(target_os = "windows") { "uv.exe" } else { "uv" };

    // 1. Reuse previously downloaded local `uv` binary
    if let Some(bin_dir) = studio_bin_dir() {
        let local_uv = bin_dir.join(uv_name);
        if local_uv.exists() && path_command_succeeds(&local_uv, &["--version"]) {
            return Some(local_uv);
        }
    }

    // 2. Reuse system `uv` on PATH if already installed
    if command_succeeds("uv", &["--version"]) {
        return Some(PathBuf::from("uv"));
    }

    // 3. Auto-download standalone `uv` (which can download standalone Python 3.12 itself!)
    let bin_dir = studio_bin_dir()?;
    if fs::create_dir_all(&bin_dir).is_err() {
        return None;
    }

    set_status(
        inner,
        "bootstrapping",
        "Downloading portable Python bootstrapper (first launch only, ~15 MB)...",
        url,
    );

    #[cfg(target_os = "windows")]
    {
        let dl_url = if cfg!(target_arch = "aarch64") {
            "https://github.com/astral-sh/uv/releases/latest/download/uv-aarch64-pc-windows-msvc.zip"
        } else {
            "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip"
        };
        let archive = bin_dir.join("uv.zip");
        let mut dl = Command::new("curl.exe");
        dl.args(["-fsSL", "--retry", "2", "-o"]).arg(&archive).arg(dl_url);
        let dl_ok = run_logged_command(&mut dl, log_path, "download uv (curl.exe)").is_ok()
            && archive.exists();
        if !dl_ok {
            // Fallback to PowerShell Invoke-WebRequest if curl.exe is unavailable
            let ps_script = format!(
                "Invoke-WebRequest -UseBasicParsing -Uri '{}' -OutFile '{}'",
                dl_url,
                archive.display().to_string().replace('\'', "''")
            );
            let mut ps = Command::new("powershell");
            ps.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &ps_script]);
            if run_logged_command(&mut ps, log_path, "download uv (PowerShell)").is_err() {
                return None;
            }
        }

        // Extract `uv.exe` & `uvx.exe` using built-in Windows `tar.exe`, falling back to Expand-Archive
        let mut ext = Command::new("tar.exe");
        ext.args(["-xf"]).arg(&archive).arg("-C").arg(&bin_dir);
        if run_logged_command(&mut ext, log_path, "extract uv (tar.exe)").is_err() {
            let ps_ext = format!(
                "Expand-Archive -Force -Path '{}' -DestinationPath '{}'",
                archive.display().to_string().replace('\'', "''"),
                bin_dir.display().to_string().replace('\'', "''")
            );
            let mut ps = Command::new("powershell");
            ps.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &ps_ext]);
            let _ = run_logged_command(&mut ps, log_path, "extract uv (Expand-Archive)");
        }
        let _ = fs::remove_file(&archive);

        let local_uv = bin_dir.join("uv.exe");
        if local_uv.exists() && path_command_succeeds(&local_uv, &["--version"]) {
            return Some(local_uv);
        }
        None
    }

    #[cfg(not(target_os = "windows"))]
    {
        let dl_url = if cfg!(target_os = "macos") {
            if cfg!(target_arch = "aarch64") {
                "https://github.com/astral-sh/uv/releases/latest/download/uv-aarch64-apple-darwin.tar.gz"
            } else {
                "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-apple-darwin.tar.gz"
            }
        } else if cfg!(target_arch = "aarch64") {
            "https://github.com/astral-sh/uv/releases/latest/download/uv-aarch64-unknown-linux-gnu.tar.gz"
        } else {
            "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-unknown-linux-gnu.tar.gz"
        };
        let archive = bin_dir.join("uv.tar.gz");
        let mut dl = Command::new("curl");
        dl.args(["-fsSL", "--retry", "2", "-o"]).arg(&archive).arg(dl_url);
        if run_logged_command(&mut dl, log_path, "download uv (curl)").is_err() || !archive.exists() {
            return None;
        }

        let mut ext = Command::new("tar");
        ext.args(["-xzf"])
            .arg(&archive)
            .args(["--strip-components=1", "-C"])
            .arg(&bin_dir);
        let _ = run_logged_command(&mut ext, log_path, "extract uv (tar)");
        let _ = fs::remove_file(&archive);

        let local_uv = bin_dir.join("uv");
        if local_uv.exists() && path_command_succeeds(&local_uv, &["--version"]) {
            return Some(local_uv);
        }
        None
    }
}

fn resolve_or_bootstrap_python(
    backend_dir: &Path,
    inner: &Arc<Mutex<BackendInner>>,
    url: &str,
) -> Result<PathBuf, String> {
    if let Ok(env_py) = std::env::var("RESONA_STUDIO_PYTHON") {
        let p = PathBuf::from(env_py);
        if p.exists() {
            return Ok(p);
        }
    }

    let studio_root = backend_dir.parent().unwrap_or(backend_dir);
    let sibling_amt = studio_root
        .parent()
        .map(|p| p.join("resona-amt"))
        .unwrap_or_else(|| studio_root.to_path_buf());

    let mut existing_candidates = vec![
        venv_python_path(&backend_dir.join(".venv")),
        venv_python_path(&studio_root.join(".venv")),
        venv_python_path(&sibling_amt.join(".venv")),
    ];
    if let Some(user_venv) = studio_venv_dir() {
        existing_candidates.push(venv_python_path(&user_venv));
    }

    for cand in existing_candidates {
        if cand.exists() && python_has_uvicorn(&cand) {
            return Ok(cand);
        }
    }

    // First-run automatic bootstrap into `~/.resona-studio/venv`
    let Some(data_dir) = studio_data_dir() else {
        return Err("Could not determine home directory for local Python environment.".into());
    };
    let venv_dir = data_dir.join("venv");
    let _ = fs::create_dir_all(&data_dir);
    let venv_py = venv_python_path(&venv_dir);
    let log_path = studio_bootstrap_log_path();
    let log_hint = format_log_hint(log_path.as_deref());
    let pyproject_path = backend_dir.join("pyproject.toml");
    if !pyproject_path.exists() {
        return Err(format!(
            "Bundled backend/pyproject.toml is missing at {}. Reinstall Resona Studio.",
            pyproject_path.display()
        ));
    }

    set_status(
        inner,
        "bootstrapping",
        "Setting up isolated local Python environment (first launch only)...",
        url,
    );

    if let Some(uv_bin) = ensure_uv_binary(inner, url, log_path.as_deref()) {
        set_status(
            inner,
            "bootstrapping",
            "Downloading standalone Python 3.12 runtime (first launch only)...",
            url,
        );
        let mut mk = Command::new(&uv_bin);
        mk.env("UV_PYTHON_DOWNLOADS", "automatic")
            .args(["venv", "--clear", "--seed", "--python", "3.12"])
            .arg(&venv_dir);
        if let Err(err1) = run_logged_command(&mut mk, log_path.as_deref(), "uv venv --python 3.12") {
            let mut mk2 = Command::new(&uv_bin);
            mk2.env("UV_PYTHON_DOWNLOADS", "automatic")
                .args(["venv", "--clear", "--seed"])
                .arg(&venv_dir);
            if let Err(err2) = run_logged_command(&mut mk2, log_path.as_deref(), "uv venv (default)") {
                let detail = if err2.is_empty() { err1 } else { err2 };
                return Err(format!(
                    "Could not create local Python environment: {detail}{log_hint}"
                ));
            }
        }

        set_status(
            inner,
            "bootstrapping",
            "Installing Resona Studio audio & engraving packages (first launch only, ~30-60s)...",
            url,
        );
        // Install dependencies directly from `pyproject.toml` via `-r` so `uv` NEVER invokes
        // setuptools or writes `*.egg-info` / `build/` into read-only install folders
        // (Windows MSI `Program Files`, macOS signed `.app`, or Linux AppImage).
        let mut inst = Command::new(&uv_bin);
        inst.args(["pip", "install", "--python"])
            .arg(&venv_py)
            .arg("-r")
            .arg(&pyproject_path);
        if let Err(err) = run_logged_command(
            &mut inst,
            log_path.as_deref(),
            "uv pip install -r pyproject.toml",
        ) {
            return Err(format!(
                "Package installation failed while setting up local engine: {err}{log_hint}"
            ));
        }
        return Ok(venv_py);
    }

    // Fallback: standard system Python 3.10+ (`python` / `py -3` / `python3`)
    let sys_py: Option<(&str, Vec<&str>)> = {
        #[cfg(target_os = "windows")]
        {
            if command_succeeds("python", &["--version"]) {
                Some(("python", vec![]))
            } else if command_succeeds("py", &["-3", "--version"]) {
                Some(("py", vec!["-3"]))
            } else {
                None
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            if command_succeeds("python3", &["--version"]) {
                Some(("python3", vec![]))
            } else if command_succeeds("python", &["--version"]) {
                Some(("python", vec![]))
            } else {
                None
            }
        }
    };

    let Some((py_cmd, py_prefix)) = sys_py else {
        return Err(format!(
            "Python 3.10+ (or `uv`) is required once to set up the local AI engine. Install Python from python.org or `uv` from astral.sh/uv, then reopen Resona Studio.{log_hint}"
        ));
    };

    let mut mk = Command::new(py_cmd);
    for a in &py_prefix {
        mk.arg(a);
    }
    mk.args(["-m", "venv"]).arg(&venv_dir);
    if let Err(err) = run_logged_command(&mut mk, log_path.as_deref(), "python -m venv") {
        return Err(format!(
            "Failed to create local Python virtual environment: {err}{log_hint}"
        ));
    }

    set_status(
        inner,
        "bootstrapping",
        "Installing Resona Studio audio & engraving packages (first launch only, ~1-2 min)...",
        url,
    );
    // `pip` does not support `-r pyproject.toml`; extract `[project].dependencies` into a
    // writable requirements file inside `~/.resona-studio/` so `backend_dir` stays strictly read-only.
    let req_path = write_pip_requirements_from_pyproject(&pyproject_path, &data_dir)
        .map_err(|e| format!("Failed to prepare backend dependency list: {e}{log_hint}"))?;

    let mut inst = Command::new(&venv_py);
    inst.args(["-m", "pip", "install", "--quiet", "-r"])
        .arg(&req_path);
    if let Err(err) = run_logged_command(&mut inst, log_path.as_deref(), "pip install -r") {
        return Err(format!(
            "Could not install local backend packages via pip: {err}{log_hint}"
        ));
    }

    Ok(venv_py)
}

fn spawn_uvicorn(
    py: &Path,
    backend_dir: &Path,
    frontend_dist_dir: Option<&Path>,
    port: u16,
    log_path: Option<&Path>,
) -> std::io::Result<Child> {
    let mut cmd = Command::new(py);
    cmd.current_dir(backend_dir)
        .env("PYTHONPATH", ".")
        .args([
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
        ]);

    if let Some(dist) = frontend_dist_dir {
        cmd.env("RESONA_STUDIO_FRONTEND_DIR", dist);
    }

    // Redirect Python bytecode cache into `~/.resona-studio/pycache` so Python NEVER writes
    // `__pycache__/*.pyc` inside `Program Files` or a code-signed macOS `.app` bundle.
    if let Some(pycache_dir) = studio_pycache_dir() {
        if fs::create_dir_all(&pycache_dir).is_ok() {
            cmd.env("PYTHONPYCACHEPREFIX", pycache_dir);
        } else {
            cmd.env("PYTHONDONTWRITEBYTECODE", "1");
        }
    } else {
        cmd.env("PYTHONDONTWRITEBYTECODE", "1");
    }

    configure_no_window(&mut cmd);

    let mut attached_log = false;
    if let Some(path) = log_path {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(file) = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(path)
        {
            if let Ok(err_file) = file.try_clone() {
                cmd.stdout(Stdio::from(file)).stderr(Stdio::from(err_file));
                attached_log = true;
            }
        }
    }
    if !attached_log {
        cmd.stdout(Stdio::null()).stderr(Stdio::null());
    }

    cmd.spawn()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_real_backend_pyproject_dependencies() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let pyproject = manifest_dir
            .parent()
            .expect("repo root")
            .join("backend")
            .join("pyproject.toml");
        let content = fs::read_to_string(&pyproject).expect("read backend/pyproject.toml");
        let deps = parse_pyproject_dependencies(&content).expect("parse dependencies");
        assert!(deps.iter().any(|d| d.starts_with("fastapi")));
        assert!(deps.iter().any(|d| d.starts_with("uvicorn[standard]")));
        assert!(deps.iter().any(|d| d.starts_with("onnxruntime")));
        assert!(deps.iter().any(|d| d.starts_with("huggingface-hub")));
        // Must NOT include [project.optional-dependencies] dev packages
        assert!(!deps.iter().any(|d| d.starts_with("pytest")));
        assert!(!deps.iter().any(|d| d.starts_with("httpx")));
    }

    #[test]
    fn parses_comments_single_quotes_and_inline_arrays() {
        let sample = r#"
[build-system]
requires = ["setuptools>=68"]

[project]
name = "demo"
# dependencies = ["ignored-comment"]
dependencies = [
    "fastapi>=0.115.0", # inline comment with ]
    'numpy>=1.26.0',
]

[project.optional-dependencies]
dev = ["pytest>=8.0"]
"#;
        let deps = parse_pyproject_dependencies(sample).expect("parse sample");
        assert_eq!(deps, vec!["fastapi>=0.115.0", "numpy>=1.26.0"]);

        let inline = "[project]\ndependencies = [\"a>=1\", 'b==2']\n";
        assert_eq!(
            parse_pyproject_dependencies(inline).expect("parse inline"),
            vec!["a>=1", "b==2"]
        );
    }

    #[test]
    fn extracts_real_error_tail_and_strips_ansi() {
        let stderr = "\x1b[31merror: could not create 'resona_studio_backend.egg-info': Permission denied\x1b[0m\n\n";
        let tail = extract_error_tail(stderr, "");
        assert_eq!(
            tail,
            "error: could not create 'resona_studio_backend.egg-info': Permission denied"
        );
    }

    #[test]
    fn writes_requirements_outside_source_dir() {
        let tmp = std::env::temp_dir().join(format!(
            "resona_backend_req_test_{}",
            std::process::id()
        ));
        let src = tmp.join("ro_backend");
        let dst = tmp.join("user_data");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&src).unwrap();
        let pyproject = src.join("pyproject.toml");
        fs::write(
            &pyproject,
            "[project]\nname = \"x\"\ndependencies = [\"fastapi>=0.115.0\", \"numpy>=1.26\"]\n",
        )
        .unwrap();

        let req_path = write_pip_requirements_from_pyproject(&pyproject, &dst).unwrap();
        assert!(req_path.starts_with(&dst));
        let written = fs::read_to_string(&req_path).unwrap();
        assert_eq!(written, "fastapi>=0.115.0\nnumpy>=1.26\n");
        // Verify source dir was never touched (only pyproject.toml exists)
        let entries: Vec<_> = fs::read_dir(&src).unwrap().collect();
        assert_eq!(entries.len(), 1);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn filters_appdir_entries_while_preserving_host_library_paths() {
        let appdir = "/tmp/.mount_Resona1234";
        assert_eq!(
            filter_appdir_path_list(
                "/tmp/.mount_Resona1234/usr/lib:/usr/local/cuda/lib64:/tmp/.mount_Resona1234/usr/lib/x86_64-linux-gnu",
                appdir
            ),
            Some("/usr/local/cuda/lib64".to_string())
        );
        assert_eq!(
            filter_appdir_path_list("/tmp/.mount_Resona1234/usr/lib:", appdir),
            None
        );
        assert_eq!(
            filter_appdir_path_list("/tmp/.mount_Resona1234_other/lib", appdir),
            Some("/tmp/.mount_Resona1234_other/lib".to_string())
        );
    }

    #[test]
    fn locates_bundled_frontend_dist_alongside_backend() {
        let tmp = std::env::temp_dir().join(format!(
            "resona_frontend_dist_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp);
        let backend_dir = tmp.join("backend");
        let dist_dir = tmp.join("frontend").join("dist");
        fs::create_dir_all(&backend_dir).unwrap();
        fs::create_dir_all(&dist_dir).unwrap();
        fs::write(dist_dir.join("index.html"), "<html></html>").unwrap();

        let found = locate_frontend_dist_dir(Some(&tmp), &backend_dir);
        assert_eq!(found, Some(dist_dir));
        let _ = fs::remove_dir_all(&tmp);
    }
}
