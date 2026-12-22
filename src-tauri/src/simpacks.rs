//! Simulation packs (`.simpack`: a zip of a folder with simulation.json and the scripts of a simulation, the
//! format of Simulatorium). OpenExhibit keeps a pack as one file among the exhibit's media, reads what it is from
//! its simulation.json, and makes a pack from a folder. The simulations themselves run in the exhibit page's
//! sandboxed frame (src/simrt).
//!
//! This computer may also have Simulatorium itself: its browser build (a folder) is served at /simulatorium/ so
//! that a layer can show its own Player, or a running Simulatorium shares its address.

use crate::{core::CoreRef, server::ApiResult, util};
use anyhow::{anyhow, bail, Context, Result};
use axum::{
    extract::{Path as AxPath, Request, State},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use axum::http::StatusCode;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

const MAX_TOTAL: u64 = 200 * 1024 * 1024;
const MAX_FILES: usize = 3000;

/// What a pack is, from its simulation.json: the fields Studio and the layer need.
pub fn manifest_of(path: &Path) -> Result<Value> {
    let file = std::fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    let mut zip = zip::ZipArchive::new(file).context("not a simulation pack (not a zip file)")?;
    if zip.len() > MAX_FILES {
        bail!("the pack has more than {MAX_FILES} files");
    }
    // simulation.json at the top, or in the one folder the pack was zipped with.
    let name = (0..zip.len())
        .filter_map(|i| zip.by_index(i).ok().map(|e| e.name().to_string()))
        .filter(|n| n == "simulation.json" || (n.ends_with("/simulation.json") && n.matches('/').count() == 1))
        .min_by_key(|n| n.len())
        .ok_or_else(|| anyhow!("the pack has no simulation.json"))?;
    let root = name.trim_end_matches("simulation.json").to_string();
    let mut text = String::new();
    zip.by_name(&name)?.take(1 << 20).read_to_string(&mut text)?;
    let m: Value = serde_json::from_str(&text).context("simulation.json is not valid JSON")?;
    if m.get("simulatorium").and_then(Value::as_i64) != Some(1) {
        bail!("simulation.json is not a pack of format 1 (\"simulatorium\": 1)");
    }
    let id = util::s(&m, "id");
    if id.len() < 2 || id.len() > 40 || !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
        bail!("simulation.json: the id must be 2 to 40 lower-case letters, digits or dashes");
    }
    let entry = util::s(&m, "entry");
    if entry.is_empty() {
        bail!("simulation.json names no entry script");
    }
    let total: u64 = (0..zip.len()).filter_map(|i| zip.by_index(i).ok().map(|e| e.size())).sum();
    if total > MAX_TOTAL {
        bail!("the pack is larger than 200 MB");
    }
    let mut out = json!({ "root": root });
    for k in ["id", "name", "version", "blurb", "category", "entry", "plate", "science", "help", "author", "license", "uses", "vr", "minutes", "tags", "scenes", "sceneLabel"] {
        if let Some(v) = m.get(k) {
            out[k] = v.clone();
        }
    }
    Ok(out)
}

/// Zips a pack's folder into a .simpack (hidden files and folders left out).
pub fn pack_folder(src: &Path, out: &Path) -> Result<()> {
    if !src.join("simulation.json").is_file() {
        bail!("{} has no simulation.json", src.display());
    }
    let mut files = vec![];
    collect(src, src, &mut files)?;
    if files.len() > MAX_FILES {
        bail!("the folder has more than {MAX_FILES} files");
    }
    let tmp = out.with_extension(format!("tmp-{}", util::random_id(6)));
    let mut zip = zip::ZipWriter::new(std::io::BufWriter::new(std::fs::File::create(&tmp)?));
    let mut total = 0u64;
    for (rel, full) in &files {
        let len = std::fs::metadata(full)?.len();
        total += len;
        if total > MAX_TOTAL {
            drop(zip);
            let _ = std::fs::remove_file(&tmp);
            bail!("the pack would be larger than 200 MB");
        }
        let stored = matches!(full.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref(), Some("png" | "jpg" | "jpeg" | "webp" | "glb" | "mp3" | "mp4" | "webm" | "ogg" | "woff2" | "zip"));
        let opts = zip::write::SimpleFileOptions::default().compression_method(if stored { zip::CompressionMethod::Stored } else { zip::CompressionMethod::Deflated });
        zip.start_file(rel.as_str(), opts)?;
        let mut f = std::fs::File::open(full)?;
        std::io::copy(&mut f, &mut zip)?;
    }
    zip.finish()?.flush()?;
    std::fs::rename(&tmp, out)?;
    Ok(())
}

fn collect(base: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) -> Result<()> {
    let mut entries: Vec<_> = std::fs::read_dir(dir)?.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        let p = e.path();
        if p.is_dir() {
            collect(base, &p, out)?;
        } else {
            out.push((p.strip_prefix(base)?.to_string_lossy().replace('\\', "/"), p));
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- Simulatorium on this computer

/// Where Simulatorium is: { folder, url } in node.json (this computer's settings).
pub fn link(core: &CoreRef) -> Value {
    core.site.read().node.get("simulatorium").cloned().unwrap_or_else(|| json!({ "folder": "", "url": "" }))
}

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/simulatorium", get(get_link).post(set_link))
        .route("/simulatorium/{*path}", get(serve))
}

async fn get_link(State(core): State<CoreRef>) -> Json<Value> {
    let l = link(&core);
    let folder = util::s(&l, "folder").to_string();
    let ok = !folder.is_empty() && Path::new(&folder).join("player.html").is_file();
    Json(json!({ "folder": folder, "url": util::s(&l, "url"), "folderOk": ok }))
}

/// `{ folder?, url? }`: the browser build of Simulatorium (a folder with player.html) or the address a running
/// Simulatorium shares (http://…:48733/).
async fn set_link(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let folder = util::s(&b, "folder").trim().to_string();
    let url = util::s(&b, "url").trim().to_string();
    if !folder.is_empty() && !Path::new(&folder).join("player.html").is_file() {
        return Err(anyhow!("{folder} has no player.html: choose the folder of Simulatorium's browser build (its web folder)").into());
    }
    if !url.is_empty() && !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(anyhow!("the address must start with http:// or https://").into());
    }
    {
        let mut site = core.site.write();
        site.node["simulatorium"] = json!({ "folder": folder, "url": url });
        site.save_node()?;
    }
    Ok(get_link(State(core)).await)
}

async fn serve(State(core): State<CoreRef>, AxPath(path): AxPath<String>, req: Request) -> Response {
    let folder = util::s(&link(&core), "folder").to_string();
    if folder.is_empty() {
        return (StatusCode::NOT_FOUND, "Simulatorium is not set up on this computer").into_response();
    }
    let path = if path.is_empty() || path.ends_with('/') { format!("{path}index.html") } else { path };
    match util::safe_join(Path::new(&folder), &path) {
        Some(file) if file.is_file() => crate::server::serve_path(file, req).await,
        Some(_) => (StatusCode::NOT_FOUND, "not found").into_response(),
        None => (StatusCode::BAD_REQUEST, "bad path").into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_a_folder_and_reads_it_back() {
        let dir = std::env::temp_dir().join(format!("oex-simpack-{}", util::random_id(6)));
        let src = dir.join("lever-lab");
        std::fs::create_dir_all(src.join("data")).unwrap();
        std::fs::write(src.join("simulation.json"), r#"{"simulatorium":1,"id":"lever-lab","name":"Lever lab","version":"1.0.0","entry":"main.js","blurb":"Balance a lever.","scenes":[{"id":"a","name":"A"}],"uses":["three"]}"#).unwrap();
        std::fs::write(src.join("main.js"), "export default function main(sim) {}").unwrap();
        std::fs::write(src.join("data/table.json"), "[1,2,3]").unwrap();
        std::fs::write(src.join(".hidden"), "x").unwrap();
        let out = dir.join("lever-lab-1.0.0.simpack");
        pack_folder(&src, &out).unwrap();
        let m = manifest_of(&out).unwrap();
        assert_eq!(util::s(&m, "id"), "lever-lab");
        assert_eq!(util::s(&m, "root"), "");
        assert_eq!(m["scenes"][0]["id"], "a");
        assert_eq!(m["uses"][0], "three");
        let mut zip = zip::ZipArchive::new(std::fs::File::open(&out).unwrap()).unwrap();
        let names: Vec<String> = (0..zip.len()).map(|i| zip.by_index(i).unwrap().name().to_string()).collect();
        assert!(names.contains(&"data/table.json".to_string()) && !names.iter().any(|n| n.contains(".hidden")), "{names:?}");
        // A pack zipped with its folder, and a broken one.
        let nested = dir.join("nested.simpack");
        {
            let mut z = zip::ZipWriter::new(std::fs::File::create(&nested).unwrap());
            z.start_file("orbit/simulation.json", zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(br#"{"simulatorium":1,"id":"orbit","name":"Orbit","version":"2.0.0","entry":"main.js"}"#).unwrap();
            z.finish().unwrap();
        }
        assert_eq!(util::s(&manifest_of(&nested).unwrap(), "root"), "orbit/");
        let bad = dir.join("bad.simpack");
        {
            let mut z = zip::ZipWriter::new(std::fs::File::create(&bad).unwrap());
            z.start_file("simulation.json", zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(br#"{"simulatorium":1,"id":"Bad Id","entry":"main.js"}"#).unwrap();
            z.finish().unwrap();
        }
        assert!(manifest_of(&bad).unwrap_err().to_string().contains("lower-case"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
