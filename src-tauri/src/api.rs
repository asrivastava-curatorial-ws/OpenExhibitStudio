//! Admin API for Studio and the Runner: projects, media, session, site calibration, windows,
//! operator password, native dialogs.

use crate::core::{CoreRef, Mode};
use crate::exhibit::{self, Loaded};
use crate::server::{ApiResult, Q};
use crate::session::Event;
use crate::{site, util};
use anyhow::{anyhow, Context};
use axum::body::Bytes;
use axum::extract::State;
use axum::routing::{get, post};
use axum::response::IntoResponse;
use axum::{Json, Router};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/project", get(project))
        .route("/api/project/open", post(open))
        .route("/api/project/new", post(new_project))
        .route("/api/project/save", post(save))
        .route("/api/project/autosave", post(autosave))
        .route("/api/project/recovery", post(recovery))
        .route("/api/project/assets", post(import_assets))
        .route("/api/project/openlift", post(import_openlift))
        .route("/api/project/upload", post(upload).layer(axum::extract::DefaultBodyLimit::max(1 << 30)))
        .route("/api/save-file", post(save_file).layer(axum::extract::DefaultBodyLimit::max(512 << 20)))
        .route("/api/project/export", post(export))
        .route("/api/project/recent", get(recent))
        .route("/api/project/legacy", post(legacy))
        .route("/api/project/example", post(example))
        .route("/api/session", get(session))
        .route("/api/session/load", post(session_load))
        .route("/api/session/event", post(session_event))
        .route("/api/session/reset", post(session_reset))
        .route("/api/session/actions", post(session_actions))
        .route("/api/session/upload", post(session_upload))
        .route("/api/live", get(live_get))
        .route("/api/live/params", post(live_params))
        .route("/api/live/model", post(live_model))
        .route("/api/timecode", get(timecode_get).post(timecode_op))
        .route("/api/timecode/ltc", post(timecode_ltc))
        .route("/api/live/act", post(live_act))
        .route("/api/site", get(site_get))
        .route("/api/site/output", post(site_output))
        .route("/api/site/profile", post(site_profile))
        .route("/api/site/node", post(site_node))
        .route("/api/runner/open", post(runner_open))
        .route("/api/runner/installed", get(installed))
        .route("/api/runner/rollback", post(rollback))
        .route("/api/runner/autostart", post(autostart))
        .route("/api/runner/quit", post(quit))
        .route("/api/runner/launch", post(runner_launch))
        .route("/api/windows/rebuild", post(rebuild_windows))
        .route("/api/windows/show", post(show_windows))
        .route("/api/windows/command", post(window_command))
        .route("/api/windows/open", post(open_window))
        .route("/api/open", post(open_external))
        .route("/api/print", post(print_page))
        .route("/print/{file}", get(print_file))
        .route("/api/operator", get(operator))
        .route("/api/operator/set", post(operator_set))
        .route("/api/operator/check", post(operator_check))
        .route("/api/dialog", post(dialog))
        .route("/api/log", get(log))
}

// ---------------------------------------------------------------- projects

fn current(core: &CoreRef) -> anyhow::Result<Loaded> {
    core.exhibit.read().clone().ok_or_else(|| anyhow!("No exhibit is open"))
}

async fn project(State(core): State<CoreRef>) -> ApiResult {
    // Nothing open is a normal answer (Studio's start page asks on every start).
    if core.exhibit.read().is_none() {
        return Ok(Json(json!({ "doc": null, "summary": null, "recovery": false })));
    }
    let l = current(&core)?;
    let recovery = exhibit::recovery_path(&l.dir);
    Ok(Json(json!({ "doc": l.doc, "summary": l.summary(), "recovery": recovery.exists() })))
}

/// Makes `loaded` the open exhibit: session, site profile, live pages and windows follow.
pub fn activate(core: &CoreRef, loaded: Loaded) {
    let id = loaded.id();
    if !loaded.read_only {
        exhibit::add_recent(&core.data_dir, &loaded.dir, &loaded.title());
    }
    let doc = loaded.doc.clone();
    let other = core.exhibit.read().as_ref().map(|l| l.id()) != Some(id.clone());
    if other {
        // Apps belong to the exhibit that started them.
        crate::windows::stop_apps(core);
    }
    *core.exhibit.write() = Some(loaded);
    core.site.write().load_profile(&id);
    if other {
        core.live.reset(core);
    }
    core.session_load(&doc, false);
    core.hw.configure(core, &doc);
    core.broadcast(crate::server::hello(core));
    crate::windows::rebuild(core);
    core.cluster.exhibit_changed(core);
}

/// Loads the open exhibit again from its folder: a fresh start of the show (the museum hub's "restart").
pub fn reload_current(core: &CoreRef) -> anyhow::Result<()> {
    let l = current(core)?;
    let mut fresh = exhibit::load_folder(&l.dir)?;
    fresh.read_only = l.read_only;
    fresh.package = l.package.clone();
    // A different id would count as another exhibit; reloading keeps the same one.
    core.session_load(&fresh.doc, false);
    *core.exhibit.write() = Some(fresh);
    core.broadcast(crate::server::hello(core));
    crate::windows::rebuild(core);
    Ok(())
}

/// Opens or closes this computer's output windows (desktop app only).
pub fn set_displays(core: &CoreRef, on: bool) -> anyhow::Result<()> {
    if core.app.get().is_none() {
        anyhow::bail!("this computer runs without windows");
    }
    core.displays.store(on, std::sync::atomic::Ordering::Relaxed);
    crate::windows::rebuild(core);
    core.broadcast(crate::server::hello(core));
    Ok(())
}

async fn open(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let path = PathBuf::from(util::s(&b, "path"));
    let loaded = open_path(&core, &path)?;
    let summary = loaded.summary();
    let doc = loaded.doc.clone();
    activate(&core, loaded);
    Ok(Json(json!({ "doc": doc, "summary": summary })))
}

/// Opens a folder or package. Studio unpacks packages into an editable folder; the Runner installs them.
pub fn open_path(core: &CoreRef, path: &Path) -> anyhow::Result<Loaded> {
    let is_package = path.extension().map(|e| e.eq_ignore_ascii_case("oex")).unwrap_or(false);
    if is_package {
        if core.mode == Mode::Studio {
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Exhibit");
            let dir = unique_dir(&documents_dir().join(util::safe_file_name(stem)));
            exhibit::extract_package(path, &dir)?;
            return exhibit::load_folder(&dir);
        }
        return exhibit::install_package(&core.data_dir, path);
    }
    let dir = if path.is_file() { path.parent().unwrap_or(path).to_path_buf() } else { path.to_path_buf() };
    let mut l = exhibit::load_folder(&dir)?;
    l.read_only = core.mode != Mode::Studio;
    Ok(l)
}

pub fn documents_dir() -> PathBuf {
    dirs::document_dir().or_else(dirs::home_dir).unwrap_or_else(std::env::temp_dir).join("OpenExhibit")
}

fn unique_dir(base: &Path) -> PathBuf {
    if !base.exists() {
        return base.to_path_buf();
    }
    (2..).map(|i| PathBuf::from(format!("{} {i}", base.display()))).find(|p| !p.exists()).unwrap()
}

/// Creates a new exhibit folder with the given document. `copyFrom` copies referenced media
/// from another folder (Save As, converted 0.3 projects).
async fn new_project(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let doc = b.get("doc").cloned().ok_or_else(|| anyhow!("no document"))?;
    let requested = util::s(&b, "dir");
    let dir = if requested.is_empty() { unique_dir(&documents_dir().join(util::safe_file_name(util::s(&doc, "title")))) } else { PathBuf::from(requested) };
    if dir.join(exhibit::DOC).exists() {
        fail!("{} already holds an exhibit; choose an empty folder", dir.display());
    }
    std::fs::create_dir_all(dir.join("assets"))?;
    let from = util::s(&b, "copyFrom");
    if !from.is_empty() {
        copy_assets(Path::new(from), &dir, &doc)?;
    }
    exhibit::save(&dir, &doc)?;
    let loaded = exhibit::load_folder(&dir)?;
    let summary = loaded.summary();
    activate(&core, loaded);
    Ok(Json(json!({ "doc": doc, "summary": summary })))
}

fn copy_assets(from: &Path, to: &Path, doc: &Value) -> anyhow::Result<()> {
    if let Some(assets) = doc.get("assets").and_then(Value::as_object) {
        for a in assets.values() {
            let rel = util::s(a, "path");
            let source = util::s(a, "source"); // converted projects name the old location
            let src = util::safe_join(from, if source.is_empty() { rel } else { source }).ok_or_else(|| anyhow!("unsafe path {rel}"))?;
            let dst = util::safe_join(to, rel).ok_or_else(|| anyhow!("unsafe path {rel}"))?;
            if util::s(a, "kind") == "web" {
                if let (Some(sp), Some(dp)) = (src.parent(), dst.parent()) {
                    copy_tree(sp, dp)?;
                }
                continue;
            }
            if src.exists() {
                std::fs::create_dir_all(dst.parent().unwrap())?;
                std::fs::copy(&src, &dst).with_context(|| format!("copy {}", src.display()))?;
            }
        }
    }
    Ok(())
}

fn copy_tree(from: &Path, to: &Path) -> anyhow::Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        if e.file_type()?.is_dir() {
            copy_tree(&e.path(), &to.join(e.file_name()))?;
        } else {
            std::fs::copy(e.path(), to.join(e.file_name()))?;
        }
    }
    Ok(())
}

async fn save(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let doc = b.get("doc").cloned().ok_or_else(|| anyhow!("no document"))?;
    let l = current(&core)?;
    let target = util::s(&b, "dir");
    if !target.is_empty() && Path::new(target) != l.dir {
        // Save As: a new folder with a copy of the media.
        let dir = PathBuf::from(target);
        if dir.join(exhibit::DOC).exists() {
            fail!("{} already holds an exhibit; choose an empty folder", dir.display());
        }
        std::fs::create_dir_all(dir.join("assets"))?;
        copy_assets(&l.dir, &dir, &doc)?;
        // Plug-in packages the exhibit carries.
        if l.dir.join("plugins").is_dir() {
            copy_tree(&l.dir.join("plugins"), &dir.join("plugins"))?;
        }
        exhibit::save(&dir, &doc)?;
        let loaded = exhibit::load_folder(&dir)?;
        let summary = loaded.summary();
        activate(&core, loaded);
        return Ok(Json(json!({ "summary": summary })));
    }
    if l.read_only {
        fail!("This exhibit is read-only (a template or an installed package). Use Save As to keep your own copy.");
    }
    let revision = exhibit::save(&l.dir, &doc)?;
    {
        let mut ex = core.exhibit.write();
        if let Some(cur) = ex.as_mut() {
            cur.doc = doc.clone();
            cur.revision = revision.clone();
        }
    }
    exhibit::add_recent(&core.data_dir, &l.dir, util::s(&doc, "title"));
    core.hw.configure(&core, &doc);
    core.cluster.exhibit_changed(&core);
    Ok(Json(json!({ "revision": revision })))
}

async fn autosave(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let l = current(&core)?;
    if !l.read_only {
        util::write_json(&exhibit::recovery_path(&l.dir), b.get("doc").unwrap_or(&Value::Null), false)?;
    }
    Ok(Json(json!({ "ok": true })))
}

async fn recovery(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let l = current(&core)?;
    let path = exhibit::recovery_path(&l.dir);
    if util::b(&b, "discard", false) {
        let _ = std::fs::remove_file(&path);
        return Ok(Json(json!({ "ok": true })));
    }
    Ok(Json(json!({ "doc": util::read_json(&path).ok() })))
}

async fn import_assets(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let l = current(&core)?;
    let mut out = Vec::new();
    for p in util::arr(&b, "paths") {
        let path = PathBuf::from(p.as_str().unwrap_or(""));
        match exhibit::import_asset(&l.dir, &path) {
            Ok(a) => out.push(a),
            Err(e) => out.push(json!({ "error": format!("{}: {e:#}", path.display()) })),
        }
    }
    Ok(Json(json!({ "assets": out })))
}

/// OpenLift Studio's results (a job folder or its job.json) as assets.
async fn import_openlift(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let l = current(&core)?;
    let job = PathBuf::from(util::s(&b, "path"));
    Ok(Json(exhibit::import_openlift(&l.dir, &job)?))
}

async fn upload(State(core): State<CoreRef>, q: Q, body: Bytes) -> ApiResult {
    let l = current(&core)?;
    let name = q.get("name").cloned().unwrap_or_else(|| "upload.bin".into());
    Ok(Json(exhibit::store_upload(&l.dir, &name, &body)?))
}

/// Writes a file the person chose in a save dialog (exported pages, documents): pages cannot write anywhere else.
async fn save_file(State(core): State<CoreRef>, q: Q, body: Bytes) -> ApiResult {
    let path = q.get("path").cloned().unwrap_or_default();
    if path.is_empty() || !crate::windows::chosen_for_saving(&path) {
        return Err(anyhow::anyhow!("choose where to save the file first").into());
    }
    tokio::fs::write(&path, &body).await.with_context(|| format!("could not write {path}"))?;
    core.note("info", format!("Saved {path}"));
    Ok(Json(json!({ "path": path, "size": body.len() })))
}

async fn export(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let l = current(&core)?;
    let doc = b.get("doc").cloned().unwrap_or(l.doc.clone());
    let out = util::s(&b, "out");
    let out = if out.is_empty() { documents_dir().join(format!("{}.oex", util::safe_file_name(util::s(&doc, "title")))) } else { PathBuf::from(out) };
    let core2 = core.clone();
    let info = tokio::task::spawn_blocking(move || exhibit::export_package(&l.dir, &doc, &out)).await??;
    core2.note("info", format!("Exported {}", util::s(&info, "path")));
    Ok(Json(info))
}

async fn recent(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(json!({ "recent": exhibit::recent(&core.data_dir), "documents": documents_dir() })))
}

/// Reads a 0.3 project (`project.oes.json`) so Studio can convert it.
async fn legacy(Json(b): Json<Value>) -> ApiResult {
    let path = PathBuf::from(util::s(&b, "path"));
    let file = if path.is_dir() { path.join("project.oes.json") } else { path.clone() };
    let doc = util::read_json(&file).context("not a 0.3 project")?;
    Ok(Json(json!({ "doc": doc, "dir": file.parent() })))
}

/// Copies a bundled example (served from /examples/<name>/) into a new folder and opens it.
async fn example(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let name = util::safe_file_name(util::s(&b, "name"));
    let files = crate::server::example_files(&name);
    if files.is_empty() {
        fail!("No example called {name}");
    }
    let dir = unique_dir(&documents_dir().join(&name));
    for (rel, data) in files {
        let path = util::safe_join(&dir, &rel).ok_or_else(|| anyhow!("bad path"))?;
        std::fs::create_dir_all(path.parent().unwrap())?;
        std::fs::write(path, data)?;
    }
    let mut loaded = exhibit::load_folder(&dir)?;
    loaded.read_only = false;
    let summary = loaded.summary();
    let doc = loaded.doc.clone();
    activate(&core, loaded);
    Ok(Json(json!({ "doc": doc, "summary": summary })))
}

// ---------------------------------------------------------------- session

async fn session(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(core.session.snapshot()))
}

/// Studio "Try it": run the document being edited (unsaved) in the session.
async fn session_load(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let doc = b.get("doc").cloned().ok_or_else(|| anyhow!("no document"))?;
    exhibit::check_doc(&doc)?;
    let keep = util::b(&b, "keep", false);
    {
        let mut ex = core.exhibit.write();
        match ex.as_mut() {
            Some(l) => l.doc = doc.clone(),
            None => fail!("Open or create an exhibit first"),
        }
    }
    core.session_load(&doc, keep);
    core.hw.configure(&core, &doc);
    core.broadcast(json!({ "t": "exhibit", "exhibit": doc, "site": core.site.read().profile }));
    Ok(Json(json!({ "ok": true })))
}

async fn session_event(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.dispatch(Event::from_json(&b));
    Ok(Json(json!({ "ok": true })))
}

async fn session_actions(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let actions = util::arr(&b, "actions").to_vec();
    if core.cluster.is_follower() {
        fail!("This computer follows another one: control the show from the main computer");
    }
    core.perform(&actions);
    Ok(Json(json!({ "ok": true })))
}
async fn live_get(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(json!({ "params": core.live.snapshot(), "controls": core.controls.status(), "now": core.now() })))
}

/// `{ set: { "<id>.<property>": value | null } }` from operator tools and other programs.
async fn live_params(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.live.set(&core, b.get("set").and_then(Value::as_object).cloned().unwrap_or_default());
    Ok(Json(json!({ "ok": true })))
}

async fn timecode_get(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(core.timecode.status(&core)))
}

/// The internal timecode: `{ op: "play" | "pause" | "toggle" | "stop" | "locate", at? }`.
async fn timecode_op(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.timecode.internal(&core, util::s(&b, "op"), b.get("at").and_then(Value::as_f64));
    Ok(Json(core.timecode.status(&core)))
}

/// LTC decoded by a page: `{ tc, at, fps, df }` (position in seconds at show time `at`).
async fn timecode_ltc(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.timecode.ltc(&core, util::f(&b, "tc", f64::NAN), util::f(&b, "at", f64::NAN), util::f(&b, "fps", 25.0), util::b(&b, "df", false));
    Ok(Json(json!({ "ok": true })))
}

/// Studio sends compositions and control mappings as they are edited (no session restart).
async fn live_model(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.live.set_model(crate::live::Model::from_doc(&b));
    Ok(Json(json!({ "ok": true })))
}

/// Mixer and other actions with a value, from any computer (followers pass them to the leader).
async fn live_act(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.perform_event(util::arr(&b, "actions"), Event::new("api", util::s(&b, "source"), "", b.get("value").cloned().unwrap_or(Value::Null)));
    Ok(Json(json!({ "ok": true })))
}

async fn session_reset(State(core): State<CoreRef>) -> ApiResult {
    core.reset_visit(false);
    Ok(Json(json!({ "ok": true })))
}

/// Stores a visitor picture (drawing, snapshot) and returns its address for galleries.
async fn session_upload(State(core): State<CoreRef>, q: Q, body: Bytes) -> ApiResult {
    if body.len() > 32 << 20 {
        fail!("picture too large");
    }
    let ext = match q.get("type").map(String::as_str) {
        Some("image/jpeg") => "jpg",
        Some("image/webp") => "webp",
        _ => "png",
    };
    let dir = core.data_dir.join("media");
    std::fs::create_dir_all(&dir)?;
    let name = format!("{}-{}.{ext}", util::unix_ms(), util::random_id(6));
    std::fs::write(dir.join(&name), &body)?;
    // Keep the newest 2000 visitor files.
    if let Ok(rd) = std::fs::read_dir(&dir) {
        let mut files: Vec<_> = rd.flatten().map(|e| e.path()).collect();
        if files.len() > 2000 {
            files.sort();
            for f in &files[..files.len() - 2000] {
                let _ = std::fs::remove_file(f);
            }
        }
    }
    Ok(Json(json!({ "url": format!("/media/{name}") })))
}

// ---------------------------------------------------------------- site and windows

async fn site_get(State(core): State<CoreRef>) -> ApiResult {
    let doc = core.exhibit.read().as_ref().map(|l| l.doc.clone()).unwrap_or(Value::Null);
    let site = core.site.read();
    Ok(Json(json!({
        "profile": site.profile, "node": site.node,
        "installation": site::effective_installation(&doc, &site.profile),
        "monitors": crate::windows::monitors(&core),
        "windows": crate::windows::plan_summary(&core),
    })))
}

async fn site_output(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let id = util::s(&b, "id").to_string();
    let patch = b.get("patch").cloned().unwrap_or(Value::Null);
    let rebuild = patch.get("display").is_some() || patch.get("node").is_some() || patch.get("resolution").is_some() || patch.get("rotation").is_some();
    crate::cluster::apply_site_change(&core, json!({ "id": id, "patch": patch }), rebuild).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn site_profile(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let profile = b.get("profile").cloned().ok_or_else(|| anyhow!("no profile"))?;
    crate::cluster::apply_site_change(&core, json!({ "profile": profile }), true).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn site_node(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    {
        let mut site = core.site.write();
        for key in ["node", "name", "role", "leader", "clusterKey"] {
            if let Some(v) = b.get(key) {
                site.node[key] = v.clone();
            }
        }
        site.save_node()?;
    }
    core.cluster.node_changed(&core);
    crate::windows::rebuild(&core);
    core.broadcast(crate::server::hello(&core));
    Ok(Json(json!({ "ok": true })))
}

async fn runner_open(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let path = PathBuf::from(util::s(&b, "path"));
    let loaded = open_path(&core, &path)?;
    let summary = loaded.summary();
    activate(&core, loaded);
    let _ = util::write_json(&core.data_dir.join("last.json"), &json!({ "path": path }), false);
    Ok(Json(summary))
}

async fn installed(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(json!({ "installed": exhibit::installed(&core.data_dir), "recent": exhibit::recent(&core.data_dir) })))
}

async fn rollback(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let loaded = exhibit::rollback(&core.data_dir, util::s(&b, "id"))?;
    let summary = loaded.summary();
    activate(&core, loaded);
    Ok(Json(summary))
}

async fn autostart(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let enabled = util::b(&b, "enabled", true);
    let path = util::s(&b, "path").to_string();
    Ok(Json(crate::windows::set_autostart(&core, enabled, &path, util::b(&b, "kiosk", true))?))
}

async fn quit(State(core): State<CoreRef>) -> ApiResult {
    core.hw.disarm_all(&core).await;
    if let Some(app) = core.app.get() {
        app.exit(0);
    } else {
        std::process::exit(0);
    }
    Ok(Json(json!({ "ok": true })))
}

/// Studio: starts a Runner process for the saved exhibit on this computer.
async fn runner_launch(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let l = current(&core)?;
    let exe = std::env::var_os("APPIMAGE").map(PathBuf::from).map(Ok).unwrap_or_else(std::env::current_exe)?;
    let mut cmd = std::process::Command::new(&exe);
    cmd.arg("run").arg(&l.dir).arg("--data").arg(&core.data_dir);
    if util::b(&b, "kiosk", false) {
        cmd.arg("--kiosk");
    }
    let child = cmd.spawn().map_err(|e| anyhow!("Cannot start the Runner ({}): {e}", exe.display()))?;
    core.note("info", format!("Started a Runner for '{}'", l.title()));
    Ok(Json(json!({ "ok": true, "pid": child.id() })))
}
async fn rebuild_windows(State(core): State<CoreRef>) -> ApiResult {
    crate::windows::rebuild(&core);
    Ok(Json(json!({ "ok": true })))
}

/// Commands for every window: identify displays, show patterns, open setup.
async fn show_windows(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    if core.app.get().is_none() {
        fail!("Output windows need the desktop app (this core runs headless)");
    }
    core.displays.store(util::b(&b, "on", true), std::sync::atomic::Ordering::Relaxed);
    crate::windows::rebuild(&core);
    core.broadcast(crate::server::hello(&core));
    Ok(Json(json!({ "ok": true, "windows": crate::windows::plan_summary(&core) })))
}
/// Opens one of our pages in a new app window (window.open does nothing inside the app).
async fn open_window(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let width = b.get("width").and_then(Value::as_f64).unwrap_or(1280.0);
    let height = b.get("height").and_then(Value::as_f64).unwrap_or(800.0);
    crate::windows::open_page(&core, util::s(&b, "url"), util::s(&b, "title"), width, height, util::s(&b, "label"))?;
    Ok(Json(json!({ "ok": true })))
}

/// Keeps a printable page (page markers, cards) so an app window can open and print it; pages
/// older than a day are removed.
async fn print_page(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let dir = core.data_dir.join("print");
    std::fs::create_dir_all(&dir)?;
    for e in std::fs::read_dir(&dir)?.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).map(|t| t.elapsed().unwrap_or_default().as_secs() > 86_400).unwrap_or(false);
        if old {
            let _ = std::fs::remove_file(e.path());
        }
    }
    let name = format!("page-{}.html", util::random_id(8));
    std::fs::write(dir.join(&name), util::s(&b, "html"))?;
    Ok(Json(json!({ "url": format!("/print/{name}") })))
}

async fn print_file(State(core): State<CoreRef>, axum::extract::Path(file): axum::extract::Path<String>, req: axum::extract::Request) -> axum::response::Response {
    match util::safe_join(&core.data_dir.join("print"), &file) {
        Some(path) => crate::server::serve_path(path, req).await,
        None => (axum::http::StatusCode::BAD_REQUEST, "bad path").into_response(),
    }
}

/// Opens a web address in the system's browser.
async fn open_external(Json(b): Json<Value>) -> ApiResult {
    crate::windows::open_external(util::s(&b, "url"))?;
    Ok(Json(json!({ "ok": true })))
}

async fn window_command(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let mut msg = b.clone();
    msg["t"] = json!("cmd");
    core.broadcast(msg.clone());
    core.cluster.relay(&core, msg);
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- operator

async fn operator(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(json!({ "set": site::operator_password_set(&core.data_dir) })))
}

async fn operator_set(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    if site::operator_password_set(&core.data_dir) && !site::check_operator_password(&core.data_dir, util::s(&b, "old")) {
        return Err(crate::server::forbidden("The current password is wrong"));
    }
    site::set_operator_password(&core.data_dir, util::s(&b, "password"))?;
    Ok(Json(json!({ "ok": true })))
}

async fn operator_check(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    // Without a password the first operator chooses one (the panel asks).
    let ok = !site::operator_password_set(&core.data_dir) || site::check_operator_password(&core.data_dir, util::s(&b, "password"));
    if !ok {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    }
    Ok(Json(json!({ "ok": ok })))
}

// ---------------------------------------------------------------- dialogs and log

async fn dialog(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let paths = crate::windows::dialog(&core, b).await?;
    Ok(Json(json!({ "paths": paths })))
}

async fn log(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(json!({ "log": core.log.lock().clone() })))
}
