//! What plug-ins get from this computer besides their files:
//!
//! - **settings** their plugin.json describes (`settings`: text, numbers, switches, choices, colours and
//!   secrets such as API keys), set in Studio and kept on this computer;
//! - **storage** (permission `storage`): their own small store of values on this computer;
//! - **web requests** (permission `network`) made by this computer for them, so any address works
//!   (no browser cross-origin limits). This computer's secrets are not filled into them.
//!
//! * `GET /api/plugins/settings?id=` — `{schema, values}` for Studio (secrets shown as dots)
//! * `POST /api/plugins/settings` `{id, values}` — saves them
//! * `GET /api/plugins/settings/values?id=` — the values a page gives the plug-in (defaults filled in)
//! * `GET /api/plugins/storage?id=`, `POST /api/plugins/storage` `{id, key, value}` (null removes)
//! * `POST /api/plugins/fetch` `{id, url, method, headers, body}` — `{status, type, text | base64}`

use super::{allowed, running_manifest, MANIFEST};
use crate::core::CoreRef;
use crate::server::{forbidden, ApiResult};
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use axum::extract::{Query, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

/// Kinds of setting.
pub const SETTING_TYPES: &[&str] = &["text", "longtext", "number", "bool", "select", "color", "secret"];
const MASK: &str = "••••••";
/// A plug-in's own storage holds at most this much (JSON).
const MAX_STORAGE: usize = 1 << 20;

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/plugins/settings", get(settings_get).post(settings_post))
        .route("/api/plugins/settings/values", get(settings_values))
        .route("/api/plugins/storage", get(storage_get).post(storage_post))
        .route("/api/plugins/fetch", post(fetch))
}

/// Checks a manifest's `settings`: known kinds, unique keys, choices for selects.
pub fn check_schema(m: &Value) -> Result<()> {
    let Some(list) = m.get("settings") else { return Ok(()) };
    let list = list.as_array().ok_or_else(|| anyhow!("{MANIFEST}: settings is a list"))?;
    let mut keys = vec![];
    for x in list {
        let key = s(x, "key");
        if key.is_empty() || key.len() > 48 || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            bail!("{MANIFEST}: setting keys are letters, digits, - and _ (“{key}”)");
        }
        if keys.contains(&key) {
            bail!("{MANIFEST}: the setting {key} is there twice");
        }
        keys.push(key);
        let kind = s(x, "type");
        if !SETTING_TYPES.contains(&kind) {
            bail!("{MANIFEST}: setting {key} has an unknown type “{kind}” ({})", SETTING_TYPES.join(", "));
        }
        if kind == "select" && util::arr(x, "options").is_empty() {
            bail!("{MANIFEST}: setting {key} needs options");
        }
    }
    Ok(())
}

fn settings_path(core: &CoreRef) -> PathBuf {
    core.data_dir.join("plugin-settings.json")
}

fn all_settings(core: &CoreRef) -> Value {
    util::read_json(&settings_path(core)).ok().filter(Value::is_object).unwrap_or_else(|| json!({}))
}

fn save_settings(core: &CoreRef, v: &Value) -> Result<()> {
    let p = settings_path(core);
    util::write_json(&p, v, false)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

/// The value a select option stands for (`[value, label]` or just the value).
fn option_value(o: &Value) -> Value {
    o.get(0).cloned().unwrap_or_else(|| o.clone())
}

/// A value as its setting's kind, or None when it does not fit.
pub fn clean_value(def: &Value, v: &Value) -> Option<Value> {
    match s(def, "type") {
        "number" => {
            let x = v.as_f64().or_else(|| v.as_str().and_then(|t| t.trim().parse().ok()))?;
            let lo = def.get("min").and_then(Value::as_f64).unwrap_or(f64::MIN);
            let hi = def.get("max").and_then(Value::as_f64).unwrap_or(f64::MAX).max(lo);
            Some(json!(x.clamp(lo, hi)))
        }
        "bool" => v.as_bool().map(Value::Bool),
        "select" => util::arr(def, "options").iter().map(option_value).find(|o| o == v),
        "color" => v.as_str().filter(|t| t.len() == 7 && t.starts_with('#') && t[1..].chars().all(|c| c.is_ascii_hexdigit())).map(|t| json!(t)),
        _ => v.as_str().map(|t| json!(t.chars().take(20_000).collect::<String>())),
    }
}

/// Values with defaults for what is not set.
fn values_of(schema: &[Value], stored: &Value) -> Map<String, Value> {
    schema
        .iter()
        .map(|d| {
            let key = s(d, "key").to_string();
            let v = stored.get(&key).and_then(|v| clean_value(d, v)).or_else(|| d.get("default").cloned()).unwrap_or(Value::Null);
            (key, v)
        })
        .collect()
}

type Q = Query<HashMap<String, String>>;

fn id_of(q: &Q) -> String {
    q.get("id").cloned().unwrap_or_default()
}

async fn settings_get(State(core): State<CoreRef>, q: Q) -> ApiResult {
    let id = id_of(&q);
    let m = running_manifest(&core, &id)?;
    let schema = util::arr(&m, "settings").to_vec();
    let mut values = values_of(&schema, &all_settings(&core)[&id]);
    for d in &schema {
        if s(d, "type") == "secret" && values.get(s(d, "key")).and_then(Value::as_str).is_some_and(|x| !x.is_empty()) {
            values.insert(s(d, "key").to_string(), json!(MASK));
        }
    }
    Ok(Json(json!({ "schema": schema, "values": values })))
}

/// `{ id, values }`: a secret sent back as dots keeps what was kept.
async fn settings_post(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let id = s(&b, "id").to_string();
    let m = running_manifest(&core, &id)?;
    let schema = util::arr(&m, "settings").to_vec();
    let mut all = all_settings(&core);
    let old = all[&id].clone();
    let mut next = Map::new();
    for d in &schema {
        let key = s(d, "key");
        let Some(v) = b["values"].get(key) else { continue };
        if s(d, "type") == "secret" && v.as_str() == Some(MASK) {
            if let Some(o) = old.get(key) {
                next.insert(key.to_string(), o.clone());
            }
            continue;
        }
        match clean_value(d, v) {
            Some(x) => {
                next.insert(key.to_string(), x);
            }
            None if v.is_null() => {}
            None => return Err(anyhow!("“{}” is not a {} value", s(d, "label"), s(d, "type")).into()),
        }
    }
    all[&id] = Value::Object(next);
    save_settings(&core, &all)?;
    Ok(Json(json!({ "ok": true })))
}

async fn settings_values(State(core): State<CoreRef>, q: Q) -> ApiResult {
    let id = id_of(&q);
    let m = running_manifest(&core, &id)?;
    Ok(Json(json!({ "values": values_of(util::arr(&m, "settings"), &all_settings(&core)[&id]) })))
}

// ---------------------------------------------------------------- storage

fn storage_path(core: &CoreRef, id: &str) -> PathBuf {
    core.data_dir.join("plugin-storage").join(format!("{id}.json"))
}

fn need(core: &CoreRef, id: &str, permission: &str) -> Result<(), crate::server::ApiError> {
    let m = running_manifest(core, id)?;
    if !allowed(&m, permission) {
        return Err(forbidden(&format!("the plug-in {id} did not ask for the “{permission}” permission")));
    }
    Ok(())
}

async fn storage_get(State(core): State<CoreRef>, q: Q) -> ApiResult {
    let id = id_of(&q);
    need(&core, &id, "storage")?;
    Ok(Json(json!({ "values": util::read_json(&storage_path(&core, &id)).ok().filter(Value::is_object).unwrap_or_else(|| json!({})) })))
}

/// `{ id, key, value }` (a null value removes the key).
async fn storage_post(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let id = s(&b, "id").to_string();
    need(&core, &id, "storage")?;
    static LOCK: parking_lot::Mutex<()> = parking_lot::Mutex::new(());
    let _one = LOCK.lock();
    let p = storage_path(&core, &id);
    let mut v = util::read_json(&p).ok().filter(Value::is_object).unwrap_or_else(|| json!({}));
    let key = s(&b, "key");
    if key.is_empty() || key.len() > 200 {
        return Err(anyhow!("give a key").into());
    }
    match b.get("value") {
        None | Some(Value::Null) => {
            v.as_object_mut().unwrap().remove(key);
        }
        Some(x) => v[key] = x.clone(),
    }
    if v.to_string().len() > MAX_STORAGE {
        return Err(anyhow!("a plug-in keeps at most 1 MB").into());
    }
    std::fs::create_dir_all(p.parent().unwrap())?;
    util::write_json(&p, &v, false)?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- web requests

fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        crate::data::tls_provider();
        reqwest::Client::builder().timeout(Duration::from_secs(30)).user_agent(concat!("OpenExhibit/", env!("CARGO_PKG_VERSION"), " (plug-in)")).build().expect("http client")
    })
}

/// `{ id, url, method?, headers?: [[name, value]], body? }`
async fn fetch(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let id = s(&b, "id").to_string();
    need(&core, &id, "network")?;
    let url = s(&b, "url");
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(anyhow!("web addresses start with http:// or https://").into());
    }
    let method = reqwest::Method::from_bytes(if s(&b, "method").is_empty() { b"GET" } else { s(&b, "method").as_bytes() }).map_err(|_| anyhow!("bad method"))?;
    let mut req = client().request(method, url);
    for h in util::arr(&b, "headers") {
        if let (Some(k), Some(v)) = (h.get(0).and_then(Value::as_str), h.get(1).and_then(Value::as_str)) {
            req = req.header(k, v);
        }
    }
    if let Some(body) = b.get("body").and_then(Value::as_str) {
        req = req.body(body.to_string());
    }
    let r = req.send().await.map_err(|e| anyhow!("{url}: {e}"))?;
    let status = r.status().as_u16();
    let kind = r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let bytes = r.bytes().await.map_err(|e| anyhow!("{url}: {e}"))?;
    if bytes.len() > 20 << 20 {
        return Err(anyhow!("{url}: more than 20 MB").into());
    }
    let texty = kind.is_empty() || kind.starts_with("text/") || kind.contains("json") || kind.contains("xml") || kind.contains("javascript") || kind.contains("csv");
    Ok(Json(if texty {
        json!({ "status": status, "type": kind, "text": String::from_utf8_lossy(&bytes) })
    } else {
        json!({ "status": status, "type": kind, "base64": base64::engine::general_purpose::STANDARD.encode(&bytes) })
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_schema_and_values() {
        let m = json!({ "settings": [
            { "key": "city", "label": "City", "type": "text", "default": "Riverton" },
            { "key": "every", "label": "Every", "type": "number", "min": 5, "max": 60, "default": 10 },
            { "key": "units", "label": "Units", "type": "select", "options": [["c", "Celsius"], ["f", "Fahrenheit"]], "default": "c" },
            { "key": "key", "label": "API key", "type": "secret" },
            { "key": "tint", "label": "Tint", "type": "color", "default": "#58a6ff" },
        ] });
        check_schema(&m).unwrap();
        let schema = util::arr(&m, "settings");
        let v = values_of(schema, &json!({ "every": 500, "units": "kelvin", "tint": "red", "key": "s3" }));
        assert_eq!(v["city"], json!("Riverton"));
        assert_eq!(v["every"], json!(60.0));
        assert_eq!(v["units"], json!("c"));
        assert_eq!(v["tint"], json!("#58a6ff"));
        assert_eq!(v["key"], json!("s3"));
        assert!(check_schema(&json!({ "settings": [{ "key": "a", "type": "slider" }] })).is_err());
        assert!(check_schema(&json!({ "settings": [{ "key": "a", "type": "text" }, { "key": "a", "type": "bool" }] })).is_err());
        assert!(check_schema(&json!({ "settings": [{ "key": "a", "type": "select" }] })).is_err());
        assert!(allowed(&json!({}), "network") && !allowed(&json!({ "permissions": [] }), "network") && allowed(&json!({ "permissions": ["network"] }), "network"));
    }
}
