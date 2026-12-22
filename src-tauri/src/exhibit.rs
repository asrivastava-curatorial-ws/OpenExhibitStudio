//! Exhibit folders and `.oex` packages: load, save, import media, export, verify, install.
//!
//! An exhibit folder holds `exhibit.json` and an `assets/` folder. A package is a ZIP of that
//! folder plus `manifest.json` listing the SHA-256 of every file; it is verified on install.

use crate::util;
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const DOC: &str = "exhibit.json";
pub const MANIFEST: &str = "manifest.json";
const MAX_FILE: u64 = 16 << 30; // 16 GiB per file
const MAX_TOTAL: u64 = 64 << 30;

/// The exhibit currently open in this process.
#[derive(Clone)]
pub struct Loaded {
    pub doc: Value,
    /// Folder holding exhibit.json and assets/.
    pub dir: PathBuf,
    /// SHA-256 of exhibit.json as last loaded or saved: the exhibit revision.
    pub revision: String,
    /// Package it came from, if any (Runner).
    pub package: Option<PathBuf>,
    /// Opened read-only (installed package, template).
    pub read_only: bool,
}

impl Loaded {
    pub fn id(&self) -> String {
        util::s(&self.doc, "id").to_string()
    }
    pub fn title(&self) -> String {
        util::s(&self.doc, "title").to_string()
    }
    pub fn summary(&self) -> Value {
        json!({
            "id": self.id(), "title": self.title(), "dir": self.dir, "revision": self.revision,
            "package": self.package, "readOnly": self.read_only,
        })
    }
}

pub fn load_folder(dir: &Path) -> Result<Loaded> {
    let path = dir.join(DOC);
    if !path.exists() {
        if dir.join("project.oes.json").exists() {
            bail!("This is an OpenExhibit 0.3 project. Open it in Studio, which converts it to the new format.");
        }
        bail!("No exhibit.json in {}", dir.display());
    }
    let bytes = std::fs::read(&path)?;
    let doc: Value = serde_json::from_slice(&bytes).context("exhibit.json is not valid JSON")?;
    check_doc(&doc)?;
    Ok(Loaded { doc, dir: dir.to_path_buf(), revision: util::sha256_bytes(&bytes), package: None, read_only: false })
}

pub fn check_doc(doc: &Value) -> Result<()> {
    if util::s(doc, "format") != "openexhibit" {
        bail!("Not an OpenExhibit exhibit (format field missing)");
    }
    let version = doc.get("version").and_then(Value::as_u64).unwrap_or(0);
    if version != 2 {
        bail!("Exhibit format version {version} is not supported by this release (expects 2)");
    }
    for key in ["screens", "scenes", "installation"] {
        if doc.get(key).is_none() {
            bail!("exhibit.json has no {key}");
        }
    }
    Ok(())
}

/// Saves the document atomically (keeps exhibit.json.bak) and returns the new revision.
pub fn save(dir: &Path, doc: &Value) -> Result<String> {
    check_doc(doc)?;
    let text = serde_json::to_string_pretty(doc)?;
    util::write_atomic(&dir.join(DOC), text.as_bytes(), true)?;
    let _ = std::fs::remove_file(recovery_path(dir));
    Ok(util::sha256_bytes(text.as_bytes()))
}

pub fn recovery_path(dir: &Path) -> PathBuf {
    dir.join(".exhibit.recovery.json")
}

/// Kind of asset from its file extension.
pub fn asset_kind(name: &str) -> &'static str {
    let ext = Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "avif" | "bmp" | "tif" | "tiff" | "dpx" | "exr" | "tga" | "jxl" | "heic" | "heif" | "psd" => "image",
        "mp4" | "m4v" | "webm" | "mov" | "mkv" | "ogv" | "mxf" | "avi" | "mts" | "m2ts" | "ts" | "mpg" | "mpeg" | "wmv" | "flv" | "3gp" | "dv" | "y4m" => "video",
        "mp3" | "wav" | "ogg" | "oga" | "m4a" | "aac" | "flac" | "opus" | "aif" | "aiff" | "wma" | "ac3" | "eac3" | "caf" | "w64" => "audio",
        "glb" | "gltf" | "obj" | "stl" | "ply" | "fbx" | "3mf" | "dae" => "model",
        "splat" | "spz" | "ksplat" | "sog" => "splat",
        "ttf" | "otf" | "woff" | "woff2" => "font",
        "pdf" => "pdf",
        "html" | "htm" => "web",
        "js" | "mjs" => "code",
        "json" | "csv" | "txt" | "geojson" => "data",
        "simpack" => "simpack",
        "swf" | "spl" => "flash",
        "dcr" | "dir" | "dxr" => "shockwave",
        _ => "other",
    }
}

/// Copies a file (or a whole folder, for web interactives) into `assets/` and describes it.
pub fn import_asset(dir: &Path, source: &Path) -> Result<Value> {
    let name = source.file_name().and_then(|n| n.to_str()).ok_or_else(|| anyhow!("no file name"))?;
    let assets = dir.join("assets");
    std::fs::create_dir_all(&assets)?;
    if source.is_dir() && source.join("simulation.json").is_file() {
        // A simulation pack's folder becomes one .simpack file.
        let m: Value = util::read_json(&source.join("simulation.json")).context("simulation.json is not valid JSON")?;
        let file = format!("{}-{}.simpack", util::safe_file_name(util::s(&m, "id")), util::safe_file_name(util::s(&m, "version")));
        let target = unique(&assets, &file);
        crate::simpacks::pack_folder(source, &target)?;
        return describe(dir, &target, &file);
    }
    if source.is_dir() {
        let entry = ["index.html", "index.htm"].into_iter().find(|n| source.join(n).exists()).ok_or_else(|| anyhow!("The folder has no index.html"))?;
        let target = unique(&assets, &util::safe_file_name(name));
        copy_dir(source, &target)?;
        let rel = format!("assets/{}/{}", target.file_name().unwrap().to_string_lossy(), entry);
        let size = dir_size(&target);
        return Ok(json!({ "name": name, "path": rel, "kind": "web", "sha256": util::sha256_file(&target.join(entry))?, "size": size }));
    }
    let target = unique(&assets, &util::safe_file_name(name));
    std::fs::copy(source, &target).with_context(|| format!("copy {}", source.display()))?;
    describe(dir, &target, name)
}

/// "+Y", "-Y", "COLMAP (-Y)", "+Z" … → "+y", "-y", "+z" ("" when unknown).
fn up_of(text: &str) -> String {
    let t = text.to_ascii_lowercase();
    let b = t.as_bytes();
    for i in 0..b.len().saturating_sub(1) {
        if (b[i] == b'+' || b[i] == b'-') && matches!(b[i + 1], b'x' | b'y' | b'z') {
            return t[i..i + 2].to_string();
        }
    }
    String::new()
}

/// What OpenLift Studio made in one of its jobs, as assets: splats (with which way is up), 4D splat sequences (the
/// folder of frames with its sequence.json), meshes, and stereo pictures and videos (with their stereo layout).
/// `job` is the job's folder or its job.json. Previews, CAD files and code are left out.
pub fn import_openlift(dir: &Path, job: &Path) -> Result<Value> {
    let file = if job.is_dir() { job.join("job.json") } else { job.to_path_buf() };
    let job_dir = file.parent().ok_or_else(|| anyhow!("no job folder"))?.to_path_buf();
    let j = util::read_json(&file).with_context(|| format!("{} is not an OpenLift job (no job.json)", job.display()))?;
    let title = util::s(&j, "title").to_string();
    let source = format!("OpenLift Studio: {}", if title.is_empty() { util::s(&j, "pipeline") } else { &title });
    // A job folder copied from another computer: its own paths, under this folder.
    let old_dir = util::s(&j, "job_dir").to_string();
    let locate = |p: &str| -> Option<PathBuf> {
        let abs = PathBuf::from(p);
        if abs.exists() {
            return Some(abs);
        }
        if !old_dir.is_empty() {
            if let Ok(rel) = abs.strip_prefix(&old_dir) {
                let here = job_dir.join(rel);
                if here.exists() {
                    return Some(here);
                }
            }
        }
        let name = abs.file_name()?;
        walk(&job_dir).into_iter().find(|f| f.file_name() == Some(name))
    };
    let assets = dir.join("assets");
    std::fs::create_dir_all(&assets)?;
    let mut out = vec![];
    let mut skipped = vec![];
    for a in util::arr(&j, "artifacts") {
        let kind = util::s(a, "kind");
        if a.get("preview").and_then(Value::as_bool) == Some(true) || !matches!(kind, "splat" | "splat4d" | "mesh" | "video" | "image") {
            continue;
        }
        let Some(path) = locate(util::s(a, "path")) else {
            skipped.push(util::s(a, "path").to_string());
            continue;
        };
        let up = up_of(&a.get("up").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_default());
        let described = if kind == "splat4d" {
            // The frames' folder, whole.
            let folder = path.parent().ok_or_else(|| anyhow!("no frames folder"))?;
            let name = format!("{}-4d", util::safe_file_name(if title.is_empty() { "splat" } else { &title }));
            let target = unique(&assets, &name);
            copy_dir(folder, &target)?;
            let seq_name = path.file_name().unwrap().to_string_lossy().to_string();
            let seq = util::read_json(&target.join(&seq_name)).unwrap_or(Value::Null);
            let rel = format!("assets/{}/{}", target.file_name().unwrap().to_string_lossy(), seq_name);
            let mut d = json!({ "name": format!("{} (4D)", util::s(a, "label")), "path": rel, "kind": "splat", "sha256": util::sha256_file(&target.join(&seq_name))?, "size": dir_size(&target) });
            d["frames"] = json!(util::arr(&seq, "frames").len());
            d["fps"] = seq.get("fps").cloned().unwrap_or(json!(15));
            if up.is_empty() {
                d["up"] = json!(up_of(util::s(&seq, "up")));
            }
            d
        } else {
            let mut d = import_asset(dir, &path)?;
            if kind == "splat" {
                d["kind"] = json!("splat");
            }
            if let Some(st) = a.get("stereo").and_then(Value::as_str) {
                let t = st.to_ascii_lowercase();
                let half = t.contains("half");
                let layout = if t.contains("vr180") { "vr180" } else if t.contains("anaglyph") { "anaglyph" } else if t.contains("ou") || t.contains("tb") || t.contains("over") { if half { "ou-half" } else { "ou" } } else if t.contains("sbs") || t.contains("side") { if half { "sbs-half" } else { "sbs" } } else { "" };
                if !layout.is_empty() {
                    d["stereo"] = json!(layout);
                }
            }
            d
        };
        let mut d = described;
        if !up.is_empty() {
            d["up"] = json!(up);
        }
        d["source"] = json!(source);
        out.push(d);
    }
    Ok(json!({ "job": { "title": title, "pipeline": util::s(&j, "pipeline"), "status": util::s(&j, "status") }, "assets": out, "missing": skipped }))
}


/// Stores uploaded bytes (drag and drop from the browser) into `assets/`.
pub fn store_upload(dir: &Path, name: &str, data: &[u8]) -> Result<Value> {
    let assets = dir.join("assets");
    std::fs::create_dir_all(&assets)?;
    let target = unique(&assets, &util::safe_file_name(name));
    std::fs::write(&target, data)?;
    describe(dir, &target, name)
}

/// The kind of a stored file: by its name, and for PLY by its header (Gaussian splats carry f_dc_*, scale_* …).
pub fn file_kind(path: &Path, name: &str) -> &'static str {
    let kind = asset_kind(name);
    if kind == "model" && name.to_ascii_lowercase().ends_with(".ply") {
        let mut head = vec![0u8; 8192];
        if let Ok(mut f) = std::fs::File::open(path) {
            use std::io::Read;
            let n = f.read(&mut head).unwrap_or(0);
            let text = String::from_utf8_lossy(&head[..n]);
            let header = text.split("end_header").next().unwrap_or("");
            if header.contains("f_dc_0") || (header.contains("scale_0") && header.contains("rot_0")) {
                return "splat";
            }
        }
    }
    kind
}

fn describe(dir: &Path, target: &Path, name: &str) -> Result<Value> {
    let rel = target.strip_prefix(dir)?.to_string_lossy().replace('\\', "/");
    let kind = file_kind(target, name);
    let mut out = json!({
        "name": name, "path": rel, "kind": kind,
        "sha256": util::sha256_file(target)?, "size": std::fs::metadata(target)?.len(),
    });
    if kind == "simpack" {
        match crate::simpacks::manifest_of(target) {
            Ok(m) => out["sim"] = m,
            Err(e) => {
                let _ = std::fs::remove_file(target);
                bail!("{name}: {e:#}");
            }
        }
    }
    Ok(out)
}

pub fn unique(dir: &Path, name: &str) -> PathBuf {
    let p = dir.join(name);
    if !p.exists() {
        return p;
    }
    let stem = Path::new(name).file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = Path::new(name).extension().and_then(|s| s.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
    (2..).map(|i| dir.join(format!("{stem}-{i}{ext}"))).find(|p| !p.exists()).unwrap()
}

fn copy_dir(from: &Path, to: &Path) -> Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

pub fn dir_size(dir: &Path) -> u64 {
    walk(dir).iter().filter_map(|p| std::fs::metadata(p).ok()).map(|m| m.len()).sum()
}

fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                out.extend(walk(&p));
            } else {
                out.push(p);
            }
        }
    }
    out
}

/// Files that belong in a package: exhibit.json and everything referenced under assets/.
fn package_files(dir: &Path, doc: &Value) -> Result<Vec<String>> {
    let mut files = vec![DOC.to_string()];
    if let Some(assets) = doc.get("assets").and_then(Value::as_object) {
        for a in assets.values() {
            let rel = util::s(a, "path");
            let full = util::safe_join(dir, rel).ok_or_else(|| anyhow!("unsafe asset path {rel}"))?;
            if !full.exists() {
                bail!("Missing media file: {rel}");
            }
            if util::s(a, "kind") == "web" {
                // A web interactive is a whole folder.
                let folder = full.parent().unwrap_or(dir);
                for f in walk(folder) {
                    files.push(f.strip_prefix(dir)?.to_string_lossy().replace('\\', "/"));
                }
            } else {
                files.push(rel.to_string());
            }
            // Optimised media made for a file the viewer cannot play travels with it.
            let proxy = util::s(a, "proxy");
            if !proxy.is_empty() {
                if let Some(full) = util::safe_join(dir, proxy).filter(|p| p.exists()) {
                    files.push(full.strip_prefix(dir)?.to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }
    // Plug-in packages the exhibit carries (plugins/<id>/…).
    for p in doc.get("plugins").and_then(Value::as_array).into_iter().flatten() {
        if util::s(p, "kind") != "package" {
            continue;
        }
        let id = p.get("manifest").map(|m| util::s(m, "id")).unwrap_or("");
        if !crate::plugins::valid_id(id) {
            continue;
        }
        let folder = dir.join("plugins").join(id);
        if !folder.is_dir() {
            bail!("Missing plug-in folder: plugins/{id}");
        }
        for f in walk(&folder) {
            files.push(f.strip_prefix(dir)?.to_string_lossy().replace('\\', "/"));
        }
    }
    files.sort();
    files.dedup();
    Ok(files)
}

/// Writes a `.oex` package. Media are stored (already compressed); JSON is deflated.
pub fn export_package(dir: &Path, doc: &Value, out: &Path) -> Result<Value> {
    check_doc(doc)?;
    let files = package_files(dir, doc)?;
    let tmp = out.with_extension(format!("tmp-{}", util::random_id(6)));
    let file = std::fs::File::create(&tmp).with_context(|| format!("create {}", tmp.display()))?;
    let mut zip = zip::ZipWriter::new(std::io::BufWriter::new(file));
    let mut manifest = BTreeMap::new();
    let mut total = 0u64;
    for rel in &files {
        let full = dir.join(rel);
        let compress = matches!(asset_kind(rel), "data" | "web" | "code" | "other") || rel == DOC || rel.ends_with(".svg");
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(if compress { zip::CompressionMethod::Deflated } else { zip::CompressionMethod::Stored })
            .large_file(std::fs::metadata(&full)?.len() > 0xFFFF_0000);
        zip.start_file(rel.as_str(), opts)?;
        let mut f = std::fs::File::open(&full)?;
        let mut buf = vec![0u8; 1 << 20];
        let mut h = sha2::Sha256::default();
        loop {
            let n = f.read(&mut buf)?;
            if n == 0 {
                break;
            }
            sha2::Digest::update(&mut h, &buf[..n]);
            zip.write_all(&buf[..n])?;
            total += n as u64;
        }
        manifest.insert(rel.clone(), hex::encode(sha2::Digest::finalize(h)));
    }
    let man = json!({
        "format": "openexhibit-package", "version": 2, "exhibit": util::s(doc, "id"),
        "title": util::s(doc, "title"), "created": util::utc_stamp(util::unix_ms()), "files": manifest,
    });
    zip.start_file(MANIFEST, zip::write::SimpleFileOptions::default())?;
    zip.write_all(serde_json::to_string_pretty(&man)?.as_bytes())?;
    zip.finish()?.flush()?;
    std::fs::rename(&tmp, out)?;
    Ok(json!({ "path": out, "files": files.len(), "bytes": total, "sha256": util::sha256_file(out)? }))
}

/// Extracts and verifies a package into `target` (which must not exist yet).
pub fn extract_package(package: &Path, target: &Path) -> Result<Value> {
    let file = std::fs::File::open(package).with_context(|| format!("open {}", package.display()))?;
    let mut zip = zip::ZipArchive::new(file).context("not a valid .oex package")?;
    let manifest: Value = {
        let mut m = zip.by_name(MANIFEST).context("package has no manifest.json")?;
        let mut s = String::new();
        m.read_to_string(&mut s)?;
        serde_json::from_str(&s)?
    };
    if util::s(&manifest, "format") != "openexhibit-package" {
        bail!("manifest.json is not an OpenExhibit package manifest");
    }
    let files = manifest.get("files").and_then(Value::as_object).ok_or_else(|| anyhow!("manifest lists no files"))?.clone();
    let tmp = target.with_extension(format!("partial-{}", util::random_id(6)));
    std::fs::create_dir_all(&tmp)?;
    let result = (|| -> Result<()> {
        let mut total = 0u64;
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i)?;
            let name = entry.name().to_string();
            if entry.is_dir() || name == MANIFEST {
                continue;
            }
            let expected = files.get(&name).and_then(Value::as_str).ok_or_else(|| anyhow!("{name} is not listed in the manifest"))?;
            if entry.size() > MAX_FILE {
                bail!("{name} is too large");
            }
            total += entry.size();
            if total > MAX_TOTAL {
                bail!("package is too large");
            }
            let out = util::safe_join(&tmp, &name).ok_or_else(|| anyhow!("unsafe path in package: {name}"))?;
            std::fs::create_dir_all(out.parent().unwrap())?;
            let mut f = std::fs::File::create(&out)?;
            let mut h = sha2::Sha256::default();
            let mut buf = vec![0u8; 1 << 20];
            loop {
                let n = entry.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                sha2::Digest::update(&mut h, &buf[..n]);
                f.write_all(&buf[..n])?;
            }
            if hex::encode(sha2::Digest::finalize(h)) != expected {
                bail!("{name} is damaged (checksum mismatch)");
            }
        }
        for name in files.keys() {
            if !tmp.join(name).exists() {
                bail!("{name} is missing from the package");
            }
        }
        let doc = util::read_json(&tmp.join(DOC))?;
        check_doc(&doc)
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err(e);
    }
    if target.exists() {
        std::fs::remove_dir_all(target)?;
    }
    std::fs::rename(&tmp, target)?;
    Ok(manifest)
}

/// Installs a package for playback, keeping earlier versions for rollback.
/// Layout: `<data>/exhibits/<id>/<sha12>/` and `<data>/exhibits/<id>/current.json`.
pub fn install_package(data_dir: &Path, package: &Path) -> Result<Loaded> {
    let sha = util::sha256_file(package)?;
    let staging = data_dir.join("exhibits").join(format!(".staging-{}", &sha[..12]));
    let manifest = extract_package(package, &staging)?;
    let id = util::s(&manifest, "exhibit").to_string();
    let id = if id.is_empty() { "exhibit".to_string() } else { util::safe_file_name(&id) };
    let root = data_dir.join("exhibits").join(&id);
    let target = root.join(&sha[..12]);
    std::fs::create_dir_all(&root)?;
    if target.exists() {
        std::fs::remove_dir_all(&staging)?;
    } else {
        std::fs::rename(&staging, &target)?;
    }
    let mut history: Vec<Value> = util::read_json(&root.join("current.json")).ok().and_then(|v| v.get("history").cloned()).and_then(|h| h.as_array().cloned()).unwrap_or_default();
    history.retain(|h| util::s(h, "dir") != target.to_string_lossy());
    history.push(json!({ "dir": target, "sha256": sha, "installed": util::utc_stamp(util::unix_ms()), "title": manifest.get("title") }));
    // Keep the three newest versions.
    while history.len() > 3 {
        let old = history.remove(0);
        let _ = std::fs::remove_dir_all(util::s(&old, "dir"));
    }
    util::write_json(&root.join("current.json"), &json!({ "current": target, "history": history }), false)?;
    let mut loaded = load_folder(&target)?;
    loaded.package = Some(package.to_path_buf());
    loaded.read_only = true;
    Ok(loaded)
}

/// Switches an installed exhibit back to the previous version.
pub fn rollback(data_dir: &Path, id: &str) -> Result<Loaded> {
    let root = data_dir.join("exhibits").join(util::safe_file_name(id));
    let cur = util::read_json(&root.join("current.json"))?;
    let mut history: Vec<Value> = cur.get("history").and_then(Value::as_array).cloned().unwrap_or_default();
    if history.len() < 2 {
        bail!("There is no earlier version to go back to");
    }
    let newest = history.pop().unwrap();
    let _ = std::fs::remove_dir_all(util::s(&newest, "dir"));
    let prev = history.last().cloned().unwrap();
    util::write_json(&root.join("current.json"), &json!({ "current": util::s(&prev, "dir"), "history": history }), false)?;
    let mut l = load_folder(Path::new(util::s(&prev, "dir")))?;
    l.read_only = true;
    Ok(l)
}

/// Exhibits installed on this computer (Runner home screen).
pub fn installed(data_dir: &Path) -> Vec<Value> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(data_dir.join("exhibits")) {
        for e in rd.flatten() {
            if let Ok(cur) = util::read_json(&e.path().join("current.json")) {
                let dir = util::s(&cur, "current").to_string();
                let title = util::read_json(&Path::new(&dir).join(DOC)).map(|d| util::s(&d, "title").to_string()).unwrap_or_default();
                out.push(json!({ "id": e.file_name().to_string_lossy(), "dir": dir, "title": title, "versions": util::arr(&cur, "history").len() }));
            }
        }
    }
    out
}

pub fn recent_path(data_dir: &Path) -> PathBuf {
    data_dir.join("recent.json")
}

pub fn add_recent(data_dir: &Path, dir: &Path, title: &str) {
    let path = recent_path(data_dir);
    let mut list: Vec<Value> = util::read_json(&path).ok().and_then(|v| v.as_array().cloned()).unwrap_or_default();
    let d = dir.to_string_lossy().to_string();
    list.retain(|v| util::s(v, "dir") != d);
    list.insert(0, json!({ "dir": d, "title": title, "at": util::unix_ms() }));
    list.truncate(12);
    let _ = util::write_json(&path, &Value::Array(list), false);
}

pub fn recent(data_dir: &Path) -> Vec<Value> {
    util::read_json(&recent_path(data_dir)).ok().and_then(|v| v.as_array().cloned()).unwrap_or_default().into_iter().filter(|v| Path::new(util::s(v, "dir")).join(DOC).exists()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(dir: &Path) -> Value {
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::write(dir.join("assets/pic.png"), b"not really a png").unwrap();
        let doc = json!({
            "format": "openexhibit", "version": 2, "id": "Xtest", "title": "Test",
            "assets": { "A1": { "id": "A1", "name": "pic.png", "path": "assets/pic.png", "kind": "image" } },
            "screens": [], "scenes": [], "installation": { "outputs": [] }
        });
        save(dir, &doc).unwrap();
        doc
    }

    #[test]
    fn packages_carry_plugin_folders() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        let mut doc = sample(&src);
        std::fs::create_dir_all(src.join("plugins/clock/lib")).unwrap();
        std::fs::write(src.join("plugins/clock/plugin.json"), r#"{"id":"clock","name":"Clock","main":"main.js"}"#).unwrap();
        std::fs::write(src.join("plugins/clock/main.js"), "export function activate() {}").unwrap();
        std::fs::write(src.join("plugins/clock/lib/face.js"), "export const r = 1;").unwrap();
        // A plug-in folder the exhibit does not list stays out.
        std::fs::create_dir_all(src.join("plugins/unused")).unwrap();
        std::fs::write(src.join("plugins/unused/main.js"), "x").unwrap();
        doc["plugins"] = json!([{ "id": "pkg:clock", "name": "Clock", "kind": "package", "manifest": { "id": "clock", "name": "Clock", "main": "main.js" } }]);
        let pkg = tmp.path().join("t.oex");
        let info = export_package(&src, &doc, &pkg).unwrap();
        assert_eq!(info["files"], 5);
        let out = tmp.path().join("out");
        extract_package(&pkg, &out).unwrap();
        assert!(out.join("plugins/clock/lib/face.js").is_file());
        assert!(!out.join("plugins/unused").exists());
        // A listed plug-in whose folder is missing is an error, not a silently broken exhibit.
        std::fs::remove_dir_all(src.join("plugins/clock")).unwrap();
        assert!(export_package(&src, &doc, &tmp.path().join("t2.oex")).unwrap_err().to_string().contains("plugins/clock"));
    }

    #[test]
    fn package_round_trip_and_tamper_detection() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        let doc = sample(&src);
        let pkg = tmp.path().join("t.oex");
        let info = export_package(&src, &doc, &pkg).unwrap();
        assert_eq!(info["files"], 2);
        let out = tmp.path().join("out");
        extract_package(&pkg, &out).unwrap();
        assert_eq!(std::fs::read(out.join("assets/pic.png")).unwrap(), b"not really a png");
        let installed = install_package(&tmp.path().join("data"), &pkg).unwrap();
        assert_eq!(installed.id(), "Xtest");
        assert!(installed.read_only);

        // A package whose file does not match the manifest is refused.
        let bad = tmp.path().join("bad.oex");
        {
            let mut z = zip::ZipWriter::new(std::fs::File::create(&bad).unwrap());
            let o = zip::write::SimpleFileOptions::default();
            z.start_file(DOC, o).unwrap();
            z.write_all(serde_json::to_string(&doc).unwrap().as_bytes()).unwrap();
            z.start_file(MANIFEST, o).unwrap();
            z.write_all(br#"{"format":"openexhibit-package","files":{"exhibit.json":"00"}}"#).unwrap();
            z.finish().unwrap();
        }
        assert!(extract_package(&bad, &tmp.path().join("bad")).unwrap_err().to_string().contains("damaged"));
    }

    #[test]
    fn rollback_returns_previous_version() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        let mut doc = sample(&src);
        let data = tmp.path().join("data");
        export_package(&src, &doc, &tmp.path().join("v1.oex")).unwrap();
        install_package(&data, &tmp.path().join("v1.oex")).unwrap();
        doc["title"] = json!("Second");
        save(&src, &doc).unwrap();
        export_package(&src, &doc, &tmp.path().join("v2.oex")).unwrap();
        assert_eq!(install_package(&data, &tmp.path().join("v2.oex")).unwrap().title(), "Second");
        assert_eq!(rollback(&data, "Xtest").unwrap().title(), "Test");
    }
}
