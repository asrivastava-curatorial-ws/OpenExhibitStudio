//! MPCDI calibration files (VESA Multiple Projection Common Data Interchange, "2d" profile).
//!
//! Export: every calibrated output becomes a region of one buffer per screen, with a per-pixel
//! geometry warp (a PFM picture: for each projector pixel, where in the region's part of the
//! content it shows), an alpha map (blend weight with brightness and colour gains, gamma-encoded
//! as its gammaEmbedded says) and, when black level lift is used, a beta map (light added to
//! black). What a calibrated output draws — the measured map, its fine adjustment (corner pin and
//! grid), masks and crisp content edges — goes into these maps the way the output shader draws it.
//!
//! Import: a file another calibration system made becomes calibration maps of chosen outputs.
//!
//! Conventions, as the VESA reference implementation and other readers use them: the warp file's
//! first row is the top of the projector picture; u runs left to right and v bottom to top across
//! the region, which sits at (x, y, xSize, ySize) of its buffer (y from the bottom). Readers
//! disagree on the letter case of some attribute names, so both spellings are written and any is
//! read.

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util;
use anyhow::{anyhow, bail, Context, Result};
use axum::extract::State;
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/calib/mpcdi/export", post(export))
        .route("/api/calib/mpcdi/inspect", post(inspect))
        .route("/api/calib/mpcdi/import", post(import))
}

// ---------------------------------------------------------------- calibration maps

/// An output's calibration map as the core keeps it (see engine/calib.ts `OutputMap`): per grid
/// node its content position (x, y from the top) and weights (blend, black shortfall, brightness
/// gain, seen). Nodes sit evenly on the raster, node (i, j) at (i / (cols − 1), j / (rows − 1)).
#[derive(Clone, Debug)]
pub struct CalibMap {
    pub cols: usize,
    pub rows: usize,
    pub res: (usize, usize),
    pub uv: Vec<f32>,
    pub w: Vec<f32>,
    pub wrap: bool,
}

impl CalibMap {
    pub fn from_json(m: &Value) -> Result<CalibMap> {
        let num = |k: &str| m.get(k).and_then(Value::as_u64).unwrap_or(0) as usize;
        let res = |i: usize| m.get("res").and_then(|r| r.get(i)).and_then(Value::as_f64).unwrap_or(0.0).max(1.0) as usize;
        let map = CalibMap { cols: num("cols"), rows: num("rows"), res: (res(0), res(1)), uv: crate::calib::floats(m, "uv")?, w: crate::calib::floats(m, "w")?, wrap: m.get("wrap").and_then(Value::as_bool).unwrap_or(false) };
        let n = map.cols * map.rows;
        if map.cols < 2 || map.rows < 2 || map.uv.len() != n * 2 || map.w.len() != n * 4 {
            bail!("damaged calibration map");
        }
        Ok(map)
    }

    pub fn to_json(&self) -> Value {
        use base64::Engine;
        let b64 = |a: &[f32]| base64::engine::general_purpose::STANDARD.encode(a.iter().flat_map(|f| f.to_le_bytes()).collect::<Vec<u8>>());
        json!({ "v": 1, "cols": self.cols, "rows": self.rows, "res": [self.res.0, self.res.1], "wrap": self.wrap, "uv": b64(&self.uv), "w": b64(&self.w) })
    }
}

// ---------------------------------------------------------------- what an output adds on top

type Mat3 = [f64; 9];

/// Homography that maps the unit square's corners (TL, TR, BR, BL) to `c` (engine/math.ts).
fn square_to_quad(c: [[f64; 2]; 4]) -> Mat3 {
    let [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = c;
    let (dx1, dx2, dx3) = (x1 - x2, x3 - x2, x0 - x1 + x2 - x3);
    let (dy1, dy2, dy3) = (y1 - y2, y3 - y2, y0 - y1 + y2 - y3);
    let (mut g, mut h) = (0.0, 0.0);
    if dx3.abs() > 1e-12 || dy3.abs() > 1e-12 {
        let det = dx1 * dy2 - dx2 * dy1;
        g = (dx3 * dy2 - dx2 * dy3) / det;
        h = (dx1 * dy3 - dx3 * dy1) / det;
    }
    [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1.0]
}

fn apply_h(m: &Mat3, u: f64, v: f64) -> [f64; 2] {
    let w = m[6] * u + m[7] * v + m[8];
    [(m[0] * u + m[1] * v + m[2]) / w, (m[3] * u + m[4] * v + m[5]) / w]
}

/// Catmull–Rom weights for t in [0, 1].
fn cr(t: f64) -> [f64; 4] {
    let (t2, t3) = (t * t, t * t * t);
    [-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2]
}

/// An output's fine adjustment: corner pin plus a smooth grid of offsets (engine/math.ts `warpPoint`).
#[derive(Clone, Debug)]
pub struct Warp {
    h: Mat3,
    cols: usize,
    rows: usize,
    offsets: Vec<[f64; 2]>,
}

fn v2(v: &Value) -> Option<[f64; 2]> {
    Some([v.get(0)?.as_f64()?, v.get(1)?.as_f64()?])
}

impl Warp {
    pub fn identity() -> Warp {
        Warp { h: square_to_quad([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]), cols: 2, rows: 2, offsets: vec![[0.0; 2]; 4] }
    }

    pub fn from_json(w: &Value) -> Warp {
        let corners: Vec<[f64; 2]> = w.get("corners").and_then(Value::as_array).map(|a| a.iter().filter_map(v2).collect()).unwrap_or_default();
        let mut out = Warp::identity();
        if corners.len() == 4 {
            out.h = square_to_quad([corners[0], corners[1], corners[2], corners[3]]);
        }
        let g = w.get("grid").unwrap_or(&Value::Null);
        let (cols, rows) = (g.get("cols").and_then(Value::as_u64).unwrap_or(0) as usize, g.get("rows").and_then(Value::as_u64).unwrap_or(0) as usize);
        let offsets: Vec<[f64; 2]> = g.get("offsets").and_then(Value::as_array).map(|a| a.iter().map(|o| v2(o).unwrap_or([0.0; 2])).collect()).unwrap_or_default();
        if cols >= 2 && rows >= 2 && offsets.len() == cols * rows {
            (out.cols, out.rows, out.offsets) = (cols, rows, offsets);
        }
        out
    }

    fn offset(&self, qx: f64, qy: f64) -> [f64; 2] {
        let (cols, rows) = (self.cols, self.rows);
        let fx = qx.clamp(0.0, 1.0) * (cols - 1) as f64;
        let fy = qy.clamp(0.0, 1.0) * (rows - 1) as f64;
        let ix = (fx.floor() as usize).min(cols - 2);
        let iy = (fy.floor() as usize).min(rows - 2);
        let (wx, wy) = (cr(fx - ix as f64), cr(fy - iy as f64));
        let mut o = [0.0; 2];
        for (j, wyj) in wy.iter().enumerate() {
            let y = (iy as isize - 1 + j as isize).clamp(0, rows as isize - 1) as usize;
            for (i, wxi) in wx.iter().enumerate() {
                let x = (ix as isize - 1 + i as isize).clamp(0, cols as isize - 1) as usize;
                let p = self.offsets[y * cols + x];
                o[0] += p[0] * wxi * wyj;
                o[1] += p[1] * wxi * wyj;
            }
        }
        o
    }

    /// q → r: where a point of the unwarped raster lands (0..1, y down).
    pub fn point(&self, qx: f64, qy: f64) -> [f64; 2] {
        let [x, y] = apply_h(&self.h, qx, qy);
        let [ox, oy] = self.offset(qx, qy);
        [x + ox, y + oy]
    }
}

/// A mask polygon (raster 0..1) that hides (or, inverted, keeps only) part of an output.
#[derive(Clone, Debug)]
pub struct Mask {
    pts: Vec<[f64; 2]>,
    feather: f64,
    invert: bool,
}

/// erf (Abramowitz & Stegun 7.1.26, error below 1.5e-7).
fn erf(x: f64) -> f64 {
    let t = 1.0 / (1.0 + 0.3275911 * x.abs());
    let y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * (-x * x).exp();
    if x < 0.0 { -y } else { y }
}

/// Mask value (0..1) at raster point (x, y), like the output's mask texture: a 1024-pixel-wide
/// picture where each polygon is filled with a Gaussian-blurred edge `feather × 1024` wide.
fn mask_at(masks: &[Mask], res: (usize, usize), x: f64, y: f64) -> f64 {
    let cw = 1024.0;
    let ch = ((1024.0 * res.1 as f64) / res.0.max(1) as f64).round().max(16.0);
    let (px, py) = (x * cw, y * ch);
    let mut value = 1.0;
    for m in masks.iter().filter(|m| m.pts.len() >= 3) {
        let pts: Vec<[f64; 2]> = m.pts.iter().map(|p| [p[0] * cw, p[1] * ch]).collect();
        // Non-zero winding (the canvas fill rule) and the distance to the outline.
        let (mut wind, mut dist) = (0i32, f64::INFINITY);
        for k in 0..pts.len() {
            let (a, b) = (pts[k], pts[(k + 1) % pts.len()]);
            if a[1] <= py {
                if b[1] > py && (b[0] - a[0]) * (py - a[1]) - (px - a[0]) * (b[1] - a[1]) > 0.0 {
                    wind += 1;
                }
            } else if b[1] <= py && (b[0] - a[0]) * (py - a[1]) - (px - a[0]) * (b[1] - a[1]) < 0.0 {
                wind -= 1;
            }
            let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
            let len2 = dx * dx + dy * dy;
            let t = if len2 > 0.0 { (((px - a[0]) * dx + (py - a[1]) * dy) / len2).clamp(0.0, 1.0) } else { 0.0 };
            dist = dist.min(((a[0] + t * dx - px).powi(2) + (a[1] + t * dy - py).powi(2)).sqrt());
        }
        let d = if wind != 0 { dist } else { -dist };
        let cover = if m.feather > 0.0 {
            let sigma = (m.feather * cw).max(0.5);
            0.5 * (1.0 + erf(d / (sigma * std::f64::consts::SQRT_2)))
        } else {
            (d + 0.5).clamp(0.0, 1.0)
        };
        value *= if m.invert { cover } else { 1.0 - cover };
    }
    value
}

/// What an output adds on top of its map: colour gains, projector gamma, black level lift, fine
/// adjustment and masks (from the effective installation's output).
#[derive(Clone, Debug)]
pub struct Look {
    pub gain: [f64; 3],
    pub gamma: f64,
    pub lift: f64,
    pub warp: Warp,
    pub masks: Vec<Mask>,
}

impl Default for Look {
    fn default() -> Self {
        Look { gain: [1.0; 3], gamma: 2.2, lift: 0.0, warp: Warp::identity(), masks: vec![] }
    }
}

impl Look {
    pub fn of(o: &Value) -> Look {
        let gain = o.get("color").and_then(|c| c.get("gain")).and_then(Value::as_array).filter(|a| a.len() == 3);
        let gamma = o.get("blend").and_then(|b| b.get("gamma")).and_then(Value::as_f64).unwrap_or(0.0);
        Look {
            gain: gain.map(|a| [0, 1, 2].map(|i| a[i].as_f64().unwrap_or(1.0))).unwrap_or([1.0; 3]),
            gamma: if gamma > 0.0 { gamma } else { 2.2 },
            lift: o.get("color").and_then(|c| c.get("blackLift")).and_then(Value::as_f64).unwrap_or(0.0).max(0.0),
            warp: o.get("warp").map(Warp::from_json).unwrap_or_else(Warp::identity),
            masks: util::arr(o, "masks").iter().map(|m| Mask {
                pts: m.get("points").and_then(Value::as_array).map(|a| a.iter().filter_map(v2).collect()).unwrap_or_default(),
                feather: m.get("feather").and_then(Value::as_f64).unwrap_or(0.0).max(0.0),
                invert: m.get("invert").and_then(Value::as_bool).unwrap_or(false),
            }).collect(),
        }
    }
}

// ---------------------------------------------------------------- per-pixel maps

/// An output's picture as per-pixel maps (`w` × `h` pixels, first row at the top): content position
/// (x, y from the top), the pixel multiplier for red, green and blue (0..1, as sent to the
/// projector) and the black level lift (as sent to the projector).
pub struct PixelMaps {
    pub w: usize,
    pub h: usize,
    pub uv: Vec<f32>,
    pub alpha: Vec<f32>,
    pub lift: Vec<f32>,
}

/// Draws a calibrated output into per-pixel maps exactly as the output shader does: the map's
/// mesh (two triangles per grid cell, moved by the fine adjustment), crisp content edges, blend
/// weight through the projector gamma, gains, black level lift and masks.
pub fn pixel_maps(map: &CalibMap, look: &Look, out_res: (usize, usize), w: usize, h: usize) -> PixelMaps {
    let (cols, rows) = (map.cols, map.rows);
    let pos: Vec<[f64; 2]> = (0..cols * rows)
        .map(|n| {
            let p = look.warp.point((n % cols) as f64 / (cols - 1) as f64, (n / cols) as f64 / (rows - 1) as f64);
            [p[0] * w as f64, p[1] * h as f64]
        })
        .collect();
    // Interpolated per pixel: content x, y, then the four weights.
    let mut attr = vec![0f32; w * h * 6];
    let mut covered = vec![false; w * h];
    let node = |n: usize, k: usize| if k < 2 { map.uv[n * 2 + k] } else { map.w[n * 4 + k - 2] };
    for j in 0..rows - 1 {
        for i in 0..cols - 1 {
            let a = j * cols + i;
            let (b, c) = (a + 1, a + cols);
            let d = c + 1;
            for tri in [[a, c, b], [b, c, d]] {
                let [p0, p1, p2] = tri.map(|n| pos[n]);
                let area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
                if area.abs() < 1e-12 || !area.is_finite() {
                    continue;
                }
                let lo = |k: usize| (p0[k].min(p1[k]).min(p2[k]) - 0.5).floor().max(0.0) as usize;
                let hi = |k: usize, n: usize| ((p0[k].max(p1[k]).max(p2[k]) - 0.5).ceil().max(-1.0) as isize).min(n as isize - 1);
                let (x0, y0, x1, y1) = (lo(0), lo(1), hi(0, w), hi(1, h));
                if x1 < 0 || y1 < 0 {
                    continue;
                }
                for py in y0..=y1 as usize {
                    let cy = py as f64 + 0.5;
                    for px in x0..=x1 as usize {
                        let cx = px as f64 + 0.5;
                        let l1 = ((cx - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (cy - p0[1])) / area;
                        let l2 = ((p1[0] - p0[0]) * (cy - p0[1]) - (cx - p0[0]) * (p1[1] - p0[1])) / area;
                        let l0 = 1.0 - l1 - l2;
                        if l0 < -1e-9 || l1 < -1e-9 || l2 < -1e-9 {
                            continue;
                        }
                        let t = py * w + px;
                        for k in 0..6 {
                            attr[t * 6 + k] = (node(tri[0], k) as f64 * l0 + node(tri[1], k) as f64 * l1 + node(tri[2], k) as f64 * l2) as f32;
                        }
                        covered[t] = true;
                    }
                }
            }
        }
    }
    fill_uncovered(&mut attr, &covered, w, h);
    // Pixels of the projector per map pixel (the shader's fwidth is per projector pixel).
    let scale = (out_res.0 as f64 / w as f64).max(1e-6);
    let at = |x: usize, y: usize, k: usize| attr[(y * w + x) * 6 + k] as f64;
    let deriv = |x: usize, y: usize, k: usize, dx: bool| {
        let (n, p) = if dx { (x.saturating_sub(1), (x + 1).min(w - 1)) } else { (y.saturating_sub(1), (y + 1).min(h - 1)) };
        if p == n {
            return 0.0;
        }
        let (a, b) = if dx { (at(n, y, k), at(p, y, k)) } else { (at(x, n, k), at(x, p, k)) };
        (b - a) / (p - n) as f64 / scale
    };
    let mut uv = vec![0f32; w * h * 2];
    let mut alpha = vec![0f32; w * h * 3];
    let mut lift = vec![0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let t = y * w + x;
            let (u, v) = (at(x, y, 0), at(x, y, 1));
            uv[t * 2] = u as f32;
            uv[t * 2 + 1] = v as f32;
            if !covered[t] {
                continue;
            }
            let fwx = (deriv(x, y, 0, true).abs() + deriv(x, y, 0, false).abs()).max(1e-6);
            let fwy = (deriv(x, y, 1, true).abs() + deriv(x, y, 1, false).abs()).max(1e-6);
            let ex = if map.wrap { 1.0 } else { (u.min(1.0 - u) / fwx + 0.5).clamp(0.0, 1.0) };
            let ey = (v.min(1.0 - v) / fwy + 0.5).clamp(0.0, 1.0);
            let inside = ex * ey;
            let mask = if look.masks.is_empty() { 1.0 } else { mask_at(&look.masks, out_res, (x as f64 + 0.5) / w as f64, (y as f64 + 0.5) / h as f64) };
            let m = at(x, y, 2).clamp(0.0, 1.0);
            let m = if m > 0.0 { m.powf(1.0 / look.gamma.max(0.1)) } else { 0.0 };
            for c in 0..3 {
                alpha[t * 3 + c] = (look.gain[c] * at(x, y, 4) * m * inside * mask).clamp(0.0, 1.0) as f32;
            }
            lift[t] = (look.lift * at(x, y, 3) * at(x, y, 5) * inside * mask).clamp(0.0, 1.0) as f32;
        }
    }
    PixelMaps { w, h, uv, alpha, lift }
}

/// Gives pixels no triangle covers the values of the nearest covered pixel (breadth first).
fn fill_uncovered(attr: &mut [f32], covered: &[bool], w: usize, h: usize) {
    let mut done = covered.to_vec();
    if done.iter().all(|&d| d) || !done.iter().any(|&d| d) {
        return;
    }
    let mut queue: std::collections::VecDeque<usize> = (0..w * h).filter(|&t| done[t]).collect();
    while let Some(t) = queue.pop_front() {
        let (x, y) = (t % w, t / w);
        let near = [(x > 0).then(|| t - 1), (x + 1 < w).then(|| t + 1), (y > 0).then(|| t - w), (y + 1 < h).then(|| t + w)];
        for n in near.into_iter().flatten() {
            if !done[n] {
                done[n] = true;
                for k in 0..6 {
                    attr[n * 6 + k] = attr[t * 6 + k];
                }
                queue.push_back(n);
            }
        }
    }
}

// ---------------------------------------------------------------- writing

/// One calibrated output to export.
pub struct ExportOutput {
    pub id: String,
    pub name: String,
    pub screen: String,
    pub res: (usize, usize),
    pub map: CalibMap,
    pub look: Look,
}

pub struct ScreenInfo {
    pub id: String,
    pub name: String,
    pub size: (usize, usize),
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

fn num(v: f64) -> String {
    let r = (v * 1e9).round() / 1e9;
    if r == 0.0 { "0".into() } else { format!("{r}") }
}

fn unique(name: &str, taken: &mut Vec<String>) -> String {
    let base = if name.trim().is_empty() { "region".to_string() } else { name.trim().to_string() };
    let mut out = base.clone();
    let mut k = 2;
    while taken.iter().any(|t| t.eq_ignore_ascii_case(&out)) {
        out = format!("{base} ({k})");
        k += 1;
    }
    taken.push(out.clone());
    out
}

fn slug(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    let s = s.trim_matches('_').to_string();
    if s.is_empty() { "region".into() } else { s.chars().take(60).collect() }
}

fn png(w: usize, h: usize, channels: usize, bits: u8, values: impl Iterator<Item = f32>) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w as u32, h as u32);
        enc.set_color(if channels == 3 { png::ColorType::Rgb } else { png::ColorType::Grayscale });
        enc.set_depth(if bits == 8 { png::BitDepth::Eight } else { png::BitDepth::Sixteen });
        enc.set_compression(png::Compression::Fast);
        let mut writer = enc.write_header()?;
        let data: Vec<u8> = if bits == 8 {
            values.map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8).collect()
        } else {
            values.flat_map(|v| ((v.clamp(0.0, 1.0) * 65535.0).round() as u16).to_be_bytes()).collect()
        };
        writer.write_image_data(&data)?;
    }
    Ok(out)
}

/// The files of an MPCDI export (mpcdi.xml first) and a summary of its regions.
/// `scale` = projector pixels per warp-map pixel (1 = every pixel); `bits` = 8 or 16 for alpha maps.
pub fn build(outputs: &[ExportOutput], screens: &[ScreenInfo], scale: usize, bits: u8, generator: &str) -> Result<(Vec<(String, Vec<u8>)>, Value)> {
    if outputs.is_empty() {
        bail!("no output plays a camera calibration on this computer");
    }
    let scale = scale.clamp(1, 16);
    let bits = if bits == 8 { 8 } else { 16 };
    let mut files: Vec<(String, Vec<u8>)> = vec![];
    let mut summary = vec![];
    let (mut region_ids, mut stems, mut buffer_ids) = (vec![], vec![], vec![]);
    let mut buffers: Vec<(String, (usize, usize), Vec<String>)> = vec![];
    let mut filesets = String::new();
    // One buffer per screen, in the order outputs name them.
    let mut order: Vec<&str> = vec![];
    for o in outputs {
        if !order.contains(&o.screen.as_str()) {
            order.push(&o.screen);
        }
    }
    for screen in order {
        let info = screens.iter().find(|s| s.id == screen);
        let id = unique(info.map(|s| s.name.as_str()).unwrap_or("Content"), &mut buffer_ids);
        let size = info.map(|s| s.size).unwrap_or((1920, 1080));
        let mut regions = vec![];
        for o in outputs.iter().filter(|o| o.screen == screen) {
            let (w, h) = (o.res.0.div_ceil(scale).max(2), o.res.1.div_ceil(scale).max(2));
            let pm = pixel_maps(&o.map, &o.look, o.res, w, h);
            // The region: the part of the content this output lights.
            let (mut u0, mut u1, mut v0, mut v1) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
            for t in 0..w * h {
                if pm.alpha[t * 3..t * 3 + 3].iter().any(|&a| a > 1e-3) {
                    let (u, v) = (pm.uv[t * 2] as f64, 1.0 - pm.uv[t * 2 + 1] as f64);
                    (u0, u1, v0, v1) = (u0.min(u), u1.max(u), v0.min(v), v1.max(v));
                }
            }
            let (u0, u1, v0, v1) = (u0.max(0.0), u1.min(1.0), v0.max(0.0), v1.min(1.0));
            let mut rect = if u1 - u0 > 1e-6 && v1 - v0 > 1e-6 { [u0, v0, u1 - u0, v1 - v0] } else { [0.0, 0.0, 1.0, 1.0] };
            if o.map.wrap {
                (rect[0], rect[2]) = (0.0, 1.0);
            }
            let rid = unique(&o.name, &mut region_ids);
            let stem = unique(&slug(&rid), &mut stems);
            // Geometry warp: per pixel (u, v) across the region, first row at the top.
            let mut pfm = format!("PF\n{w} {h}\n-1.0\n").into_bytes();
            pfm.reserve(w * h * 12);
            for t in 0..w * h {
                let u = (pm.uv[t * 2] as f64 - rect[0]) / rect[2];
                let v = (1.0 - pm.uv[t * 2 + 1] as f64 - rect[1]) / rect[3];
                for f in [u as f32, v as f32, 0.0f32] {
                    pfm.extend_from_slice(&f.to_le_bytes());
                }
            }
            let colour = (0..w * h).any(|t| (pm.alpha[t * 3] - pm.alpha[t * 3 + 1]).abs() > 1e-4 || (pm.alpha[t * 3] - pm.alpha[t * 3 + 2]).abs() > 1e-4);
            let alpha = if colour { png(w, h, 3, bits, pm.alpha.iter().copied())? } else { png(w, h, 1, bits, pm.alpha.iter().step_by(3).copied())? };
            let warp_name = format!("GeometryWarpFile~{stem}.pfm");
            let alpha_name = format!("AlphaMap~{stem}.png");
            filesets.push_str(&format!(
                "    <fileset region=\"{}\">\n      <geometryWarpFile>\n        <path>{}</path>\n        <interpolation>linear</interpolation>\n        <componentDepth>2</componentDepth>\n        <bitDepth>32</bitDepth>\n      </geometryWarpFile>\n      <alphaMap>\n        <path>{}</path>\n        <componentDepth>{}</componentDepth>\n        <bitDepth>{bits}</bitDepth>\n        <gammaEmbedded>{}</gammaEmbedded>\n      </alphaMap>\n",
                esc(&rid), esc(&warp_name), esc(&alpha_name), if colour { 3 } else { 1 }, num(o.look.gamma)
            ));
            files.push((warp_name, pfm));
            files.push((alpha_name, alpha));
            if pm.lift.iter().any(|&l| l > 0.0) {
                // Light added to black, in linear light (gammaEmbedded 1): lift^gamma.
                let beta_name = format!("BetaMap~{stem}.png");
                let g = o.look.gamma;
                files.push((beta_name.clone(), png(w, h, 1, 16, pm.lift.iter().map(|&l| (l as f64).powf(g) as f32))?));
                filesets.push_str(&format!("      <betaMap>\n        <path>{}</path>\n        <componentDepth>1</componentDepth>\n        <bitDepth>16</bitDepth>\n        <gammaEmbedded>1</gammaEmbedded>\n      </betaMap>\n", esc(&beta_name)));
            }
            filesets.push_str("    </fileset>\n");
            regions.push(format!(
                "      <region id=\"{}\" x=\"{}\" y=\"{}\" xSize=\"{}\" ySize=\"{}\" xsize=\"{}\" ysize=\"{}\" xResolution=\"{}\" yResolution=\"{}\" Xresolution=\"{}\" Yresolution=\"{}\"/>\n",
                esc(&rid), num(rect[0]), num(rect[1]), num(rect[2]), num(rect[3]), num(rect[2]), num(rect[3]), o.res.0, o.res.1, o.res.0, o.res.1
            ));
            summary.push(json!({ "region": rid, "output": o.id, "buffer": id, "size": [w, h], "rect": rect }));
        }
        buffers.push((id, size, regions));
    }
    let mut xml = format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<MPCDI profile=\"2d\" geometry=\"2\" version=\"2.0\" date=\"{}\">\n  <display>\n",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S")
    );
    for (id, (bw, bh), regions) in &buffers {
        xml.push_str(&format!("    <buffer id=\"{}\" xResolution=\"{bw}\" yResolution=\"{bh}\" Xresolution=\"{bw}\" Yresolution=\"{bh}\">\n", esc(id)));
        for r in regions {
            xml.push_str(r);
        }
        xml.push_str("    </buffer>\n");
    }
    xml.push_str("  </display>\n  <files>\n");
    xml.push_str(&filesets);
    xml.push_str(&format!(
        "  </files>\n  <extensionSet>\n    <extension Name=\"OpenExhibitStudio\" hasExternalFiles=\"false\">\n      <GeneratedBy>{}</GeneratedBy>\n    </extension>\n  </extensionSet>\n</MPCDI>\n",
        esc(generator)
    ));
    files.insert(0, ("mpcdi.xml".into(), xml.into_bytes()));
    Ok((files, Value::Array(summary)))
}

/// Writes the files as an .mpcdi archive (via a temporary file, so a failed export leaves no half file).
pub fn write_zip(path: &Path, files: &[(String, Vec<u8>)]) -> Result<u64> {
    let part = path.with_extension("mpcdi.part");
    let result = (|| -> Result<u64> {
        let mut zip = zip::ZipWriter::new(std::io::BufWriter::new(std::fs::File::create(&part)?));
        for (name, data) in files {
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated)
                .compression_level(Some(3))
                .large_file(data.len() as u64 >= u32::MAX as u64);
            zip.start_file(name.as_str(), opts)?;
            zip.write_all(data)?;
        }
        zip.finish()?.flush()?;
        std::fs::rename(&part, path)?;
        Ok(std::fs::metadata(path)?.len())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    result
}

// ---------------------------------------------------------------- reading

/// A small XML tree (element names and attributes compared without letter case).
#[derive(Default, Debug)]
struct El {
    name: String,
    attrs: Vec<(String, String)>,
    text: String,
    kids: Vec<El>,
}

impl El {
    fn attr(&self, names: &[&str]) -> Option<&str> {
        names.iter().find_map(|n| self.attrs.iter().find(|(k, _)| k.eq_ignore_ascii_case(n)).map(|(_, v)| v.as_str()))
    }
    fn kid(&self, name: &str) -> Option<&El> {
        self.kids.iter().find(|k| k.name.eq_ignore_ascii_case(name))
    }
    fn all<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a El> + 'a {
        self.kids.iter().filter(move |k| k.name.eq_ignore_ascii_case(name))
    }
    fn text_of(&self, name: &str) -> Option<String> {
        self.kid(name).map(|k| k.text.trim().to_string()).filter(|t| !t.is_empty())
    }
    /// Every element named `name` below this one (filesets sometimes sit beside `files`).
    fn find_all<'a>(&'a self, name: &str, out: &mut Vec<&'a El>) {
        for k in &self.kids {
            if k.name.eq_ignore_ascii_case(name) {
                out.push(k);
            } else {
                k.find_all(name, out);
            }
        }
    }
}

fn parse_dom(text: &str) -> Result<El> {
    use quick_xml::events::{BytesStart, Event as X};
    let mut reader = quick_xml::Reader::from_str(text);
    reader.config_mut().trim_text(true);
    let start = |e: &BytesStart| El {
        name: String::from_utf8_lossy(e.local_name().as_ref()).to_string(),
        attrs: e.attributes().flatten().map(|a| (String::from_utf8_lossy(a.key.local_name().as_ref()).to_string(), a.unescape_value().map(|v| v.to_string()).unwrap_or_default())).collect(),
        ..Default::default()
    };
    let mut stack = vec![El::default()];
    loop {
        match reader.read_event().context("mpcdi.xml is not valid XML")? {
            X::Start(e) => stack.push(start(&e)),
            X::Empty(e) => {
                let el = start(&e);
                stack.last_mut().unwrap().kids.push(el);
            }
            X::Text(t) => stack.last_mut().unwrap().text.push_str(&t.unescape().map(|c| c.to_string()).unwrap_or_default()),
            X::CData(t) => stack.last_mut().unwrap().text.push_str(&String::from_utf8_lossy(&t)),
            X::End(_) => {
                let el = stack.pop().unwrap();
                stack.last_mut().ok_or_else(|| anyhow!("mpcdi.xml is not valid XML"))?.kids.push(el);
            }
            X::Eof => break,
            _ => {}
        }
    }
    let root = stack.pop().unwrap_or_default();
    root.kids.into_iter().find(|k| k.name.eq_ignore_ascii_case("MPCDI")).ok_or_else(|| anyhow!("not an MPCDI file (no MPCDI element in mpcdi.xml)"))
}

/// Where an MPCDI file's parts are read from: an .mpcdi archive, a folder holding mpcdi.xml, or
/// files in memory (tests).
pub enum Source {
    Zip(zip::ZipArchive<std::io::BufReader<std::fs::File>>),
    Dir(PathBuf),
    Mem(HashMap<String, Vec<u8>>),
}

const MAX_PART: u64 = 1 << 30;

impl Source {
    pub fn open(path: &Path) -> Result<Source> {
        if path.is_dir() {
            return Ok(Source::Dir(path.to_path_buf()));
        }
        if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("xml")) {
            return Ok(Source::Dir(path.parent().unwrap_or(Path::new(".")).to_path_buf()));
        }
        let f = std::fs::File::open(path).with_context(|| format!("cannot open {}", path.display()))?;
        Ok(Source::Zip(zip::ZipArchive::new(std::io::BufReader::new(f)).context("not an MPCDI file (an .mpcdi file is a zip archive)")?))
    }

    pub fn read(&mut self, name: &str) -> Result<Vec<u8>> {
        let name = name.trim().trim_start_matches("./").replace('\\', "/");
        if name.is_empty() || name.split('/').any(|p| p == "..") || name.starts_with('/') {
            bail!("unusable file name in mpcdi.xml: {name}");
        }
        match self {
            Source::Mem(m) => m.iter().find(|(k, _)| k.eq_ignore_ascii_case(&name)).map(|(_, v)| v.clone()).ok_or_else(|| anyhow!("{name} is missing")),
            Source::Dir(d) => {
                let p = d.join(&name);
                let len = std::fs::metadata(&p).with_context(|| format!("{name} is missing"))?.len();
                if len > MAX_PART {
                    bail!("{name} is too large");
                }
                Ok(std::fs::read(p)?)
            }
            Source::Zip(z) => {
                let real = (0..z.len()).filter_map(|i| z.name_for_index(i).map(str::to_string)).find(|n| n.trim_start_matches("./").eq_ignore_ascii_case(&name)).ok_or_else(|| anyhow!("{name} is missing from the archive"))?;
                let mut f = z.by_name(&real)?;
                if f.size() > MAX_PART {
                    bail!("{name} is too large");
                }
                let mut out = Vec::with_capacity(f.size() as usize);
                f.by_ref().take(MAX_PART + 1).read_to_end(&mut out)?;
                Ok(out)
            }
        }
    }
}

#[derive(Clone, Debug)]
pub struct MapFile {
    pub path: String,
    pub gamma: Option<f64>,
}

#[derive(Clone, Debug)]
pub struct RegionIn {
    pub id: String,
    pub res: (usize, usize),
    /// x, y (from the bottom), width, height in the buffer (0..1).
    pub rect: [f64; 4],
    pub warp: Option<String>,
    pub interpolation: String,
    pub alpha: Option<MapFile>,
    pub beta: Option<MapFile>,
}

#[derive(Clone, Debug)]
pub struct BufferIn {
    pub id: String,
    pub res: (usize, usize),
    pub regions: Vec<RegionIn>,
}

#[derive(Clone, Debug)]
pub struct Parsed {
    pub profile: String,
    pub version: String,
    pub buffers: Vec<BufferIn>,
}

pub fn parse(src: &mut Source) -> Result<Parsed> {
    let xml = String::from_utf8(src.read("mpcdi.xml")?).context("mpcdi.xml is not text")?;
    let root = parse_dom(xml.trim_start_matches('\u{feff}'))?;
    let int = |e: &El, names: &[&str]| e.attr(names).and_then(|v| v.trim().parse::<f64>().ok()).unwrap_or(0.0).max(0.0) as usize;
    let float = |e: &El, names: &[&str], d: f64| e.attr(names).and_then(|v| v.trim().parse::<f64>().ok()).unwrap_or(d);
    let mut filesets = vec![];
    root.find_all("fileset", &mut filesets);
    let file = |set: &El, kind: &str| set.kid(kind).and_then(|f| Some(MapFile { path: f.text_of("path")?, gamma: f.text_of("gammaEmbedded").and_then(|g| g.parse().ok()) }));
    let mut buffers = vec![];
    for b in root.kid("display").into_iter().flat_map(|d| d.all("buffer")) {
        let mut regions = vec![];
        for r in b.all("region") {
            let id = r.attr(&["id"]).unwrap_or("").to_string();
            let set = filesets.iter().find(|s| s.attr(&["region"]) == Some(id.as_str()));
            let warp = set.and_then(|s| s.kid("geometryWarpFile"));
            regions.push(RegionIn {
                res: (int(r, &["xResolution", "Xresolution"]), int(r, &["yResolution", "Yresolution"])),
                rect: [float(r, &["x"], 0.0), float(r, &["y"], 0.0), float(r, &["xSize", "xsize"], 1.0), float(r, &["ySize", "ysize"], 1.0)],
                warp: warp.and_then(|w| w.text_of("path")),
                interpolation: warp.and_then(|w| w.text_of("interpolation")).unwrap_or_else(|| "linear".into()),
                alpha: set.and_then(|s| file(s, "alphaMap")),
                beta: set.and_then(|s| file(s, "betaMap")),
                id,
            });
        }
        buffers.push(BufferIn { id: b.attr(&["id"]).unwrap_or("").to_string(), res: (int(b, &["xResolution", "Xresolution"]), int(b, &["yResolution", "Yresolution"])), regions });
    }
    Ok(Parsed { profile: root.attr(&["profile"]).unwrap_or("").to_string(), version: root.attr(&["version"]).unwrap_or("").to_string(), buffers })
}

/// A PFM picture: width, height, components (1 or 3) and values, first row at the top.
pub fn read_pfm(bytes: &[u8]) -> Result<(usize, usize, usize, Vec<f32>)> {
    let mut fields = vec![];
    let mut p = 0;
    while fields.len() < 4 {
        while p < bytes.len() && bytes[p].is_ascii_whitespace() {
            p += 1;
        }
        let s = p;
        while p < bytes.len() && !bytes[p].is_ascii_whitespace() {
            p += 1;
        }
        if s == p {
            bail!("not a PFM file");
        }
        fields.push(String::from_utf8_lossy(&bytes[s..p]).to_string());
        p += 1;
    }
    let comps = match fields[0].as_str() {
        "PF" => 3,
        "Pf" => 1,
        _ => bail!("not a PFM file"),
    };
    let (w, h): (usize, usize) = (fields[1].parse()?, fields[2].parse()?);
    let little = fields[3].parse::<f64>()? < 0.0;
    if w == 0 || h == 0 || w * h > 64 << 20 {
        bail!("unusable PFM size {w}×{h}");
    }
    let need = w * h * comps * 4;
    let data = bytes.get(p..p + need).ok_or_else(|| anyhow!("the PFM file is cut short"))?;
    let v = data.chunks_exact(4).map(|c| if little { f32::from_le_bytes([c[0], c[1], c[2], c[3]]) } else { f32::from_be_bytes([c[0], c[1], c[2], c[3]]) }).collect();
    Ok((w, h, comps, v))
}

/// A PNG blend map: width, height, channels (1 or 3) and values 0..1.
pub fn read_png(bytes: &[u8]) -> Result<(usize, usize, usize, Vec<f32>)> {
    let mut dec = png::Decoder::new(std::io::Cursor::new(bytes));
    dec.set_transformations(png::Transformations::EXPAND);
    let mut reader = dec.read_info()?;
    let mut buf = vec![0u8; reader.output_buffer_size().ok_or_else(|| anyhow!("the PNG is too large"))?];
    let info = reader.next_frame(&mut buf)?;
    let (w, h) = (info.width as usize, info.height as usize);
    let src = info.color_type.samples();
    let wide = info.bit_depth == png::BitDepth::Sixteen;
    let channels = if src >= 3 { 3 } else { 1 };
    let mut out = Vec::with_capacity(w * h * channels);
    for y in 0..h {
        let line = &buf[y * info.line_size..(y + 1) * info.line_size];
        for x in 0..w {
            for c in 0..channels {
                let k = x * src + c;
                out.push(if wide { u16::from_be_bytes([line[k * 2], line[k * 2 + 1]]) as f32 / 65535.0 } else { line[k] as f32 / 255.0 });
            }
        }
    }
    Ok((w, h, channels, out))
}

/// Bilinear value of component `c` at raster point (x, y) (0..1, y down) of a picture.
fn sample(data: &[f32], w: usize, h: usize, comps: usize, c: usize, x: f64, y: f64) -> f32 {
    let tx = (x * w as f64 - 0.5).clamp(0.0, (w - 1) as f64);
    let ty = (y * h as f64 - 0.5).clamp(0.0, (h - 1) as f64);
    let (i, j) = ((tx.floor() as usize).min(w.saturating_sub(2)), (ty.floor() as usize).min(h.saturating_sub(2)));
    let (i1, j1) = ((i + 1).min(w - 1), (j + 1).min(h - 1));
    let (ax, ay) = ((tx - i as f64) as f32, (ty - j as f64) as f32);
    let at = |i: usize, j: usize| data[(j * w + i) * comps + c];
    (at(i, j) * (1.0 - ax) + at(i1, j) * ax) * (1.0 - ay) + (at(i, j1) * (1.0 - ax) + at(i1, j1) * ax) * ay
}

/// Gives unseen nodes positions continued from seen neighbours (engine/calib.ts `extendUnseen`).
fn extend_unseen(uv: &mut [f32], cols: usize, rows: usize) {
    let n = cols * rows;
    let ok = |uv: &[f32], i: isize, j: isize| i >= 0 && j >= 0 && (i as usize) < cols && (j as usize) < rows && !uv[(j as usize * cols + i as usize) * 2].is_nan();
    let mut missing = (0..n).filter(|&k| uv[k * 2].is_nan()).count();
    if missing == n {
        for k in 0..n {
            uv[k * 2] = (k % cols) as f32 / (cols - 1) as f32;
            uv[k * 2 + 1] = (k / cols) as f32 / (rows - 1) as f32;
        }
        return;
    }
    while missing > 0 {
        let mut set = vec![];
        for j in 0..rows as isize {
            for i in 0..cols as isize {
                if ok(uv, i, j) {
                    continue;
                }
                let (mut sx, mut sy, mut count) = (0.0f32, 0.0f32, 0);
                for (di, dj) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                    if !ok(uv, i + di, j + dj) {
                        continue;
                    }
                    let a = ((j + dj) as usize * cols + (i + di) as usize) * 2;
                    if ok(uv, i + 2 * di, j + 2 * dj) {
                        let b = ((j + 2 * dj) as usize * cols + (i + 2 * di) as usize) * 2;
                        sx += 2.0 * uv[a] - uv[b];
                        sy += 2.0 * uv[a + 1] - uv[b + 1];
                    } else {
                        sx += uv[a];
                        sy += uv[a + 1];
                    }
                    count += 1;
                }
                if count > 0 {
                    set.push(((j as usize * cols + i as usize) * 2, sx / count as f32, sy / count as f32));
                }
            }
        }
        if set.is_empty() {
            break;
        }
        missing -= set.len();
        for (k, x, y) in set {
            uv[k] = x;
            uv[k + 1] = y;
        }
    }
}

/// A region turned into an output's calibration map, plus the colour gains (3-channel alpha maps)
/// and black level lift the output should play it with.
pub struct Imported {
    pub map: CalibMap,
    pub gain: Option<[f64; 3]>,
    pub lift: f64,
}

/// Converts a region (its warp, alpha and beta maps) into a calibration map for an output with
/// raster `res` and projector gamma `gamma`, sampled every `step` pixels.
pub fn region_map(src: &mut Source, r: &RegionIn, res: (usize, usize), gamma: f64, step: usize, wrap: bool) -> Result<Imported> {
    if !r.interpolation.eq_ignore_ascii_case("linear") {
        bail!("{}: only linear warp interpolation is supported (the file says {})", r.id, r.interpolation);
    }
    let warp = r.warp.as_ref().ok_or_else(|| anyhow!("{} has no geometry warp file", r.id))?;
    let (pw, ph, pc, pfm) = read_pfm(&src.read(warp)?)?;
    if pc != 3 {
        bail!("{}: the warp file has one value per pixel; MPCDI warps need u and v", r.id);
    }
    let alpha = match &r.alpha {
        Some(f) => Some((read_png(&src.read(&f.path)?)?, f.gamma.unwrap_or(1.0))),
        None => None,
    };
    let beta = match &r.beta {
        Some(f) => Some((read_png(&src.read(&f.path)?)?, f.gamma.unwrap_or(1.0))),
        None => None,
    };
    let step = step.max(2);
    let (cols, rows) = (res.0.div_ceil(step) + 1, res.1.div_ceil(step) + 1);
    let n = cols * rows;
    let mut uv = vec![f32::NAN; n * 2];
    let mut w = vec![0f32; n * 4];
    let mut lifts = vec![0f64; n];
    let (mut gsum, mut gcount) = ([0f64; 3], 0usize);
    let [rx, ry, rw, rh] = r.rect;
    for k in 0..n {
        let (x, y) = ((k % cols) as f64 / (cols - 1) as f64, (k / cols) as f64 / (rows - 1) as f64);
        let (u, v) = (sample(&pfm, pw, ph, 3, 0, x, y) as f64, sample(&pfm, pw, ph, 3, 1, x, y) as f64);
        if !u.is_finite() || !v.is_finite() {
            continue;
        }
        uv[k * 2] = (rx + rw * u) as f32;
        uv[k * 2 + 1] = (1.0 - (ry + rh * v)) as f32;
        // Blend weight in light: the alpha map decoded with its embedded gamma.
        let mut lin = [1f64; 3];
        if let Some(((aw, ah, ac, a), g)) = &alpha {
            for (c, l) in lin.iter_mut().enumerate() {
                *l = (sample(a, *aw, *ah, *ac, c.min(*ac - 1), x, y) as f64).clamp(0.0, 1.0).powf(*g);
            }
        }
        let top = lin.iter().cloned().fold(0.0, f64::max);
        if top > 0.25 {
            for c in 0..3 {
                gsum[c] += (lin[c] / top).powf(1.0 / gamma.max(0.1));
            }
            gcount += 1;
        }
        if let Some(((bw, bh, bc, b), g)) = &beta {
            let mut s = 0.0;
            for c in 0..*bc {
                s += sample(b, *bw, *bh, *bc, c, x, y) as f64;
            }
            // Light added to black → the value the output adds (its gamma).
            lifts[k] = (s / *bc as f64).clamp(0.0, 1.0).powf(*g).powf(1.0 / gamma.max(0.1));
        }
        w[k * 4] = top as f32;
        w[k * 4 + 2] = 1.0;
        w[k * 4 + 3] = 1.0;
    }
    let seen = (0..n).filter(|&k| !uv[k * 2].is_nan()).count();
    if seen == 0 {
        bail!("{}: the warp file maps no pixel", r.id);
    }
    extend_unseen(&mut uv, cols, rows);
    let lift = lifts.iter().cloned().fold(0.0, f64::max);
    if lift > 0.0 {
        for k in 0..n {
            w[k * 4 + 1] = (lifts[k] / lift) as f32;
        }
    }
    let gain = (gcount > 0).then(|| gsum.map(|s| s / gcount as f64)).filter(|g| (g[0] - g[1]).abs() > 0.01 || (g[0] - g[2]).abs() > 0.01).map(|g| {
        let top = g.iter().cloned().fold(0.0, f64::max).max(1e-6);
        g.map(|v| ((v / top) * 1000.0).round() / 1000.0)
    });
    Ok(Imported { map: CalibMap { cols, rows, res, uv, w, wrap }, gain, lift: (lift * 1000.0).round() / 1000.0 })
}

// ---------------------------------------------------------------- routes

fn screens_of(doc: &Value) -> Vec<ScreenInfo> {
    util::arr(doc, "screens").iter().map(|s| ScreenInfo {
        id: util::s(s, "id").to_string(),
        name: util::s(s, "name").to_string(),
        size: (s.get("width").and_then(Value::as_u64).unwrap_or(1920) as usize, s.get("height").and_then(Value::as_u64).unwrap_or(1080) as usize),
    }).collect()
}

fn res_of(o: &Value) -> Option<(usize, usize)> {
    let r = o.get("resolution")?;
    Some((r.get(0)?.as_f64()?.max(1.0) as usize, r.get(1)?.as_f64()?.max(1.0) as usize))
}

/// Writes every calibrated output of this computer into one .mpcdi file:
/// `{ file, scale?: 1|2|4, bits?: 8|16 }`.
async fn export(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let mut file = PathBuf::from(util::s(&b, "file"));
    if file.as_os_str().is_empty() || !file.parent().is_some_and(|p| p.as_os_str().is_empty() || p.is_dir()) {
        return Err(anyhow!("choose where to save the .mpcdi file").into());
    }
    if file.extension().is_none() {
        file.set_extension("mpcdi");
    }
    let scale = b.get("scale").and_then(Value::as_u64).unwrap_or(1) as usize;
    let bits = b.get("bits").and_then(Value::as_u64).unwrap_or(16) as u8;
    let doc = core.exhibit.read().as_ref().map(|l| l.doc.clone()).unwrap_or(Value::Null);
    let profile = core.site.read().profile.clone();
    let inst = crate::site::effective_installation(&doc, &profile);
    let mut outputs = vec![];
    for o in util::arr(&inst, "outputs") {
        let id = util::s(o, "id").to_string();
        if o.get("calib").is_none_or(Value::is_null) {
            continue;
        }
        let Some(stored) = crate::calib::read(&core, &id) else { continue };
        let map = CalibMap::from_json(&stored["map"]).with_context(|| format!("{}'s calibration", util::s(o, "name")))?;
        let source_screen = o.get("source").filter(|s| util::s(s, "type") == "screen").map(|s| util::s(s, "screen").to_string());
        let screen = Some(util::s(&stored["info"], "screen").to_string()).filter(|s| !s.is_empty()).or(source_screen).unwrap_or_default();
        outputs.push(ExportOutput { id, name: util::s(o, "name").to_string(), screen, res: res_of(o).unwrap_or(map.res), map, look: Look::of(o) });
    }
    let screens = screens_of(&doc);
    let generator = format!("OpenExhibit Studio {}", env!("CARGO_PKG_VERSION"));
    let target = file.clone();
    let (size, regions) = tokio::task::spawn_blocking(move || -> Result<(u64, Value)> {
        let (files, summary) = build(&outputs, &screens, scale, bits, &generator)?;
        Ok((write_zip(&target, &files)?, summary))
    })
    .await
    .map_err(|e| anyhow!("{e}"))??;
    Ok(Json(json!({ "file": file.to_string_lossy(), "bytes": size, "regions": regions })))
}

fn describe(p: &Parsed) -> Value {
    json!({
        "profile": p.profile,
        "version": p.version,
        "buffers": p.buffers.iter().map(|b| json!({
            "id": b.id,
            "res": [b.res.0, b.res.1],
            "regions": b.regions.iter().map(|r| json!({ "id": r.id, "res": [r.res.0, r.res.1], "rect": r.rect, "warp": r.warp.is_some(), "alpha": r.alpha.is_some(), "beta": r.beta.is_some() })).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
    })
}

/// What an MPCDI file holds (buffers and regions), to choose outputs for its regions: `{ file }`.
async fn inspect(Json(b): Json<Value>) -> ApiResult {
    let path = PathBuf::from(util::s(&b, "file"));
    let parsed = tokio::task::spawn_blocking(move || -> Result<Parsed> { parse(&mut Source::open(&path)?) }).await.map_err(|e| anyhow!("{e}"))??;
    let mut out = describe(&parsed);
    let mut problems = vec![];
    if !parsed.profile.eq_ignore_ascii_case("2d") {
        problems.push(format!("This file uses the “{}” profile; only the 2D profile (warp and blend for flat or curved content) can be imported.", parsed.profile));
    }
    if parsed.buffers.iter().all(|b| b.regions.is_empty()) {
        problems.push("The file names no regions.".to_string());
    }
    out["problems"] = json!(problems);
    Ok(Json(out))
}

/// Imports regions of an MPCDI file as calibration maps:
/// `{ file, screen, assign: { <region id>: <output id> } }`.
async fn import(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let path = PathBuf::from(util::s(&b, "file"));
    let screen = util::s(&b, "screen").to_string();
    let assign: Vec<(String, String)> = b.get("assign").and_then(Value::as_object).map(|m| m.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).filter(|(_, v)| !v.is_empty()).collect()).unwrap_or_default();
    if assign.is_empty() {
        return Err(anyhow!("choose an output for at least one region").into());
    }
    let doc = core.exhibit.read().as_ref().map(|l| l.doc.clone()).unwrap_or(Value::Null);
    let inst = crate::site::effective_installation(&doc, &core.site.read().profile);
    let screen_doc = util::arr(&doc, "screens").iter().find(|s| util::s(s, "id") == screen).cloned().ok_or_else(|| anyhow!("choose the screen the file's content is"))?;
    let wrap = screen_doc.get("wrap").and_then(Value::as_bool).unwrap_or(false);
    let mut jobs = vec![];
    for (region, output) in &assign {
        let o = util::arr(&inst, "outputs").iter().find(|o| util::s(o, "id") == output).cloned().ok_or_else(|| anyhow!("unknown output {output}"))?;
        jobs.push((region.clone(), o));
    }
    let file = path.clone();
    let converted = tokio::task::spawn_blocking(move || -> Result<Vec<(Value, Imported)>> {
        let mut src = Source::open(&file)?;
        let parsed = parse(&mut src)?;
        if !parsed.profile.eq_ignore_ascii_case("2d") {
            bail!("only the 2D profile can be imported (this file: {})", parsed.profile);
        }
        let mut out = vec![];
        for (region, o) in jobs {
            let r = parsed.buffers.iter().flat_map(|b| &b.regions).find(|r| r.id == region).ok_or_else(|| anyhow!("the file has no region {region}"))?;
            let res = res_of(&o).unwrap_or(r.res);
            let gamma = Look::of(&o).gamma;
            let step = if res.0 * res.1 / 64 <= 60_000 { 8 } else { 16 };
            out.push((o, region_map(&mut src, r, res, gamma, step, wrap)?));
        }
        Ok(out)
    })
    .await
    .map_err(|e| anyhow!("{e}"))??;
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mut ids = vec![];
    for (o, imp) in converted {
        let id = util::s(&o, "id").to_string();
        let map = imp.map.to_json();
        let version = util::sha256_bytes(map.to_string().as_bytes())[..12].to_string();
        let at = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();
        let region = assign.iter().find(|(_, out)| *out == id).map(|(r, _)| r.clone()).unwrap_or_default();
        crate::calib::write(&core, &id, &json!({ "version": version, "at": at, "map": map, "info": { "area": "mpcdi", "screen": screen, "file": name, "region": region } }))?;
        let mut color = o.get("color").cloned().unwrap_or_else(|| json!({}));
        color["blackLift"] = json!(imp.lift);
        if let Some(g) = imp.gain {
            color["gain"] = json!(g);
        }
        let mut patch = json!({ "calib": { "v": version, "at": at }, "color": color });
        let source = o.get("source").cloned().unwrap_or(Value::Null);
        if util::s(&source, "type") != "screen" || util::s(&source, "screen") != screen {
            patch["source"] = json!({ "type": "screen", "screen": screen, "view": [0, 0, 1, 1] });
        }
        crate::cluster::apply_site_change(&core, json!({ "id": id, "patch": patch }), false).await?;
        ids.push(id);
    }
    Ok(Json(json!({ "count": ids.len(), "outputs": ids })))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A map of a projector that shows content x 0.1..0.7 and y 0.2..0.9, with a blend ramp on its
    /// right third and some black level shortfall at the left.
    fn test_map(cols: usize, rows: usize) -> CalibMap {
        let n = cols * rows;
        let (mut uv, mut w) = (vec![0f32; n * 2], vec![0f32; n * 4]);
        for k in 0..n {
            let (x, y) = ((k % cols) as f32 / (cols - 1) as f32, (k / cols) as f32 / (rows - 1) as f32);
            uv[k * 2] = 0.1 + 0.6 * x + 0.02 * y;
            uv[k * 2 + 1] = 0.2 + 0.7 * y;
            w[k * 4] = if x > 0.66 { (1.0 - x) / 0.34 } else { 1.0 };
            w[k * 4 + 1] = if x < 0.2 { 1.0 } else { 0.0 };
            w[k * 4 + 2] = 0.9;
            w[k * 4 + 3] = 1.0;
        }
        CalibMap { cols, rows, res: (320, 180), uv, w, wrap: false }
    }

    fn mem(files: Vec<(String, Vec<u8>)>) -> Source {
        Source::Mem(files.into_iter().collect())
    }

    #[test]
    fn fine_adjustment_matches_the_renderer() {
        let w = Warp::from_json(&json!({ "corners": [[0.1, 0.0], [0.9, 0.05], [1.0, 1.0], [0.0, 0.95]], "grid": { "cols": 3, "rows": 3, "offsets": [[0,0],[0,0],[0,0],[0,0],[0.02,-0.01],[0,0],[0,0],[0,0],[0,0]] } }));
        assert!((w.point(0.0, 0.0)[0] - 0.1).abs() < 1e-9 && w.point(0.0, 0.0)[1].abs() < 1e-9);
        let c = w.point(1.0, 1.0);
        assert!((c[0] - 1.0).abs() < 1e-9 && (c[1] - 1.0).abs() < 1e-9);
        // The middle grid point moved by its offset on top of the corner pin.
        let base = apply_h(&w.h, 0.5, 0.5);
        let m = w.point(0.5, 0.5);
        assert!((m[0] - base[0] - 0.02).abs() < 1e-9 && (m[1] - base[1] + 0.01).abs() < 1e-9);
    }

    #[test]
    fn pixel_maps_follow_the_mesh_and_the_shader() {
        let map = test_map(21, 12);
        let look = Look { gain: [1.0, 0.8, 1.0], gamma: 2.0, lift: 0.1, ..Default::default() };
        let pm = pixel_maps(&map, &look, (320, 180), 320, 180);
        // Pixel centre (160.5, 90.5) → node position x = 0.5016, y = 0.5028.
        let t = 90 * 320 + 160;
        let (x, y) = (160.5 / 320.0, 90.5 / 180.0);
        assert!((pm.uv[t * 2] as f64 - (0.1 + 0.6 * x + 0.02 * y)).abs() < 1e-4, "{}", pm.uv[t * 2]);
        assert!((pm.uv[t * 2 + 1] as f64 - (0.2 + 0.7 * y)).abs() < 1e-4);
        // Weight 1 → √1 · gain 0.9, green gain 0.8.
        assert!((pm.alpha[t * 3] - 0.9).abs() < 1e-4 && (pm.alpha[t * 3 + 1] - 0.72).abs() < 1e-4, "{:?}", &pm.alpha[t * 3..t * 3 + 3]);
        // In the ramp: weight (1 − x)/0.34 → its square root.
        let t2 = 90 * 320 + 280;
        let wgt: f64 = (1.0 - 280.5 / 320.0) / 0.34;
        assert!((pm.alpha[t2 * 3] as f64 - 0.9 * wgt.sqrt()).abs() < 0.03, "{} vs {}", pm.alpha[t2 * 3], 0.9 * wgt.sqrt());
        // Black level lift only at the left, and nothing outside the content.
        assert!((pm.lift[90 * 320 + 10] - 0.1).abs() < 1e-4 && pm.lift[t] == 0.0);
    }

    #[test]
    fn content_edges_and_masks_cut_the_alpha() {
        // Content x runs −0.2..1.2 across the raster: the edges at 0 and 1 cut crisply.
        let (cols, rows) = (11, 6);
        let mut map = test_map(cols, rows);
        for k in 0..cols * rows {
            map.uv[k * 2] = -0.2 + 1.4 * (k % cols) as f32 / (cols - 1) as f32;
            map.w[k * 4] = 1.0;
            map.w[k * 4 + 2] = 1.0;
        }
        let look = Look { masks: vec![Mask { pts: vec![[0.4, 0.0], [0.6, 0.0], [0.6, 1.0], [0.4, 1.0]], feather: 0.0, invert: false }], ..Default::default() };
        let pm = pixel_maps(&map, &look, (320, 180), 320, 180);
        let a = |x: usize| pm.alpha[(90 * 320 + x) * 3];
        assert_eq!(a(10), 0.0, "content x < 0");
        assert_eq!(a(315), 0.0, "content x > 1");
        assert!((a(80) - 1.0).abs() < 1e-5, "inside the content");
        assert!(a(160) < 1e-5, "hidden by the mask");
        // Edge pixel: partly inside (anti-aliased like the shader).
        let edge = (0..320).find(|&x| a(x) > 0.0).unwrap();
        assert!((44..=47).contains(&edge), "{edge}");
    }

    #[test]
    fn export_reads_back_the_same_map() {
        let map = test_map(41, 23);
        let look = Look { gain: [1.0, 1.0, 1.0], gamma: 2.2, lift: 0.05, ..Default::default() };
        let out = ExportOutput { id: "p1".into(), name: "Left & centre <1>".into(), screen: "s1".into(), res: (320, 180), map: map.clone(), look };
        let screens = vec![ScreenInfo { id: "s1".into(), name: "Wall".into(), size: (3840, 1080) }];
        let (files, summary) = build(&[out], &screens, 1, 16, "test").unwrap();
        let xml = String::from_utf8(files[0].1.clone()).unwrap();
        assert!(xml.contains("profile=\"2d\"") && xml.contains("id=\"Left &amp; centre &lt;1&gt;\"") && xml.contains("<interpolation>linear</interpolation>"), "{xml}");
        assert!(xml.contains("xSize=") && xml.contains("xsize=") && xml.contains("Xresolution=\"320\""));
        let rect = &summary[0]["rect"];
        // Region: content x 0.1..0.72, y (from the bottom) 0.1..0.8.
        assert!((rect[0].as_f64().unwrap() - 0.1).abs() < 0.01 && (rect[2].as_f64().unwrap() - 0.62).abs() < 0.01, "{rect}");
        assert!((rect[1].as_f64().unwrap() - 0.1).abs() < 0.01 && (rect[3].as_f64().unwrap() - 0.7).abs() < 0.01, "{rect}");
        // The warp file's first row is the top of the picture: v there is near 1 (top of the region).
        let pfm = &files.iter().find(|f| f.0.ends_with(".pfm")).unwrap().1;
        let (pw, ph, pc, data) = read_pfm(pfm).unwrap();
        assert_eq!((pw, ph, pc), (320, 180, 3));
        assert!(data[1] > 0.95 && data[(179 * 320) * 3 + 1] < 0.05, "{} {}", data[1], data[(179 * 320) * 3 + 1]);
        assert!(files.iter().any(|f| f.0.starts_with("BetaMap~")));

        let mut src = mem(files);
        let parsed = parse(&mut src).unwrap();
        assert_eq!(parsed.profile, "2d");
        assert_eq!(parsed.buffers[0].id, "Wall");
        assert_eq!(parsed.buffers[0].res, (3840, 1080));
        let r = &parsed.buffers[0].regions[0];
        assert_eq!(r.id, "Left & centre <1>");
        assert_eq!(r.res, (320, 180));
        let imp = region_map(&mut src, r, (320, 180), 2.2, 8, false).unwrap();
        assert!((imp.lift - 0.05).abs() < 0.002, "{}", imp.lift);
        assert!(imp.gain.is_none());
        // Every node lands where the original map put it (both sampled on the raster).
        let m = &imp.map;
        let mut worst = 0f64;
        for k in 0..m.cols * m.rows {
            let (x, y) = ((k % m.cols) as f64 / (m.cols - 1) as f64, (k / m.cols) as f64 / (m.rows - 1) as f64);
            // Away from the outermost half pixel (warp maps hold pixel centres).
            if !(0.01..=0.99).contains(&x) || !(0.01..=0.99).contains(&y) {
                continue;
            }
            worst = worst.max((m.uv[k * 2] as f64 - (0.1 + 0.6 * x + 0.02 * y)).abs()).max((m.uv[k * 2 + 1] as f64 - (0.2 + 0.7 * y)).abs());
            // Blend weight: alpha decoded with gamma 2.2 is the light weight times gain^2.2.
            let want = if x > 0.66 { (1.0 - x) / 0.34 } else { 1.0 } * 0.9f64.powf(2.2);
            assert!((m.w[k * 4] as f64 - want).abs() < 0.03, "weight at {x:.3}: {} vs {want}", m.w[k * 4]);
        }
        assert!(worst < 2e-4, "{worst}");
    }

    #[test]
    fn colour_alpha_maps_become_gains_and_eight_bit_maps_read() {
        let map = test_map(21, 12);
        let look = Look { gain: [1.0, 0.8, 0.9], gamma: 2.2, ..Default::default() };
        let out = ExportOutput { id: "p1".into(), name: "P".into(), screen: "s1".into(), res: (320, 180), map, look };
        let (files, _) = build(&[out], &[], 2, 8, "test").unwrap();
        let alpha = &files.iter().find(|f| f.0.starts_with("AlphaMap~")).unwrap().1;
        let (aw, ah, ac, _) = read_png(alpha).unwrap();
        assert_eq!((aw, ah, ac), (160, 90, 3));
        assert!(!files.iter().any(|f| f.0.starts_with("BetaMap~")));
        let mut src = mem(files);
        let parsed = parse(&mut src).unwrap();
        let imp = region_map(&mut src, &parsed.buffers[0].regions[0], (320, 180), 2.2, 16, false).unwrap();
        let g = imp.gain.unwrap();
        assert!((g[0] - 1.0).abs() < 0.01 && (g[1] - 0.8).abs() < 0.02 && (g[2] - 0.9).abs() < 0.02, "{g:?}");
    }

    #[test]
    fn reads_other_spellings_and_rejects_bad_parts() {
        let xml = r#"<?xml version="1.0"?><MPCDI profile="2d" geometry="1" version="1.0"><display><buffer id="b" Xresolution="100" Yresolution="50"><region id="r1" Xresolution="4" Yresolution="2" x="0.5" y="0" xsize="0.5" ysize="1"/></buffer></display><files><fileset region="r1"><geometryWarpFile><path>w.pfm</path><interpolation>linear</interpolation></geometryWarpFile></fileset></files></MPCDI>"#;
        let mut pfm = b"PF\n4 2\n-1.0\n".to_vec();
        for y in 0..2 {
            for x in 0..4 {
                for f in [(x as f32 + 0.5) / 4.0, 1.0 - (y as f32 + 0.5) / 2.0, f32::NAN] {
                    pfm.extend_from_slice(&f.to_le_bytes());
                }
            }
        }
        let mut src = mem(vec![("mpcdi.xml".into(), xml.as_bytes().to_vec()), ("W.PFM".into(), pfm)]);
        let p = parse(&mut src).unwrap();
        let r = &p.buffers[0].regions[0];
        assert_eq!((p.buffers[0].res, r.res, r.rect), ((100, 50), (4, 2), [0.5, 0.0, 0.5, 1.0]));
        let imp = region_map(&mut src, r, (4, 4), 2.2, 2, false).unwrap();
        // The middle of the picture shows the middle of the region: buffer x 0.75, y 0.5.
        let m = &imp.map;
        let k = (m.rows / 2) * m.cols + m.cols / 2;
        assert!((m.uv[k * 2] - 0.75).abs() < 1e-5 && (m.uv[k * 2 + 1] - 0.5).abs() < 1e-5, "{} {}", m.uv[k * 2], m.uv[k * 2 + 1]);
        assert!((m.w[k * 4] - 1.0).abs() < 1e-6, "no alpha map = full weight");
        assert!(Source::Mem(HashMap::new()).read("../etc/passwd").is_err());
        assert!(read_pfm(b"P6\n1 1\n255\n").is_err());
        assert!(read_pfm(b"PF\n100 100\n-1.0\n\0\0").is_err());
    }
}
