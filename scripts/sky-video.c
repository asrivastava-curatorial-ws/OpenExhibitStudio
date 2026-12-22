// Monsoon sky for the panorama show example: storm clouds drifting over a dusk sky, raw RGB frames on stdout
// (W×H, `frames` of them) that loop seamlessly (two drifting cloud fields crossfade over the loop).
//
//   gcc -O3 -march=native -ffast-math -o /tmp/sky-video scripts/sky-video.c -lm
//   /tmp/sky-video 648 135 500 | ffmpeg -f rawvideo -pix_fmt rgb24 -s 648x135 -r 25 -i - … sky.mp4
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

static uint32_t hash2(int x, int y) {
  uint32_t h = (uint32_t)x * 374761393u + (uint32_t)y * 668265263u;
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

static float fbm(float x, float y) {
  float s = 0, amp = 0.5f;
  for (int o = 0; o < 6; o++) {
    s += amp * vnoise(x, y);
    x = x * 2.03f + 17.1f;
    y = y * 2.03f + 9.7f;
    amp *= 0.5f;
  }
  return s;
}

int main(int argc, char **argv) {
  int W = argc > 1 ? atoi(argv[1]) : 648, H = argc > 2 ? atoi(argv[2]) : 135, N = argc > 3 ? atoi(argv[3]) : 500;
  uint8_t *row = malloc((size_t)W * 3);
  // Noise units across the frame, and the drift over one loop.
  const float span = 9.0f, drift = 1.6f;
  for (int f = 0; f < N; f++) {
    float w = (float)f / N;
    float k = 1.0f / sqrtf(w * w + (1 - w) * (1 - w));
    for (int y = 0; y < H; y++) {
      float vy = (float)y / H;
      for (int x = 0; x < W; x++) {
        float nx = (float)x / H * span / 4.8f, ny = vy * span / 4.8f * 1.9f;
        // Two fields, one loop's drift apart: identical at the start and the end.
        float a = fbm(nx - drift * w, ny), b = fbm(nx - drift * (w - 1), ny);
        float n = 0.5f + ((1 - w) * (a - 0.5f) + w * (b - 0.5f)) * k;
        // Clouds thicken towards the top; a lighter band near the horizon.
        float cover = 0.42f + 0.16f * (1 - vy);
        float c = fminf(1, fmaxf(0, (n - cover) * 3.2f));
        float shade = fminf(1, fmaxf(0, (n - cover - 0.12f) * 2.4f));
        // Sky: deep blue-grey above, warm dusk glow low down.
        float glow = expf(-(1 - vy) * (1 - vy) * 9.0f);
        float sr = 0.10f + 0.30f * glow, sg = 0.14f + 0.20f * glow, sb = 0.22f + 0.10f * glow;
        float cr = 0.55f - 0.30f * shade + 0.20f * glow, cg = 0.58f - 0.30f * shade + 0.12f * glow, cb = 0.64f - 0.30f * shade;
        float r = sr + (cr - sr) * c, g = sg + (cg - sg) * c, bl = sb + (cb - sb) * c;
        row[x * 3] = (uint8_t)(fminf(1, r) * 255);
        row[x * 3 + 1] = (uint8_t)(fminf(1, g) * 255);
        row[x * 3 + 2] = (uint8_t)(fminf(1, bl) * 255);
      }
      fwrite(row, 1, (size_t)W * 3, stdout);
    }
  }
  free(row);
  return 0;
}
