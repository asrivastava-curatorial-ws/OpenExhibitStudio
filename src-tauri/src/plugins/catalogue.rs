//! Plug-in catalogues: lists of plug-ins that people publish (a `catalogue.json` on a web server, in
//! a folder, or the examples that come with OpenExhibit), to browse, install and keep up to date.
//! Every package is checked against its catalogue before it is installed: its SHA-256, its id and
//! version, and that it asks for no more permissions than the catalogue says.
//!
//! ```json
//! { "name": "Museum plug-ins", "plugins": [
//!   { "id": "clock-and-date", "name": "Clock and date", "version": "1.0.0", "description": "…",
//!     "author": "…", "license": "GPL-3.0-or-later", "api": 1, "permissions": [],
//!     "url": "clock-and-date-1.0.0.oexplugin", "sha256": "<64 hex digits>" } ] }
//! ```
//!
//! A package address is relative to the catalogue (or a full address).
//! * `GET /api/plugins/catalogue` — every catalogue with its plug-ins, what is installed and what can be updated
//! * `POST /api/plugins/catalogue/sources` `{sources: [{url, name}]}` — the catalogues this computer uses
//! * `POST /api/plugins/catalogue/install` `{source, id}` — installs (or updates) one plug-in

use super::{computer_dir, install_zip_checked, read_manifest, valid_id, API, MAX_TOTAL};
use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

/// What a plug-in may ask for, and what it means.
pub const PERMISSIONS: &[(&str, &str)] = &[
    ("variables", "change the exhibit's variables"),
    ("actions", "run actions: go to scenes, play media, send to hardware, call web addresses …"),
    ("network", "reach web addresses through this computer"),
    ("storage", "keep its own data on this computer"),
    ("exhibit", "change the exhibit in Studio"),
];

/// The catalogue that comes with OpenExhibit (examples).
pub const BUILTIN: &str = "builtin:";

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/plugins/catalogue", get(list))
        .route("/api/plugins/catalogue/sources", post(set_sources))
        .route("/api/plugins/catalogue/install", post(install))
}

fn sources_path(core: &CoreRef) -> PathBuf {
    core.data_dir.join("plugin-catalogues.json")
}

/// The catalogues this computer uses (the examples, until changed).
pub fn sources(core: &CoreRef) -> Vec<Value> {
    util::read_json(&sources_path(core)).ok().and_then(|v| v.get("sources").and_then(Value::as_array).cloned()).unwrap_or_else(|| vec![json!({ "url": BUILTIN, "name": "OpenExhibit examples" })])
}

fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        crate::data::tls_provider();
        reqwest::Client::builder().timeout(Duration::from_secs(60)).user_agent(concat!("OpenExhibit/", env!("CARGO_PKG_VERSION"))).build().expect("http client")
    })
}

fn is_web(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://")
}

fn local_path(url: &str) -> Option<PathBuf> {
    let p = url.strip_prefix("file://").unwrap_or(url);
    let p = PathBuf::from(p);
    p.is_absolute().then_some(p)
}

/// Bytes at an address: the examples, the web or a file (at most `max`).
async fn fetch(url: &str, max: u64) -> Result<Vec<u8>> {
    if let Some(rel) = url.strip_prefix(BUILTIN) {
        let rel = rel.trim_start_matches('/');
        if rel.split('/').any(|x| x == ".." || x.is_empty()) {
            bail!("bad address {url}");
        }
        return crate::server::embedded_file(&format!("plugin-catalogue/{rel}")).ok_or_else(|| anyhow!("{url} is not among the examples"));
    }
    if is_web(url) {
        let r = client().get(url).send().await.map_err(|e| anyhow!("{url}: {e}"))?;
        if !r.status().is_success() {
            bail!("{url}: the server answered {}", r.status());
        }
        if r.content_length().is_some_and(|n| n > max) {
            bail!("{url} is too large");
        }
        let b = r.bytes().await.map_err(|e| anyhow!("{url}: {e}"))?;
        if b.len() as u64 > max {
            bail!("{url} is too large");
        }
        return Ok(b.to_vec());
    }
    let p = local_path(url).ok_or_else(|| anyhow!("a catalogue is a web address, an absolute path or {BUILTIN}"))?;
    let meta = tokio::fs::metadata(&p).await.map_err(|e| anyhow!("{}: {e}", p.display()))?;
    if meta.len() > max {
        bail!("{} is too large", p.display());
    }
    Ok(tokio::fs::read(&p).await?)
}

/// A package's address from its catalogue's address.
pub fn package_url(catalogue: &str, url: &str) -> Result<String> {
    if is_web(url) {
        return Ok(url.to_string());
    }
    if url.contains("..") || url.starts_with('/') || url.contains(':') {
        bail!("a package address is a full web address or a name next to the catalogue ({url})");
    }
    if catalogue == BUILTIN || catalogue.starts_with(BUILTIN) {
        return Ok(format!("{BUILTIN}{url}"));
    }
    if is_web(catalogue) {
        let base = reqwest::Url::parse(catalogue).map_err(|e| anyhow!("{catalogue}: {e}"))?;
        return Ok(base.join(url).map_err(|e| anyhow!("{url}: {e}"))?.to_string());
    }
    let p = local_path(catalogue).ok_or_else(|| anyhow!("bad catalogue address {catalogue}"))?;
    Ok(p.parent().unwrap_or(Path::new("/")).join(url).to_string_lossy().to_string())
}

/// Version order: 1.10.0 is newer than 1.9.2, and 1.0.0 newer than 1.0.0-beta.
pub fn newer(a: &str, b: &str) -> bool {
    let parts = |v: &str| -> (Vec<u64>, bool) {
        let (main, pre) = v.trim().trim_start_matches('v').split_once('-').map(|(m, _)| (m, true)).unwrap_or((v.trim().trim_start_matches('v'), false));
        (main.split('.').map(|x| x.parse::<u64>().unwrap_or(0)).collect(), pre)
    };
    let (mut x, xp) = parts(a);
    let (mut y, yp) = parts(b);
    let n = x.len().max(y.len());
    x.resize(n, 0);
    y.resize(n, 0);
    match x.cmp(&y) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        std::cmp::Ordering::Equal => yp && !xp,
    }
}

/// A catalogue entry as shown and trusted: checked fields only.
pub fn clean_entry(e: &Value) -> Result<Value> {
    let id = s(e, "id");
    if !valid_id(id) {
        bail!("an entry has a bad id “{id}”");
    }
    let sha = s(e, "sha256").to_ascii_lowercase();
    if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        bail!("{id}: no SHA-256 (64 hex digits)");
    }
    if s(e, "url").is_empty() || s(e, "version").is_empty() || s(e, "name").trim().is_empty() {
        bail!("{id}: name, version and url are needed");
    }
    let perms = e.get("permissions").and_then(Value::as_array).ok_or_else(|| anyhow!("{id}: permissions must be listed (an empty list is fine)"))?;
    let mut list = vec![];
    for p in perms {
        let p = p.as_str().unwrap_or("");
        if !PERMISSIONS.iter().any(|(k, _)| *k == p) {
            bail!("{id}: unknown permission “{p}”");
        }
        list.push(p.to_string());
    }
    Ok(json!({
        "id": id, "name": s(e, "name").trim(), "version": s(e, "version"), "description": s(e, "description"),
        "author": s(e, "author"), "license": s(e, "license"), "homepage": s(e, "homepage"),
        "api": e.get("api").and_then(Value::as_u64).unwrap_or(1), "permissions": list, "url": s(e, "url"), "sha256": sha,
    }))
}

async fn read_catalogue(url: &str) -> Result<(String, Vec<Value>, Vec<String>)> {
    let index = if url == BUILTIN { format!("{BUILTIN}catalogue.json") } else { url.to_string() };
    let bytes = fetch(&index, 8 << 20).await?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|e| anyhow!("{url}: not a catalogue ({e})"))?;
    let mut out = vec![];
    let mut problems = vec![];
    for e in util::arr(&v, "plugins") {
        match clean_entry(e) {
            Ok(x) => out.push(x),
            Err(err) => problems.push(err.to_string()),
        }
    }
    Ok((s(&v, "name").to_string(), out, problems))
}

async fn list(State(core): State<CoreRef>) -> ApiResult {
    let root = computer_dir(&core);
    let exhibit = super::exhibit_dir(&core);
    let mut out = vec![];
    for src in sources(&core) {
        let url = s(&src, "url").to_string();
        match read_catalogue(&url).await {
            Ok((name, entries, problems)) => {
                let plugins: Vec<Value> = entries
                    .into_iter()
                    .map(|mut e| {
                        let id = s(&e, "id").to_string();
                        let installed = read_manifest(&root.join(&id)).ok().map(|m| s(&m, "version").to_string());
                        let in_exhibit = exhibit.as_ref().and_then(|d| read_manifest(&d.join(&id)).ok()).map(|m| s(&m, "version").to_string());
                        e["installed"] = json!(installed);
                        e["inExhibit"] = json!(in_exhibit);
                        e["update"] = json!(installed.as_deref().is_some_and(|v| newer(s(&e, "version"), v)));
                        e["tooNew"] = json!(e["api"].as_u64().unwrap_or(1) > API);
                        e
                    })
                    .collect();
                out.push(json!({ "url": url, "name": if s(&src, "name").is_empty() { name } else { s(&src, "name").to_string() }, "plugins": plugins, "problems": problems }));
            }
            Err(e) => out.push(json!({ "url": url, "name": s(&src, "name"), "plugins": [], "error": e.to_string() })),
        }
    }
    Ok(Json(json!({ "sources": out, "permissions": PERMISSIONS.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>() })))
}

/// `{ sources: [{ url, name }] }`
async fn set_sources(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let mut list = vec![];
    for x in util::arr(&b, "sources") {
        let url = s(x, "url").trim().to_string();
        if !(url == BUILTIN || is_web(&url) || local_path(&url).is_some()) {
            return Err(anyhow!("“{url}”: a catalogue is a web address (https://…/catalogue.json) or a file's full path").into());
        }
        if !list.iter().any(|y: &Value| s(y, "url") == url) {
            list.push(json!({ "url": url, "name": s(x, "name").trim() }));
        }
    }
    util::write_json(&sources_path(&core), &json!({ "sources": list }), false)?;
    Ok(Json(json!({ "ok": true })))
}

/// Checks a downloaded package against its entry and installs it on this computer.
pub fn install_checked(zip: &Path, root: &Path, entry: &Value) -> Result<Value> {
    let want: Vec<String> = util::arr(entry, "permissions").iter().filter_map(Value::as_str).map(str::to_string).collect();
    install_zip_checked(zip, root, |m| {
        if s(m, "id") != s(entry, "id") {
            bail!("the package is {}, not {}", s(m, "id"), s(entry, "id"));
        }
        if s(m, "version") != s(entry, "version") {
            bail!("the package is version {}, the catalogue says {}", s(m, "version"), s(entry, "version"));
        }
        let asks = m.get("permissions").and_then(Value::as_array).ok_or_else(|| anyhow!("the package does not list its permissions"))?;
        for p in asks {
            let p = p.as_str().unwrap_or("");
            if !want.iter().any(|w| w == p) {
                bail!("the package asks for “{p}”, which the catalogue does not say");
            }
        }
        Ok(())
    })
}

/// `{ source, id }`
async fn install(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let source = s(&b, "source").to_string();
    if !sources(&core).iter().any(|x| s(x, "url") == source) {
        return Err(anyhow!("that catalogue is not one this computer uses").into());
    }
    let (_, entries, _) = read_catalogue(&source).await?;
    let entry = entries.into_iter().find(|e| s(e, "id") == s(&b, "id")).ok_or_else(|| anyhow!("the catalogue has no {}", s(&b, "id")))?;
    if entry["api"].as_u64().unwrap_or(1) > API {
        return Err(anyhow!("{} needs a newer OpenExhibit", s(&entry, "name")).into());
    }
    let url = package_url(&source, s(&entry, "url"))?;
    let bytes = fetch(&url, MAX_TOTAL).await?;
    let sha = util::sha256_bytes(&bytes);
    if sha != s(&entry, "sha256") {
        return Err(anyhow!("{} is not what its catalogue describes (SHA-256 {} instead of {}): not installed", s(&entry, "name"), &sha[..12], &s(&entry, "sha256")[..12]).into());
    }
    let root = computer_dir(&core);
    std::fs::create_dir_all(&root)?;
    let tmp = root.join(format!(".download-{}.zip", util::random_id(6)));
    tokio::fs::write(&tmp, &bytes).await?;
    let (t2, r2, e2) = (tmp.clone(), root.clone(), entry.clone());
    let r = tokio::task::spawn_blocking(move || install_checked(&t2, &r2, &e2)).await?;
    let _ = std::fs::remove_file(&tmp);
    let m = r?;
    core.note("info", format!("Plug-in {} {} installed from {} (SHA-256 checked)", s(&m, "name"), s(&m, "version"), source));
    Ok(Json(json!({ "plugin": m, "sha256": sha })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn versions_entries_and_addresses() {
        assert!(newer("1.10.0", "1.9.2") && newer("2.0", "1.99.99") && newer("1.0.0", "1.0.0-beta") && !newer("1.0.0", "1.0.0") && !newer("1.0.0-rc1", "1.0.0"));
        let good = json!({ "id": "clock", "name": "Clock", "version": "1.0.0", "url": "clock.oexplugin", "sha256": "AB".repeat(32), "permissions": ["variables"] });
        assert_eq!(clean_entry(&good).unwrap()["sha256"], json!("ab".repeat(32)));
        assert!(clean_entry(&json!({ "id": "clock", "name": "C", "version": "1", "url": "x", "sha256": "ab".repeat(32) })).is_err(), "permissions must be listed");
        assert!(clean_entry(&json!({ "id": "clock", "name": "C", "version": "1", "url": "x", "sha256": "ab".repeat(32), "permissions": ["root"] })).is_err());
        assert!(clean_entry(&json!({ "id": "clock", "name": "C", "version": "1", "url": "x", "sha256": "abc", "permissions": [] })).is_err());
        assert_eq!(package_url("https://museum.example/pl/catalogue.json", "clock-1.oexplugin").unwrap(), "https://museum.example/pl/clock-1.oexplugin");
        assert_eq!(package_url(BUILTIN, "clock-1.oexplugin").unwrap(), "builtin:clock-1.oexplugin");
        // A catalogue in a folder (an absolute path on this system: /srv/pl or C:\\…\\pl).
        let dir = std::env::temp_dir().join("pl");
        let cat = dir.join("catalogue.json").to_string_lossy().to_string();
        assert_eq!(package_url(&cat, "clock-1.oexplugin").unwrap(), dir.join("clock-1.oexplugin").to_string_lossy());
        assert!(package_url(&cat, "../secret").is_err());
        assert!(package_url(&cat, "/etc/passwd").is_err());
    }

    #[test]
    fn packages_must_match_their_entry() {
        let t = tempfile::tempdir().unwrap();
        let make = |manifest: &str| {
            let p = t.path().join(format!("p{}.zip", util::random_id(4)));
            let mut z = zip::ZipWriter::new(std::fs::File::create(&p).unwrap());
            let o = zip::write::SimpleFileOptions::default();
            z.start_file("demo/plugin.json", o).unwrap();
            z.write_all(manifest.as_bytes()).unwrap();
            z.start_file("demo/main.js", o).unwrap();
            z.write_all(b"export function activate() {}").unwrap();
            z.finish().unwrap();
            p
        };
        let root = t.path().join("computer");
        let entry = json!({ "id": "demo", "version": "1.0.0", "permissions": ["variables"] });
        let more = make(r#"{"id": "demo", "name": "Demo", "version": "1.0.0", "main": "main.js", "permissions": ["variables", "network"]}"#);
        assert!(install_checked(&more, &root, &entry).unwrap_err().to_string().contains("network"));
        let none = make(r#"{"id": "demo", "name": "Demo", "version": "1.0.0", "main": "main.js"}"#);
        assert!(install_checked(&none, &root, &entry).is_err());
        let other = make(r#"{"id": "demo", "name": "Demo", "version": "1.0.1", "main": "main.js", "permissions": []}"#);
        assert!(install_checked(&other, &root, &entry).unwrap_err().to_string().contains("version"));
        assert!(!root.join("demo").exists(), "nothing refused is installed");
        let ok = make(r#"{"id": "demo", "name": "Demo", "version": "1.0.0", "main": "main.js", "permissions": ["variables"]}"#);
        install_checked(&ok, &root, &entry).unwrap();
        assert!(root.join("demo/main.js").is_file());
    }
}
