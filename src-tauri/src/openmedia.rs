//! Open media for exhibits: searches libraries of public-domain and openly licensed media — Openverse (pictures and
//! sounds under Creative Commons), Wikimedia Commons, NASA's image and video library, the Internet Archive, Poly
//! Haven (CC0 3D models, HDR skies, textures) and, with an api.data.gov key in Secrets, the Smithsonian's Open
//! Access — and brings a chosen file into the exhibit with its licence, its maker and the credit line it needs.
//!
//! `OPENEXHIBIT_OPENMEDIA_BASE` (tests) sends every request to one server instead, under /<source>/… paths.

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Context, Result};
use axum::{extract::State, routing::post, Json, Router};
use serde_json::{json, Value};
use std::time::Duration;

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/openmedia/search", post(search))
        .route("/api/openmedia/fetch", post(fetch))
}

fn http() -> &'static reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        crate::data::tls_provider();
        reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(600)).user_agent(concat!("OpenExhibit/", env!("CARGO_PKG_VERSION"), " (museum exhibit authoring; open media search)")).build().expect("http client")
    })
}

/// The address of a source's API (or the test server's).
fn base(source: &str, real: &str) -> String {
    match std::env::var("OPENEXHIBIT_OPENMEDIA_BASE") {
        Ok(b) if !b.is_empty() => format!("{}/{source}", b.trim_end_matches('/')),
        _ => real.to_string(),
    }
}

async fn get_json(url: &str, query: &[(&str, String)]) -> Result<Value> {
    let r = http().get(url).query(query).send().await.map_err(|e| anyhow!("cannot reach {}: {e}", host_of(url)))?;
    let status = r.status();
    let bytes = r.bytes().await?;
    if !status.is_success() {
        bail!("{} answered {status}", host_of(url));
    }
    serde_json::from_slice(&bytes).with_context(|| format!("{} did not answer JSON", host_of(url)))
}

fn host_of(url: &str) -> String {
    url.split("://").nth(1).unwrap_or(url).split('/').next().unwrap_or(url).to_string()
}

/// Text of an HTML snippet (Commons' artist and description fields).
fn plain(html: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    for c in html.chars() {
        match c {
            '<' => tag = true,
            '>' => tag = false,
            _ if !tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").replace("&nbsp;", " ").split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A Creative Commons code as people write it: "by-sa" 4.0 → "CC BY-SA 4.0", "cc0" → "CC0", "pdm" → "Public domain".
fn cc_name(code: &str, version: &str) -> String {
    match code.to_ascii_lowercase().as_str() {
        "cc0" => "CC0 1.0".into(),
        "pdm" | "publicdomain" | "pd" => "Public domain".into(),
        c => format!("CC {}{}", c.to_ascii_uppercase(), if version.is_empty() { String::new() } else { format!(" {version}") }),
    }
}

/// What a licence lets an exhibit do: share it changed (no ND), use it where money is involved (no NC), and whether
/// a credit is needed.
fn terms(licence: &str) -> Value {
    let l = licence.to_ascii_uppercase();
    let free = l.contains("CC0") || l.contains("PUBLIC DOMAIN") || l.contains("PDM") || l.contains("NO KNOWN");
    json!({ "modify": !l.contains("ND"), "commercial": !l.contains("NC"), "credit": !free })
}

/// One credit line: “Title” by Creator, Licence (source).
fn credit(title: &str, creator: &str, licence: &str, source: &str) -> String {
    let mut c = format!("“{}”", if title.is_empty() { "Untitled" } else { title });
    if !creator.is_empty() {
        c.push_str(&format!(" by {creator}"));
    }
    if !licence.is_empty() {
        c.push_str(&format!(", {licence}"));
    }
    if !source.is_empty() {
        c.push_str(&format!(" ({source})"));
    }
    c
}

fn item(source: &str, kind: &str, id: String, title: String, thumb: String, url: String, page: String, creator: String, licence: String, licence_url: String, extra: Value) -> Value {
    let label = match source {
        "openverse" => "Openverse",
        "commons" => "Wikimedia Commons",
        "nasa" => "NASA",
        "archive" => "Internet Archive",
        "polyhaven" => "Poly Haven",
        "smithsonian" => "Smithsonian Open Access",
        _ => source,
    };
    let mut v = json!({
        "source": source, "sourceName": label, "kind": kind, "id": id, "title": title, "thumb": thumb, "url": url, "page": page,
        "creator": creator, "licence": licence, "licenceUrl": licence_url, "terms": terms(&licence), "credit": credit(&title, &creator, &licence, label),
    });
    if let (Some(o), Some(e)) = (v.as_object_mut(), extra.as_object()) {
        for (k, x) in e {
            o.insert(k.clone(), x.clone());
        }
    }
    v
}

// ---------------------------------------------------------------- the sources

async fn openverse(q: &str, kind: &str, page: u32, b: &Value) -> Result<Vec<Value>> {
    let what = if kind == "audio" { "audio" } else { "images" };
    let mut query = vec![("q", q.to_string()), ("page", page.to_string()), ("page_size", "24".to_string())];
    let lt: Vec<&str> = [("commercial", util::b(b, "commercial", false)), ("modification", util::b(b, "modify", false))].iter().filter(|(_, on)| *on).map(|(k, _)| *k).collect();
    if !lt.is_empty() {
        query.push(("license_type", lt.join(",")));
    }
    let j = get_json(&format!("{}/v1/{what}/", base("openverse", "https://api.openverse.org")), &query).await?;
    Ok(util::arr(&j, "results").iter().map(|r| {
        let licence = cc_name(s(r, "license"), s(r, "license_version"));
        item("openverse", if what == "audio" { "audio" } else { "image" }, s(r, "id").into(), s(r, "title").into(), s(r, "thumbnail").into(), s(r, "url").into(),
            s(r, "foreign_landing_url").into(), s(r, "creator").into(), licence, s(r, "license_url").into(),
            json!({ "width": r.get("width"), "height": r.get("height"), "duration": r.get("duration").and_then(Value::as_f64).map(|ms| ms / 1000.0), "ext": s(r, "filetype"), "provider": s(r, "provider") }))
    }).collect())
}

async fn commons(q: &str, kind: &str, page: u32) -> Result<Vec<Value>> {
    let filter = match kind {
        "audio" => "filetype:audio",
        "video" => "filetype:video",
        "model" => "filemime:application/sla",
        _ => "filetype:bitmap|drawing",
    };
    let query = vec![
        ("action", "query".to_string()), ("format", "json".into()), ("origin", "*".into()), ("generator", "search".into()),
        ("gsrsearch", format!("{q} {filter}")), ("gsrnamespace", "6".into()), ("gsrlimit", "24".into()), ("gsroffset", ((page.max(1) - 1) * 24).to_string()),
        ("prop", "imageinfo".into()), ("iiprop", "url|size|mime|extmetadata".into()), ("iiurlwidth", "320".into()),
    ];
    let j = get_json(&format!("{}/w/api.php", base("commons", "https://commons.wikimedia.org")), &query).await?;
    let mut pages: Vec<&Value> = j.get("query").and_then(|x| x.get("pages")).and_then(Value::as_object).map(|o| o.values().collect()).unwrap_or_default();
    pages.sort_by_key(|p| p.get("index").and_then(Value::as_i64).unwrap_or(0));
    Ok(pages.into_iter().filter_map(|p| {
        let ii = p.get("imageinfo")?.get(0)?;
        let meta = ii.get("extmetadata").cloned().unwrap_or(Value::Null);
        let m = |k: &str| meta.get(k).and_then(|x| x.get("value")).map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_default();
        let title = s(p, "title").trim_start_matches("File:").to_string();
        let mime = s(ii, "mime");
        let kind = if mime.starts_with("audio/") { "audio" } else if mime.starts_with("video/") { "video" } else if mime.contains("sla") || title.to_ascii_lowercase().ends_with(".stl") { "model" } else { "image" };
        let name = title.rsplit_once('.').map(|(a, _)| a.to_string()).unwrap_or_else(|| title.clone());
        Some(item("commons", kind, s(p, "pageid").to_string(), name, s(ii, "thumburl").into(), s(ii, "url").into(), s(ii, "descriptionurl").into(),
            plain(&m("Artist")), m("LicenseShortName"), m("LicenseUrl"),
            json!({ "width": ii.get("width"), "height": ii.get("height"), "file": title, "description": plain(&m("ImageDescription")).chars().take(300).collect::<String>() })))
    }).collect())
}

async fn nasa(q: &str, kind: &str, page: u32) -> Result<Vec<Value>> {
    let media = match kind {
        "video" => "video",
        "audio" => "audio",
        _ => "image",
    };
    let j = get_json(&format!("{}/search", base("nasa", "https://images-api.nasa.gov")), &[("q", q.to_string()), ("media_type", media.into()), ("page", page.to_string()), ("page_size", "24".into())]).await?;
    let items = j.get("collection").map(|c| util::arr(c, "items").to_vec()).unwrap_or_default();
    Ok(items.iter().filter_map(|it| {
        let d = it.get("data")?.get(0)?;
        let thumb = util::arr(it, "links").iter().find(|l| s(l, "rel") == "preview" || s(l, "render") == "image").map(|l| s(l, "href").to_string()).unwrap_or_default();
        let id = s(d, "nasa_id").to_string();
        let creator = [s(d, "photographer"), s(d, "secondary_creator"), s(d, "center")].into_iter().find(|x| !x.is_empty()).unwrap_or("NASA").to_string();
        // The file itself comes from the item's own list (largest picture, a video, a sound) when it is fetched.
        Some(item("nasa", media, id.clone(), s(d, "title").into(), thumb, String::new(), format!("https://images.nasa.gov/details/{id}"), creator,
            "Public domain (NASA)".into(), "https://www.nasa.gov/nasa-brand-center/images-and-media/".into(),
            json!({ "description": s(d, "description").chars().take(300).collect::<String>(), "date": s(d, "date_created"), "asset": it.get("href") })))
    }).collect())
}

async fn archive(q: &str, kind: &str, page: u32) -> Result<Vec<Value>> {
    let media = match kind {
        "video" => "movies",
        "audio" => "audio",
        _ => "image",
    };
    let query = format!("({q}) AND mediatype:({media}) AND licenseurl:(*creativecommons.org* OR *publicdomain*)");
    let j = get_json(&format!("{}/advancedsearch.php", base("archive", "https://archive.org")), &[("q", query), ("fl[]", "identifier".into()), ("fl[]", "title".into()), ("fl[]", "creator".into()), ("fl[]", "licenseurl".into()), ("fl[]", "mediatype".into()), ("rows", "24".into()), ("page", page.to_string()), ("output", "json".into())]).await?;
    let docs = j.get("response").map(|r| util::arr(r, "docs").to_vec()).unwrap_or_default();
    Ok(docs.iter().map(|d| {
        let id = s(d, "identifier").to_string();
        let lurl = s(d, "licenseurl").to_string();
        let licence = licence_from_url(&lurl);
        let creator = d.get("creator").map(|c| c.as_str().map(str::to_string).unwrap_or_else(|| util::arr(d, "creator").iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))).unwrap_or_default();
        let title = d.get("title").map(|t| t.as_str().map(str::to_string).unwrap_or_else(|| t.to_string())).unwrap_or_default();
        item("archive", if media == "movies" { "video" } else if media == "audio" { "audio" } else { "image" }, id.clone(), title, format!("https://archive.org/services/img/{id}"), String::new(),
            format!("https://archive.org/details/{id}"), creator, licence, lurl, json!({}))
    }).collect())
}

/// "https://creativecommons.org/licenses/by-sa/4.0/" → "CC BY-SA 4.0"; public domain marks → "Public domain".
fn licence_from_url(u: &str) -> String {
    let l = u.to_ascii_lowercase();
    if l.contains("publicdomain/zero") {
        return "CC0 1.0".into();
    }
    if l.contains("publicdomain") {
        return "Public domain".into();
    }
    let parts: Vec<&str> = l.split('/').filter(|p| !p.is_empty()).collect();
    match parts.iter().position(|p| *p == "licenses") {
        Some(i) if i + 1 < parts.len() => cc_name(parts[i + 1], parts.get(i + 2).copied().unwrap_or("")),
        _ => String::new(),
    }
}

async fn polyhaven(q: &str, kind: &str) -> Result<Vec<Value>> {
    let ty = match kind {
        "hdri" => "hdris",
        "texture" => "textures",
        _ => "models",
    };
    let j = get_json(&format!("{}/assets", base("polyhaven", "https://api.polyhaven.com")), &[("type", ty.to_string())]).await?;
    let words: Vec<String> = q.to_lowercase().split_whitespace().map(str::to_string).collect();
    let mut out: Vec<(i64, Value)> = j.as_object().map(|o| o.iter().filter_map(|(id, a)| {
        let hay = format!("{} {} {} {}", id, s(a, "name"), util::arr(a, "tags").iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "), util::arr(a, "categories").iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ")).to_lowercase();
        if !words.iter().all(|w| hay.contains(w.as_str())) {
            return None;
        }
        let authors = a.get("authors").and_then(Value::as_object).map(|m| m.keys().cloned().collect::<Vec<_>>().join(", ")).unwrap_or_default();
        let k = match ty {
            "hdris" => "hdri",
            "textures" => "texture",
            _ => "model",
        };
        Some((a.get("download_count").and_then(Value::as_i64).unwrap_or(0), item("polyhaven", k, id.clone(), s(a, "name").into(), format!("https://cdn.polyhaven.com/asset_img/thumbs/{id}.png?height=240"), String::new(),
            format!("https://polyhaven.com/a/{id}"), authors, "CC0 1.0".into(), "https://creativecommons.org/publicdomain/zero/1.0/".into(), json!({}))))
    }).collect()).unwrap_or_default();
    out.sort_by(|a, b| b.0.cmp(&a.0));
    Ok(out.into_iter().take(48).map(|x| x.1).collect())
}

async fn smithsonian(core: &CoreRef, q: &str, page: u32) -> Result<Vec<Value>> {
    let key = crate::data::with_secrets(core, "{secret:smithsonian}");
    if key.is_empty() {
        bail!("the Smithsonian needs a free api.data.gov key: add it in Data → Secrets as “smithsonian”");
    }
    let j = get_json(&format!("{}/openaccess/api/v1.0/search", base("smithsonian", "https://api.si.edu")), &[("q", format!("{q} AND online_media_type:\"Images\"")), ("start", ((page.max(1) - 1) * 24).to_string()), ("rows", "24".into()), ("api_key", key)]).await?;
    let rows = j.get("response").map(|r| util::arr(r, "rows").to_vec()).unwrap_or_default();
    Ok(rows.iter().filter_map(|r| {
        let c = r.get("content")?;
        let media = c.get("descriptiveNonRepeating")?.get("online_media")?.get("media")?.get(0)?;
        let usage = media.get("usage").and_then(|u| u.get("access")).and_then(Value::as_str).unwrap_or("");
        if usage != "CC0" {
            return None;
        }
        let creator = c.get("freetext").and_then(|f| f.get("name")).and_then(|n| n.get(0)).and_then(|n| n.get("content")).and_then(Value::as_str).unwrap_or("Smithsonian Institution").to_string();
        Some(item("smithsonian", "image", s(r, "id").into(), s(r, "title").into(), s(media, "thumbnail").into(), s(media, "content").into(),
            c.get("descriptiveNonRepeating").and_then(|d| d.get("record_link")).and_then(Value::as_str).unwrap_or("").into(), creator, "CC0 1.0".into(),
            "https://creativecommons.org/publicdomain/zero/1.0/".into(), json!({ "museum": c.get("descriptiveNonRepeating").and_then(|d| d.get("data_source")).and_then(Value::as_str).unwrap_or("") })))
    }).collect())
}

async fn search(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let q = s(&b, "query").trim().to_string();
    if q.is_empty() {
        return Ok(Json(json!({ "results": [] })));
    }
    let kind = s(&b, "kind").to_string();
    let page = b.get("page").and_then(Value::as_u64).unwrap_or(1).clamp(1, 100) as u32;
    let mut results = vec![];
    let mut problems = vec![];
    let sources: Vec<String> = util::arr(&b, "sources").iter().filter_map(Value::as_str).map(str::to_string).collect();
    for src in sources {
        let r = match src.as_str() {
            "openverse" if matches!(kind.as_str(), "image" | "audio") => openverse(&q, &kind, page, &b).await,
            "commons" if matches!(kind.as_str(), "image" | "audio" | "video" | "model") => commons(&q, &kind, page).await,
            "nasa" if matches!(kind.as_str(), "image" | "audio" | "video") => nasa(&q, &kind, page).await,
            "archive" if matches!(kind.as_str(), "image" | "audio" | "video") => archive(&q, &kind, page).await,
            "polyhaven" if matches!(kind.as_str(), "model" | "hdri" | "texture") => polyhaven(&q, &kind).await,
            "smithsonian" if kind == "image" => smithsonian(&core, &q, page).await,
            _ => Ok(vec![]),
        };
        match r {
            Ok(mut list) => {
                // Licence wishes the source could not apply itself.
                list.retain(|x| (!util::b(&b, "commercial", false) || x["terms"]["commercial"] == true) && (!util::b(&b, "modify", false) || x["terms"]["modify"] == true));
                results.extend(list);
            }
            Err(e) => problems.push(json!({ "source": src, "error": format!("{e:#}") })),
        }
    }
    Ok(Json(json!({ "results": results, "problems": problems })))
}

// ---------------------------------------------------------------- bringing a file in

/// The address of the file to download for a result (some sources list their files separately).
async fn file_url(r: &Value) -> Result<(String, String)> {
    let src = s(r, "source");
    let kind = s(r, "kind");
    match src {
        "nasa" => {
            let list_url = s(r, "asset").to_string();
            let list_url = if list_url.is_empty() { format!("{}/asset/{}", base("nasa", "https://images-api.nasa.gov"), s(r, "id")) } else { list_url };
            let j = get_json(&list_url, &[]).await?;
            let hrefs: Vec<String> = match j.as_array() {
                Some(a) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
                None => j.get("collection").map(|c| util::arr(c, "items").iter().map(|i| s(i, "href").to_string()).collect()).unwrap_or_default(),
            };
            let pick = |want: &[&str]| hrefs.iter().find(|h| want.iter().any(|w| h.to_lowercase().contains(w))).cloned();
            let u = match kind {
                "video" => pick(&["~large.mp4", "~orig.mp4", "~medium.mp4", ".mp4"]),
                "audio" => pick(&["~128k.mp3", "~orig.mp3", ".mp3", ".m4a", ".wav"]),
                _ => pick(&["~large.jpg", "~orig.jpg", "~medium.jpg", ".jpg", ".png"]),
            }.ok_or_else(|| anyhow!("NASA lists no suitable file for {}", s(r, "id")))?;
            // NASA lists its files with plain http addresses; its server answers https too.
            let u = u.replace("http://images-assets.nasa.gov", "https://images-assets.nasa.gov").replace(' ', "%20");
            Ok((u.clone(), u.rsplit('/').next().unwrap_or("nasa.jpg").to_string()))
        }
        "archive" => {
            let id = s(r, "id");
            let j = get_json(&format!("{}/metadata/{id}", base("archive", "https://archive.org")), &[]).await?;
            let files = util::arr(&j, "files");
            let exts: &[&str] = match kind {
                "video" => &[".mp4", ".webm", ".ogv"],
                "audio" => &[".mp3", ".ogg", ".flac", ".wav"],
                _ => &[".jpg", ".jpeg", ".png", ".gif"],
            };
            let f = exts.iter().find_map(|e| files.iter().filter(|f| s(f, "name").to_lowercase().ends_with(e) && s(f, "source") != "metadata").max_by_key(|f| s(f, "size").parse::<u64>().unwrap_or(0)))
                .ok_or_else(|| anyhow!("the Internet Archive item {id} has no {} file", kind))?;
            let name = s(f, "name").to_string();
            let server = format!("{}/download/{id}", base("archive", "https://archive.org"));
            Ok((format!("{server}/{}", name.split('/').map(urlencode).collect::<Vec<_>>().join("/")), name.rsplit('/').next().unwrap_or(&name).to_string()))
        }
        "polyhaven" => {
            let id = s(r, "id");
            let j = get_json(&format!("{}/files/{id}", base("polyhaven", "https://api.polyhaven.com")), &[]).await?;
            let res = s(r, "resolution").to_string();
            let res = if res.is_empty() { "1k".to_string() } else { res };
            let (u, name) = match kind {
                "hdri" => (j.get("hdri").and_then(|h| h.get(&res)).and_then(|h| h.get("hdr")).and_then(|h| h.get("url")).and_then(Value::as_str).map(str::to_string), format!("{id}_{res}.hdr")),
                "texture" => (j.get("Diffuse").or_else(|| j.get("diffuse")).and_then(|h| h.get(&res)).and_then(|h| h.get("jpg")).and_then(|h| h.get("url")).and_then(Value::as_str).map(str::to_string), format!("{id}_diff_{res}.jpg")),
                _ => (j.get("gltf").and_then(|h| h.get(&res)).and_then(|h| h.get("gltf")).and_then(|h| h.get("url")).and_then(Value::as_str).map(str::to_string), format!("{id}_{res}.gltf")),
            };
            Ok((u.ok_or_else(|| anyhow!("Poly Haven has no {res} file for {id}"))?, name))
        }
        _ => {
            let u = s(r, "url").to_string();
            if u.is_empty() {
                bail!("no file address");
            }
            let name = s(r, "file").to_string();
            let name = if name.is_empty() { u.split('?').next().unwrap_or(&u).rsplit('/').next().unwrap_or("media").to_string() } else { name };
            Ok((u, name))
        }
    }
}

fn urlencode(p: &str) -> String {
    p.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

async fn download(url: &str, limit: u64) -> Result<Vec<u8>> {
    let mut r = http().get(url).send().await.map_err(|e| anyhow!("cannot reach {}: {e}", host_of(url)))?;
    if !r.status().is_success() {
        bail!("{} answered {}", host_of(url), r.status());
    }
    let mut data = Vec::new();
    while let Some(chunk) = r.chunk().await? {
        data.extend_from_slice(&chunk);
        if data.len() as u64 > limit {
            bail!("the file is larger than {} MB", limit >> 20);
        }
    }
    Ok(data)
}

/// Downloads a result into the exhibit: the file (a glTF model with its buffer and textures, in a folder of its
/// own), with the licence, maker, credit and where it came from.
async fn fetch(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let r = b.get("result").cloned().ok_or_else(|| anyhow!("no result"))?;
    let dir = core.exhibit.read().as_ref().map(|l| l.dir.clone()).ok_or_else(|| anyhow!("open an exhibit first"))?;
    let (url, name) = file_url(&r).await?;
    let name = util::safe_file_name(&name);
    let mut desc = if s(&r, "source") == "polyhaven" && s(&r, "kind") == "model" {
        // A glTF with its own files.
        let id = s(&r, "id");
        let files = get_json(&format!("{}/files/{id}", base("polyhaven", "https://api.polyhaven.com")), &[]).await?;
        let res = if s(&r, "resolution").is_empty() { "1k" } else { s(&r, "resolution") };
        let g = files.get("gltf").and_then(|h| h.get(res)).and_then(|h| h.get("gltf")).cloned().unwrap_or(Value::Null);
        let folder = crate::exhibit::unique(&dir.join("assets"), &util::safe_file_name(id));
        std::fs::create_dir_all(&folder)?;
        std::fs::write(folder.join(&name), download(&url, 64 << 20).await?)?;
        if let Some(inc) = g.get("include").and_then(Value::as_object) {
            for (rel, f) in inc {
                let target = util::safe_join(&folder, rel).ok_or_else(|| anyhow!("bad file path {rel}"))?;
                if let Some(p) = target.parent() {
                    std::fs::create_dir_all(p)?;
                }
                std::fs::write(&target, download(s(f, "url"), 256 << 20).await?)?;
            }
        }
        let rel = format!("assets/{}/{}", folder.file_name().unwrap().to_string_lossy(), name);
        json!({ "name": format!("{} (Poly Haven)", s(&r, "title")), "path": rel, "kind": "model", "sha256": util::sha256_file(&folder.join(&name))?, "size": crate::exhibit::dir_size(&folder) })
    } else {
        let data = download(&url, 2048 << 20).await?;
        crate::exhibit::store_upload(&dir, &name, &data)?
    };
    for (k, from) in [("licence", "licence"), ("licenceUrl", "licenceUrl"), ("creator", "creator"), ("credit", "credit"), ("sourceUrl", "page")] {
        if !s(&r, from).is_empty() {
            desc[k] = json!(s(&r, from));
        }
    }
    desc["source"] = json!(s(&r, "sourceName"));
    if s(&r, "kind") == "hdri" {
        desc["kind"] = json!("image");
    }
    core.note("info", format!("Added {} from {} ({})", s(&desc, "name"), s(&r, "sourceName"), s(&r, "licence")));
    Ok(Json(desc))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn licences_and_credits() {
        assert_eq!(cc_name("by-sa", "4.0"), "CC BY-SA 4.0");
        assert_eq!(cc_name("cc0", "1.0"), "CC0 1.0");
        assert_eq!(cc_name("pdm", ""), "Public domain");
        assert_eq!(licence_from_url("https://creativecommons.org/licenses/by-nc-nd/3.0/"), "CC BY-NC-ND 3.0");
        assert_eq!(licence_from_url("http://creativecommons.org/publicdomain/zero/1.0/"), "CC0 1.0");
        assert_eq!(licence_from_url("https://creativecommons.org/publicdomain/mark/1.0/"), "Public domain");
        assert_eq!(terms("CC BY-NC-ND 3.0"), json!({ "modify": false, "commercial": false, "credit": true }));
        assert_eq!(terms("CC0 1.0"), json!({ "modify": true, "commercial": true, "credit": false }));
        assert_eq!(credit("Moon", "NASA", "Public domain (NASA)", "NASA"), "“Moon” by NASA, Public domain (NASA) (NASA)");
        assert_eq!(plain("<a href=\"x\">Jane &amp; Co</a>\n <b>Doe</b>"), "Jane & Co Doe");
    }
}
