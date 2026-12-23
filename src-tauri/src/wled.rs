//! Native WLED UDP (`DRGB` v2) DIY LED Strip Output Driver for Piano Keyboards.
//!
//! Streams real-time 88-key RGB colors (RH / LH / Live / Wait Mode targets) over UDP
//! port `21324` to any ESP32/ESP8266 running WLED mounted behind an acoustic or digital piano.

use std::net::UdpSocket;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WledConfig {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub led_count: u16,
    pub start_led: u16,
    pub end_led: u16,
    pub reversed: bool,
    pub brightness: f32, // 0.05..1.0
}

impl Default for WledConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            host: "192.168.1.50".to_string(),
            port: 21324,
            led_count: 176,
            start_led: 0,
            end_led: 175,
            reversed: false,
            brightness: 0.75,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct WledKeyLight {
    pub pitch: u8,
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

pub struct WledState {
    config: Mutex<WledConfig>,
    socket: Mutex<Option<UdpSocket>>,
}

impl Default for WledState {
    fn default() -> Self {
        Self {
            config: Mutex::new(WledConfig::default()),
            socket: Mutex::new(None),
        }
    }
}

impl WledState {
    pub fn configure(&self, cfg: WledConfig) -> Result<WledConfig, String> {
        let mut guard = self.config.lock().map_err(|_| "WLED lock poisoned".to_string())?;
        *guard = cfg.clone();
        if cfg.enabled {
            let mut sock_guard = self.socket.lock().map_err(|_| "WLED socket lock poisoned".to_string())?;
            if sock_guard.is_none() {
                if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
                    let _ = sock.set_nonblocking(true);
                    *sock_guard = Some(sock);
                }
            }
        }
        Ok(cfg)
    }

    pub fn send_keys(&self, keys: &[WledKeyLight]) -> Result<(), String> {
        let cfg = self
            .config
            .lock()
            .map_err(|_| "WLED lock poisoned".to_string())?
            .clone();
        if !cfg.enabled || cfg.host.trim().is_empty() {
            return Ok(());
        }

        let led_total = cfg.led_count.clamp(16, 490) as usize;
        // WLED DRGB protocol: [2 (DRGB), timeout_sec (2s), R0, G0, B0, R1, G1, B1, ...]
        let mut packet = vec![0u8; 2 + led_total * 3];
        packet[0] = 2; // DRGB
        packet[1] = 2; // 2-second hold timeout before WLED returns to idle effect

        let lo = (cfg.start_led as usize).min(led_total.saturating_sub(1));
        let hi = (cfg.end_led as usize).min(led_total.saturating_sub(1)).max(lo);
        let span = (hi - lo) as f32;
        let bright = cfg.brightness.clamp(0.05, 1.0);

        for kl in keys {
            if kl.pitch < 21 || kl.pitch > 108 {
                continue;
            }
            let norm = (kl.pitch - 21) as f32 / 87.0;
            let mapped = if cfg.reversed { 1.0 - norm } else { norm };
            let idx = lo + (mapped * span).round() as usize;
            if idx >= led_total {
                continue;
            }
            let r = ((kl.r as f32) * bright).round().clamp(0.0, 255.0) as u8;
            let g = ((kl.g as f32) * bright).round().clamp(0.0, 255.0) as u8;
            let b = ((kl.b as f32) * bright).round().clamp(0.0, 255.0) as u8;
            let off = 2 + idx * 3;
            packet[off] = packet[off].max(r);
            packet[off + 1] = packet[off + 1].max(g);
            packet[off + 2] = packet[off + 2].max(b);
            // For 2-LEDs-per-key strips (>=144 LEDs), illuminate adjacent LED gently for full key width
            if span >= 130.0 && idx + 1 <= hi && idx + 1 < led_total {
                let off2 = 2 + (idx + 1) * 3;
                packet[off2] = packet[off2].max(r);
                packet[off2 + 1] = packet[off2 + 1].max(g);
                packet[off2 + 2] = packet[off2 + 2].max(b);
            }
        }

        self.send_packet(&cfg, &packet)
    }

    pub fn test_strip(&self) -> Result<(), String> {
        let cfg = self
            .config
            .lock()
            .map_err(|_| "WLED lock poisoned".to_string())?
            .clone();
        if cfg.host.trim().is_empty() {
            return Err("Enter your WLED ESP32 IP address first.".to_string());
        }
        let led_total = cfg.led_count.clamp(16, 490) as usize;
        let mut packet = vec![0u8; 2 + led_total * 3];
        packet[0] = 2;
        packet[1] = 3;
        let bright = cfg.brightness.clamp(0.1, 1.0);
        for i in 0..led_total {
            let frac = i as f32 / led_total.max(1) as f32;
            // Smooth LH Honey-Amber -> RH Cerulean-Blue studio test gradient across strip
            let r = ((216.0 * (1.0 - frac) + 111.0 * frac) * bright) as u8;
            let g = ((150.0 * (1.0 - frac) + 163.0 * frac) * bright) as u8;
            let b = ((78.0 * (1.0 - frac) + 214.0 * frac) * bright) as u8;
            let off = 2 + i * 3;
            packet[off] = r;
            packet[off + 1] = g;
            packet[off + 2] = b;
        }
        self.send_packet(&cfg, &packet)
    }

    fn send_packet(&self, cfg: &WledConfig, packet: &[u8]) -> Result<(), String> {
        let mut sock_guard = self.socket.lock().map_err(|_| "WLED socket lock poisoned".to_string())?;
        if sock_guard.is_none() {
            let sock = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
            let _ = sock.set_nonblocking(true);
            *sock_guard = Some(sock);
        }
        let target = format!("{}:{}", cfg.host.trim(), cfg.port);
        if let Some(ref sock) = *sock_guard {
            sock.send_to(packet, &target)
                .map_err(|e| format!("WLED UDP send to {target} failed: {e}"))?;
        }
        Ok(())
    }
}
