#[cfg(target_os = "windows")]
use std::process::Command;

#[tauri::command]
pub(super) fn get_default_locale() -> String {
    #[cfg(target_os = "windows")]
    {
        if let Some(layout) = read_registry_value(r"HKCU\Keyboard Layout\Preload", "1") {
            if let Some(language) = layout
                .get(layout.len().saturating_sub(4)..)
                .and_then(|suffix| u16::from_str_radix(suffix, 16).ok())
                .map(|id| id & 0x03ff)
                .and_then(locale_from_windows_language)
            {
                return language.to_owned();
            }
        }
        if let Some(language) = read_registry_value(r"HKCU\Control Panel\International", "LocaleName")
            .and_then(|value| locale_from_tag(&value))
        {
            return language.to_owned();
        }
    }
    std::env::var("LANG")
        .ok()
        .and_then(|value| locale_from_tag(&value))
        .unwrap_or("en")
        .to_owned()
}

#[cfg(target_os = "windows")]
fn read_registry_value(key: &str, value_name: &str) -> Option<String> {
    let output = Command::new("reg.exe")
        .args(["query", key, "/v", value_name])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .find(|line| line.contains("REG_SZ"))
        .and_then(|line| line.split_whitespace().last())
        .map(str::to_owned)
}

fn locale_from_tag(value: &str) -> Option<&'static str> {
    let language = value.split(['-', '_', '.']).next()?.to_ascii_lowercase();
    match language.as_str() {
        "be" | "ru" => Some("ru"),
        "sk" | "cs" => Some("cs"),
        "de" => Some("de"),
        "en" => Some("en"),
        "es" => Some("es"),
        "fr" => Some("fr"),
        "pl" => Some("pl"),
        "pt" => Some("pt"),
        "uk" => Some("uk"),
        "zh" => Some("zh"),
        _ => None,
    }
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

\n