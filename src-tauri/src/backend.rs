//! Managed local FastAPI backend lifecycle & automatic first-run bootstrapper.
//!
//! 1. If `127.0.0.1:8742` is already listening, attaches immediately (`state = "ready"`).
//! 2. Locates `backend/app/main.py` (dev workspace OR bundled Tauri resource dir).
//! 3. Locates an existing Python venv with `uvicorn` (dev `.venv`, sibling `resona-amt/.venv`,
//!    or persistent `~/.resona-studio/venv`).
//! 4. On a brand-new user's machine (no venv yet), runs a one-time silent background setup
//!    into `~/.resona-studio/venv` (preferring `uv`, falling back to `python -m venv` + `pip`)
//!    while reporting live status to the UI so the window opens immediately.

use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

pub const DEFAULT_PORT: u16 = 8742;

#[derive(Clone, Serialize)]
pub struct BackendStatus {
    pub state: String, // "starting" | "bootstrapping" | "ready" | "error"
    pub message: String,
    pub url: String,
}

struct BackendInner {
    status: BackendStatus,
    child: Option<Child>,
}

pub struct BackendState {
    pub url: String,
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
        }));

        if !already_up {
            let inner_bg = Arc::clone(&inner);
            let url_bg = url.clone();
            std::thread::spawn(move || {
                run_backend_lifecycle(port, url_bg, resource_dir, inner_bg);
            });
        }

        Self { url, inner }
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

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(mut child) = guard.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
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
        return;
    };

    let py_exe = match resolve_or_bootstrap_python(&backend_dir, &inner, &url) {
        Ok(p) => p,
        Err(msg) => {
            set_status(&inner, "error", msg, &url);
            return;
        }
    };

    set_status(&inner, "starting", "Launching local FastAPI audio & engraving server...", &url);
    match spawn_uvicorn(&py_exe, &backend_dir, port) {
        Ok(child) => {
            if let Ok(mut guard) = inner.lock() {
                guard.child = Some(child);
            }
            for _ in 0..160 {
                if is_port_open(port) {
                    set_status(&inner, "ready", "Local engine ready.", &url);
                    return;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            set_status(
                &inner,
                "error",
                "Local studio engine did not respond on port 8742. Check that port 8742 is free.",
                &url,
            );
        }
        Err(err) => {
            set_status(
                &inner,
                "error",
                format!("Failed to launch local Python engine: {err}"),
                &url,
            );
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

fn configure_hidden(cmd: &mut Command) {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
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
fn ensure_uv_binary(inner: &Arc<Mutex<BackendInner>>, url: &str) -> Option<PathBuf> {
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
    if std::fs::create_dir_all(&bin_dir).is_err() {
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
        configure_hidden(&mut dl);
        let dl_ok = dl.status().map(|s| s.success()).unwrap_or(false) && archive.exists();
        if !dl_ok {
            // Fallback to PowerShell Invoke-WebRequest if curl.exe is unavailable
            let ps_script = format!(
                "Invoke-WebRequest -UseBasicParsing -Uri '{}' -OutFile '{}'",
                dl_url,
                archive.display().to_string().replace('\'', "''")
            );
            let mut ps = Command::new("powershell");
            ps.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &ps_script]);
            configure_hidden(&mut ps);
            if !ps.status().map(|s| s.success()).unwrap_or(false) {
                return None;
            }
        }

        // Extract `uv.exe` using built-in Windows `tar.exe`, falling back to Expand-Archive
        let mut ext = Command::new("tar.exe");
        ext.args(["-xf"]).arg(&archive).arg("-C").arg(&bin_dir);
        configure_hidden(&mut ext);
        if !ext.status().map(|s| s.success()).unwrap_or(false) {
            let ps_ext = format!(
                "Expand-Archive -Force -Path '{}' -DestinationPath '{}'",
                archive.display().to_string().replace('\'', "''"),
                bin_dir.display().to_string().replace('\'', "''")
            );
            let mut ps = Command::new("powershell");
            ps.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &ps_ext]);
            configure_hidden(&mut ps);
            let _ = ps.status();
        }
        let _ = std::fs::remove_file(&archive);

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
        configure_hidden(&mut dl);
        if !dl.status().map(|s| s.success()).unwrap_or(false) || !archive.exists() {
            return None;
        }

        let mut ext = Command::new("tar");
        ext.args(["-xzf"])
            .arg(&archive)
            .args(["--strip-components=1", "-C"])
            .arg(&bin_dir);
        configure_hidden(&mut ext);
        let _ = ext.status();
        let _ = std::fs::remove_file(&archive);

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
    let Some(venv_dir) = studio_venv_dir() else {
        return Err("Could not determine home directory for local Python environment.".into());
    };
    if let Some(parent) = venv_dir.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let venv_py = venv_python_path(&venv_dir);

    set_status(
        inner,
        "bootstrapping",
        "Setting up isolated local Python environment (first launch only)...",
        url,
    );

    if let Some(uv_bin) = ensure_uv_binary(inner, url) {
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
        configure_hidden(&mut mk);
        if !mk.status().map(|s| s.success()).unwrap_or(false) {
            let mut mk2 = Command::new(&uv_bin);
            mk2.env("UV_PYTHON_DOWNLOADS", "automatic")
                .args(["venv", "--clear", "--seed"])
                .arg(&venv_dir);
            configure_hidden(&mut mk2);
            if !mk2.status().map(|s| s.success()).unwrap_or(false) {
                return Err("Could not create local Python environment. Check your internet connection and reopen Resona Studio.".into());
            }
        }

        set_status(
            inner,
            "bootstrapping",
            "Installing Resona Studio audio & engraving packages (first launch only, ~30–60s)...",
            url,
        );
        let mut inst = Command::new(&uv_bin);
        inst.args(["pip", "install", "--python"]);
        inst.arg(&venv_py);
        inst.arg(backend_dir);
        configure_hidden(&mut inst);
        if !inst.status().map(|s| s.success()).unwrap_or(false) {
            return Err("Package installation failed while setting up local engine. Check your internet connection and retry.".into());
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
        return Err(
            "Python 3.10+ (or `uv`) is required once to set up the local AI engine. Install Python from python.org or `uv` from astral.sh/uv, then reopen Resona Studio."
                .into(),
        );
    };

    let mut mk = Command::new(py_cmd);
    for a in &py_prefix {
        mk.arg(a);
    }
    mk.args(["-m", "venv"]).arg(&venv_dir);
    configure_hidden(&mut mk);
    if !mk.status().map(|s| s.success()).unwrap_or(false) {
        return Err("Failed to create local Python virtual environment.".into());
    }

    set_status(
        inner,
        "bootstrapping",
        "Installing Resona Studio audio & engraving packages (first launch only, ~1–2 min)...",
        url,
    );
    let mut inst = Command::new(&venv_py);
    inst.args(["-m", "pip", "install", "--quiet"]).arg(backend_dir);
    configure_hidden(&mut inst);
    if !inst.status().map(|s| s.success()).unwrap_or(false) {
        return Err("Could not install local backend packages via pip. Check your internet connection and reopen the app.".into());
    }

    Ok(venv_py)
}

fn spawn_uvicorn(py: &Path, backend_dir: &Path, port: u16) -> std::io::Result<Child> {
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
    configure_hidden(&mut cmd);
    cmd.spawn()
}
