// Prevents additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
fn configure_linux_webview_env() {
    // On Linux with NVIDIA proprietary drivers (especially under Wayland), WebKitGTK 4.1's
    // DMA-BUF renderer often hits framebuffer errors or blank screens. Disabling DMA-BUF
    // keeps hardware-accelerated WebGL2 (PixiJS) active while avoiding startup crashes.
    // Respect any explicit user override via WEBKIT_DISABLE_DMABUF_RENDERER.
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        let has_nvidia = std::path::Path::new("/dev/nvidia0").exists()
            || std::path::Path::new("/proc/driver/nvidia/version").exists();
        if has_nvidia {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    configure_linux_webview_env();

    resona_studio_lib::run()
}
