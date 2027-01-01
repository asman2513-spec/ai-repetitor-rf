use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager, WebviewWindow, WindowEvent};

mod pin;
mod personal;
#[cfg(windows)]
mod windows_kiosk;

static KIOSK_ACTIVE: AtomicBool = AtomicBool::new(false);

fn servers() -> Vec<String> {
    let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri config");
    conf["app"]["security"]["csp"].as_str().unwrap_or_default()
        .split(';').map(str::trim).find_map(|s| s.strip_prefix("connect-src ")).unwrap_or_default()
        .split_whitespace().filter(|s| s.starts_with("https://") || s.starts_with("http://127.0.0.1:") || s.starts_with("http://localhost:"))
        .map(String::from).collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShellState {
    server_url: String,
    server_chosen: bool,
    pin_set: bool,
    kiosk: bool,
    hwid: String,
    servers: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct Settings {
    server_url: String,
    #[serde(default)]
    chosen: bool,
    #[serde(default)]
    parent_confirmed: bool,
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("settings.json"))
}

fn pin_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("parent-pin.json"))
}

fn server_origin(value: &str) -> Result<String, String> {
    let trimmed = value.trim();

    let error = || "Укажите HTTPS-адрес сервера. HTTP разрешён для localhost и 127.0.0.1.".to_string();
    if trimmed.len() > 200 || trimmed.chars().any(|ch| matches!(ch, '?' | '#' | '\\')) {
        return Err(error());
    }
    let url = tauri::Url::parse(trimmed).map_err(|_| error())?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
    if !(url.scheme() == "https" || (url.scheme() == "http" && loopback)) ||
        !url.username().is_empty() || url.password().is_some() || url.path() != "/"
    {
        return Err(error());
    }
    let origin = url.origin().ascii_serialization();
    if !servers().contains(&origin) {
        return Err("Адрес отсутствует в списке серверов этой сборки.".into());
    }
    Ok(origin)
}

fn read_settings(path: &std::path::Path) -> Option<Settings> {
    if fs::metadata(path).ok()?.len() > 4096 { return None; }
    let mut settings: Settings = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    if !settings.chosen || !settings.parent_confirmed { return None; }
    settings.server_url = server_origin(&settings.server_url).ok()?;
    Some(settings)
}

fn save_settings(path: &std::path::Path, settings: &Settings) -> Result<(), String> {
    let bytes = serde_json::to_vec(settings).map_err(|e| e.to_string())?;
    let temp = path.with_extension(hex(&random_bytes()?));
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temp).map_err(|e| e.to_string())?;
    file.write_all(&bytes).and_then(|_| file.sync_all()).map_err(|e| e.to_string())?;
    drop(file);
    fs::rename(&temp,path).map_err(|e| e.to_string())
}

fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(DIGITS[(byte >> 4) as usize] as char);
        out.push(DIGITS[(byte & 0xf) as usize] as char);
    }
    out
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    hex(&digest)
}

fn decode_hex(value: &str) -> Option<Vec<u8>> {
    if value.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(value.len() / 2);
    let bytes = value.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        let high = hex_value(bytes[index])?;
        let low = hex_value(bytes[index + 1])?;
        out.push((high << 4) | low);
        index += 2;
    }
    Some(out)
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn random_bytes() -> Result<[u8; 16], String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
    Ok(bytes)
}

fn installation_id(app: &tauri::AppHandle) -> Result<String, String> {
    static INSTALLATION_ID_LOCK: Mutex<()> = Mutex::new(());
    let _guard = INSTALLATION_ID_LOCK.lock().map_err(|error| error.to_string())?;
    let path = data_dir(app)?.join("installation-id");
    let read = || -> std::io::Result<String> {
        let saved = fs::read_to_string(&path)?;
        let id = saved.trim();
        if id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(std::io::Error::new(ErrorKind::InvalidData, "Идентификатор установки повреждён."));
        }
        Ok(id.into())
    };
    match read() {
        Ok(id) => return Ok(id),
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    let id = hex(&random_bytes()?);
    let mut file = match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::AlreadyExists => return read().map_err(|error| error.to_string()),
        Err(error) => return Err(error.to_string()),
    };
    file.write_all(id.as_bytes()).and_then(|_| file.sync_all()).map_err(|error| error.to_string())?;
    Ok(id)
}

#[tauri::command]
fn shell_state(app: tauri::AppHandle) -> Result<ShellState, String> {
    let settings = read_settings(&settings_path(&app)?);
    let server_chosen = settings.is_some();
    let server_url = settings.map(|s| s.server_url).unwrap_or_default();
    let hwid = sha256_hex(format!("{}:{}", installation_id(&app)?,server_url).as_bytes());
    Ok(ShellState {
        server_url, server_chosen,
        pin_set: pin::readable(&pin_path(&app)?)?,
        kiosk: KIOSK_ACTIVE.load(Ordering::Acquire),
        hwid, servers: servers(),
    })
}

#[tauri::command]
fn set_server_url(app: tauri::AppHandle, url: String, pin: String) -> Result<(), String> {
    if !pin::check(&pin_path(&app)?, &pin)? {
        return Err("ПИН родителя не подошёл.".into());
    }
    let settings = Settings {
        server_url: server_origin(&url)?,
        chosen: true,
        parent_confirmed: true,
    };
    save_settings(&settings_path(&app)?, &settings)
}

#[tauri::command]
fn check_pin(app: tauri::AppHandle, pin: String) -> Result<bool, String> {
    pin::check(&pin_path(&app)?, &pin)
}

#[tauri::command]
fn set_pin(app: tauri::AppHandle, pin: String, current: String) -> Result<(), String> {
    pin::set(&pin_path(&app)?, &pin, &current)
}

fn configure_kiosk(window: &WebviewWindow, on: bool) -> tauri::Result<()> {
    if !on {
        window.set_fullscreen(false)?;
    }
    window.set_decorations(!on)?;
    window.set_always_on_top(on)?;
    #[cfg(windows)]
    {
        window.set_closable(!on)?;
        window.set_minimizable(!on)?;
        window.set_skip_taskbar(on)?;
    }
    if on {
        window.unminimize()?;
        window.set_fullscreen(true)?;
    }
    Ok(())
}

#[tauri::command]
async fn set_kiosk(window: WebviewWindow, app: tauri::AppHandle, on: bool, pin: String) -> Result<(), String> {
    static SWITCH: Mutex<()> = Mutex::new(());
    let _guard = SWITCH.try_lock().map_err(|_| "Переход уже идёт".to_string())?;
    let active = KIOSK_ACTIVE.load(Ordering::Acquire);
    let path = pin_path(&app)?;
    if on {
        if !pin::readable(&path)? {
            return Err("Сначала задайте родительский ПИН.".into());
        }
    } else if !pin::check(&path, &pin)? {
        return Err("ПИН родителя не подошёл.".into());
    }

    if on {
        KIOSK_ACTIVE.store(true, Ordering::Release);
    }
    if let Err(error) = configure_kiosk(&window, on) {
        let restored = configure_kiosk(&window, active).is_ok();
        KIOSK_ACTIVE.store(active || !restored, Ordering::Release);
        return Err(error.to_string());
    }
    for _ in 0..10 {
        if window.is_fullscreen().ok() == Some(on) && window.is_decorated().ok() == Some(!on)
            && window.is_always_on_top().ok() == Some(on) {
            KIOSK_ACTIVE.store(on, Ordering::Release);
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(40));
    }
    let restored = configure_kiosk(&window, active).is_ok();
    KIOSK_ACTIVE.store(active || !restored, Ordering::Release);
    Err("Проверьте режим окна. Для выхода повторите ввод родительского ПИН.".into())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri::plugin::Builder::<tauri::Wry>::new("local-navigation")
            .on_navigation(|webview, url| {
                webview.label() == "main" && (url.scheme() == "tauri" && url.host_str() == Some("localhost")
                    || matches!(url.origin().ascii_serialization().as_str(), "http://tauri.localhost" | "https://tauri.localhost")
                    || (cfg!(debug_assertions) && url.origin().ascii_serialization() == "http://127.0.0.1:43123"))
            }).build())
        .setup(|_app| {
            #[cfg(windows)]
            {
                let window = _app.get_webview_window("main").ok_or("Окно парты не найдено.")?;
                windows_kiosk::install(&window)?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" || !KIOSK_ACTIVE.load(Ordering::Acquire) {
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = window.emit("kiosk-exit-requested", ());
                }
                #[cfg(windows)]
                WindowEvent::Resized(_) | WindowEvent::Moved(_) | WindowEvent::Focused(false) => {
                    if window.is_minimized().unwrap_or(false) {
                        let _ = window.unminimize();
                    }
                }
                _ => {}
            }
        })
        // WebView2 owns the permission prompt. Never auto-grant capture.
        .invoke_handler(tauri::generate_handler![
            shell_state,
            personal::load_mode,
            personal::save_mode,
            personal::provider_post,
            set_server_url,
            set_pin,
            check_pin,
            set_kiosk
        ])
        .run(tauri::generate_context!())
        .expect("не удалось открыть окно AI Репетитор.РФ");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn settings_fail_closed() {
        let path = std::env::temp_dir().join(hex(&random_bytes().unwrap()));
        assert!(read_settings(&path).is_none());
        fs::write(&path,"{").unwrap();
        assert!(read_settings(&path).is_none());
        assert!(pin::readable(&path).is_err());
        assert!(server_origin("").is_err());
        assert!(server_origin("https://example.test").is_err());
        let url = server_origin("http://127.0.0.1:8787").unwrap();
        save_settings(&path,&Settings{server_url:url.clone(),chosen:true,parent_confirmed:true}).unwrap();
        assert_eq!(read_settings(&path).unwrap().server_url,url);
        fs::remove_file(path).unwrap();
    }
}
