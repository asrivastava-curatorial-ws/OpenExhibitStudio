//! Projector calibration kept on this computer (it belongs to the place, like the site profile):
//! each calibrated output's warp and blend map, and the calibration session (what the camera
//! measured and the content area drawn on its picture) so it can be adjusted or re-run later.
//! The site profile only names each map's version (`outputs.<id>.calib.v`); renderers fetch the
//! map, and follower computers copy it from the main computer.

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util;
use anyhow::{anyhow, bail, Result};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use std::path::PathBuf;

/// Calibration files of the open exhibit's site on this computer.
pub fn calib_dir(core: &CoreRef) -> PathBuf {
    let site = core.site.read();
    let exhibit = util::s(&site.profile, "exhibit").to_string();
    site.data_dir.join("calibration").join(util::safe_file_name(if exhibit.is_empty() { "none" } else { &exhibit }))
}

fn file(core: &CoreRef, output: &str) -> Result<PathBuf> {
    if output.is_empty() || output.contains(['/', '\\']) || output.contains("..") {
        bail!("bad output id");
    }
    Ok(calib_dir(core).join(format!("{}.json", util::safe_file_name(output))))
}

/// The stored map of an output (with its version), if any.
pub fn read(core: &CoreRef, output: &str) -> Option<Value> {
    util::read_json(&file(core, output).ok()?).ok()
}

pub fn write(core: &CoreRef, output: &str, v: &Value) -> Result<()> {
    let path = file(core, output)?;
    std::fs::create_dir_all(path.parent().unwrap())?;
    util::write_json(&path, v, false)
}

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/calib/session", get(session_get).post(session_post))
        .route("/api/calib/export", post(export))
        .route("/api/calib/import", post(import))
        .route("/api/calib/{output}", get(map_get).post(map_post).delete(map_delete))
        .layer(DefaultBodyLimit::max(64 << 20))
}

async fn map_get(State(core): State<CoreRef>, Path(output): Path<String>) -> Response {
    match read(&core, &output) {
        Some(v) => Json(v).into_response(),
        None => (StatusCode::NOT_FOUND, "not calibrated").into_response(),
    }
}

/// Saves an output's map: `{ map, info }` → the site profile names its version everywhere.
async fn map_post(State(core): State<CoreRef>, Path(output): Path<String>, Json(b): Json<Value>) -> ApiResult {
    let map = b.get("map").cloned().ok_or_else(|| anyhow!("no map"))?;
    if !map.get("uv").is_some_and(Value::is_string) {
        return Err(anyhow!("not a calibration map").into());
    }
    let version = util::sha256_bytes(map.to_string().as_bytes())[..12].to_string();
    let at = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();
    write(&core, &output, &json!({ "version": version, "at": at, "map": map, "info": b.get("info").cloned().unwrap_or(Value::Null) }))?;
    crate::cluster::apply_site_change(&core, json!({ "id": output, "patch": { "calib": { "v": version, "at": at } } }), false).await?;
    Ok(Json(json!({ "version": version, "at": at })))
}

async fn map_delete(State(core): State<CoreRef>, Path(output): Path<String>) -> ApiResult {
    let _ = std::fs::remove_file(file(&core, &output)?);
    crate::cluster::apply_site_change(&core, json!({ "id": output, "patch": { "calib": null } }), false).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn session_get(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(util::read_json(&calib_dir(&core).join("session.json")).unwrap_or(Value::Null)))
}

async fn session_post(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let d = calib_dir(&core);
    std::fs::create_dir_all(&d)?;
    util::write_json(&d.join("session.json"), &b, true)?;
    Ok(Json(json!({ "ok": true })))
}

/// Follower: copies the maps the main computer's site profile names and this computer lacks.
pub async fn sync_from_leader(core: &CoreRef, fetch: impl Fn(String) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Vec<u8>>> + Send>>) {
    let wanted: Vec<(String, String)> = {
        let site = core.site.read();
        site.profile.get("outputs").and_then(Value::as_object).map(|o| {
            o.iter().filter_map(|(id, v)| Some((id.clone(), v.get("calib")?.get("v")?.as_str()?.to_string()))).collect()
        }).unwrap_or_default()
    };
    for (id, version) in wanted {
        if read(core, &id).is_some_and(|v| util::s(&v, "version") == version) {
            continue;
        }
        match fetch(id.clone()).await.and_then(|bytes| Ok(serde_json::from_slice::<Value>(&bytes)?)) {
            Ok(v) if util::s(&v, "version") == version => {
                if let Err(e) = write(core, &id, &v) {
                    core.note("warn", format!("Could not keep the calibration of {id}: {e}"));
                }
            }
            Ok(_) => {}
            Err(e) => core.note("warn", format!("Could not copy the calibration of {id} from the main computer: {e:#}")),
        }
    }
}

// ---------------------------------------------------------------- export and import

pub(crate) fn floats(v: &Value, key: &str) -> Result<Vec<f32>> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(util::s(v, key))?;
    Ok(bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect())
}

/// An output's map at its full raster as a PFM picture (the float image format other players and
/// tools read): red = content x, green = content y (from the top), blue = blend weight.
pub fn to_pfm(map: &Value) -> Result<Vec<u8>> {
    let num = |k: &str| map.get(k).and_then(Value::as_u64).unwrap_or(0) as usize;
    let (cols, rows) = (num("cols"), num("rows"));
    let res = |i: usize| map.get("res").and_then(|r| r.get(i)).and_then(Value::as_f64).unwrap_or(0.0) as usize;
    let (w, h) = (res(0).clamp(1, 8192), res(1).clamp(1, 8192));
    let (uv, wt) = (floats(map, "uv")?, floats(map, "w")?);
    if cols < 2 || rows < 2 || uv.len() != cols * rows * 2 || wt.len() != cols * rows * 4 {
        bail!("damaged calibration map");
    }
    let mut out = format!("PF\n{w} {h}\n-1.0\n").into_bytes();
    out.reserve(w * h * 12);
    for y in (0..h).rev() {
        let gy = (y as f32 + 0.5) / h as f32 * (rows - 1) as f32;
        let j = (gy.floor() as usize).min(rows - 2);
        let ay = gy - j as f32;
        for x in 0..w {
            let gx = (x as f32 + 0.5) / w as f32 * (cols - 1) as f32;
            let i = (gx.floor() as usize).min(cols - 2);
            let ax = gx - i as f32;
            let n = [j * cols + i, j * cols + i + 1, (j + 1) * cols + i, (j + 1) * cols + i + 1];
            let k = [(1.0 - ax) * (1.0 - ay), ax * (1.0 - ay), (1.0 - ax) * ay, ax * ay];
            let mix = |f: &dyn Fn(usize) -> f32| n.iter().zip(k).map(|(&n, k)| f(n) * k).sum::<f32>();
            for value in [mix(&|n| uv[n * 2]), mix(&|n| uv[n * 2 + 1]), mix(&|n| wt[n * 4] * wt[n * 4 + 3])] {
                out.extend_from_slice(&value.to_le_bytes());
            }
        }
    }
    Ok(out)
}

/// Writes every calibrated output's PFM map and calibration.json (to import elsewhere) into `dir`.
async fn export(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let dir = PathBuf::from(util::s(&b, "dir"));
    if !dir.is_dir() {
        return Err(anyhow!("choose an existing folder").into());
    }
    let doc = core.exhibit.read().as_ref().map(|l| l.doc.clone()).unwrap_or(Value::Null);
    let names: std::collections::HashMap<String, String> = util::arr(doc.get("installation").unwrap_or(&Value::Null), "outputs")
        .iter()
        .map(|o| (util::s(o, "id").to_string(), util::s(o, "name").to_string()))
        .collect();
    let ids: Vec<String> = core.site.read().profile.get("outputs").and_then(Value::as_object)
        .map(|o| o.iter().filter(|(_, v)| v.get("calib").is_some()).map(|(id, _)| id.clone()).collect())
        .unwrap_or_default();
    let mut files = vec![];
    let mut maps = serde_json::Map::new();
    for id in ids {
        let Some(v) = read(&core, &id) else { continue };
        let name = names.get(&id).cloned().unwrap_or_else(|| id.clone());
        let pfm = { let m = v["map"].clone(); tokio::task::spawn_blocking(move || to_pfm(&m)).await.map_err(|e| anyhow!("{e}"))?? };
        let file = format!("{}-warp-blend.pfm", util::safe_file_name(&name));
        tokio::fs::write(dir.join(&file), pfm).await?;
        files.push(file);
        maps.insert(id, v);
    }
    let session = util::read_json(&calib_dir(&core).join("session.json")).unwrap_or(Value::Null);
    let all = json!({ "format": "openexhibit-calibration", "v": 1, "exhibit": util::s(&core.site.read().profile, "exhibit"), "at": chrono::Local::now().to_rfc3339(), "maps": maps, "session": session });
    util::write_json(&dir.join("calibration.json"), &all, false)?;
    files.push("calibration.json".into());
    Ok(Json(json!({ "files": files })))
}

/// Takes calibration.json from another computer (or an earlier export) for this exhibit's outputs.
async fn import(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let j = util::read_json(std::path::Path::new(util::s(&b, "file")))?;
    if util::s(&j, "format") != "openexhibit-calibration" {
        return Err(anyhow!("not a calibration export").into());
    }
    let doc = core.exhibit.read().as_ref().map(|l| l.doc.clone()).unwrap_or(Value::Null);
    let known: Vec<String> = util::arr(doc.get("installation").unwrap_or(&Value::Null), "outputs").iter().map(|o| util::s(o, "id").to_string()).collect();
    let mut count = 0;
    for (id, v) in j.get("maps").and_then(Value::as_object).cloned().unwrap_or_default() {
        if !known.contains(&id) || !v["map"].get("uv").is_some_and(Value::is_string) {
            continue;
        }
        write(&core, &id, &v)?;
        crate::cluster::apply_site_change(&core, json!({ "id": id, "patch": { "calib": { "v": util::s(&v, "version"), "at": util::s(&v, "at") } } }), false).await?;
        count += 1;
    }
    if j.get("session").is_some_and(Value::is_object) {
        let d = calib_dir(&core);
        std::fs::create_dir_all(&d)?;
        util::write_json(&d.join("session.json"), &j["session"], true)?;
    }
    Ok(Json(json!({ "count": count })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pfm_of_a_map() {
        use base64::Engine;
        let b64 = |f: &[f32]| base64::engine::general_purpose::STANDARD.encode(f.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>());
        // 2 × 2 nodes over a 4 × 2 raster: content x runs 0 → 1, y 0 → 1; weights 1.
        let uv = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 1.0];
        let w = [1.0, 0.0, 1.0, 1.0].repeat(4);
        let map = json!({ "cols": 2, "rows": 2, "res": [4, 2], "uv": b64(&uv), "w": b64(&w) });
        let pfm = to_pfm(&map).unwrap();
        let header = b"PF\n4 2\n-1.0\n";
        assert_eq!(&pfm[..header.len()], header);
        let px = |x: usize, row_from_bottom: usize, c: usize| {
            let o = header.len() + (row_from_bottom * 4 + x) * 12 + c * 4;
            f32::from_le_bytes(pfm[o..o + 4].try_into().unwrap())
        };
        assert!((px(0, 1, 0) - 0.125).abs() < 1e-6, "top-left pixel centre: x = 0.5/4");
        assert!((px(3, 0, 1) - 0.75).abs() < 1e-6, "bottom row: y = 1.5/2");
        assert_eq!(px(2, 0, 2), 1.0);
    }
}
