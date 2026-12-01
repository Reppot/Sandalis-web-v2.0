use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use chrono::{SecondsFormat, Utc};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use wait_timeout::ChildExt;

use crate::auth;
use crate::save::validate_mapdata_path;
use crate::state::{AuthView, LightState};

const API_IMPORT: &str = "https://sandalis-web-v2-0.onrender.com/api/v1/stockpiles/import-scan";
const MAX_PAYLOAD_BYTES: usize = 8 * 1024 * 1024;
const MAX_STOCKPILES: usize = 200;
const SCAN_TIMEOUT: Duration = Duration::from_secs(90);
const API_TIMEOUT: Duration = Duration::from_secs(100);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ScanResult {
    stockpile_count: usize,
    item_count: usize,
    skipped_count: usize,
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
pub(super) async fn scan_and_sync(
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
            "No named stockpiles were found; nothing was sent".to_owned(),
        );
    }
    if prepared.body.len() > MAX_PAYLOAD_BYTES {
        return Err("The processed scan is larger than the API accepts".to_owned());
    }
    let _ = app.emit("chronum-progress", "uploading");

    let client = reqwest::Client::builder()
        .timeout(API_TIMEOUT)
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
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        if let Ok(mut current) = state.auth.lock() {
            *current = None;
        }
        let _ = app.emit("chronum-auth", AuthView::signed_out(Some("expired")));
        return Err("Sign in again to sync this scan".to_owned());
    }
    if response.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("no_permission".to_owned());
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
        match child.wait_timeout(SCAN_TIMEOUT) {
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
            .filter(|value| !value.trim().is_empty())
        else {
            skipped_count += 1;
            continue;
        };
        if name.chars().count() > 80 {
            return Err("scan data is incomplete".to_owned());
        }
        let Some(stockpile_type) = row
            .get("type")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty() && value.chars().count() <= 64)
        else {
            return Err("scan data is incomplete".to_owned());
        };
        let Some(hex) = row
            .get("hex")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty() && value.chars().count() <= 64)
        else {
            return Err("scan data is incomplete".to_owned());
        };
        let coords = row.get("coords").ok_or_else(|| "scan data is incomplete".to_owned())?;
        let Some(x) = coords
            .get("x")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && (0.0..=1.0).contains(value))
        else {
            return Err("scan data is incomplete".to_owned());
        };
        let Some(y) = coords
            .get("y")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && (0.0..=1.0).contains(value))
        else {
            return Err("scan data is incomplete".to_owned());
        };
        let Some(raw_items) = row
            .get("items")
            .and_then(Value::as_array)
            .filter(|items| items.len() <= 2000)
        else {
            return Err("scan data is incomplete".to_owned());
        };
        let mut items = Vec::with_capacity(raw_items.len());
        for item in raw_items {
            let item_code = item
                .get("code")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|code| !code.is_empty() && code.chars().count() <= 64)
                .ok_or_else(|| "scan data is incomplete".to_owned())?;
            let quantity = item
                .get("quantity")
                .and_then(Value::as_i64)
                .filter(|value| (1..=1_000_000).contains(value))
                .ok_or_else(|| "scan data is incomplete".to_owned())?;
            let crated = item
                .get("crated")
                .and_then(Value::as_bool)
                .ok_or_else(|| "scan data is incomplete".to_owned())?;
            items.push(StockpileItem {
                item_code: item_code.to_owned(),
                quantity,
                crated,
            });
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
        if stockpiles.len() >= MAX_STOCKPILES {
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
            faction: optional_text(row, "faction", 32)?,
            hex: hex.to_owned(),
            town: optional_text(row, "town", 80)?,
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

fn optional_text(row: &Value, field: &str, max_chars: usize) -> Result<Option<String>, String> {
    match row.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.chars().count() <= max_chars => {
            Ok((!value.trim().is_empty()).then(|| value.clone()))
        }
        _ => Err("scan data is incomplete".to_owned()),
    }
}

\n