//! Lightweight, privacy-respecting update notifier for Resona Studio.
//!
//! Fetches `update.json` directly from GitHub Releases (`releases/latest/download/update.json`)
//! to avoid the unauthenticated `api.github.com` 60 req/hr IP rate limit, with a clean
//! HTTP 302 `Location` redirect fallback against `releases/latest` when `update.json` is absent.

use std::collections::HashMap;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

pub const REPO_BASE_URL: &str = "https://github.com/MorsusDev/resona-studio";
pub const RELEASES_LATEST_URL: &str = "https://github.com/MorsusDev/resona-studio/releases/latest";
pub const UPDATE_MANIFEST_URL: &str =
    "https://github.com/MorsusDev/resona-studio/releases/latest/download/update.json";

#[derive(Debug, Clone, Serialize)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
    pub download_url: Option<String>,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub platform: String,
    pub arch: String,
}

#[derive(Debug, Deserialize)]
struct UpdateManifest {
    version: String,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    pub_date: Option<String>,
    #[serde(default)]
    release_url: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    downloads: HashMap<String, String>,
}

pub fn current_platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

pub fn current_arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    }
}

/// Strictly validate that any external update/download URL points inside `MorsusDev/resona-studio`.
pub fn is_allowed_update_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    trimmed == REPO_BASE_URL || trimmed.starts_with(&format!("{REPO_BASE_URL}/"))
}

/// Parse a stable `major.minor.patch` version string (optional leading `v`).
/// Returns `None` for prerelease versions (e.g. `1.0.6-beta.1`) or malformed strings.
pub fn parse_stable_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = raw.trim().trim_start_matches(['v', 'V']);
    if clean.is_empty() || clean.contains('-') || clean.contains('+') {
        return None;
    }
    let mut parts = clean.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = match parts.next() {
        Some(p) => p.parse::<u64>().ok()?,
        None => 0,
    };
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    match (parse_stable_semver(current), parse_stable_semver(candidate)) {
        (Some(cur), Some(cand)) => cand > cur,
        _ => false,
    }
}

pub fn normalize_version_string(raw: &str) -> String {
    raw.trim().trim_start_matches(['v', 'V']).to_string()
}

pub fn extract_tag_from_redirect_url(location: &str) -> Option<String> {
    let trimmed = location.trim();
    let idx = trimmed.find("/releases/tag/")?;
    let after = &trimmed[idx + "/releases/tag/".len()..];
    let tag = after.split(['?', '#', '/']).next()?.trim();
    if tag.is_empty() {
        return None;
    }
    Some(tag.to_string())
}

fn configure_curl(cmd: &mut Command) {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    crate::backend::sanitize_appimage_env(cmd);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

fn curl_binary() -> &'static str {
    if cfg!(target_os = "windows") {
        "curl.exe"
    } else {
        "curl"
    }
}

fn null_device() -> &'static str {
    if cfg!(target_os = "windows") {
        "NUL"
    } else {
        "/dev/null"
    }
}

fn fetch_manifest_json(current_version: &str) -> Result<String, String> {
    let user_agent = format!("Resona-Studio/{current_version}");
    let mut cmd = Command::new(curl_binary());
    cmd.args([
        "-fsSL",
        "--connect-timeout",
        "5",
        "--max-time",
        "8",
        "-H",
        "Accept: application/json",
        "-A",
        &user_agent,
        UPDATE_MANIFEST_URL,
    ]);
    configure_curl(&mut cmd);

    let out = cmd
        .output()
        .map_err(|e| format!("Could not invoke curl for update check: {e}"))?;
    if !out.status.success() {
        return Err("Update manifest unavailable".to_string());
    }
    String::from_utf8(out.stdout).map_err(|e| format!("Invalid UTF-8 in update manifest: {e}"))
}

fn fetch_latest_tag_via_redirect(current_version: &str) -> Result<String, String> {
    let user_agent = format!("Resona-Studio/{current_version}");
    let mut cmd = Command::new(curl_binary());
    cmd.args([
        "-sSI",
        "--connect-timeout",
        "5",
        "--max-time",
        "8",
        "-o",
        null_device(),
        "-w",
        "%{http_code}\n%{redirect_url}",
        "-A",
        &user_agent,
        RELEASES_LATEST_URL,
    ]);
    configure_curl(&mut cmd);

    let out = cmd
        .output()
        .map_err(|e| format!("Could not check GitHub Releases: {e}"))?;
    if !out.status.success() {
        return Err("Unable to reach GitHub Releases (offline or network blocked)".to_string());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines();
    let status_code = lines.next().unwrap_or("").trim();
    let redirect_url = lines.next().unwrap_or("").trim();

    if !matches!(status_code, "301" | "302" | "303" | "307" | "308") {
        return Err(format!("Unexpected response from GitHub Releases (HTTP {status_code})"));
    }
    extract_tag_from_redirect_url(redirect_url)
        .ok_or_else(|| "Could not determine latest release tag from GitHub redirect".to_string())
}

fn build_result_from_manifest(
    current_version: &str,
    manifest: UpdateManifest,
    platform: &str,
    arch: &str,
) -> Result<UpdateCheckResult, String> {
    let latest_clean = normalize_version_string(&manifest.version);
    if parse_stable_semver(&latest_clean).is_none() {
        return Err(format!("Invalid version in update manifest: {}", manifest.version));
    }
    let tag = manifest
        .tag
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| format!("v{latest_clean}"));

    let release_url = manifest
        .release_url
        .filter(|u| is_allowed_update_url(u))
        .unwrap_or_else(|| format!("{REPO_BASE_URL}/releases/tag/{tag}"));

    let platform_key = format!("{platform}_{arch}");
    let download_url = manifest
        .downloads
        .get(&platform_key)
        .or_else(|| manifest.downloads.get(platform))
        .filter(|u| is_allowed_update_url(u))
        .cloned();

    let notes = manifest
        .notes
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    Ok(UpdateCheckResult {
        current_version: normalize_version_string(current_version),
        update_available: is_newer_version(current_version, &latest_clean),
        latest_version: latest_clean,
        release_url,
        download_url,
        notes,
        pub_date: manifest.pub_date.filter(|d| !d.trim().is_empty()),
        platform: platform.to_string(),
        arch: arch.to_string(),
    })
}

/// Synchronously check GitHub Releases for a newer stable version of Resona Studio.
pub fn check_latest_release(current_version: &str) -> Result<UpdateCheckResult, String> {
    let platform = current_platform();
    let arch = current_arch();

    if let Ok(raw_json) = fetch_manifest_json(current_version) {
        if let Ok(manifest) = serde_json::from_str::<UpdateManifest>(&raw_json) {
            if let Ok(result) = build_result_from_manifest(current_version, manifest, platform, arch)
            {
                return Ok(result);
            }
        }
    }

    // Fallback: inspect `releases/latest` HTTP 302 Location header (works even on releases without update.json)
    let tag = fetch_latest_tag_via_redirect(current_version)?;
    let latest_clean = normalize_version_string(&tag);
    if parse_stable_semver(&latest_clean).is_none() {
        return Err(format!("Latest release tag is not a stable semver: {tag}"));
    }

    Ok(UpdateCheckResult {
        current_version: normalize_version_string(current_version),
        update_available: is_newer_version(current_version, &latest_clean),
        latest_version: latest_clean,
        release_url: format!("{REPO_BASE_URL}/releases/tag/{tag}"),
        download_url: None,
        notes: None,
        pub_date: None,
        platform: platform.to_string(),
        arch: arch.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_stable_semver_and_rejects_prereleases() {
        assert_eq!(parse_stable_semver("1.0.5"), Some((1, 0, 5)));
        assert_eq!(parse_stable_semver("v1.0.10"), Some((1, 0, 10)));
        assert_eq!(parse_stable_semver("V2.1"), Some((2, 1, 0)));
        assert_eq!(parse_stable_semver("1.0.6-beta.1"), None);
        assert_eq!(parse_stable_semver("1.0.6+build1"), None);
        assert_eq!(parse_stable_semver("not-a-version"), None);
    }

    #[test]
    fn compares_versions_numerically() {
        assert!(is_newer_version("1.0.5", "1.0.6"));
        assert!(is_newer_version("1.0.9", "1.0.10"));
        assert!(is_newer_version("1.0.5", "v1.1.0"));
        assert!(!is_newer_version("1.0.5", "1.0.5"));
        assert!(!is_newer_version("1.0.6", "1.0.5"));
        assert!(!is_newer_version("1.0.5", "1.0.6-rc.1"));
    }

    #[test]
    fn extracts_tag_from_redirect_location() {
        assert_eq!(
            extract_tag_from_redirect_url(
                "https://github.com/MorsusDev/resona-studio/releases/tag/v1.0.6"
            ),
            Some("v1.0.6".to_string())
        );
        assert_eq!(
            extract_tag_from_redirect_url(
                "https://github.com/MorsusDev/resona-studio/releases/tag/v1.1.0?ref=app"
            ),
            Some("v1.1.0".to_string())
        );
        assert_eq!(
            extract_tag_from_redirect_url("https://github.com/MorsusDev/resona-studio/releases"),
            None
        );
    }

    #[test]
    fn enforces_strict_github_repo_url_allowlist() {
        assert!(is_allowed_update_url(
            "https://github.com/MorsusDev/resona-studio/releases/tag/v1.0.6"
        ));
        assert!(is_allowed_update_url(
            "https://github.com/MorsusDev/resona-studio/releases/download/v1.0.6/Resona.Studio_1.0.6_x64-setup.exe"
        ));
        assert!(!is_allowed_update_url(
            "https://github.com/MorsusDev/resona-studio.evil.com/payload.exe"
        ));
        assert!(!is_allowed_update_url("https://evil.example/installer.exe"));
        assert!(!is_allowed_update_url("javascript:alert(1)"));
        assert!(!is_allowed_update_url("file:///C:/Windows/System32/cmd.exe"));
    }

    #[test]
    fn selects_platform_download_and_filters_untrusted_urls() {
        let json = r#"{
            "version": "1.0.6",
            "tag": "v1.0.6",
            "pub_date": "2026-12-28T00:00:00Z",
            "release_url": "https://github.com/MorsusDev/resona-studio/releases/tag/v1.0.6",
            "notes": "- Added in-app update notifications",
            "downloads": {
                "windows_x64": "https://github.com/MorsusDev/resona-studio/releases/download/v1.0.6/Resona.Studio_1.0.6_x64-setup.exe",
                "macos_arm64": "https://evil.example/fake.dmg"
            }
        }"#;
        let manifest: UpdateManifest = serde_json::from_str(json).unwrap();
        let win = build_result_from_manifest("1.0.5", manifest, "windows", "x64").unwrap();
        assert!(win.update_available);
        assert_eq!(win.latest_version, "1.0.6");
        assert!(win.download_url.unwrap().ends_with("_x64-setup.exe"));

        let manifest2: UpdateManifest = serde_json::from_str(json).unwrap();
        let mac = build_result_from_manifest("1.0.5", manifest2, "macos", "arm64").unwrap();
        assert!(mac.download_url.is_none());
    }
}
