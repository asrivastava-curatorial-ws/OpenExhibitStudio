//! OpenExhibit Studio: one program with three modes.
//!
//! * `openexhibit` (or `openexhibit studio [folder]`) — author exhibits;
//! * `openexhibit run [exhibit] [--kiosk]` — play an exhibit on this computer's displays;
//! * `openexhibit serve [exhibit]` — services only, no windows (testing, a display-less leader).

/// `bail!` for HTTP handlers: returns an `ApiError` (HTTP 400) with the message.
macro_rules! fail {
    ($($t:tt)*) => {
        return Err(anyhow::anyhow!($($t)*).into())
    };
}

pub mod api;
pub mod audience;
pub mod booth;
pub mod bridges;
pub mod cluster;
pub mod calib;
pub mod circuits;
pub mod data;
pub mod control;
pub mod cues;
pub mod motion;
pub mod ar;
pub mod passport;
pub mod expeyes;
pub mod fivedx;
pub mod film;
pub mod openmedia;
pub mod simpacks;
pub mod hapwriter;
pub mod hub;
pub mod lighting;
pub mod mpcdi;
pub mod palette;
pub mod plugins;
pub mod remote;
pub mod tempo;
pub mod timecode;
mod video;
pub mod core;
pub mod exhibit;
pub mod hardware;
pub mod live;
pub mod server;
pub mod session;
pub mod site;
pub mod util;
pub mod windows;

use crate::core::{Core, CoreRef, Mode, Options};
use std::path::PathBuf;

const HELP: &str = "OpenExhibit Studio
  openexhibit                         start Studio
  openexhibit studio [FOLDER]         start Studio with an exhibit folder
  openexhibit run [EXHIBIT] [--kiosk] play an exhibit (folder or .oex) on this computer
  openexhibit FILE.oex                same as run
  openexhibit serve [EXHIBIT]         services only, no windows
Options:
  --kiosk          full-screen outputs, no way out without the operator password (F10)
  --node ID        which computer of the installation this is (default: from Setup)
  --setup          open the Runner's setup screens on start
  --port N         HTTP port (default 8790; the next free port is used if taken)
  --bind ADDRESS   listen address (default 0.0.0.0: phones and other computers can connect)
  --data FOLDER    data folder (default: the user's data folder/OpenExhibit)
  --version        print the version";

pub fn parse_args(args: &[String]) -> Result<Options, String> {
    let mut o = Options { mode: Mode::Studio, exhibit: None, kiosk: false, port: 8790, bind: "0.0.0.0".into(), data_dir: None, node: None, setup: false };
    let mut i = 0;
    let mut mode_set = false;
    while i < args.len() {
        let a = args[i].as_str();
        let mut value = || -> Result<String, String> {
            i += 1;
            args.get(i).cloned().ok_or_else(|| format!("{a} needs a value"))
        };
        match a {
            "studio" if !mode_set => { o.mode = Mode::Studio; mode_set = true; }
            "run" | "player" if !mode_set => { o.mode = Mode::Runner; mode_set = true; }
            "serve" if !mode_set => { o.mode = Mode::Serve; mode_set = true; }
            "--kiosk" => o.kiosk = true,
            "--setup" => o.setup = true,
            "--port" => o.port = value()?.parse().map_err(|_| "--port needs a number".to_string())?,
            "--bind" => o.bind = value()?,
            "--data" => o.data_dir = Some(PathBuf::from(value()?)),
            "--node" => o.node = Some(value()?),
            "--version" | "-V" => return Err(format!("OpenExhibit Studio {}", env!("CARGO_PKG_VERSION"))),
            "--help" | "-h" => return Err(HELP.into()),
            s if s.starts_with("--") => return Err(format!("unknown option {s}\n\n{HELP}")),
            path => {
                let p = PathBuf::from(path);
                if !mode_set && p.extension().map(|e| e.eq_ignore_ascii_case("oex")).unwrap_or(false) {
                    o.mode = Mode::Runner;
                    mode_set = true;
                }
                o.exhibit = Some(p);
            }
        }
        i += 1;
    }
    Ok(o)
}

/// Opens the exhibit named on the command line, or (Runner) the last one played.
fn open_initial(core: &CoreRef, opts: &Options) {
    let path = opts.exhibit.clone().or_else(|| {
        if core.mode == Mode::Studio {
            return None;
        }
        util::read_json(&core.data_dir.join("last.json")).ok().map(|v| PathBuf::from(util::s(&v, "path")))
    });
    if let Some(path) = path {
        match api::open_path(core, &path) {
            Ok(loaded) => {
                if core.mode != Mode::Studio {
                    let _ = util::write_json(&core.data_dir.join("last.json"), &serde_json::json!({ "path": path }), false);
                }
                api::activate(core, loaded);
            }
            Err(e) => core.note("error", format!("Cannot open {}: {e:#}", path.display())),
        }
    }
}

/// Ctrl+C, or a service manager stopping the process (SIGTERM).
async fn stop_signal() {
    #[cfg(unix)]
    {
        let mut term = match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(s) => s,
            Err(_) => {
                let _ = tokio::signal::ctrl_c().await;
                return;
            }
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

/// Release builds on Windows are window programs without a console; when started from a terminal
/// (`openexhibit serve`, `--help`, `--version`), their messages go to that terminal.
#[cfg(windows)]
fn attach_parent_console() {
    #[link(name = "kernel32")]
    extern "system" {
        fn AttachConsole(process_id: u32) -> i32;
    }
    const ATTACH_PARENT_PROCESS: u32 = u32::MAX;
    // Fails harmlessly when there is no parent console or one is attached already.
    unsafe {
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

pub fn run() {
    #[cfg(windows)]
    attach_parent_console();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let opts = match parse_args(&args) {
        Ok(o) => o,
        Err(msg) => {
            println!("{msg}");
            return;
        }
    };
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().thread_name("openexhibit").build().expect("tokio runtime");
    let core = match Core::new(&opts) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("OpenExhibit cannot start: {e:#}");
            std::process::exit(1);
        }
    };
    let port = runtime.block_on(async {
        let port = server::start(core.clone()).await?;
        core.start_session_services();
        audience::start(&core);
        booth::start(&core);
        hardware::start(&core);
        cluster::init(&core);
        live::start(&core);
        control::start(&core);
        lighting::start(&core);
        timecode::start(&core);
        tempo::start(&core);
        cues::start(&core);
        motion::start(&core);
        anyhow::Ok(port)
    });
    let port = match port {
        Ok(p) => p,
        Err(e) => {
            eprintln!("OpenExhibit cannot start its local server: {e:#}");
            std::process::exit(1);
        }
    };
    println!("OpenExhibit {} {} on port {port} (data: {})", core.version, core.mode.name(), core.data_dir.display());
    {
        let _guard = runtime.enter();
        open_initial(&core, &opts);
    }
    if core.mode == Mode::Serve {
        println!("Admin link: {}", server::admin_url(&core, if opts.exhibit.is_some() { "/runner.html?w=home" } else { "/studio.html" }));
        runtime.block_on(async {
            stop_signal().await;
            windows::stop_apps(&core);
            core.hw.disarm_all(&core).await;
        });
        return;
    }
    tauri::async_runtime::set(runtime.handle().clone());
    let setup_core = core.clone();
    let exit_core = core.clone();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let _ = setup_core.app.set(app.handle().clone());
            windows::startup(&setup_core);
            Ok(())
        })
        .build(tauri::generate_context!());
    let app = match app {
        Ok(a) => a,
        Err(e) => {
            eprintln!("OpenExhibit cannot open its windows: {e}");
            std::process::exit(1);
        }
    };
    app.run(move |_handle, event| {
        if let tauri::RunEvent::ExitRequested { .. } = event {
            let c = exit_core.clone();
            crate::windows::stop_apps(&c);
            tauri::async_runtime::block_on(async move { c.hw.disarm_all(&c).await });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments() {
        let o = parse_args(&["run".into(), "x.oex".into(), "--kiosk".into(), "--port".into(), "9000".into()]).unwrap();
        assert_eq!(o.mode, Mode::Runner);
        assert!(o.kiosk);
        assert_eq!(o.port, 9000);
        let o = parse_args(&["show.oex".into()]).unwrap();
        assert_eq!(o.mode, Mode::Runner);
        assert!(parse_args(&["--bogus".into()]).is_err());
    }
}
