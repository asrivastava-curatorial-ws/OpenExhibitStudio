//! Native windows: the Studio window, one borderless output window per monitor on a Runner,
//! native file dialogs, starting at login and external applications.

use crate::core::{CoreRef, Mode};
use crate::{server, site, util};
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use tauri::{Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

/// Pages in our own windows learn that they run inside the app (window.open, downloads and
/// links to other sites go through the core there; see `openWindow` in src/shared/api.ts).
const SHELL_SCRIPT: &str = "window.__OEX_SHELL__ = true;";

/// Monitors of this computer as the operating system reports them.
pub fn monitors(core: &CoreRef) -> Vec<Value> {
    // OPENEXHIBIT_FAKE_MONITORS="1920x1080,1920x1080" pretends monitors side by side (tests, or
    // trying a multi-projector layout on a single screen).
    if std::env::var("OPENEXHIBIT_FAKE_MONITORS").map(|v| !v.is_empty()).unwrap_or(false) {
        return fake_monitors();
    }
    let Some(app) = core.app.get() else { return fake_monitors() };
    let primary = app.primary_monitor().ok().flatten().map(|m| (m.position().x, m.position().y));
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let (p, s) = (m.position(), m.size());
            json!({
                "index": i, "name": m.name().cloned().unwrap_or_else(|| format!("Display {}", i + 1)),
                "x": p.x, "y": p.y, "width": s.width, "height": s.height, "scale": m.scale_factor(),
                "primary": primary == Some((p.x, p.y)),
            })
        })
        .collect()
}

/// Headless testing: pretend monitors from OPENEXHIBIT_FAKE_MONITORS="1920x1080,1920x1080".
fn fake_monitors() -> Vec<Value> {
    let spec = std::env::var("OPENEXHIBIT_FAKE_MONITORS").unwrap_or_default();
    let mut x = 0;
    spec.split(',')
        .filter_map(|m| m.split_once('x'))
        .enumerate()
        .map(|(i, (w, h))| {
            let (w, h) = (w.parse::<i64>().unwrap_or(1920), h.parse::<i64>().unwrap_or(1080));
            let v = json!({ "index": i, "name": format!("FAKE-{}", i + 1), "x": x, "y": 0, "width": w, "height": h, "scale": 1.0, "primary": i == 0 });
            x += w;
            v
        })
        .collect()
}

/// Which window shows which outputs on this computer.
pub fn plan(core: &CoreRef) -> Vec<Value> {
    let doc = match core.exhibit.read().as_ref() {
        Some(l) => l.doc.clone(),
        None => return vec![],
    };
    let site_state = core.site.read();
    let inst = site::effective_installation(&doc, &site_state.profile);
    let outputs = site::outputs_for_node(&inst, &site_state.node_id());
    drop(site_state);
    let mons = monitors(core);
    let mut windows: Vec<Value> = Vec::new();
    let mut unbound = Vec::new();
    for o in outputs {
        // An external application owns this display: no window of ours covers it.
        if o.pointer("/source/type").and_then(Value::as_str) == Some("app") {
            continue;
        }
        let d = o.get("display").cloned().unwrap_or(json!({}));
        let by_name = mons.iter().find(|m| !util::s(&d, "monitor").is_empty() && util::s(m, "name") == util::s(&d, "monitor"));
        let index = d.get("index").and_then(Value::as_i64).unwrap_or(-1);
        let mon = by_name.or_else(|| if index >= 0 { mons.get(index as usize) } else { None });
        match mon {
            Some(m) => {
                let label = format!("out-{}", m["index"]);
                if let Some(w) = windows.iter_mut().find(|w| w["label"] == label) {
                    w["outputs"].as_array_mut().unwrap().push(json!(util::s(&o, "id")));
                } else {
                    windows.push(json!({
                        "label": label, "monitor": m, "outputs": [util::s(&o, "id")],
                        "x": m["x"], "y": m["y"], "width": m["width"], "height": m["height"], "bound": true,
                    }));
                }
            }
            None => unbound.push(o),
        }
    }
    for o in unbound {
        let res = o.get("resolution").and_then(Value::as_array).cloned().unwrap_or_default();
        let (w, h) = (res.first().and_then(Value::as_f64).unwrap_or(1280.0), res.get(1).and_then(Value::as_f64).unwrap_or(720.0));
        let scale = (960.0 / w).min(540.0 / h).min(1.0);
        windows.push(json!({
            "label": format!("out-{}", util::safe_file_name(util::s(&o, "id"))), "monitor": null, "outputs": [util::s(&o, "id")],
            "x": 60 + windows.len() * 40, "y": 60 + windows.len() * 40, "width": (w * scale).round(), "height": (h * scale).round(), "bound": false,
            "title": format!("{} — not assigned to a display", util::s(&o, "name")),
        }));
    }
    windows
}

pub fn plan_summary(core: &CoreRef) -> Value {
    Value::Array(plan(core))
}

/// Creates, moves or closes output windows to match the plan.
pub fn rebuild(core: &CoreRef) {
    let Some(app) = core.app.get().cloned() else { return };
    sync_app_outputs(core);
    let plan = if core.displays_on() { plan(core) } else { vec![] };
    let core = core.clone();
    tauri::async_runtime::spawn(async move {
        let wanted: Vec<String> = plan.iter().map(|w| util::s(w, "label").to_string()).collect();
        for (label, win) in app.webview_windows() {
            if label.starts_with("out-") && !wanted.contains(&label) {
                let _ = win.destroy();
            }
        }
        let has_exhibit = core.exhibit.read().is_some();
        for w in &plan {
            let label = util::s(w, "label").to_string();
            let (x, y) = (w["x"].as_i64().unwrap_or(0) as i32, w["y"].as_i64().unwrap_or(0) as i32);
            let (width, height) = (w["width"].as_f64().unwrap_or(1280.0) as u32, w["height"].as_f64().unwrap_or(720.0) as u32);
            let bound = util::b(w, "bound", false);
            if let Some(existing) = app.get_webview_window(&label) {
                let _ = existing.set_position(PhysicalPosition::new(x, y));
                let _ = existing.set_size(PhysicalSize::new(width, height));
                continue;
            }
            let url = server::admin_url(&core, &format!("/runner.html?w={}", label));
            let title = if bound { format!("OpenExhibit output {}", label.trim_start_matches("out-")) } else { util::s(w, "title").to_string() };
            let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(url.parse().unwrap()))
                .title(title)
                .decorations(!bound)
                .resizable(!bound)
                .always_on_top(bound && core.kiosk)
                .skip_taskbar(bound && core.kiosk)
                .disable_drag_drop_handler()
                .initialization_script(SHELL_SCRIPT)
                .visible(true);
            match builder.build() {
                Ok(win) => {
                    let _ = win.set_position(PhysicalPosition::new(x, y));
                    let _ = win.set_size(PhysicalSize::new(width, height));
                    allow_media(&win);
                }
                Err(e) => core.note("error", format!("Cannot open window {label}: {e}")),
            }
        }
        // The home window is shown when there is nothing to play, or outside kiosk mode on request.
        if !has_exhibit && core.mode == Mode::Runner {
            open_home(&core);
        }
        core.broadcast(json!({ "t": "cmd", "cmd": "layout" }));
    });
}

pub fn open_home(core: &CoreRef) {
    let Some(app) = core.app.get() else { return };
    if let Some(w) = app.get_webview_window("home") {
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let url = server::admin_url(core, "/runner.html?w=home");
    if let Ok(win) = WebviewWindowBuilder::new(app, "home", WebviewUrl::External(url.parse().unwrap())).title("OpenExhibit Runner").inner_size(1100.0, 760.0).disable_drag_drop_handler().initialization_script(SHELL_SCRIPT).build() {
        allow_media(&win);
    }
}

/// Opens one of our own pages (a path such as `/board?view=qa`) in a new app window, or brings
/// the window with that label to the front.
pub fn open_page(core: &CoreRef, path: &str, title: &str, width: f64, height: f64, label: &str) -> Result<()> {
    anyhow::ensure!(path.starts_with('/') && !path.starts_with("//"), "only pages of this computer can be opened");
    let app = core.app.get().ok_or_else(|| anyhow!("windows are only available in the OpenExhibit app"))?;
    let label = if label.is_empty() {
        format!("page-{}", util::random_id(6))
    } else {
        label.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect()
    };
    if label == "home" {
        open_home(core);
        return Ok(());
    }
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    let url = server::admin_url(core, path);
    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url.parse()?))
        .title(if title.is_empty() { "OpenExhibit" } else { title })
        .inner_size(width.clamp(320.0, 4000.0), height.clamp(240.0, 3000.0))
        .disable_drag_drop_handler()
        .initialization_script(SHELL_SCRIPT)
        .build()?;
    allow_media(&win);
    Ok(())
}

/// Opens a web address (help pages, documentation) in the system's browser.
pub fn open_external(url: &str) -> Result<()> {
    anyhow::ensure!((url.starts_with("https://") || url.starts_with("http://")) && !url.chars().any(|c| c.is_whitespace() || c == '"'), "not a web address");
    #[cfg(target_os = "windows")]
    let status = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(url).spawn();
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let status = std::process::Command::new("xdg-open").arg(url).spawn();
    status.map(|_| ()).map_err(|e| anyhow!("cannot open a browser: {e}"))
}

pub fn open_studio(core: &CoreRef) -> Result<()> {
    let app = core.app.get().ok_or_else(|| anyhow!("no app"))?;
    let url = server::admin_url(core, "/studio.html");
    let win = WebviewWindowBuilder::new(app, "studio", WebviewUrl::External(url.parse()?))
        .title("OpenExhibit Studio")
        .inner_size(1480.0, 920.0)
        .min_inner_size(1000.0, 640.0)
        .maximized(true)
        .disable_drag_drop_handler()
        .initialization_script(SHELL_SCRIPT)
        .build()?;
    allow_media(&win);
    Ok(())
}

/// Cameras (green screen, motion sensing, calibration) and media work without prompts on our own pages.
fn allow_media(win: &tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    {
        let _ = win.with_webview(|wv| {
            use webkit2gtk::{PermissionRequestExt, SettingsExt, WebViewExt};
            let view = wv.inner();
            if let Some(settings) = WebViewExt::settings(&view) {
                settings.set_enable_media_stream(true);
                settings.set_enable_mediasource(true);
                settings.set_enable_webgl(true);
                settings.set_media_playback_requires_user_gesture(false);
                settings.set_enable_webaudio(true);
            }
            view.connect_permission_request(|_, req| {
                req.allow();
                true
            });
        });
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = win;
    }
}

/// Native file dialogs (only inside the app; the browser test harness passes paths directly).
/// Files the person chose in a save dialog lately: pages may write those (and only those).
static CHOSEN: std::sync::Mutex<Vec<(String, std::time::Instant)>> = std::sync::Mutex::new(Vec::new());

/// Whether `path` came from a save dialog in the last ten minutes.
pub fn chosen_for_saving(path: &str) -> bool {
    let mut list = CHOSEN.lock().unwrap_or_else(|e| e.into_inner());
    list.retain(|(_, at)| at.elapsed() < std::time::Duration::from_secs(600));
    list.iter().any(|(p, _)| p == path)
}

fn remember_chosen(paths: &[String]) {
    let mut list = CHOSEN.lock().unwrap_or_else(|e| e.into_inner());
    for p in paths {
        list.push((p.clone(), std::time::Instant::now()));
    }
    if list.len() > 64 {
        let n = list.len() - 64;
        list.drain(..n);
    }
}

pub async fn dialog(core: &CoreRef, req: Value) -> Result<Vec<String>> {
    let save = util::s(&req, "kind") == "save";
    let paths = pick(core, req).await?;
    if save {
        remember_chosen(&paths);
    }
    Ok(paths)
}

async fn pick(core: &CoreRef, req: Value) -> Result<Vec<String>> {
    use tauri_plugin_dialog::DialogExt;
    let app = core.app.get().cloned().ok_or_else(|| anyhow!("File dialogs are only available in the OpenExhibit app"))?;
    let kind = util::s(&req, "kind").to_string();
    tokio::task::spawn_blocking(move || {
        let mut d = app.dialog().file();
        if !util::s(&req, "title").is_empty() {
            d = d.set_title(util::s(&req, "title"));
        }
        for f in util::arr(&req, "filters") {
            let exts: Vec<String> = util::arr(f, "ext").iter().filter_map(|e| e.as_str().map(str::to_string)).collect();
            let refs: Vec<&str> = exts.iter().map(String::as_str).collect();
            d = d.add_filter(util::s(f, "name"), &refs);
        }
        if !util::s(&req, "name").is_empty() {
            d = d.set_file_name(util::s(&req, "name"));
        }
        let to_paths = |v: Vec<tauri_plugin_dialog::FilePath>| v.into_iter().filter_map(|p| p.into_path().ok()).map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>();
        Ok(match kind.as_str() {
            "folder" => d.blocking_pick_folder().map(|p| to_paths(vec![p])).unwrap_or_default(),
            "save" => d.blocking_save_file().map(|p| to_paths(vec![p])).unwrap_or_default(),
            _ if util::b(&req, "multiple", false) => d.blocking_pick_files().map(to_paths).unwrap_or_default(),
            _ => d.blocking_pick_file().map(|p| to_paths(vec![p])).unwrap_or_default(),
        })
    })
    .await?
}

/// Command that starts this Runner (the AppImage when running from one).
fn self_command() -> String {
    std::env::var("APPIMAGE").ok().filter(|p| !p.is_empty()).unwrap_or_else(|| std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|_| "openexhibit".into()))
}

/// Starts the Runner with an exhibit when this user logs in (or stops doing so).
pub fn set_autostart(core: &CoreRef, enabled: bool, exhibit: &str, kiosk: bool) -> Result<Value> {
    let exe = self_command();
    let data = if core.data_dir != crate::core::default_data_dir() { format!(" --data \"{}\"", core.data_dir.display()) } else { String::new() };
    let args = format!("run \"{}\"{}{}", exhibit, if kiosk { " --kiosk" } else { "" }, data);
    #[cfg(target_os = "windows")]
    {
        let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        let status = if enabled {
            std::process::Command::new("reg").args(["add", key, "/v", "OpenExhibit Runner", "/t", "REG_SZ", "/d", &format!("\"{exe}\" {args}"), "/f"]).status()?
        } else {
            std::process::Command::new("reg").args(["delete", key, "/v", "OpenExhibit Runner", "/f"]).status()?
        };
        anyhow::ensure!(status.success() || !enabled, "Windows did not accept the start-up entry");
        let _ = core;
        return Ok(json!({ "enabled": enabled, "where": key }));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let dir = dirs::config_dir().ok_or_else(|| anyhow!("no config folder"))?.join("autostart");
        let file = dir.join("openexhibit-runner.desktop");
        if enabled {
            std::fs::create_dir_all(&dir)?;
            let entry = format!("[Desktop Entry]\nType=Application\nName=OpenExhibit Runner\nComment=Plays {exhibit}\nExec=\"{exe}\" {args}\nX-GNOME-Autostart-enabled=true\nX-KDE-autostart-after=panel\nTerminal=false\n");
            std::fs::write(&file, entry)?;
        } else {
            let _ = std::fs::remove_file(&file);
        }
        core.note("info", if enabled { format!("This exhibit now starts at login ({})", file.display()) } else { "Start at login switched off".into() });
        Ok(json!({ "enabled": enabled, "where": file }))
    }
}

/// Starts an external application declared as an app plug-in (Godot, Unity or any program),
/// unless it is still running from an earlier start.
pub fn launch_app(core: &CoreRef, app: &Value) {
    start_app(core, util::s(app, "id"), app, &[]);
}

/// Starts `app` under `key` (an app id, or `out:<output id>` for an output that shows an app).
fn start_app(core: &CoreRef, key: &str, app: &Value, env: &[(&str, String)]) {
    let command = util::s(app, "command").to_string();
    if command.is_empty() {
        core.note("warn", format!("App {} has no command", util::s(app, "name")));
        return;
    }
    let mut running = core.apps.lock();
    if let Some(child) = running.get_mut(key) {
        if matches!(child.try_wait(), Ok(None)) {
            return;
        }
        running.remove(key);
    }
    let args: Vec<String> = util::arr(app, "args").iter().filter_map(|a| a.as_str().map(|s| s.replace("{port}", &core.port().to_string()))).collect();
    let dir = core.exhibit.read().as_ref().map(|l| l.dir.clone());
    // A relative path with a folder in it (games/quiz.x86_64) is inside the exhibit folder.
    let program = match &dir {
        Some(d) if std::path::Path::new(&command).is_relative() && (command.contains('/') || command.contains('\\')) => d.join(&command).to_string_lossy().to_string(),
        _ => command.clone(),
    };
    let mut cmd = std::process::Command::new(&program);
    cmd.args(&args).env("OPENEXHIBIT_URL", core.base_url()).env("OPENEXHIBIT_TOKEN", &core.token);
    for (k, v) in env {
        cmd.env(k, v);
    }
    if let Some(d) = dir {
        cmd.current_dir(d);
    }
    match cmd.spawn() {
        Ok(child) => {
            core.note("info", format!("Started {} (process {})", util::s(app, "name"), child.id()));
            running.insert(key.to_string(), child);
        }
        Err(e) => core.note("error", format!("Cannot start {command}: {e}")),
    }
}

/// Outputs of this computer that show an external app: the app is started with the display's
/// rectangle (OPENEXHIBIT_DISPLAY=x,y,width,height) while outputs are shown, and stopped after.
fn sync_app_outputs(core: &CoreRef) {
    let mut wanted: Vec<(String, Value, Vec<(&'static str, String)>)> = Vec::new();
    if core.displays_on() {
        if let Some(doc) = core.exhibit.read().as_ref().map(|l| l.doc.clone()) {
            let site_state = core.site.read();
            let inst = site::effective_installation(&doc, &site_state.profile);
            let outputs = site::outputs_for_node(&inst, &site_state.node_id());
            drop(site_state);
            let mons = monitors(core);
            for o in outputs {
                if o.pointer("/source/type").and_then(Value::as_str) != Some("app") {
                    continue;
                }
                let app_id = o.pointer("/source/app").and_then(Value::as_str).unwrap_or("");
                let Some(app) = util::arr(&doc, "plugins").iter().find(|p| util::s(p, "id") == app_id).cloned() else {
                    core.note("warn", format!("Output {} shows an app that is not in the exhibit", util::s(&o, "name")));
                    continue;
                };
                let d = o.get("display").cloned().unwrap_or(json!({}));
                let index = d.get("index").and_then(Value::as_i64).unwrap_or(-1);
                let mon = mons.iter().find(|m| !util::s(&d, "monitor").is_empty() && util::s(m, "name") == util::s(&d, "monitor")).or_else(|| if index >= 0 { mons.get(index as usize) } else { None });
                let mut rect = mon.map(|m| [m["x"].as_i64().unwrap_or(0), m["y"].as_i64().unwrap_or(0), m["width"].as_i64().unwrap_or(1920), m["height"].as_i64().unwrap_or(1080)]).unwrap_or([0, 0, 1920, 1080]);
                let region: Vec<i64> = util::arr(&d, "region").iter().filter_map(Value::as_i64).collect();
                if region.len() == 4 {
                    rect = [rect[0] + region[0], rect[1] + region[1], region[2], region[3]];
                }
                let env = vec![
                    ("OPENEXHIBIT_OUTPUT", util::s(&o, "id").to_string()),
                    ("OPENEXHIBIT_DISPLAY", format!("{},{},{},{}", rect[0], rect[1], rect[2], rect[3])),
                ];
                wanted.push((format!("out:{}", util::s(&o, "id")), app, env));
            }
        }
    }
    let keys: Vec<String> = wanted.iter().map(|w| w.0.clone()).collect();
    {
        let mut running = core.apps.lock();
        let stale: Vec<String> = running.keys().filter(|k| k.starts_with("out:") && !keys.contains(k)).cloned().collect();
        for k in stale {
            if let Some(mut child) = running.remove(&k) {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
    for (key, app, env) in wanted {
        start_app(core, &key, &app, &env);
    }
}

/// Stops every app this computer started (on exit).
pub fn stop_apps(core: &CoreRef) {
    for (_, mut child) in core.apps.lock().drain() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Creates the windows for the chosen mode once the app is ready.
pub fn startup(core: &CoreRef) {
    match core.mode {
        Mode::Studio => {
            if let Err(e) = open_studio(core) {
                core.note("error", format!("Cannot open Studio: {e}"));
            }
        }
        Mode::Runner => rebuild(core),
        Mode::Serve => {}
    }
}
