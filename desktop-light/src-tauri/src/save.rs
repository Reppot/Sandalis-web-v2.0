use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SaveFileView {
    path: String,
    file_name: String,
}

#[tauri::command]
pub(super) fn discover_save_file() -> Result<Option<SaveFileView>, String> {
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
pub(super) fn choose_save_file(title: String) -> Result<Option<SaveFileView>, String> {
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

pub(super) fn validate_mapdata_path(path: &Path) -> Result<PathBuf, String> {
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

\n