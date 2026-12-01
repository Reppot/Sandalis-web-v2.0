use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::Utc;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::state::{AuthSession, AuthView, LightState, PendingLogin};

const SITE_ORIGIN: &str = "https://sandalis-web-v2-0.onrender.com";
const AUTH_EXCHANGE: &str = "https://sandalis-web-v2-0.onrender.com/api/v1/auth/desktop-light/exchange";
const TOKEN_TTL_SECONDS: i64 = 15 * 60;

#[derive(Deserialize)]
struct ExchangeResponse {
    access_token: String,
    expires_in: i64,
    clan_name: String,
    display_name: String,
}

#[tauri::command]
pub(super) fn get_auth_state(state: State<'_, LightState>) -> AuthView {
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
pub(super) async fn begin_login(app: AppHandle, state: State<'_, LightState>) -> Result<(), String> {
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
pub(super) fn sign_out(state: State<'_, LightState>) -> Result<(), String> {
    *state
        .auth
        .lock()
        .map_err(|_| "Could not clear sign-in".to_owned())? = None;
    Ok(())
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
            Ok(response) if response.status() == reqwest::StatusCode::UNAUTHORIZED => Err("expired"),
            Ok(response) if response.status() == reqwest::StatusCode::FORBIDDEN => Err("no_permission"),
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

pub(super) fn initialize_deep_links(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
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

\n