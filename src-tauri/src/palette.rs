//! The node palette of this computer: components (operators, often a Base COMP with what is inside)
//! saved from any exhibit for use in others, as JSON files in the data folder's `palette`.
//!
//! `GET /api/nodes/palette` lists them; `GET /api/nodes/palette/{id}` gives one `{id, name,
//! description, saved, op}`; `POST /api/nodes/palette` `{name, description, op}` saves one (and
//! answers its id); `DELETE /api/nodes/palette/{id}` removes it.

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use axum::extract::{Path, State};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};
use std::path::PathBuf;

const MAX_BYTES: usize = 8 << 20;

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/nodes/palette", get(list).post(save))
        .route("/api/nodes/palette/{id}", get(one).delete(remove))
}

fn folder(core: &CoreRef) -> PathBuf {
    core.data_dir.join("palette")
}

/// Ids are letters, digits, - and _ (they name files).
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// A file name from a component's name: "Video wall" → "video-wall-3f9a".
pub fn make_id(name: &str) -> String {
    let mut slug: String = name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    let slug = slug.trim_matches('-');
    let slug: String = slug.chars().take(40).collect();
    let tail = util::random_secret(4).to_lowercase();
    if slug.is_empty() { format!("component-{tail}") } else { format!("{slug}-{tail}") }
}

fn path_of(core: &CoreRef, id: &str) -> Result<PathBuf> {
    if !valid_id(id) {
        bail!("not a palette id: {id}");
    }
    Ok(folder(core).join(format!("{id}.json")))
}

async fn list(State(core): State<CoreRef>) -> ApiResult {
    let dir = folder(&core);
    let mut items = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) != Some("json") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&p) else { continue };
            let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
            let id = p.file_stem().and_then(|x| x.to_str()).unwrap_or("").to_string();
            let op = v.get("op").cloned().unwrap_or(Value::Null);
            items.push(json!({
                "id": id, "name": s(&v, "name"), "description": s(&v, "description"), "saved": s(&v, "saved"),
                "type": s(&op, "type"), "family": s(&op, "family"), "size": text.len(),
            }));
        }
    }
    items.sort_by(|a, b| s(a, "name").to_lowercase().cmp(&s(b, "name").to_lowercase()));
    Ok(Json(json!({ "items": items })))
}

async fn one(State(core): State<CoreRef>, Path(id): Path<String>) -> ApiResult {
    let p = path_of(&core, &id)?;
    let text = std::fs::read_to_string(&p).map_err(|_| anyhow!("no component {id} in the palette"))?;
    let mut v: Value = serde_json::from_str(&text)?;
    v["id"] = json!(id);
    Ok(Json(v))
}

async fn save(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let name = s(&b, "name").trim().to_string();
    if name.is_empty() {
        return Err(anyhow!("give the component a name").into());
    }
    let op = b.get("op").cloned().unwrap_or(Value::Null);
    if !op.is_object() || s(&op, "type").is_empty() {
        return Err(anyhow!("a component is an operator").into());
    }
    let doc = json!({
        "format": "openexhibit-component", "version": 1, "name": name, "description": s(&b, "description"),
        "saved": util::utc_stamp(util::unix_ms()), "op": op,
    });
    let text = serde_json::to_string_pretty(&doc)?;
    if text.len() > MAX_BYTES {
        return Err(anyhow!("a component can be at most {} MB", MAX_BYTES >> 20).into());
    }
    std::fs::create_dir_all(folder(&core))?;
    let id = make_id(&name);
    std::fs::write(path_of(&core, &id)?, text)?;
    Ok(Json(json!({ "ok": true, "id": id })))
}

async fn remove(State(core): State<CoreRef>, Path(id): Path<String>) -> ApiResult {
    let p = path_of(&core, &id)?;
    if p.exists() {
        std::fs::remove_file(&p)?;
    }
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_safe_file_names() {
        assert!(valid_id("video-wall-3f9a"));
        assert!(!valid_id("../x"));
        assert!(!valid_id("a/b"));
        assert!(!valid_id(""));
        let id = make_id("Video wall: big!");
        assert!(id.starts_with("video-wall-big-") && valid_id(&id), "{id}");
        assert!(valid_id(&make_id("???")));
    }
}
