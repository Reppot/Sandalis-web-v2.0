use std::sync::{
    atomic::AtomicBool,
    Mutex,
};

use serde::Serialize;

#[derive(Default)]
pub(super) struct LightState {
    pub(super) auth: Mutex<Option<AuthSession>>,
    pub(super) pending: Mutex<Option<PendingLogin>>,
    pub(super) scanning: AtomicBool,
}

#[derive(Clone)]
pub(super) struct AuthSession {
    pub(super) access_token: String,
    pub(super) expires_at: i64,
    pub(super) clan_name: String,
    pub(super) display_name: String,
}

pub(super) struct PendingLogin {
    pub(super) state: String,
    pub(super) code_verifier: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AuthView {
    pub(super) authenticated: bool,
    pub(super) clan_name: Option<String>,
    pub(super) display_name: Option<String>,
    pub(super) error: Option<String>,
}

impl AuthView {
    pub(super) fn signed_out(error: Option<&str>) -> Self {
        Self {
            authenticated: false,
            clan_name: None,
            display_name: None,
            error: error.map(str::to_owned),
        }
    }
}
