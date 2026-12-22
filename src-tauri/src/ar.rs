//! Augmented reality for visitors' phones on the exhibit's network: `/ar?ar=<experience>` opens the AR page,
//! `/api/ar/<experience>` gives the experience with the addresses of its media, and `/ar-media/<experience>/<asset>`
//! serves only the media that experience uses (nothing else of the exhibit is public).

use crate::core::CoreRef;
use crate::util::{self, s};
use axum::extract::{Path as AxPath, Request, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

pub fn public_routes() -> Router<CoreRef> {
    Router::new()
        .route("/ar", get(page))
        .route("/api/ar/{id}", get(data))
        .route("/ar-media/{id}/{asset}", get(media))
}

async fn page(uri: axum::http::Uri) -> Response {
    let q = uri.query().map(|q| format!("?{q}")).unwrap_or_default();
    Redirect::temporary(&format!("/ar.html{q}")).into_response()
}

/// The experience and the assets it uses (pictures of targets, content).
fn experience(doc: &Value, id: &str) -> Option<(Value, BTreeSet<String>)> {
    let list = util::arr(doc, "arExperiences");
    let exp = list.iter().find(|e| s(e, "id") == id).or_else(|| if id == "first" { list.first() } else { None })?.clone();
    let mut used = BTreeSet::new();
    for t in util::arr(&exp, "targets") {
        used.insert(s(t, "image").to_string());
        for it in util::arr(t, "items") {
            if !s(it, "asset").is_empty() {
                used.insert(s(it, "asset").to_string());
            }
        }
    }
    used.remove("");
    Some((exp, used))
}

async fn data(State(core): State<CoreRef>, AxPath(id): AxPath<String>) -> Response {
    let doc = match core.exhibit.read().as_ref() {
        Some(l) => l.doc.clone(),
        None => return (StatusCode::NOT_FOUND, "no exhibit open").into_response(),
    };
    let Some((exp, used)) = experience(&doc, &id) else { return (StatusCode::NOT_FOUND, "no such AR experience").into_response() };
    let eid = s(&exp, "id").to_string();
    let mut assets = Map::new();
    for a in &used {
        if let Some(asset) = doc.get("assets").and_then(|x| x.get(a)) {
            assets.insert(a.clone(), json!({ "path": format!("/ar-media/{eid}/{a}"), "kind": s(asset, "kind"), "name": s(asset, "name") }));
        }
    }
    ([(header::CACHE_CONTROL, "no-cache")], Json(json!({ "experience": exp, "assets": assets }))).into_response()
}

async fn media(State(core): State<CoreRef>, AxPath((id, asset)): AxPath<(String, String)>, req: Request) -> Response {
    let (doc, dir) = match core.exhibit.read().as_ref() {
        Some(l) => (l.doc.clone(), l.dir.clone()),
        None => return (StatusCode::NOT_FOUND, "no exhibit open").into_response(),
    };
    let Some((_, used)) = experience(&doc, &id) else { return StatusCode::NOT_FOUND.into_response() };
    if !used.contains(&asset) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let path = doc.get("assets").and_then(|x| x.get(&asset)).map(|a| s(a, "path").to_string()).unwrap_or_default();
    match util::safe_join(&dir, &path) {
        Some(file) if !path.is_empty() => crate::server::serve_path(file, req).await,
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_only_the_media_an_experience_uses() {
        let doc = json!({ "arExperiences": [{ "id": "E", "targets": [{ "image": "A1", "items": [{ "asset": "A2" }, { "kind": "text" }] }] }], "assets": { "A1": {}, "A2": {}, "A3": {} } });
        let (_, used) = experience(&doc, "E").unwrap();
        assert_eq!(used.into_iter().collect::<Vec<_>>(), vec!["A1".to_string(), "A2".to_string()]);
        assert!(experience(&doc, "nope").is_none());
        assert!(experience(&doc, "first").is_some());
    }
}
