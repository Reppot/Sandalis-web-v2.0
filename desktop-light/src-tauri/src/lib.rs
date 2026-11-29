use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{SecondsFormat, Utc};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_opener::OpenerExt;
use url::Url;
use wait_timeout::ChildExt;

const SITE_ORIGIN: &str = "https://sandalis-web-v2-0.onrender.com";
const API_IMPORT: &str = "https://sandalis-web-v2-0.onrender.com/api/v1/stockpiles/import-scan";
const AUTH_EXCHANGE: &str =
    "https://sandalis-web-v2-0.onrender.com/api/v1/auth/desktop-light/exchange";
const STOCKPILE_PERMISSION: &str = "stockpiles:items";
const TOKEN_TTL_SECONDS: i64 = 15 * 60;

#[derive(Default)]
struct LightState {
    auth: Mutex<Option<AuthSession>>,
    pending: Mutex<Option<PendingLogin>>,
    scanning: AtomicBool,
}

#[derive(Clone)]
struct AuthSession {
    access_token: String,
    expires_at: i64,
    clan_name: String,
    display_name: String,
}

struct PendingLogin {
    state: String,
    code_verifier: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthView {
    authenticated: bool,
    clan_name: Option<String>,
    display_name: Option<String>,
    error: Option<String>,
}

impl AuthView {
    fn signed_out(error: Option<&str>) -> Self {
        Self {
            authenticated: false,
            clan_name: None,
            display_name: None,
            error: error.map(str::to_owned),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveFileView {
    path: String,
    file_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanResult {
    stockpile_count: usize,
    item_count: usize,
    skipped_count: usize,
}

#[derive(Deserialize)]
struct ExchangeResponse {
    access_token: String,
    expires_in: i64,
    clan_name: String,
    display_name: String,
}

#[derive(Serialize)]
struct StockpileItem {
    item_code: String,
    quantity: i64,
    crated: bool,
}

#[derive(Serialize)]
struct StockpileCoords {
    x: f64,
    y: f64,
}

#[derive(Serialize)]
struct Stockpile {
    name: String,
    #[serde(rename = "type")]
    stockpile_type: String,
    faction: Option<String>,
    hex: String,
    town: Option<String>,
    coords: StockpileCoords,
    items: Vec<StockpileItem>,
}

#[derive(Serialize)]
struct ScanPayload {
    version: u8,
    scanned_at: String,
    stockpiles: Vec<Stockpile>,
}

struct PreparedScan {
    body: Vec<u8>,
    stockpile_count: usize,
    item_count: usize,
    skipped_count: usize,
}

struct ScanGuard<'a>(&'a AtomicBool);

impl Drop for ScanGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[tauri::command]
fn get_auth_state(state: State<'_, LightState>) -> AuthView {
    let now = Utc::now().timestamp();
    let mut auth = match state.auth.lock() {
        Ok(value) => value,
        Err(_) => return AuthView::signed_out(Some("internal")),
    };
    if auth
        .as_ref()
        .is_some_and(|session| session.expires_at <= now)
    {
        *auth = None;
    }
    auth.as_ref()
        .map(|session| AuthView {
            authenticated: true,
            clan_name: Some(session.clan_name.clone()),
            display_name: Some(session.display_name.clone()),
            error: None,
        })
        .unwrap_or_else(|| AuthView::signed_out(None))
}

#[tauri::command]
async fn begin_login(app: AppHandle, state: State<'_, LightState>) -> Result<(), String> {
    let mut verifier_bytes = [0u8; 32];
    let mut state_bytes = [0u8; 32];
    OsRng.fill_bytes(&mut verifier_bytes);
    OsRng.fill_bytes(&mut state_bytes);
    let verifier = URL_SAFE_NO_PAD.encode(verifier_bytes);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let nonce = URL_SAFE_NO_PAD.encode(state_bytes);
    *state
        .pending
        .lock()
        .map_err(|_| "Could not start secure sign-in".to_owned())? = Some(PendingLogin {
        state: nonce.clone(),
        code_verifier: verifier,
    });

    let mut url = Url::parse(&format!("{SITE_ORIGIN}/desktop-light/auth"))
        .map_err(|_| "Could not build the sign-in link".to_owned())?;
    url.query_pairs_mut()
        .append_pair("state", &nonce)
        .append_pair("challenge", &challenge);
    if let Err(error) = app.opener().open_url(url.as_str(), None::<&str>) {
        if let Ok(mut pending) = state.pending.lock() {
            *pending = None;
        }
        return Err(format!("Could not open the sign-in page: {error}"));
    }
    Ok(())
}

#[tauri::command]
fn sign_out(state: State<'_, LightState>) -> Result<(), String> {
    *state
        .auth
        .lock()
        .map_err(|_| "Could not clear sign-in".to_owned())? = None;
    Ok(())
}

#[tauri::command]
fn get_default_locale() -> String {
    #[cfg(target_os = "windows")]
    {
        if let Ok(output) = Command::new("reg.exe")
            .args(["query", r"HKCU\Keyboard Layout\Preload"])
            .output()
        {
            let text = String::from_utf8_lossy(&output.stdout);
            if let Some(layout) = text
                .lines()
                .find(|line| line.contains("REG_SZ"))
                .and_then(|line| line.split_whitespace().last())
            {
                if let Some(language) = layout
                    .get(layout.len().saturating_sub(4)..)
                    .and_then(|suffix| u16::from_str_radix(suffix, 16).ok())
                    .map(|id| id & 0x03ff)
                    .and_then(locale_from_windows_language)
                {
                    return language.to_owned();
                }
            }
        }
    }
    "en".to_owned()
}

fn locale_from_windows_language(id: u16) -> Option<&'static str> {
    Some(match id {
        0x04 => "zh",
        0x05 => "cs",
        0x07 => "de",
        0x09 => "en",
        0x0a => "es",
        0x0c => "fr",
        0x15 => "pl",
        0x16 => "pt",
        0x19 => "ru",
        0x22 => "uk",
        _ => return None,
    })
}

#[tauri::command]
fn discover_save_file() -> Result<Option<SaveFileView>, String> {
    let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") else {
        return Ok(None);
    };
    let folder = PathBuf::from(local_app_data)
        .join("Foxhole")
        .join("Saved")
        .join("SaveGames");
    find_latest_save(&folder)
        .map(|path| path.map(save_file_view))
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn choose_save_file(title: String) -> Result<Option<SaveFileView>, String> {
    let Some(path) = rfd::FileDialog::new()
        .set_title(&title)
        .add_filter("Foxhole MapData", &["sav"])
        .pick_file()
    else {
        return Ok(None);
    };
    validate_mapdata_path(&path)?;
    Ok(Some(save_file_view(path)))
}

fn find_latest_save(folder: &Path) -> io::Result<Option<PathBuf>> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut candidates = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !is_mapdata_path(&path) {
            continue;
        }
        if let Ok(metadata) = entry.metadata() {
            if metadata.is_file() {
                candidates.push((metadata.modified().unwrap_or(std::time::UNIX_EPOCH), path));
            }
        }
    }
    candidates.sort_by(|left, right| right.0.cmp(&left.0));
    Ok(candidates.into_iter().next().map(|(_, path)| path))
}

fn save_file_view(path: PathBuf) -> SaveFileView {
    SaveFileView {
        file_name: path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("MapData.sav")
            .to_owned(),
        path: path.to_string_lossy().into_owned(),
    }
}

fn is_mapdata_path(path: &Path) -> bool {
    path.file_name()
        .and_then(|value| value.to_str())
        .is_some_and(|name| name.to_ascii_lowercase().ends_with("_mapdata.sav"))
}

fn validate_mapdata_path(path: &Path) -> Result<PathBuf, String> {
    if !is_mapdata_path(path) {
        return Err("Choose a file ending in _MapData.sav".to_owned());
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| "The selected MapData.sav cannot be read".to_owned())?;
    let metadata = fs::metadata(&canonical)
        .map_err(|_| "The selected MapData.sav cannot be read".to_owned())?;
    if !metadata.is_file() {
        return Err("The selected MapData.sav is not a file".to_owned());
    }
    Ok(canonical)
}

#[tauri::command]
async fn scan_and_sync(
    app: AppHandle,
    state: State<'_, LightState>,
    path: String,
) -> Result<ScanResult, String> {
    if state
        .scanning
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("A scan is already running".to_owned());
    }
    let _scan_guard = ScanGuard(&state.scanning);
    let session = state
        .auth
        .lock()
        .map_err(|_| "Sign in again to sync this scan".to_owned())?
        .clone()
        .filter(|value| value.expires_at > Utc::now().timestamp());
    let Some(session) = session else {
        if let Ok(mut current) = state.auth.lock() {
            *current = None;
        }
        let _ = app.emit("chronum-auth", AuthView::signed_out(Some("expired")));
        return Err("Sign in again to sync this scan".to_owned());
    };
    let path = validate_mapdata_path(Path::new(&path))?;
    let _ = app.emit("chronum-progress", "scanning");
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|_| "Could not locate Chronum Light resources".to_owned())?;
    let prepared =
        tauri::async_runtime::spawn_blocking(move || scan_and_prepare(path, resource_dir))
            .await
            .map_err(|_| "The local scanner stopped unexpectedly".to_owned())??;
    if prepared.stockpile_count == 0 {
        return Err(
            "No named stockpiles with usable item details were found; nothing was sent".to_owned(),
        );
    }
    if prepared.body.len() > 8 * 1024 * 1024 {
        return Err("The processed scan is larger than the API accepts".to_owned());
    }
    let _ = app.emit("chronum-progress", "uploading");

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(100))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Could not start a secure API connection".to_owned())?;
    let response = client
        .post(API_IMPORT)
        .bearer_auth(&session.access_token)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(prepared.body)
        .send()
        .await
        .map_err(|_| "The API could not be reached. Check the internet and try again".to_owned())?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED
        || response.status() == reqwest::StatusCode::FORBIDDEN
    {
        if let Ok(mut current) = state.auth.lock() {
            *current = None;
        }
        let _ = app.emit("chronum-auth", AuthView::signed_out(Some("expired")));
        return Err("Sign in again to sync this scan".to_owned());
    }
    if !response.status().is_success() {
        return Err(format!(
            "The API declined the scan (HTTP {})",
            response.status().as_u16()
        ));
    }
    Ok(ScanResult {
        stockpile_count: prepared.stockpile_count,
        item_count: prepared.item_count,
        skipped_count: prepared.skipped_count,
    })
}

fn scan_and_prepare(path: PathBuf, resource_dir: PathBuf) -> Result<PreparedScan, String> {
    let path = validate_mapdata_path(&path)?;
    let before =
        fs::metadata(&path).map_err(|_| "The selected MapData.sav cannot be read".to_owned())?;
    let before_len = before.len();
    let before_modified = before.modified().ok();
    let temp = tempfile::Builder::new()
        .prefix("chronum-light-scan-")
        .tempdir()
        .map_err(|_| "Could not create the temporary scan workspace".to_owned())?;
    let output = temp.path().join("processed-scan.json");
    let result = (|| {
        let helper = resource_dir.join("resources").join("fs.exe");
        if !helper.is_file() {
            return Err("The packaged Foxhole scanner is missing".to_owned());
        }

        let mut child = Command::new(&helper)
            .args(["sav", "--file"])
            .arg(&path)
            .args(["--once", "--output"])
            .arg(&output)
            .current_dir(temp.path())
            .env("TEMP", temp.path())
            .env("TMP", temp.path())
            .env("TMPDIR", temp.path())
            .env("FS_OUTPUT__HANDLERS", "[]")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "The local Foxhole scanner could not start".to_owned())?;
        match child.wait_timeout(Duration::from_secs(90)) {
            Ok(Some(status)) if status.success() => {}
            Ok(Some(_)) => {
                return Err("The local Foxhole scanner could not read this save".to_owned())
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("The local scan took too long. Close Foxhole and try again".to_owned());
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("The local Foxhole scanner stopped unexpectedly".to_owned());
            }
        }

        let after = fs::metadata(&path)
            .map_err(|_| "The save changed during scanning. Try again".to_owned())?;
        if after.len() != before_len
            || (before_modified.is_some() && after.modified().ok() != before_modified)
        {
            return Err(
                "The save changed during scanning. Wait for Foxhole to finish saving and try again"
                    .to_owned(),
            );
        }
        let raw = fs::read(&output)
            .map_err(|_| "The scanner did not produce a processed report".to_owned())?;
        prepare_payload(&raw)
    })();
    temp.close()
        .map_err(|_| "Chronum Light could not remove its temporary scan files".to_owned())?;
    result
}

fn prepare_payload(raw: &[u8]) -> Result<PreparedScan, String> {
    let data: Value = serde_json::from_slice(raw)
        .map_err(|_| "The scanner report is not valid JSON".to_owned())?;
    let rows = data
        .as_array()
        .or_else(|| data.get("stockpiles").and_then(Value::as_array))
        .ok_or_else(|| "The scanner report does not contain stockpiles".to_owned())?;
    let mut stockpiles = Vec::new();
    let mut identities = HashSet::new();
    let mut skipped_count = 0;
    let mut item_count = 0;
    for row in rows {
        let Some(name) = row
            .get("name")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty() && value.chars().count() <= 80)
        else {
            skipped_count += 1;
            continue;
        };
        let Some(stockpile_type) = row
            .get("type")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty() && value.chars().count() <= 64)
        else {
            skipped_count += 1;
            continue;
        };
        let Some(hex) = row
            .get("hex")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty() && value.chars().count() <= 64)
        else {
            skipped_count += 1;
            continue;
        };
        let Some(coords) = row.get("coords") else {
            skipped_count += 1;
            continue;
        };
        let Some(x) = coords
            .get("x")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && (0.0..=1.0).contains(value))
        else {
            skipped_count += 1;
            continue;
        };
        let Some(y) = coords
            .get("y")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && (0.0..=1.0).contains(value))
        else {
            skipped_count += 1;
            continue;
        };
        let Some(raw_items) = row
            .get("items")
            .and_then(Value::as_array)
            .filter(|items| !items.is_empty() && items.len() <= 2000)
        else {
            skipped_count += 1;
            continue;
        };
        let mut items = Vec::with_capacity(raw_items.len());
        let mut invalid_item = false;
        for item in raw_items {
            let item_code = item.get("code").and_then(Value::as_str).map(str::trim);
            let quantity = item
                .get("quantity")
                .and_then(Value::as_i64)
                .filter(|value| (1..=1_000_000).contains(value));
            let crated = item.get("crated").and_then(Value::as_bool);
            match (item_code, quantity, crated) {
                (Some(code), Some(quantity), Some(crated))
                    if !code.is_empty() && code.chars().count() <= 64 =>
                {
                    items.push(StockpileItem {
                        item_code: code.to_owned(),
                        quantity,
                        crated,
                    });
                }
                _ => {
                    invalid_item = true;
                    break;
                }
            }
        }
        // The API replaces contents atomically. Never publish a partial inventory.
        if invalid_item || items.len() != raw_items.len() {
            skipped_count += 1;
            continue;
        }
        let identity = format!(
            "{}|{}|{:.4}|{:.4}",
            stockpile_type.trim().to_lowercase(),
            hex.trim().to_lowercase(),
            x,
            y
        );
        if !identities.insert(identity) {
            return Err("The scan contains a duplicate stockpile identity".to_owned());
        }
        if stockpiles.len() >= 200 {
            return Err("The scan contains more stockpiles than the API accepts".to_owned());
        }
        items.sort_by(|left, right| {
            left.item_code
                .cmp(&right.item_code)
                .then(left.crated.cmp(&right.crated))
        });
        item_count += items.len();
        stockpiles.push(Stockpile {
            name: name.to_owned(),
            stockpile_type: stockpile_type.to_owned(),
            faction: row
                .get("faction")
                .and_then(Value::as_str)
                .filter(|value| value.chars().count() <= 32)
                .map(str::to_owned),
            hex: hex.to_owned(),
            town: row
                .get("town")
                .and_then(Value::as_str)
                .filter(|value| value.chars().count() <= 80)
                .map(str::to_owned),
            coords: StockpileCoords { x, y },
            items,
        });
    }
    stockpiles.sort_by(|left, right| {
        left.hex
            .cmp(&right.hex)
            .then(left.stockpile_type.cmp(&right.stockpile_type))
            .then(left.coords.x.total_cmp(&right.coords.x))
            .then(left.coords.y.total_cmp(&right.coords.y))
    });
    let stockpile_count = stockpiles.len();
    let payload = ScanPayload {
        version: 1,
        scanned_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
        stockpiles,
    };
    Ok(PreparedScan {
        body: serde_json::to_vec(&payload)
            .map_err(|_| "Could not encode the processed scan".to_owned())?,
        stockpile_count,
        item_count,
        skipped_count,
    })
}

fn receive_deep_link(app: AppHandle, raw_url: String) {
    let Ok(url) = Url::parse(&raw_url) else {
        return;
    };
    if url.scheme() != "chronum-light"
        || url.host_str() != Some("auth")
        || url.path() != "/callback"
        || url.username() != ""
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return;
    }
    let mut incoming_state = None;
    let mut code = None;
    for (key, value) in url.query_pairs() {
        if key == "state" {
            if incoming_state.replace(value.into_owned()).is_some() {
                return;
            }
        } else if key == "code" {
            if code.replace(value.into_owned()).is_some() {
                return;
            }
        }
    }
    let (Some(incoming_state), Some(code)) = (incoming_state, code) else {
        return;
    };
    if code.len() > 128
        || !code
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return;
    }

    let pending = {
        let state = app.state::<LightState>();
        let Ok(mut pending) = state.pending.lock() else {
            let _ = app.emit("chronum-auth", AuthView::signed_out(Some("internal")));
            return;
        };
        let Some(value) = pending.as_ref() else {
            return;
        };
        if value.state != incoming_state {
            let _ = app.emit("chronum-auth", AuthView::signed_out(Some("state")));
            return;
        }
        pending.take().expect("pending login was checked")
    };
    tauri::async_runtime::spawn(exchange_code(app, code, pending.code_verifier));
}

async fn exchange_code(app: AppHandle, code: String, code_verifier: String) {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .redirect(reqwest::redirect::Policy::none())
        .build();
    let result = match client {
        Ok(client) => match client
            .post(AUTH_EXCHANGE)
            .json(&json!({ "code": code, "code_verifier": code_verifier }))
            .send()
            .await
        {
            Ok(response) if response.status().is_success() => response
                .json::<ExchangeResponse>()
                .await
                .map_err(|_| "network"),
            Ok(response)
                if response.status() == reqwest::StatusCode::UNAUTHORIZED
                    || response.status() == reqwest::StatusCode::FORBIDDEN =>
            {
                Err("expired")
            }
            Ok(_) => Err("denied"),
            Err(_) => Err("network"),
        },
        Err(_) => Err("network"),
    };
    match result {
        Ok(token) if token.expires_in > 0 && token.expires_in <= TOKEN_TTL_SECONDS => {
            let expires_at = Utc::now().timestamp() + token.expires_in;
            let light_state = app.state::<LightState>();
            let Ok(mut auth) = light_state.auth.lock() else {
                let _ = app.emit("chronum-auth", AuthView::signed_out(Some("internal")));
                return;
            };
            *auth = Some(AuthSession {
                access_token: token.access_token,
                expires_at,
                clan_name: token.clan_name,
                display_name: token.display_name,
            });
            drop(auth);
            let _ = app.emit("chronum-auth", get_auth_state(app.state::<LightState>()));
        }
        Ok(_) => {
            let _ = app.emit("chronum-auth", AuthView::signed_out(Some("expired")));
        }
        Err(error) => {
            let _ = app.emit("chronum-auth", AuthView::signed_out(Some(error)));
        }
    }
}

fn initialize_deep_links(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            receive_deep_link(handle.clone(), url.to_string());
        }
    });
    if let Some(urls) = app.deep_link().get_current()? {
        for url in urls {
            receive_deep_link(app.handle().clone(), url.to_string());
        }
    }
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .manage(LightState::default())
        .setup(initialize_deep_links)
        .invoke_handler(tauri::generate_handler![
            begin_login,
            choose_save_file,
            discover_save_file,
            get_auth_state,
            get_default_locale,
            scan_and_sync,
            sign_out,
        ])
        .run(tauri::generate_context!())
        .expect("Chronum Light could not start");
}
