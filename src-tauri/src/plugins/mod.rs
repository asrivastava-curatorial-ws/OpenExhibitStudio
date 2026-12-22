//! Plug-in packages: folders with a `plugin.json` and ES modules that add layers, mixer effects
//! and sources, node operators, actions, background services and Studio workspaces and commands.
//!
//! A computer keeps the plug-ins installed on it in the data folder's `plugins/<id>` (Studio
//! offers them in every exhibit); an exhibit keeps copies of the ones it uses in its own
//! `plugins/<id>`, so they travel with it (packages, saving as, other computers' Runners).
//!
//! * `GET /api/plugins` — `{folder, computer: [manifest], exhibit: [manifest]}` (each with `where`, `dir`, or `error`)
//! * `POST /api/plugins/install` `{path}` — a folder, or a `.oexplugin`/`.zip` file, installed on this computer
//! * `POST /api/plugins/upload` — the same with the ZIP as the request body
//! * `POST /api/plugins/create` `{id, files: {path: text}}` — a new plug-in on this computer (Studio's template)
//! * `GET /api/plugins/files?id=&where=` and `POST /api/plugins/file` `{id, path, text}` — read and edit its files
//! * `POST /api/plugins/remove` `{id}` — off this computer; `embed` / `unembed` `{id}` — into or out of the open exhibit
//! * `GET /api/plugins/package?id=&where=` — the plug-in as a `.oexplugin` (ZIP)
//! * `GET /plugins/{id}[@stamp]/{path}` — its files, the exhibit's copy first (the stamp only makes
//!   reloaded modules new to the browser)
//! * catalogues (catalogue.rs): plug-ins to install from lists other people publish, checked with SHA-256;
//!   each plug-in's settings on this computer, its own storage and its web requests (extras.rs)

pub mod catalogue;
pub mod extras;

use crate::core::CoreRef;
use crate::server::{serve_path, ApiResult};
use crate::util::{self, s};
use anyhow::{anyhow, bail, Context, Result};
use axum::body::{Body, Bytes};
use axum::extract::{Path as AxPath, Query, Request, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const MANIFEST: &str = "plugin.json";
/// The plug-in API this release offers (plugin.json `api`).
pub const API: u64 = 1;
const MAX_TOTAL: u64 = 200 << 20;
const MAX_FILES: usize = 5000;
const MAX_TEXT: usize = 4 << 20;

type Q = Query<HashMap<String, String>>;

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/plugins", get(list))
        .route("/api/plugins/install", post(install))
        .route("/api/plugins/upload", post(upload))
        .route("/api/plugins/create", post(create))
        .route("/api/plugins/files", get(files))
        .route("/api/plugins/file", post(write_file))
        .route("/api/plugins/remove", post(remove))
        .route("/api/plugins/embed", post(embed))
        .route("/api/plugins/unembed", post(unembed))
        .route("/api/plugins/package", get(package))
        .route("/plugins/{id}/{*path}", get(file))
        .merge(catalogue::routes())
        .merge(extras::routes())
}

/// Plug-ins installed on this computer.
pub fn computer_dir(core: &CoreRef) -> PathBuf {
    core.data_dir.join("plugins")
}

/// Plug-ins kept in the open exhibit.
pub(crate) fn exhibit_dir(core: &CoreRef) -> Option<PathBuf> {
    core.exhibit.read().as_ref().map(|l| l.dir.join("plugins"))
}

/// Ids are 2–48 lower-case letters, digits and hyphens (they name folders and prefix what the plug-in adds).
pub fn valid_id(id: &str) -> bool {
    (2..=48).contains(&id.len())
        && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !id.starts_with('-')
        && !id.ends_with('-')
}

/// Reads and checks a plug-in folder's plugin.json.
pub fn read_manifest(dir: &Path) -> Result<Value> {
    let m = util::read_json(&dir.join(MANIFEST)).with_context(|| format!("{} has no readable {MANIFEST}", dir.display()))?;
    let id = s(&m, "id");
    if !valid_id(id) {
        bail!("{MANIFEST}: the id must be 2–48 lower-case letters, digits or hyphens (it is “{id}”)");
    }
    if s(&m, "name").trim().is_empty() {
        bail!("{MANIFEST}: the name is missing");
    }
    let api = m.get("api").and_then(Value::as_u64).unwrap_or(1);
    if api > API {
        bail!("{id} needs a newer OpenExhibit (plug-in API {api}; this one offers {API})");
    }
    let mut any = false;
    for key in ["main", "studio"] {
        let f = s(&m, key);
        if f.is_empty() {
            continue;
        }
        let p = util::safe_join(dir, f).ok_or_else(|| anyhow!("{MANIFEST}: {key} must be a path inside the plug-in"))?;
        if !p.is_file() {
            bail!("{MANIFEST}: the {key} module {f} is missing");
        }
        any = true;
    }
    for f in m.get("shaders").and_then(Value::as_array).into_iter().flatten() {
        let f = f.as_str().unwrap_or("");
        let p = util::safe_join(dir, f).ok_or_else(|| anyhow!("{MANIFEST}: shader paths must be inside the plug-in"))?;
        if !p.is_file() {
            bail!("{MANIFEST}: the shader {f} is missing");
        }
        any = true;
    }
    if !any {
        bail!("{MANIFEST} names no main module, studio module or shaders");
    }
    if let Some(p) = m.get("permissions") {
        let list = p.as_array().ok_or_else(|| anyhow!("{MANIFEST}: permissions is a list"))?;
        for x in list {
            let x = x.as_str().unwrap_or("");
            if !catalogue::PERMISSIONS.iter().any(|(k, _)| *k == x) {
                bail!("{MANIFEST}: unknown permission “{x}” (there are {})", catalogue::PERMISSIONS.iter().map(|(k, _)| *k).collect::<Vec<_>>().join(", "));
            }
        }
    }
    extras::check_schema(&m)?;
    Ok(m)
}

fn listing(dir: &Path, place: &str) -> Vec<Value> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir(dir) else { return out };
    for e in rd.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if !p.is_dir() || name.starts_with('.') {
            continue;
        }
        match read_manifest(&p) {
            Ok(mut m) => {
                if s(&m, "id") != name {
                    m["error"] = json!(format!("the folder is named {name} but plugin.json says {}", s(&m, "id")));
                }
                m["where"] = json!(place);
                m["dir"] = json!(p);
                out.push(m);
            }
            Err(err) => out.push(json!({ "id": name, "name": name, "where": place, "dir": p, "error": err.to_string() })),
        }
    }
    out.sort_by(|a, b| s(a, "name").to_lowercase().cmp(&s(b, "name").to_lowercase()));
    out
}

async fn list(State(core): State<CoreRef>) -> ApiResult {
    let computer = computer_dir(&core);
    let exhibit = exhibit_dir(&core);
    Ok(Json(json!({
        "api": API,
        "folder": computer,
        "computer": listing(&computer, "computer"),
        "exhibit": exhibit.map(|d| listing(&d, "exhibit")).unwrap_or_default(),
    })))
}

fn copy_tree(from: &Path, to: &Path) -> Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let name = e.file_name();
        if name.to_string_lossy().starts_with(".git") {
            continue;
        }
        if e.file_type()?.is_dir() {
            copy_tree(&e.path(), &to.join(&name))?;
        } else {
            std::fs::copy(e.path(), to.join(&name))?;
        }
    }
    Ok(())
}

/// Puts a checked plug-in folder in place of any older copy (`target`/<id>).
fn put_in_place(source: &Path, target_root: &Path, moving: bool) -> Result<Value> {
    let m = read_manifest(source)?;
    let id = s(&m, "id").to_string();
    std::fs::create_dir_all(target_root)?;
    let target = target_root.join(&id);
    let staging = target_root.join(format!(".incoming-{}", util::random_id(6)));
    if moving {
        std::fs::rename(source, &staging).or_else(|_| copy_tree(source, &staging))?;
    } else {
        copy_tree(source, &staging)?;
    }
    if target.exists() {
        // Swap the folders instead of deleting first, so pages loading the plug-in never find it
        // missing; where the old folder cannot be moved (Windows, a file open), delete it.
        let old = target_root.join(format!(".old-{}", util::random_id(6)));
        if std::fs::rename(&target, &old).is_ok() {
            if let Err(e) = std::fs::rename(&staging, &target) {
                let _ = std::fs::rename(&old, &target);
                let _ = std::fs::remove_dir_all(&staging);
                return Err(e).with_context(|| format!("could not replace {}", target.display()));
            }
            let _ = std::fs::remove_dir_all(&old);
        } else {
            std::fs::remove_dir_all(&target).with_context(|| format!("could not replace {}", target.display()))?;
            std::fs::rename(&staging, &target)?;
        }
    } else {
        std::fs::rename(&staging, &target)?;
    }
    let mut m = read_manifest(&target)?;
    m["dir"] = json!(target);
    Ok(m)
}

/// Unpacks a plug-in ZIP (plugin.json at its top or in one folder) and installs it under `root`.
pub fn install_zip(zip_path: &Path, root: &Path) -> Result<Value> {
    install_zip_checked(zip_path, root, |_| Ok(()))
}

/// The same, after `check` has accepted the package's manifest (a catalogue's promises).
pub fn install_zip_checked(zip_path: &Path, root: &Path, check: impl Fn(&Value) -> Result<()>) -> Result<Value> {
    let file = std::fs::File::open(zip_path).with_context(|| format!("open {}", zip_path.display()))?;
    let mut zip = zip::ZipArchive::new(file).context("not a plug-in package (a ZIP file)")?;
    if zip.len() > MAX_FILES {
        bail!("the package has too many files");
    }
    std::fs::create_dir_all(root)?;
    let tmp = root.join(format!(".unpack-{}", util::random_id(6)));
    let result = (|| -> Result<Value> {
        let mut total = 0u64;
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i)?;
            let name = entry.name().to_string();
            if entry.is_dir() || name.starts_with("__MACOSX/") {
                continue;
            }
            total += entry.size();
            if total > MAX_TOTAL {
                bail!("the package is too large");
            }
            let out = util::safe_join(&tmp, &name).ok_or_else(|| anyhow!("unsafe path in the package: {name}"))?;
            std::fs::create_dir_all(out.parent().unwrap())?;
            let mut f = std::fs::File::create(&out)?;
            std::io::copy(&mut entry, &mut f)?;
        }
        // plugin.json at the top, or inside the package's one folder.
        let root_dir = if tmp.join(MANIFEST).is_file() {
            tmp.clone()
        } else {
            let dirs: Vec<PathBuf> = std::fs::read_dir(&tmp)?.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
            match dirs.as_slice() {
                [one] if one.join(MANIFEST).is_file() => one.clone(),
                _ => bail!("the package has no {MANIFEST}"),
            }
        };
        check(&read_manifest(&root_dir)?)?;
        put_in_place(&root_dir, root, true)
    })();
    let _ = std::fs::remove_dir_all(&tmp);
    result
}

async fn install(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let path = PathBuf::from(s(&b, "path"));
    let root = computer_dir(&core);
    let sha = if path.is_file() { util::sha256_file(&path).unwrap_or_default() } else { String::new() };
    let m = tokio::task::spawn_blocking(move || if path.is_dir() { put_in_place(&path, &root, false) } else { install_zip(&path, &root) }).await??;
    core.note("info", format!("Plug-in {} {} installed", s(&m, "name"), s(&m, "version")));
    Ok(Json(json!({ "plugin": m, "sha256": sha })))
}

async fn upload(State(core): State<CoreRef>, body: Bytes) -> ApiResult {
    let sha = util::sha256_bytes(&body);
    let root = computer_dir(&core);
    std::fs::create_dir_all(&root)?;
    let tmp = root.join(format!(".upload-{}.zip", util::random_id(6)));
    tokio::fs::write(&tmp, &body).await?;
    let t2 = tmp.clone();
    let r = tokio::task::spawn_blocking(move || install_zip(&t2, &root)).await?;
    let _ = std::fs::remove_file(&tmp);
    let m = r?;
    core.note("info", format!("Plug-in {} {} installed (SHA-256 {})", s(&m, "name"), s(&m, "version"), &sha[..16]));
    Ok(Json(json!({ "plugin": m, "sha256": sha })))
}

/// Writes the files of a new plug-in (Studio's template).
pub fn create_in(root: &Path, id: &str, files: &serde_json::Map<String, Value>) -> Result<Value> {
    if !valid_id(id) {
        bail!("plug-in ids are 2–48 lower-case letters, digits or hyphens");
    }
    let dir = root.join(id);
    if dir.exists() {
        bail!("a plug-in called {id} is already installed");
    }
    let staging = root.join(format!(".new-{}", util::random_id(6)));
    let result = (|| -> Result<()> {
        for (rel, text) in files {
            let text = text.as_str().ok_or_else(|| anyhow!("{rel}: files are text"))?;
            if text.len() > MAX_TEXT {
                bail!("{rel} is too large");
            }
            let p = util::safe_join(&staging, rel).ok_or_else(|| anyhow!("unsafe file name {rel}"))?;
            std::fs::create_dir_all(p.parent().unwrap())?;
            std::fs::write(&p, text)?;
        }
        read_manifest(&staging)?;
        Ok(())
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(e);
    }
    std::fs::rename(&staging, &dir)?;
    let mut m = read_manifest(&dir)?;
    m["dir"] = json!(dir);
    Ok(m)
}

async fn create(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let root = computer_dir(&core);
    std::fs::create_dir_all(&root)?;
    let files = b.get("files").and_then(Value::as_object).cloned().ok_or_else(|| anyhow!("no files"))?;
    let m = create_in(&root, s(&b, "id"), &files)?;
    Ok(Json(json!({ "plugin": m })))
}

/// The manifest of a plug-in the page may be running (the exhibit's copy first, as pages load it).
pub fn running_manifest(core: &CoreRef, id: &str) -> Result<Value> {
    if !valid_id(id) {
        bail!("not a plug-in id: {id}");
    }
    if let Some(d) = exhibit_dir(core).map(|d| d.join(id)).filter(|d| d.is_dir()) {
        return read_manifest(&d);
    }
    let d = computer_dir(core).join(id);
    if d.is_dir() {
        return read_manifest(&d);
    }
    bail!("no plug-in {id}")
}

/// Whether a plug-in declared a permission (one that declares none may do everything).
pub fn allowed(m: &Value, permission: &str) -> bool {
    match m.get("permissions").and_then(Value::as_array) {
        Some(list) => list.iter().any(|x| x.as_str() == Some(permission)),
        None => true,
    }
}

fn place_dir(core: &CoreRef, id: &str, place: &str) -> Result<PathBuf> {
    if !valid_id(id) {
        bail!("not a plug-in id: {id}");
    }
    let root = if place == "exhibit" { exhibit_dir(core).ok_or_else(|| anyhow!("no exhibit is open"))? } else { computer_dir(core) };
    let dir = root.join(id);
    if !dir.is_dir() {
        bail!("plug-in {id} is not {}", if place == "exhibit" { "in this exhibit" } else { "installed on this computer" });
    }
    Ok(dir)
}

fn walk(dir: &Path, base: &Path, out: &mut Vec<String>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        if p.is_dir() {
            walk(&p, base, out);
        } else if let Ok(rel) = p.strip_prefix(base) {
            out.push(rel.to_string_lossy().replace('\\', "/"));
        }
    }
}

/// Every file of a plug-in folder (relative paths, sorted).
pub fn file_list(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    walk(dir, dir, &mut out);
    out.sort();
    out
}

async fn files(State(core): State<CoreRef>, q: Q) -> ApiResult {
    let id = q.get("id").cloned().unwrap_or_default();
    let place = q.get("where").cloned().unwrap_or_else(|| "computer".into());
    let dir = place_dir(&core, &id, &place)?;
    Ok(Json(json!({ "files": file_list(&dir), "dir": dir })))
}

async fn write_file(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let dir = place_dir(&core, s(&b, "id"), "computer")?;
    let rel = s(&b, "path");
    let text = s(&b, "text");
    if text.len() > MAX_TEXT {
        fail!("the file is too large to edit here");
    }
    let p = util::safe_join(&dir, rel).ok_or_else(|| anyhow!("unsafe file name {rel}"))?;
    if rel.is_empty() || p == dir {
        fail!("no file name");
    }
    std::fs::create_dir_all(p.parent().unwrap())?;
    let old = std::fs::read(&p).ok();
    // Whole files only: a page reloading the plug-in meanwhile reads the old file or the new one.
    util::write_atomic(&p, text.as_bytes(), false)?;
    if rel == MANIFEST {
        if let Err(e) = read_manifest(&dir) {
            // Keep the folder usable: put the previous manifest back.
            if let Some(old) = old {
                util::write_atomic(&p, &old, false)?;
            }
            return Err(e.into());
        }
    }
    Ok(Json(json!({ "path": rel, "size": text.len() })))
}

async fn remove(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let dir = place_dir(&core, s(&b, "id"), "computer")?;
    std::fs::remove_dir_all(&dir)?;
    Ok(Json(json!({ "removed": s(&b, "id") })))
}

async fn embed(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let id = s(&b, "id").to_string();
    let source = place_dir(&core, &id, "computer")?;
    let root = exhibit_dir(&core).ok_or_else(|| anyhow!("no exhibit is open"))?;
    let m = tokio::task::spawn_blocking(move || put_in_place(&source, &root, false)).await??;
    Ok(Json(json!({ "plugin": m })))
}

async fn unembed(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let dir = place_dir(&core, s(&b, "id"), "exhibit")?;
    std::fs::remove_dir_all(&dir)?;
    Ok(Json(json!({ "removed": s(&b, "id") })))
}

/// A plug-in folder as a ZIP (`<id>/…` inside). The same files always make the same bytes (fixed
/// file times), so a package's SHA-256 names its contents.
pub fn zip_folder(dir: &Path, id: &str) -> Result<Vec<u8>> {
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut buf);
        let when = zip::DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0).map_err(|_| anyhow!("bad zip date"))?;
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).last_modified_time(when);
        for rel in file_list(dir) {
            zip.start_file(format!("{id}/{rel}"), opts)?;
            let mut f = std::fs::File::open(dir.join(&rel))?;
            let mut data = Vec::new();
            f.read_to_end(&mut data)?;
            zip.write_all(&data)?;
        }
        zip.finish()?;
    }
    Ok(buf.into_inner())
}

async fn package(State(core): State<CoreRef>, q: Q) -> Response {
    let id = q.get("id").cloned().unwrap_or_default();
    let place = q.get("where").cloned().unwrap_or_else(|| "computer".into());
    let result = place_dir(&core, &id, &place).and_then(|dir| zip_folder(&dir, &id));
    match result {
        Ok(bytes) => (
            [(header::CONTENT_TYPE, "application/zip".to_string()), (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{id}.oexplugin\""))],
            Body::from(bytes),
        )
            .into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

async fn file(State(core): State<CoreRef>, AxPath((id, path)): AxPath<(String, String)>, req: Request) -> Response {
    let id = id.split('@').next().unwrap_or("").to_string();
    if !valid_id(&id) {
        return (StatusCode::BAD_REQUEST, "bad plug-in id").into_response();
    }
    let mut roots = Vec::new();
    if let Some(d) = exhibit_dir(&core) {
        roots.push(d.join(&id));
    }
    roots.push(computer_dir(&core).join(&id));
    let (parts, _) = req.into_parts();
    for root in roots {
        let Some(p) = util::safe_join(&root, &path) else {
            return (StatusCode::BAD_REQUEST, "bad path").into_response();
        };
        if !p.is_file() {
            continue;
        }
        // A copy being replaced right now can lose the file between the check and the read:
        // then the next copy answers.
        let mut again = Request::new(Body::empty());
        *again.method_mut() = parts.method.clone();
        *again.uri_mut() = parts.uri.clone();
        *again.headers_mut() = parts.headers.clone();
        let mut r = serve_path(p, again).await;
        if r.status() == StatusCode::NOT_FOUND {
            continue;
        }
        r.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-cache"));
        return r;
    }
    (StatusCode::NOT_FOUND, "no such plug-in file").into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, rel: &str, text: &str) {
        let p = dir.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    #[test]
    fn ids_and_manifests() {
        assert!(valid_id("clock") && valid_id("my-tools-2") && !valid_id("A") && !valid_id("-x") && !valid_id("a_b") && !valid_id("x"));
        let t = tempfile::tempdir().unwrap();
        let d = t.path().join("clock");
        write(&d, MANIFEST, r#"{"id": "clock", "name": "Clock", "version": "1.0.0", "main": "main.js"}"#);
        assert!(read_manifest(&d).unwrap_err().to_string().contains("main.js is missing"));
        write(&d, "main.js", "export function activate() {}");
        assert_eq!(s(&read_manifest(&d).unwrap(), "name"), "Clock");
        write(&d, MANIFEST, r#"{"id": "clock", "name": "Clock", "api": 9, "main": "main.js"}"#);
        assert!(read_manifest(&d).unwrap_err().to_string().contains("newer OpenExhibit"));
        write(&d, MANIFEST, r#"{"id": "clock", "name": "Clock", "main": "../x.js"}"#);
        assert!(read_manifest(&d).is_err());
    }

    #[test]
    fn create_zip_and_install() {
        let t = tempfile::tempdir().unwrap();
        let computer = t.path().join("computer");
        std::fs::create_dir_all(&computer).unwrap();
        let mut files = serde_json::Map::new();
        files.insert(MANIFEST.into(), json!(r#"{"id": "demo", "name": "Demo", "version": "0.1.0", "main": "main.js", "shaders": ["fx/glow.fs"]}"#));
        files.insert("main.js".into(), json!("export function activate(oex) {}"));
        files.insert("fx/glow.fs".into(), json!("/*{}*/ void main(){}"));
        let m = create_in(&computer, "demo", &files).unwrap();
        assert_eq!(s(&m, "id"), "demo");
        assert!(create_in(&computer, "demo", &files).is_err(), "no overwriting");
        let bad: serde_json::Map<String, Value> = [("../evil.js".to_string(), json!("x"))].into_iter().collect();
        assert!(create_in(&computer, "evil", &bad).is_err());
        assert!(!computer.join("evil").exists());
        assert_eq!(file_list(&computer.join("demo")), vec!["fx/glow.fs", "main.js", MANIFEST]);
        // Package it and install the package elsewhere.
        let zip = zip_folder(&computer.join("demo"), "demo").unwrap();
        let zp = t.path().join("demo.oexplugin");
        std::fs::write(&zp, zip).unwrap();
        let other = t.path().join("other");
        let m2 = install_zip(&zp, &other).unwrap();
        assert_eq!(s(&m2, "version"), "0.1.0");
        assert!(other.join("demo/fx/glow.fs").is_file());
        // A newer version replaces the old one; leftovers of unpacking are gone.
        write(&computer.join("demo"), MANIFEST, r#"{"id": "demo", "name": "Demo", "version": "0.2.0", "main": "main.js"}"#);
        put_in_place(&computer.join("demo"), &other, false).unwrap();
        assert_eq!(s(&read_manifest(&other.join("demo")).unwrap(), "version"), "0.2.0");
        assert_eq!(std::fs::read_dir(&other).unwrap().count(), 1);
        // A ZIP with a path escaping the folder is refused.
        let evil = t.path().join("evil.zip");
        {
            let mut z = zip::ZipWriter::new(std::fs::File::create(&evil).unwrap());
            z.start_file("../escape.js", zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(b"x").unwrap();
            z.finish().unwrap();
        }
        assert!(install_zip(&evil, &other).is_err());
        assert!(!t.path().join("escape.js").exists());
    }
}
