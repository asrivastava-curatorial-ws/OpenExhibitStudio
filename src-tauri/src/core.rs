//! The core: everything one OpenExhibit process owns, shared by the HTTP server, the windows and
//! the background services. Studio and Runner use the same core; only the mode differs.

use crate::{audience, booth, cluster, exhibit::Loaded, hardware, session::Session, site::SiteState, util};
use parking_lot::{Mutex, RwLock};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Instant;
use tokio::sync::broadcast;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// Authoring.
    Studio,
    /// Exhibit computer with output windows.
    Runner,
    /// Headless: services only (tests, a leader without displays).
    Serve,
}

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Mode::Studio => "studio",
            Mode::Runner => "runner",
            Mode::Serve => "serve",
        }
    }
}

pub struct Options {
    pub mode: Mode,
    pub exhibit: Option<PathBuf>,
    pub kiosk: bool,
    pub port: u16,
    pub bind: String,
    pub data_dir: Option<PathBuf>,
    pub node: Option<String>,
    pub setup: bool,
}

pub struct Core {
    pub mode: Mode,
    pub kiosk: bool,
    pub version: &'static str,
    pub data_dir: PathBuf,
    /// Local admin token: pages opened by this process get it as a cookie.
    pub token: String,
    pub port: AtomicU16,
    pub bind: String,
    started: Instant,
    /// Milliseconds added to the local clock to get the installation's show clock (followers).
    pub clock_offset: Mutex<f64>,
    pub exhibit: RwLock<Option<Loaded>>,
    pub site: RwLock<SiteState>,
    pub session: Session,
    /// JSON messages for every live page (renderers, Studio preview) and follower computers.
    pub hub: broadcast::Sender<Arc<str>>,
    pub audience: audience::Manager,
    pub booth: booth::Booth,
    pub hw: hardware::Gateway,
    pub cluster: cluster::Cluster,
    pub app: OnceLock<tauri::AppHandle>,
    pub log: Mutex<Vec<Value>>,
    /// Output windows are open on this computer's displays (always on a Runner; Studio's "Show on displays").
    pub displays: AtomicBool,
    /// External applications started by this computer (by app id, or `out:<output id>`).
    pub apps: Mutex<std::collections::HashMap<String, std::process::Child>>,
}

pub type CoreRef = Arc<Core>;

impl Core {
    pub fn displays_on(&self) -> bool {
        self.displays.load(Ordering::Relaxed)
    }

    pub fn new(opts: &Options) -> anyhow::Result<CoreRef> {
        let data_dir = opts.data_dir.clone().unwrap_or_else(default_data_dir);
        std::fs::create_dir_all(&data_dir)?;
        let site = SiteState::load(&data_dir, opts.node.clone())?;
        let (hub, _) = broadcast::channel(1024);
        let core = Arc::new(Core {
            mode: opts.mode,
            kiosk: opts.kiosk,
            version: env!("CARGO_PKG_VERSION"),
            token: util::random_secret(24),
            port: AtomicU16::new(opts.port),
            bind: opts.bind.clone(),
            started: Instant::now(),
            clock_offset: Mutex::new(0.0),
            exhibit: RwLock::new(None),
            site: RwLock::new(site),
            session: Session::default(),
            hub,
            audience: audience::Manager::new(data_dir.join("audience")),
            booth: booth::Booth::new(data_dir.join("booth")),
            hw: hardware::Gateway::default(),
            cluster: cluster::Cluster::default(),
            app: OnceLock::new(),
            displays: AtomicBool::new(opts.mode == Mode::Runner),
            apps: Mutex::new(std::collections::HashMap::new()),
            log: Mutex::new(Vec::new()),
            data_dir,
        });
        Ok(core)
    }

    /// Show clock in milliseconds: local monotonic time, aligned to the leader on followers.
    pub fn now(&self) -> f64 {
        self.started.elapsed().as_secs_f64() * 1000.0 + *self.clock_offset.lock()
    }

    /// Local monotonic milliseconds (never adjusted).
    pub fn local_now(&self) -> f64 {
        self.started.elapsed().as_secs_f64() * 1000.0
    }

    pub fn port(&self) -> u16 {
        self.port.load(Ordering::Relaxed)
    }

    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port())
    }

    /// Sends a message to every live page and follower.
    pub fn broadcast(&self, msg: Value) {
        let _ = self.hub.send(Arc::from(msg.to_string()));
    }

    /// Operator-visible log (Runner operator panel, Studio status bar).
    pub fn note(&self, level: &str, text: impl Into<String>) {
        let text = text.into();
        eprintln!("[{level}] {text}");
        let entry = json!({ "at": util::unix_ms(), "level": level, "text": text });
        let mut log = self.log.lock();
        log.push(entry.clone());
        if log.len() > 300 {
            log.drain(0..100);
        }
        drop(log);
        self.broadcast(json!({ "t": "log", "entry": entry }));
    }

    pub fn exhibit_id(&self) -> Option<String> {
        self.exhibit.read().as_ref().map(|e| e.id())
    }
}

pub fn default_data_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("OPENEXHIBIT_DATA") {
        return PathBuf::from(dir);
    }
    dirs::data_dir().unwrap_or_else(std::env::temp_dir).join("OpenExhibit")
}
