use std::process::Command as StdCommand;
use std::sync::{Mutex, atomic::{AtomicBool, Ordering}};
use std::time::Duration;
use once_cell::sync::Lazy;
use base64::{engine::general_purpose, Engine as _};
use tauri::{AppHandle, Manager, State, Emitter};
use tauri_plugin_shell::process::CommandChild;
use tauri_plugin_shell::ShellExt;
use serde::{Deserialize, Serialize};
use chrono;
use screenshots::Screen;
use reqwest::blocking::Client;
use image::{ImageBuffer, Rgba};
use log::{info, error, warn};
// use rdev::{listen, Event, EventType, Button, Key};
// use std::sync::mpsc::{channel, RecvTimeoutError};

#[derive(Debug, Serialize, Deserialize, Clone)]
struct OnboardingState {
    #[serde(default)]
    has_seen_welcome: bool,
    #[serde(default)]
    has_granted_permissions: bool,
    #[serde(default)]
    is_complete: bool,
    #[serde(default = "default_last_step")]
    last_step: String, // "welcome", "permissions", "complete"
    #[serde(default = "default_build_number")]
    build_number: String,
}

fn default_last_step() -> String {
    "welcome".to_string()
}

fn default_build_number() -> String {
    "0".to_string()
}

impl Default for OnboardingState {
    fn default() -> Self {
        Self {
            has_seen_welcome: false,
            has_granted_permissions: false,
            is_complete: false,
            last_step: default_last_step(),
            build_number: default_build_number(),
        }
    }
}

#[tauri::command]
fn get_onboarding_state(app_handle: AppHandle) -> OnboardingState {
    let app_dir = app_handle.path().app_data_dir().unwrap_or_default();
    let state_file = app_dir.join("onboarding.json");

    // current version
    let current_version = app_handle.package_info().version.to_string();

    if state_file.exists() {
        if let Ok(content) = std::fs::read_to_string(&state_file) {
            if let Ok(mut state) = serde_json::from_str::<OnboardingState>(&content) {
                // If build changed, start onboarding fresh for the new build.
                if state.build_number != current_version {
                    let mut reset = OnboardingState::default();
                    reset.build_number = current_version.clone();
                    let _ = save_onboarding_state(app_handle.clone(), reset.clone());
                    return reset;
                } else {
                    // Ensure build number is populated even if missing.
                    if state.build_number.is_empty() {
                        state.build_number = current_version.clone();
                        let _ = save_onboarding_state(app_handle.clone(), state.clone());
                    }
                    return state;
                }
            }
        }
    }

    let mut new_state = OnboardingState::default();
    new_state.build_number = current_version;
    let _ = save_onboarding_state(app_handle.clone(), new_state.clone());
    new_state
}

#[tauri::command]
fn save_onboarding_state(app_handle: AppHandle, state: OnboardingState) -> Result<(), String> {
    let app_dir = app_handle.path().app_data_dir().map_err(|e| e.to_string())?;
    if !app_dir.exists() {
        std::fs::create_dir_all(&app_dir).map_err(|e| e.to_string())?;
    }
    let state_file = app_dir.join("onboarding.json");
    let mut normalized = state;
    if normalized.build_number.is_empty() {
        normalized.build_number = app_handle.package_info().version.to_string();
    }
    let content = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    std::fs::write(state_file, content).map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Debug, Serialize, Deserialize, Clone)]
struct PermissionStatus {
    #[serde(default)]
    screen: bool,
    #[serde(default)]
    mic: bool,
    #[serde(default)]
    accessibility: bool,
    #[serde(default)]
    input: bool,
}

// --- macOS permission helpers (lightweight; no helper binary) ---
#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGPreflightListenEventAccess() -> bool;
    fn CGRequestListenEventAccess() -> bool;
    fn AXIsProcessTrusted() -> bool;
}

#[cfg(target_os = "macos")]
fn check_screen() -> bool {
    unsafe { CGPreflightScreenCaptureAccess() }
}

#[cfg(target_os = "macos")]
fn request_screen() -> bool {
    unsafe { CGRequestScreenCaptureAccess() }
}

#[cfg(target_os = "macos")]
fn check_accessibility() -> bool {
    unsafe { AXIsProcessTrusted() }
}

#[cfg(target_os = "macos")]
fn request_accessibility_prompt() -> bool {
    // Open the pane and rely on the user to toggle; return current state.
    let _ = StdCommand::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        .status();
    check_accessibility()
}

#[cfg(target_os = "macos")]
fn check_input_monitoring() -> bool {
    unsafe { CGPreflightListenEventAccess() }
}

#[cfg(target_os = "macos")]
fn request_input_monitoring_prompt() -> bool {
    unsafe { CGRequestListenEventAccess() }
}

#[cfg(not(target_os = "macos"))]
fn check_screen() -> bool { false }
#[cfg(not(target_os = "macos"))]
fn request_screen() -> bool { false }
#[cfg(not(target_os = "macos"))]
fn check_accessibility() -> bool { false }
#[cfg(not(target_os = "macos"))]
fn request_accessibility_prompt() -> bool { false }
#[cfg(not(target_os = "macos"))]
fn check_input_monitoring() -> bool { false }
#[cfg(not(target_os = "macos"))]
fn request_input_monitoring_prompt() -> bool { false }

#[tauri::command]
async fn check_all_permissions(_app: AppHandle) -> Result<PermissionStatus, String> {
    info!("[PERMISSIONS] check_all_permissions called");
    let s = check_screen();
    let m = true; // assume mic
    let a = check_accessibility();
    let i = check_input_monitoring();
    
    info!("[PERMISSIONS] Check Results -> Screen: {}, Mic: {}, Accessibility: {}, Input: {}", s, m, a, i);

    Ok(PermissionStatus {
        screen: s,
        mic: m, 
        accessibility: a,
        input: i,
    })
}

#[tauri::command]
async fn request_permission(app: AppHandle, permission: String) -> Result<bool, String> {
    let perm = permission.to_lowercase();
    info!("[PERMISSIONS] request_permission called for: '{}'", perm);
    
    let ok = match perm.as_str() {
        "screen" => {
            info!("[PERMISSIONS] Requesting Screen Capture Access...");
            let res = request_screen();
            info!("[PERMISSIONS] Screen Capture Access Result: {}", res);
            res
        },
        "mic" | "microphone" => {
            info!("[PERMISSIONS] Mic requested (deferring to OS/UI interaction).");
            true
        }, 
        "accessibility" => {
            info!("[PERMISSIONS] Requesting Accessibility Prompt...");
            let res = request_accessibility_prompt();
            info!("[PERMISSIONS] Accessibility Prompt result/state: {}", res);
            res
        },
        "input" | "input_monitoring" => {
            info!("[PERMISSIONS] Requesting Input Monitoring Prompt...");
            let granted = request_input_monitoring_prompt();
            info!("[PERMISSIONS] Input Monitoring Prompt immediate result: {}", granted);
            if !granted {
                info!("[PERMISSIONS] Input monitoring not granted, attempting to open privacy panel...");
                let _ = open_privacy_panel(app.clone(), "input".to_string());
            }
            granted
        }
        _ => {
            warn!("[PERMISSIONS] Unknown permission requested: {}", perm);
            false
        },
    };
    info!("[PERMISSIONS] request_permission('{}') final return: {}", perm, ok);
    Ok(ok)
}

#[tauri::command]
fn open_privacy_panel(_app: AppHandle, permission: String) -> Result<(), String> {
    info!("[PERMISSIONS] open_privacy_panel called for: '{}'", permission);
    let pane = match permission.as_str() {
        "screen" => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        "mic" | "microphone" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
        "accessibility" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        "input" | "input_monitoring" => "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
        _ => "x-apple.systempreferences:com.apple.preference.security",
    };
    info!("[PERMISSIONS] Opening pane: {}", pane);
    StdCommand::new("open").arg(pane).status().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn reset_permissions() -> Result<(), String> {
    info!("[PERMISSIONS] reset_permissions called. Attempting TCC reset.");
    #[cfg(target_os = "macos")]
    {
        let bundle = "com.memorium.gui";
        for domain in ["ScreenCapture", "ListenEvent", "Accessibility"] {
            info!("[PERMISSIONS] Resetting TCC for domain: {}", domain);
            let status = StdCommand::new("tccutil")
                .arg("reset")
                .arg(domain)
                .arg(bundle)
                .status()
                .map_err(|e| e.to_string())?;
            info!("[PERMISSIONS] TCC reset for {} returned: {:?}", domain, status);
        }
    }
    Ok(())
}

// --- Backend launching (kept minimal) ---
struct BackendChild(Mutex<Option<CommandChild>>);

// static CAPTURE_LOOP_RUNNING: Lazy<AtomicBool> = Lazy::new(|| AtomicBool::new(false));

fn spawn_backend(app_handle: &AppHandle, child_state: &State<BackendChild>) -> Result<(), String> {
    // Best-effort cleanup of stale processes/ports
    #[cfg(target_os = "macos")]
    {
        info!("[BACKEND] Cleaning up stale processes...");
        let _ = StdCommand::new("pkill").arg("-9").arg("-f").arg("space_clip").status();
        let _ = StdCommand::new("pkill").arg("-9").arg("-f").arg("space_clip.py").status();
        // Free TCP port 8765 if held
        let ports = StdCommand::new("lsof")
            .arg("-ti")
            .arg("tcp:8765")
            .output();
        if let Ok(out) = ports {
            if !out.stdout.is_empty() {
                info!("[BACKEND] Killing processes on port 8765...");
                for line in String::from_utf8_lossy(&out.stdout).lines() {
                    let _ = StdCommand::new("kill").arg("-9").arg(line.trim()).status();
                }
            }
        }
        // Wait for port to be released after killing processes
        info!("[BACKEND] Waiting for port to be released...");
        std::thread::sleep(std::time::Duration::from_millis(500));
    }

    let mut sidecar_cmd = app_handle
        .shell()
        .sidecar("space_clip")
        .map_err(|e| e.to_string())?;

    // Ensure backend knows the GUI bundle identifier (used in logs/UX hints)
    let app_identifier = app_handle.config().identifier.clone();
    sidecar_cmd = sidecar_cmd.env("MEMORIUM_APP_BUNDLE_ID", app_identifier.clone());
    sidecar_cmd = sidecar_cmd.env("MEMORIUM_APP_IDENTIFIER", app_identifier);
    sidecar_cmd = sidecar_cmd.env("MEMORIUM_ENABLE_INTERNAL_CAPTURE", "0");

    // Pass resource/log dirs if available
    if let Ok(dir) = app_handle.path().resource_dir().map(|p| p.to_string_lossy().to_string()) {
        sidecar_cmd = sidecar_cmd.env("MEMORIUM_RESOURCE_DIR", dir);
    }
    if let Ok(dir) = app_handle.path().app_log_dir().map(|p| p.to_string_lossy().to_string()) {
        sidecar_cmd = sidecar_cmd.env("MEMORIUM_LOG_DIR", dir);
    }

    let (rx, child) = sidecar_cmd.spawn().map_err(|e| e.to_string())?;

    {
        if let Ok(mut guard) = child_state.0.lock() {
            *guard = Some(child);
        }
    }

    // Forward stdout lines to frontend
    let app = app_handle.clone();
    tauri::async_runtime::spawn(async move {
        let mut rx = rx;
        while let Some(item) = rx.recv().await {
            match item {
                tauri_plugin_shell::process::CommandEvent::Stdout(line) => {
                    let _ = app.emit("backend-stdout", String::from_utf8_lossy(&line).to_string());
                }
                tauri_plugin_shell::process::CommandEvent::Stderr(line) => {
                    let _ = app.emit("backend-stderr", String::from_utf8_lossy(&line).to_string());
                }
                tauri_plugin_shell::process::CommandEvent::Terminated(payload) => {
                    let msg = format!("[BACKEND_EXIT] code={:?} signal={:?}", payload.code, payload.signal);
                    let _ = app.emit("backend-stderr", msg.clone());
                    let _ = app.emit("backend-terminated", msg);
                }
                _ => {}
            }
        }
    });

    Ok(())
}

#[tauri::command]
async fn start_backend(app: AppHandle, child_state: State<'_, BackendChild>) -> Result<(), String> {
    // If already running, do nothing
    if let Ok(guard) = child_state.0.lock() {
        if guard.is_some() {
            return Ok(());
        }
    }
    spawn_backend(&app, &child_state)
}

#[tauri::command]
async fn restart_backend(app: AppHandle, child_state: State<'_, BackendChild>) -> Result<(), String> {
    // kill existing
    if let Ok(mut guard) = child_state.0.lock() {
        if let Some(child) = guard.take() {
            let _ = child.kill();
        }
    }
    spawn_backend(&app, &child_state)
}

#[tauri::command]
async fn capture_screen(_app: AppHandle, api_base: Option<String>) -> Result<(), String> {
    let api = api_base.unwrap_or_else(|| "http://localhost:8765".to_string());
    
    // Perform capture on a blocking thread to avoid freezing the async runtime
    tauri::async_runtime::spawn_blocking(move || {
        let client = Client::new();
        capture_and_send(&client, &api)
    }).await.map_err(|e| e.to_string())??;

    Ok(())
}

fn capture_and_send(client: &Client, api: &str) -> Result<(), String> {
    // Grab first display
    let screens = Screen::all().map_err(|e| e.to_string())?;
    let screen = screens.get(0).cloned().ok_or("No screen found")?;
    let image = screen.capture().map_err(|e| e.to_string())?;
    let buffer: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_raw(image.width(), image.height(), image.into_raw())
        .ok_or("Failed to build image buffer")?;

    let mut png_bytes: Vec<u8> = Vec::new();
    {
        let cursor = std::io::Cursor::new(&mut png_bytes);
        let dyn_img = image::DynamicImage::ImageRgba8(buffer);
        dyn_img.write_to(cursor, image::ImageFormat::Png).map_err(|e| e.to_string())?;
    }

    let b64 = general_purpose::STANDARD.encode(png_bytes);
    let payload = serde_json::json!({
        "image_base64": b64,
        "timestamp": chrono::Utc::now().to_rfc3339(),
        "source": "rust_capture"
    });

    client
        .post(format!("{}/api/push_frame", api))
        .json(&payload)
        .send()
        .map_err(|e| e.to_string())?;

    Ok(())
}

// --- Tauri entry ---
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .menu(|handle| tauri::menu::Menu::default(handle))
        .manage(BackendChild(Mutex::new(None)))
        .setup(|app| {
            app.handle().plugin(
                tauri_plugin_log::Builder::default()
                    .level(log::LevelFilter::Info)
                    .build(),
            )?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            restart_backend,
            start_backend,
            get_onboarding_state,
            save_onboarding_state,
            check_all_permissions,
            request_permission,
            open_privacy_panel,
            reset_permissions,
            capture_screen
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
