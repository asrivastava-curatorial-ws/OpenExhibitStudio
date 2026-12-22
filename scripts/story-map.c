// A made-up archipelago for the Story example (the island of Sereth): parchment land with shaded hills and contour
// lines, rivers, the sea with ripple lines along the coasts, rhumb lines from a compass rose and a double frame. Raw
// RGB on stdout (W×H). Named places are snapped to the map (onto land, the coast, the sea or a peak) and written to a
// file, so markers sit where they belong.
//
//   gcc -O3 -march=native -ffast-math -o /tmp/story-map scripts/story-map.c -lm
//   /tmp/story-map 1800 1200 wanted.txt found.txt > map.rgb
//   wanted.txt: lines "name land|coast|sea|peak X Y" (X, Y in map heights: 0 … W/H, 0 … 1)
//   found.txt:  lines "name x y d" (pixels; d is the distance to the coast, positive on land)
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int W, H;

static uint32_t hash2(int x, int y) {
  uint32_t h = (uint32_t)x * 374761393u + (uint32_t)y * 668265263u + 1442695041u;
  h = (h ^ (h >> 13)) * 1274126177u;
  return h ^ (h >> 16);
}

static float vnoise(float x, float y) {
  int xi = (int)floorf(x), yi = (int)floorf(y);
  float fx = x - xi, fy = y - yi;
  float u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  float a = hash2(xi, yi) / 4294967296.0f, b = hash2(xi + 1, yi) / 4294967296.0f;
  float c = hash2(xi, yi + 1) / 4294967296.0f, d = hash2(xi + 1, yi + 1) / 4294967296.0f;
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

static float fbm(float x, float y, int oct) {
  float s = 0, amp = 0.5f, norm = 0;
  for (int o = 0; o < oct; o++) {
    s += amp * vnoise(x, y);
    norm += amp;
    x = x * 2.03f + 17.1f;
    y = y * 2.03f + 31.7f;
    amp *= 0.5f;
  }
  return s / norm;
}

static float clampf(float v, float a, float b) { return v < a ? a : v > b ? b : v; }
static float smooth(float a, float b, float v) {
  float t = clampf((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
static float mixf(float a, float b, float t) { return a + (b - a) * t; }

typedef struct { float x, y, rx, ry, a, w; } Blob;

// Land: the main island with its northern highland, western cape and eastern downs; Glass Isle; the Twins; and the
// coast of Eastreach on the right, across the Grey Expanse.
static const Blob LAND[] = {
  {0.60f, 0.53f, 0.35f, 0.28f, -0.30f, 1.0f},
  {0.50f, 0.31f, 0.17f, 0.13f, 0.20f, 0.9f},
  {0.29f, 0.62f, 0.15f, 0.065f, 0.45f, 0.8f},
  {0.83f, 0.42f, 0.12f, 0.10f, 0.0f, 0.8f},
  {0.16f, 0.29f, 0.075f, 0.05f, -0.4f, 0.9f},
  {0.31f, 0.87f, 0.032f, 0.026f, 0.0f, 1.0f},
  {0.375f, 0.905f, 0.026f, 0.022f, 0.0f, 1.0f},
  {1.47f, 0.47f, 0.20f, 0.62f, 0.1f, 1.0f},
};
// Water cut into the land: the harbour bay on the south coast.
static const Blob BAY[] = {
  {0.655f, 0.755f, 0.070f, 0.052f, 0.25f, 1.25f},
};
#define COUNT(a) (int)(sizeof(a) / sizeof(*(a)))

static float blob(const Blob *b, float X, float Y) {
  float dx = X - b->x, dy = Y - b->y, c = cosf(b->a), s = sinf(b->a);
  float u = (dx * c + dy * s) / b->rx, v = (-dx * s + dy * c) / b->ry;
  return 1 - sqrtf(u * u + v * v);
}

/** Positive on land. The blobs are bent by a smooth warp and roughened, so coasts get capes, coves and inlets. */
static float landField(float X, float Y) {
  float wx = X + 0.11f * (fbm(X * 2.1f + 1.3f, Y * 2.1f + 9.1f, 4) - 0.5f) * 2;
  float wy = Y + 0.11f * (fbm(X * 2.1f + 7.7f, Y * 2.1f + 3.3f, 4) - 0.5f) * 2;
  float m = -1.0f;
  for (int i = 0; i < COUNT(LAND); i++) {
    float v = LAND[i].w * blob(&LAND[i], wx, wy);
    float k = 0.12f, h = clampf(0.5f + 0.5f * (v - m) / k, 0, 1);
    m = mixf(m, v, h) + k * h * (1 - h);
  }
  for (int i = 0; i < COUNT(BAY); i++) m -= BAY[i].w * smooth(-0.3f, 0.35f, blob(&BAY[i], X + (wx - X) * 0.4f, Y + (wy - Y) * 0.4f)) * 0.95f;
  m += 0.80f * (fbm(X * 3.3f + 3.1f, Y * 3.3f + 7.3f, 5) - 0.5f) + 0.30f * (fbm(X * 13.0f, Y * 13.0f, 4) - 0.5f);
  return m;
}

static float segDist2(float px, float py, float ax, float ay, float bx, float by, float *t) {
  float vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy;
  float s = l2 > 0 ? clampf(((px - ax) * vx + (py - ay) * vy) / l2, 0, 1) : 0;
  if (t) *t = s;
  float qx = px - (ax + vx * s), qy = py - (ay + vy * s);
  return qx * qx + qy * qy;
}

/** Height on land (0 … about 1.6): rising inland, Mount Varrow in the north, a ridge to the south-east, uplands on
 *  Eastreach, rugged detail on high ground. */
static float elevation(float X, float Y, float L) {
  float e = smooth(0.0f, 0.55f, L) * 0.5f;
  float dm = (X - 0.50f) * (X - 0.50f) + (Y - 0.30f) * (Y - 0.30f);
  e += 0.95f * expf(-dm / 0.0045f);
  float t;
  float d2 = segDist2(X, Y, 0.50f, 0.30f, 0.80f, 0.45f, &t);
  e += 0.40f * (1 - t * 0.6f) * expf(-d2 / 0.0012f) * (0.5f + fbm(X * 8, Y * 8, 3));
  if (X > 1.2f) e += 0.45f * smooth(1.25f, 1.5f, X) * fbm(X * 3 + 5, Y * 3, 4);
  e += 0.22f * smooth(0.0f, 0.3f, L) * (fbm(X * 5 + 2, Y * 5 + 8, 4) - 0.35f);
  float r = 1 - fabsf(2 * fbm(X * 7 + 11, Y * 7 + 5, 4) - 1);
  e += (0.12f + 0.45f * e) * r * r * 0.6f;
  return e;
}

// Felzenszwalb–Huttenlocher squared Euclidean distance transform.
static void edt1(const double *f, int n, double *d, int *v, double *z) {
  int k = 0;
  v[0] = 0;
  z[0] = -1e300;
  z[1] = 1e300;
  for (int q = 1; q < n; q++) {
    double s = ((f[q] + (double)q * q) - (f[v[k]] + (double)v[k] * v[k])) / (2.0 * q - 2.0 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + (double)q * q) - (f[v[k]] + (double)v[k] * v[k])) / (2.0 * q - 2.0 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = 1e300;
  }
  k = 0;
  for (int q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (double)(q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/** Squared distance of every pixel to the nearest seed (seed[i] != 0). */
static void edt(const unsigned char *seed, float *out) {
  int n = W > H ? W : H;
  double *f = malloc(sizeof(double) * n), *d = malloc(sizeof(double) * n), *z = malloc(sizeof(double) * (n + 1));
  int *v = malloc(sizeof(int) * n);
  double *tmp = malloc(sizeof(double) * W * H);
  for (int x = 0; x < W; x++) {
    for (int y = 0; y < H; y++) f[y] = seed[y * W + x] ? 0 : 1e20;
    edt1(f, H, d, v, z);
    for (int y = 0; y < H; y++) tmp[y * W + x] = d[y];
  }
  for (int y = 0; y < H; y++) {
    for (int x = 0; x < W; x++) f[x] = tmp[y * W + x];
    edt1(f, W, d, v, z);
    for (int x = 0; x < W; x++) out[y * W + x] = (float)d[x];
  }
  free(f), free(d), free(z), free(v), free(tmp);
}

typedef struct { float r, g, b; } RGB;
static RGB rgb(float r, float g, float b) { RGB c = {r, g, b}; return c; }
static RGB mixc(RGB a, RGB b, float t) { return rgb(mixf(a.r, b.r, t), mixf(a.g, b.g, t), mixf(a.b, b.b, t)); }
static RGB scalec(RGB a, float k) { return rgb(a.r * k, a.g * k, a.b * k); }

static RGB *img;
static void blend(int x, int y, RGB c, float a) {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  RGB *p = &img[y * W + x];
  *p = mixc(*p, c, clampf(a, 0, 1));
}

/** A line of varying width (each pixel takes its strongest cover, so joins do not darken), faded where `cover`
 *  (land) is low when `cover` is given. */
static float *acc;
static void stroke(const float *pts, int n, float w0, float w1, RGB c, const float *cover) {
  if (!acc) acc = calloc((size_t)W * H, sizeof(float));
  float total = 0;
  for (int i = 1; i < n; i++) total += hypotf(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1]);
  if (total <= 0) return;
  float run = 0;
  int bx0 = W, by0 = H, bx1 = -1, by1 = -1;
  for (int i = 1; i < n; i++) {
    float ax = pts[2 * i - 2], ay = pts[2 * i - 1], bx = pts[2 * i], by = pts[2 * i + 1];
    float len = hypotf(bx - ax, by - ay);
    float wa = mixf(w0, w1, run / total), wb = mixf(w0, w1, (run + len) / total);
    run += len;
    float r = fmaxf(wa, wb) / 2 + 1.5f;
    int x0 = (int)floorf(fminf(ax, bx) - r), x1 = (int)ceilf(fmaxf(ax, bx) + r);
    int y0 = (int)floorf(fminf(ay, by) - r), y1 = (int)ceilf(fmaxf(ay, by) + r);
    if (x0 < 0) x0 = 0;
    if (y0 < 0) y0 = 0;
    if (x1 > W - 1) x1 = W - 1;
    if (y1 > H - 1) y1 = H - 1;
    if (x0 < bx0) bx0 = x0;
    if (y0 < by0) by0 = y0;
    if (x1 > bx1) bx1 = x1;
    if (y1 > by1) by1 = y1;
    for (int y = y0; y <= y1; y++)
      for (int x = x0; x <= x1; x++) {
        float t;
        float d = sqrtf(segDist2(x + 0.5f, y + 0.5f, ax, ay, bx, by, &t));
        float a = clampf(mixf(wa, wb, t) / 2 + 0.5f - d, 0, 1);
        float *q = &acc[y * W + x];
        if (a > *q) *q = a;
      }
  }
  for (int y = by0; y <= by1; y++)
    for (int x = bx0; x <= bx1; x++) {
      float *q = &acc[y * W + x];
      if (*q > 0) blend(x, y, c, *q * (cover ? cover[y * W + x] : 1));
      *q = 0;
    }
}

/** Catmull-Rom through map-unit points → pixel points, with a gentle meander. */
static int smoothPath(const float *in, int n, float *out, int steps, float wiggle, float seed) {
  int m = 0;
  float run = 0, px = 0, py = 0;
  for (int i = 0; i < n - 1; i++) {
    int i0 = i > 0 ? i - 1 : 0, i3 = i + 2 < n ? i + 2 : n - 1;
    for (int s = 0; s < steps; s++) {
      float t = (float)s / steps, t2 = t * t, t3 = t2 * t;
      float x = 0.5f * ((2 * in[2 * i]) + (-in[2 * i0] + in[2 * i + 2]) * t + (2 * in[2 * i0] - 5 * in[2 * i] + 4 * in[2 * i + 2] - in[2 * i3]) * t2 + (-in[2 * i0] + 3 * in[2 * i] - 3 * in[2 * i + 2] + in[2 * i3]) * t3);
      float y = 0.5f * ((2 * in[2 * i + 1]) + (-in[2 * i0 + 1] + in[2 * i + 3]) * t + (2 * in[2 * i0 + 1] - 5 * in[2 * i + 1] + 4 * in[2 * i + 3] - in[2 * i3 + 1]) * t2 + (-in[2 * i0 + 1] + 3 * in[2 * i + 1] - 3 * in[2 * i + 3] + in[2 * i3 + 1]) * t3);
      out[2 * m] = x * H;
      out[2 * m + 1] = y * H;
      m++;
    }
  }
  out[2 * m] = in[2 * n - 2] * H;
  out[2 * m + 1] = in[2 * n - 1] * H;
  m++;
  // Meander: push each point along its normal.
  for (int i = 0; i < m; i++) {
    if (i) run += hypotf(out[2 * i] - px, out[2 * i + 1] - py);
    px = out[2 * i], py = out[2 * i + 1];
  }
  float *copy = malloc(sizeof(float) * 2 * m);
  memcpy(copy, out, sizeof(float) * 2 * m);
  run = 0;
  for (int i = 0; i < m; i++) {
    int a = i > 0 ? i - 1 : 0, b = i < m - 1 ? i + 1 : m - 1;
    float tx = copy[2 * b] - copy[2 * a], ty = copy[2 * b + 1] - copy[2 * a + 1], tl = hypotf(tx, ty) + 1e-6f;
    if (i) run += hypotf(copy[2 * i] - copy[2 * i - 2], copy[2 * i + 1] - copy[2 * i - 1]);
    float k = (fbm(run * 0.018f + seed, seed * 3.1f, 5) - 0.5f) * 2 * wiggle * smooth(0, 40, run) * (i == m - 1 ? 0 : 1);
    out[2 * i] = copy[2 * i] - ty / tl * k;
    out[2 * i + 1] = copy[2 * i + 1] + tx / tl * k;
  }
  free(copy);
  return m;
}

static int inTri(float px, float py, const float *t) {
  float d1 = (px - t[2]) * (t[1] - t[3]) - (t[0] - t[2]) * (py - t[3]);
  float d2 = (px - t[4]) * (t[3] - t[5]) - (t[2] - t[4]) * (py - t[5]);
  float d3 = (px - t[0]) * (t[5] - t[1]) - (t[4] - t[0]) * (py - t[1]);
  int neg = (d1 < 0) || (d2 < 0) || (d3 < 0), pos = (d1 > 0) || (d2 > 0) || (d3 > 0);
  return !(neg && pos);
}
static void fillTri(const float *t, RGB c, float alpha) {
  int x0 = (int)floorf(fminf(t[0], fminf(t[2], t[4]))), x1 = (int)ceilf(fmaxf(t[0], fmaxf(t[2], t[4])));
  int y0 = (int)floorf(fminf(t[1], fminf(t[3], t[5]))), y1 = (int)ceilf(fmaxf(t[1], fmaxf(t[3], t[5])));
  for (int y = y0; y <= y1; y++)
    for (int x = x0; x <= x1; x++) {
      int hit = 0;
      for (int sy = 0; sy < 4; sy++)
        for (int sx = 0; sx < 4; sx++) hit += inTri(x + (sx + 0.5f) / 4, y + (sy + 0.5f) / 4, t);
      if (hit) blend(x, y, c, alpha * hit / 16.0f);
    }
}
static void ring(float cx, float cy, float r, float w, RGB c, float alpha) {
  for (int y = (int)(cy - r - w - 2); y <= (int)(cy + r + w + 2); y++)
    for (int x = (int)(cx - r - w - 2); x <= (int)(cx + r + w + 2); x++) {
      float d = fabsf(hypotf(x + 0.5f - cx, y + 0.5f - cy) - r);
      blend(x, y, c, alpha * clampf(w / 2 + 0.5f - d, 0, 1));
    }
}
static void line(float ax, float ay, float bx, float by, float w, RGB c, float alpha) {
  float pts[4] = {ax, ay, bx, by};
  (void)alpha;
  stroke(pts, 2, w, w, c, NULL);
}

int main(int argc, char **argv) {
  if (argc < 5) {
    fprintf(stderr, "usage: story-map W H wanted.txt found.txt > map.rgb\n");
    return 1;
  }
  W = atoi(argv[1]);
  H = atoi(argv[2]);
  size_t N = (size_t)W * H;
  float *L = malloc(sizeof(float) * N), *E = malloc(sizeof(float) * N), *cov = malloc(sizeof(float) * N);
  float *dl = malloc(sizeof(float) * N), *ds = malloc(sizeof(float) * N);
  unsigned char *land = malloc(N), *sea = malloc(N);
  img = malloc(sizeof(RGB) * N);

  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) L[y * W + x] = landField((x + 0.5f) / H, (y + 0.5f) / H);
  // Anti-aliased coast: the field over its slope is a distance in pixels.
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      int i = y * W + x;
      float gx = (L[y * W + (x < W - 1 ? x + 1 : x)] - L[y * W + (x > 0 ? x - 1 : x)]) * 0.5f;
      float gy = (L[(y < H - 1 ? y + 1 : y) * W + x] - L[(y > 0 ? y - 1 : y) * W + x]) * 0.5f;
      float g = sqrtf(gx * gx + gy * gy) + 1e-6f;
      cov[i] = clampf(0.5f + L[i] / g, 0, 1);
      land[i] = cov[i] >= 0.5f;
      sea[i] = !land[i];
    }
  edt(land, ds); // sea pixels: distance to land
  edt(sea, dl);  // land pixels: distance to the sea
  float *D = malloc(sizeof(float) * N);
  for (size_t i = 0; i < N; i++) D[i] = land[i] ? sqrtf(dl[i]) - 0.5f : -(sqrtf(ds[i]) - 0.5f);
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      int i = y * W + x;
      E[i] = land[i] || cov[i] > 0 ? elevation((x + 0.5f) / H, (y + 0.5f) / H, L[i]) * smooth(-1, 6, D[i]) : 0;
    }

  // The compass rose sits in open water near the bottom left.
  float roseR = H * 0.075f, rx = H * 0.12f, ry = H * 0.86f;
  {
    float best = 1e30f;
    for (int y = (int)(H * 0.6f); y < H - 40; y += 2)
      for (int x = 40; x < W / 3; x += 2) {
        int i = y * W + x;
        if (land[i] || -D[i] < roseR * 1.35f) continue;
        float d = hypotf(x - H * 0.12f, y - H * 0.86f);
        if (d < best) best = d, rx = x, ry = y;
      }
  }

  const RGB low = rgb(222, 205, 164), mid = rgb(206, 183, 135), high = rgb(170, 143, 98), peak = rgb(140, 116, 80);
  const RGB green = rgb(188, 196, 146), shallow = rgb(98, 140, 150), deep = rgb(46, 82, 98), rip = rgb(182, 205, 204);
  const RGB ink = rgb(66, 49, 32);
  const float lx = -1, ly = -1, lz = 1.5f, ll = sqrtf(lx * lx + ly * ly + lz * lz);
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      int i = y * W + x;
      float X = (x + 0.5f) / H, Y = (y + 0.5f) / H;
      // The sea: deeper away from land, ripple lines along the coast, rhumb lines from the rose.
      float dsea = fmaxf(0, -D[i]);
      RGB s = mixc(shallow, deep, smooth(0, 130, dsea));
      s = scalec(s, 0.94f + 0.12f * fbm(X * 5 + 40, Y * 5, 4));
      if (dsea > 5 && dsea < 58) {
        float m = fmodf(dsea - 5, 10.0f), dd = fminf(m, 10 - m);
        s = mixc(s, rip, clampf(1 - dd / 0.9f, 0, 1) * 0.5f * (1 - dsea / 58));
      }
      float ax = x + 0.5f - rx, ay = y + 0.5f - ry, rr = hypotf(ax, ay);
      if (rr > roseR * 1.05f) {
        float th = atan2f(ay, ax), step = (float)M_PI / 8, m = roundf(th / step) * step;
        float perp = rr * fabsf(sinf(th - m));
        s = mixc(s, rgb(28, 52, 64), clampf(0.8f - perp, 0, 1) * 0.28f * (1 - smooth(H * 0.2f, H * 1.2f, rr)));
      }
      // The land: colour by height, a green coastal fringe, hill shading and contour lines.
      float e = E[i];
      int xa = x > 0 ? x - 1 : x, xb = x < W - 1 ? x + 1 : x, ya = y > 0 ? y - 1 : y, yb = y < H - 1 ? y + 1 : y;
      float gx = (E[y * W + xb] - E[y * W + xa]) * 0.5f, gy = (E[yb * W + x] - E[ya * W + x]) * 0.5f;
      float Z = 62;
      float nx = -gx * Z, ny = -gy * Z, nz = 1, nl = sqrtf(nx * nx + ny * ny + 1);
      float shade = (nx * lx + ny * ly + nz * lz) / (nl * ll) - lz / ll;
      RGB c = mixc(low, mid, smooth(0.1f, 0.5f, e));
      c = mixc(c, high, smooth(0.5f, 0.95f, e));
      c = mixc(c, peak, smooth(0.95f, 1.4f, e));
      c = mixc(c, green, 0.4f * (1 - smooth(3, 45, D[i])) * (1 - smooth(0.25f, 0.5f, e)));
      c = scalec(c, clampf(1 + 1.4f * shade, 0.55f, 1.3f));
      float gl = sqrtf(gx * gx + gy * gy) + 1e-6f, step = 0.16f, fr = e / step, dc = fabsf(fr - roundf(fr)) * step / gl;
      if (e > 0.12f) c = mixc(c, ink, clampf(1 - dc / 0.75f, 0, 1) * 0.16f);
      c = scalec(c, 0.95f + 0.09f * fbm(X * 9 + 3, Y * 9 + 9, 4));
      RGB p = mixc(s, c, cov[i]);
      // The coast line.
      float gx2 = (L[y * W + xb] - L[y * W + xa]) * 0.5f, gy2 = (L[yb * W + x] - L[ya * W + x]) * 0.5f;
      float edge = fabsf(L[i]) / (sqrtf(gx2 * gx2 + gy2 * gy2) + 1e-6f);
      p = mixc(p, ink, clampf(1.6f - edge, 0, 1) * 0.85f);
      img[i] = p;
    }

  // Rivers.
  static const float LUME[] = {0.505f, 0.33f, 0.53f, 0.38f, 0.545f, 0.43f, 0.575f, 0.47f, 0.585f, 0.52f, 0.61f, 0.57f, 0.625f, 0.62f, 0.645f, 0.665f, 0.65f, 0.70f, 0.655f, 0.74f};
  static const float WEND[] = {0.48f, 0.335f, 0.455f, 0.37f, 0.43f, 0.405f, 0.40f, 0.44f, 0.375f, 0.475f, 0.345f, 0.505f, 0.31f, 0.54f, 0.27f, 0.565f, 0.22f, 0.59f, 0.17f, 0.61f, 0.12f, 0.62f};
  static const float FAR[] = {1.40f, 0.18f, 1.35f, 0.28f, 1.31f, 0.37f, 1.26f, 0.43f, 1.19f, 0.47f};
  const float *rivers[] = {LUME, WEND, FAR};
  const int counts[] = {COUNT(LUME) / 2, COUNT(WEND) / 2, COUNT(FAR) / 2};
  float *path = malloc(sizeof(float) * 2 * 4000);
  for (int r = 0; r < 3; r++) {
    int m = smoothPath(rivers[r], counts[r], path, 16, 22.0f, 3.7f + r * 11);
    stroke(path, m, 1.3f, 3.8f, rgb(72, 118, 142), cov);
  }

  // The compass rose: eight points, half light and half dark, in a ring.
  RGB dark = rgb(70, 52, 34), light = rgb(236, 222, 188);
  ring(rx, ry, roseR * 0.72f, 2.2f, dark, 0.9f);
  ring(rx, ry, roseR * 0.78f, 1.0f, dark, 0.7f);
  for (int pass = 0; pass < 2; pass++)
    for (int k = 0; k < 8; k++) {
      int longp = k % 2 == 0;
      if ((pass == 0) != !longp) continue; // short points first, long ones over them
      float a = k * (float)M_PI / 4 - (float)M_PI / 2, len = roseR * (longp ? 1.0f : 0.58f), base = roseR * (longp ? 0.17f : 0.13f);
      float tx = rx + cosf(a) * len, ty = ry + sinf(a) * len;
      float lx2 = rx + cosf(a - (float)M_PI / 2) * base, ly2 = ry + sinf(a - (float)M_PI / 2) * base;
      float rx2 = rx + cosf(a + (float)M_PI / 2) * base, ry2 = ry + sinf(a + (float)M_PI / 2) * base;
      float t1[6] = {rx, ry, tx, ty, lx2, ly2}, t2[6] = {rx, ry, tx, ty, rx2, ry2};
      fillTri(t1, light, 1);
      fillTri(t2, dark, 1);
    }
  ring(rx, ry, roseR * 0.07f, 3.0f, dark, 1);
  // "N" above the north point.
  {
    float nx = rx, ny = ry - roseR - roseR * 0.22f, s = roseR * 0.11f;
    line(nx - s, ny + s, nx - s, ny - s, 3.0f, dark, 1);
    line(nx - s, ny - s, nx + s, ny + s, 3.0f, dark, 1);
    line(nx + s, ny + s, nx + s, ny - s, 3.0f, dark, 1);
  }

  // Paper: grain, a vignette and a double frame.
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      int i = y * W + x;
      float ax = fabsf(2.0f * x / W - 1), ay = fabsf(2.0f * y / H - 1), v = fmaxf(ax, ay);
      RGB p = scalec(img[i], (1 - 0.22f * v * v * v * v) * (0.97f + 0.06f * fbm(x / 70.0f, y / 70.0f, 4)));
      float g = (hash2(x * 7, y * 13) / 4294967296.0f - 0.5f) * 7;
      p = rgb(p.r + g, p.g + g, p.b + g);
      int e = x < y ? x : y;
      int e2 = W - 1 - x < H - 1 - y ? W - 1 - x : H - 1 - y;
      if (e2 < e) e = e2;
      if (e < 18) p = rgb(214, 198, 160);
      if ((e >= 5 && e <= 8) || e == 15 || e == 16) p = rgb(70, 52, 34);
      img[i] = p;
    }

  // Places asked for, snapped to the map.
  FILE *in = fopen(argv[3], "r"), *out = fopen(argv[4], "w");
  if (!in || !out) {
    fprintf(stderr, "story-map: cannot open %s or %s\n", argv[3], argv[4]);
    return 1;
  }
  char name[64], kind[16];
  float wx, wy;
  while (fscanf(in, "%63s %15s %f %f", name, kind, &wx, &wy) == 4) {
    float tx = wx * H, ty = wy * H, best = 1e30f;
    int bx = (int)tx, by = (int)ty;
    int rad = (int)(H * 0.25f);
    float top = -1e30f;
    for (int y = (int)ty - rad; y <= (int)ty + rad; y++)
      for (int x = (int)tx - rad; x <= (int)tx + rad; x++) {
        if (x < 24 || y < 24 || x >= W - 24 || y >= H - 24) continue;
        int i = y * W + x;
        float d = hypotf(x - tx, y - ty);
        if (!strcmp(kind, "peak")) {
          if (d < H * 0.08f && E[i] > top) top = E[i], bx = x, by = y;
          continue;
        }
        int ok = !strcmp(kind, "land") ? D[i] >= 14 : !strcmp(kind, "coast") ? (D[i] >= 1 && D[i] <= 4) : -D[i] >= 16;
        if (ok && d < best) best = d, bx = x, by = y;
      }
    fprintf(out, "%s %d %d %.1f\n", name, bx, by, D[by * W + bx]);
  }
  fprintf(out, "rose %d %d %.1f\n", (int)rx, (int)ry, roseR);
  fclose(in);
  fclose(out);

  unsigned char *row = malloc((size_t)W * 3);
  for (int y = 0; y < H; y++) {
    for (int x = 0; x < W; x++) {
      RGB p = img[y * W + x];
      row[3 * x] = (unsigned char)clampf(p.r, 0, 255);
      row[3 * x + 1] = (unsigned char)clampf(p.g, 0, 255);
      row[3 * x + 2] = (unsigned char)clampf(p.b, 0, 255);
    }
    fwrite(row, 1, (size_t)W * 3, stdout);
  }
  return 0;
}
