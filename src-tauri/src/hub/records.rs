//! Visitor forms (trackers) and the files attached to issues.
//!
//! A tracker is a form staff fill in about visitors: a head count by group type, an age band, how long
//! someone stayed at an exhibit (a stopwatch), a rating, a comment. Each answer is kept with when and by
//! whom; Studio sums them up (Analytics) and downloads them as a spreadsheet.

use super::{change, load, now_ms};
use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde_json::{json, Map, Value};
use std::path::PathBuf;

/// Kinds of form field.
pub const FIELD_TYPES: &[&str] = &["count", "choice", "multi", "number", "scale", "yesno", "text", "timer"];
/// The largest file an issue takes.
pub const MAX_FILE: usize = 25 << 20;

pub fn admin_routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/hub/trackers", post(put_trackers))
        .route("/api/hub/entries", post(add_entry_api))
        .route("/api/hub/entries/{id}", delete(del_entry))
        .route("/api/hub/trackers/{id}/csv", get(tracker_csv))
        .route("/api/hub/issues/{id}/files", post(upload).layer(DefaultBodyLimit::max(MAX_FILE + 4096)))
        .route("/api/hub/issues/{id}/files/{name}", get(download).delete(remove))
}

// ---------------------------------------------------------------- visitor forms

fn num(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64).filter(|x| x.is_finite())
}

/// A form as saved: known field kinds, options as text, ids for everything.
pub fn clean_tracker(t: &Value) -> Result<Value> {
    let name = s(t, "name").trim();
    if name.is_empty() {
        bail!("give each form a name");
    }
    let mut fields = vec![];
    for f in util::arr(t, "fields") {
        let kind = s(f, "type");
        if !FIELD_TYPES.contains(&kind) {
            bail!("unknown kind of field {kind}");
        }
        let mut x = json!({
            "id": if s(f, "id").is_empty() { format!("f{}", util::random_id(5)) } else { s(f, "id").to_string() },
            "label": s(f, "label").trim(), "type": kind, "required": f.get("required").and_then(Value::as_bool).unwrap_or(false),
        });
        if matches!(kind, "choice" | "multi") {
            let opts: Vec<String> = util::arr(f, "options").iter().filter_map(Value::as_str).map(|o| o.trim().to_string()).filter(|o| !o.is_empty()).collect();
            if opts.is_empty() {
                bail!("“{}” needs choices", s(f, "label"));
            }
            x["options"] = json!(opts);
        }
        for k in ["min", "max", "step"] {
            if let Some(n) = num(f, k) {
                x[k] = json!(n);
            }
        }
        if kind == "scale" && (num(f, "min").is_none() || num(f, "max").is_none()) {
            x["min"] = json!(num(f, "min").unwrap_or(1.0));
            x["max"] = json!(num(f, "max").unwrap_or(5.0));
        }
        fields.push(x);
    }
    let id = if s(t, "id").is_empty() { format!("T{}", util::random_id(6)) } else { s(t, "id").to_string() };
    Ok(json!({ "id": id, "name": name, "fields": fields }))
}

/// An answer's values as kept: only the form's fields, each of its kind, in range.
pub fn clean_values(tracker: &Value, values: &Value) -> Result<Value> {
    let mut out = Map::new();
    for f in util::arr(tracker, "fields") {
        let id = s(f, "id");
        let v = values.get(id).filter(|v| !v.is_null());
        let opts: Vec<&str> = util::arr(f, "options").iter().filter_map(Value::as_str).collect();
        let kept: Option<Value> = match s(f, "type") {
            k @ ("count" | "number" | "scale" | "timer") => v.and_then(Value::as_f64).filter(|x| x.is_finite()).map(|x| {
                let lo = num(f, "min").unwrap_or(if matches!(k, "count" | "timer") { 0.0 } else { f64::MIN });
                let hi = num(f, "max").unwrap_or(f64::MAX).max(lo);
                json!(x.clamp(lo, hi))
            }),
            "choice" => v.and_then(Value::as_str).filter(|x| opts.contains(x)).map(|x| json!(x)),
            "multi" => v.and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).filter(|x| opts.contains(x)).collect::<Vec<_>>()).filter(|a| !a.is_empty()).map(|a| json!(a)),
            "yesno" => v.and_then(Value::as_bool).map(Value::Bool),
            _ => v.and_then(Value::as_str).map(|t| t.trim().chars().take(2000).collect::<String>()).filter(|t| !t.is_empty()).map(Value::String),
        };
        match kept {
            Some(x) => {
                out.insert(id.to_string(), x);
            }
            None if f.get("required").and_then(Value::as_bool).unwrap_or(false) => bail!("“{}” is needed", s(f, "label")),
            None => {}
        }
    }
    if out.is_empty() {
        bail!("nothing filled in");
    }
    Ok(Value::Object(out))
}

/// `{ trackers }`: the forms; answers of forms that went are deleted with them.
async fn put_trackers(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let list = util::arr(&b, "trackers").iter().map(clean_tracker).collect::<Result<Vec<_>>>()?;
    change(&core, |v| {
        let ids: Vec<String> = list.iter().map(|t| s(t, "id").to_string()).collect();
        v["entries"].as_array_mut().unwrap().retain(|e| ids.iter().any(|i| i == s(e, "tracker")));
        v["trackers"] = json!(list);
        Ok(())
    })?;
    Ok(Json(json!({ "ok": true })))
}

/// Keeps an answer to a form.
pub fn add_entry(core: &CoreRef, tracker: &str, values: &Value, by: &str) -> Result<Value> {
    let v = load(core);
    let t = util::arr(&v, "trackers").iter().find(|t| s(t, "id") == tracker).ok_or_else(|| anyhow!("no such form"))?;
    let values = clean_values(t, values)?;
    let e = json!({ "id": format!("E{}", util::random_id(8)), "tracker": tracker, "at": now_ms(), "by": by, "values": values });
    let kept = e.clone();
    change(core, move |v| {
        v["entries"].as_array_mut().unwrap().push(kept);
        Ok(())
    })?;
    Ok(e)
}

async fn add_entry_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    Ok(Json(add_entry(&core, s(&b, "tracker"), &b["values"], s(&b, "by"))?))
}

async fn del_entry(State(core): State<CoreRef>, Path(id): Path<String>) -> ApiResult {
    change(&core, |v| {
        v["entries"].as_array_mut().unwrap().retain(|e| s(e, "id") != id);
        Ok(())
    })?;
    Ok(Json(json!({ "ok": true })))
}

fn csv_cell(t: &str) -> String {
    // A leading = + - @ would run as a formula in a spreadsheet.
    let t = if t.starts_with(['=', '+', '-', '@']) && t.parse::<f64>().is_err() { format!("'{t}") } else { t.to_string() };
    if t.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", t.replace('"', "\"\""))
    } else {
        t
    }
}

/// A form's answers as a spreadsheet: one row each.
pub fn tracker_rows(v: &Value, tracker: &str) -> Option<String> {
    let t = util::arr(v, "trackers").iter().find(|t| s(t, "id") == tracker)?;
    let fields = util::arr(t, "fields");
    let mut out = String::from("\u{feff}date,time,by");
    for f in fields {
        out.push(',');
        out.push_str(&csv_cell(s(f, "label")));
    }
    out.push('\n');
    for e in util::arr(v, "entries").iter().filter(|e| s(e, "tracker") == tracker) {
        let at = chrono::DateTime::from_timestamp_millis(e["at"].as_i64().unwrap_or(0)).map(|t| t.with_timezone(&chrono::Local));
        out.push_str(&at.map(|t| t.format("%Y-%m-%d,%H:%M:%S").to_string()).unwrap_or_else(|| ",".into()));
        out.push(',');
        out.push_str(&csv_cell(s(e, "by")));
        for f in fields {
            let x = &e["values"][s(f, "id")];
            let cell = match x {
                Value::Null => String::new(),
                Value::String(t) => t.clone(),
                Value::Bool(b) => if *b { "yes".into() } else { "no".into() },
                Value::Array(a) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("; "),
                other => other.to_string(),
            };
            out.push(',');
            out.push_str(&csv_cell(&cell));
        }
        out.push('\n');
    }
    Some(out)
}

async fn tracker_csv(State(core): State<CoreRef>, Path(id): Path<String>) -> Response {
    let v = load(&core);
    let Some(rows) = tracker_rows(&v, &id) else { return StatusCode::NOT_FOUND.into_response() };
    let name = util::arr(&v, "trackers").iter().find(|t| s(t, "id") == id).map(|t| safe_name(s(t, "name"))).unwrap_or_default();
    let disposition = format!("attachment; filename=\"form.csv\"; filename*=UTF-8''{}.csv", pct(&name));
    ([(header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()), (header::CONTENT_DISPOSITION, disposition)], rows).into_response()
}

// ---------------------------------------------------------------- files on issues

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.chars().all(|c| c.is_ascii_alphanumeric())
}

fn dir(core: &CoreRef, issue: &str) -> Result<PathBuf> {
    if !valid_id(issue) {
        bail!("no such issue");
    }
    Ok(core.data_dir.join("hub").join("files").join(issue))
}

/// A file name safe on every system: letters, digits, spaces, dots, - and _ only, at most 80 characters.
pub fn safe_name(n: &str) -> String {
    let base = n.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base.chars().map(|c| if c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') { c } else { '_' }).collect();
    let cleaned = cleaned.trim_matches(|c| c == '.' || c == ' ').to_string();
    let cleaned = if cleaned.is_empty() { "file".to_string() } else { cleaned };
    if cleaned.chars().count() <= 80 {
        return cleaned;
    }
    let (stem, ext) = split_ext(&cleaned);
    let keep = 80usize.saturating_sub(ext.chars().count());
    format!("{}{}", stem.chars().take(keep).collect::<String>(), ext)
}

fn split_ext(n: &str) -> (&str, &str) {
    match n.rfind('.') {
        Some(k) if k > 0 && n.len() - k <= 8 => (&n[..k], &n[k..]),
        _ => (n, ""),
    }
}

/// Percent-encodes text for a URL or a filename* header.
pub fn pct(t: &str) -> String {
    t.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn unpct(t: &str) -> String {
    let b = t.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(x) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(x);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The file name a page sent (URL-encoded in `x-file-name`).
pub fn header_name(headers: &HeaderMap) -> String {
    headers.get("x-file-name").and_then(|h| h.to_str().ok()).map(unpct).unwrap_or_else(|| "file".into())
}

/// Keeps a file with an issue (under a free name) and returns its entry `{ name, size, at, by }`.
pub fn add_file(core: &CoreRef, issue: &str, name: &str, data: &[u8], by: &str) -> Result<Value> {
    if data.is_empty() {
        bail!("the file is empty");
    }
    if data.len() > MAX_FILE {
        bail!("files can be at most {} MB", MAX_FILE >> 20);
    }
    let d = dir(core, issue)?;
    let mut entry = Value::Null;
    change(core, |v| {
        let i = v["issues"].as_array_mut().unwrap().iter_mut().find(|x| s(x, "id") == issue).ok_or_else(|| anyhow!("no such issue"))?;
        std::fs::create_dir_all(&d)?;
        let first = safe_name(name);
        let (stem, ext) = split_ext(&first);
        let mut n = first.clone();
        let mut k = 2;
        while d.join(&n).exists() {
            n = format!("{stem}-{k}{ext}");
            k += 1;
        }
        std::fs::write(d.join(&n), data)?;
        entry = json!({ "name": n, "size": data.len(), "at": now_ms(), "by": by });
        if !i.get("files").is_some_and(Value::is_array) {
            i["files"] = json!([]);
        }
        i["files"].as_array_mut().unwrap().push(entry.clone());
        i["updated"] = json!(now_ms());
        Ok(())
    })?;
    Ok(entry)
}

/// A file of an issue: pictures, PDFs, sound and video open in the page, the rest downloads.
pub fn file_response(core: &CoreRef, issue: &str, name: &str) -> Response {
    let Ok(d) = dir(core, issue) else { return StatusCode::NOT_FOUND.into_response() };
    if safe_name(name) != name {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Ok(bytes) = std::fs::read(d.join(name)) else { return StatusCode::NOT_FOUND.into_response() };
    let mime = mime_guess::from_path(name).first_or_octet_stream();
    let shows = match mime.type_().as_str() {
        "image" => mime.subtype() != mime_guess::mime::SVG,
        "audio" | "video" => true,
        _ => mime.essence_str() == "application/pdf",
    };
    let mut r = bytes.into_response();
    let h = r.headers_mut();
    let kind = if shows { mime.essence_str().to_string() } else { "application/octet-stream".into() };
    h.insert(header::CONTENT_TYPE, HeaderValue::from_str(&kind).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("sandbox; default-src 'none'; img-src 'self'; media-src 'self'"));
    let disposition = format!("{}; filename=\"file{}\"; filename*=UTF-8''{}", if shows { "inline" } else { "attachment" }, split_ext(name).1, pct(name));
    if let Ok(v) = HeaderValue::from_str(&disposition) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    r
}

/// Deletes an issue's files (the issue went).
pub fn drop_files(core: &CoreRef, issue: &str) {
    if let Ok(d) = dir(core, issue) {
        let _ = std::fs::remove_dir_all(d);
    }
}

async fn upload(State(core): State<CoreRef>, headers: HeaderMap, Path(id): Path<String>, body: Bytes) -> ApiResult {
    let by = headers.get("x-by").and_then(|h| h.to_str().ok()).map(unpct).unwrap_or_default();
    Ok(Json(add_file(&core, &id, &header_name(&headers), &body, &by)?))
}

async fn download(State(core): State<CoreRef>, Path((id, name)): Path<(String, String)>) -> Response {
    file_response(&core, &id, &name)
}

async fn remove(State(core): State<CoreRef>, Path((id, name)): Path<(String, String)>) -> ApiResult {
    let d = dir(&core, &id)?;
    if safe_name(&name) != name {
        return Err(anyhow!("no such file").into());
    }
    change(&core, |v| {
        if let Some(i) = v["issues"].as_array_mut().unwrap().iter_mut().find(|x| s(x, "id") == id) {
            if let Some(files) = i["files"].as_array_mut() {
                files.retain(|f| s(f, "name") != name);
            }
        }
        Ok(())
    })?;
    let _ = std::fs::remove_file(d.join(&name));
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forms_keep_only_good_answers() {
        let t = clean_tracker(&json!({ "name": "Gallery survey", "fields": [
            { "id": "group", "label": "Group", "type": "choice", "options": ["Family", "School", " Solo "] },
            { "id": "n", "label": "How many", "type": "count", "max": 60, "required": true },
            { "id": "stay", "label": "Time at the exhibit", "type": "timer" },
            { "id": "liked", "label": "Liked", "type": "multi", "options": ["Lights", "Sound"] },
            { "id": "rate", "label": "Rating", "type": "scale" },
            { "id": "back", "label": "Will come back", "type": "yesno" },
            { "id": "say", "label": "Comment", "type": "text" },
        ] })).unwrap();
        assert_eq!(t["fields"][0]["options"][2], json!("Solo"));
        assert_eq!(t["fields"][4]["min"], json!(1.0));
        let v = clean_values(&t, &json!({ "group": "Tourists", "n": 99, "stay": -4, "liked": ["Sound", "Smell"], "rate": 9, "back": true, "say": "  great  ", "extra": 1 })).unwrap();
        assert!(v.get("group").is_none() && v.get("extra").is_none());
        assert_eq!(v["n"], json!(60.0));
        assert_eq!(v["stay"], json!(0.0));
        assert_eq!(v["liked"], json!(["Sound"]));
        assert_eq!(v["rate"], json!(5.0));
        assert_eq!(v["say"], json!("great"));
        assert!(clean_values(&t, &json!({ "group": "Family" })).unwrap_err().to_string().contains("How many"));
        assert!(clean_tracker(&json!({ "name": "x", "fields": [{ "label": "a", "type": "choice", "options": [] }] })).is_err());
        let rows = tracker_rows(&json!({ "trackers": [t], "entries": [{ "tracker": t["id"], "at": 0, "by": "Asha", "values": v }] }), s(&t, "id")).unwrap();
        let mut lines = rows.lines();
        assert!(lines.next().unwrap().ends_with("Group,How many,Time at the exhibit,Liked,Rating,Will come back,Comment"));
        assert!(lines.next().unwrap().ends_with(",Asha,,60.0,0.0,Sound,5.0,yes,great"));
        assert_eq!(csv_cell("=1+2"), "'=1+2");
        assert_eq!(csv_cell("-3"), "-3");
    }

    #[test]
    fn file_names() {
        assert_eq!(safe_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_name("C:\\photos\\lamp <broken>.jpg"), "lamp _broken_.jpg");
        assert_eq!(safe_name(".hidden"), "hidden");
        assert_eq!(safe_name("प्रोजेक्टर.png").ends_with(".png"), true);
        assert_eq!(safe_name(&format!("{}.jpeg", "a".repeat(200))).chars().count(), 80);
        assert!(safe_name(&format!("{}.jpeg", "a".repeat(200))).ends_with(".jpeg"));
        assert_eq!(unpct(&pct("lamp photo ✓.jpg")), "lamp photo ✓.jpg");
        assert!(!valid_id("../x") && valid_id("I3k9QzA"));
    }
}
