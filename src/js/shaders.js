// Vertex and fragment shaders from the v3 prototype (byte-identical to doc/terrain_tilecropper_v3.html; do not edit).
export const VERT = 'attribute vec2 a_pos;\nvoid main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }';
export const FRAG = 'precision highp float;\n' + `uniform vec2  u_res;
uniform int   u_part;        /* 0 = draw the map, 1 = draw the atlas, -1 = nothing */
uniform float u_arrow;       /* 1 = draw the arrow between map and atlas           */
uniform vec4  u_map;         /* top vertex (x, y), half width, half height   */
uniform vec4  u_atl;         /* atlas center (x, y), cell width, cell height */
uniform sampler2D u_lat;     /* 5x5 lattice, R = terrain id                  */
uniform vec3  u_col[8];      /* colour of each terrain slot                  */
uniform float u_kind[8];     /* material kind of each slot (0..5)            */
uniform float u_fg;          /* slot used for mask bit 1                     */
uniform float u_bg;          /* slot used for mask bit 0                     */
uniform float u_noiseScale;
uniform float u_bump;
uniform float u_blendW;
uniform float u_wobble;
uniform float u_hDepth;
uniform float u_edgeFx;
uniform float u_showCut;
uniform float u_showLabel;
uniform vec2  u_hover;       /* hovered lattice cell, (-10,-10) = none       */
uniform vec3  u_bgCol;
uniform float u_export;      /* 1 = export mode: tiles fill their cells, transparent background */

/* ------------------------------------------------------------------ noise */
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec2 hash22(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i),                  hash21(i + vec2(1.0, 0.0)), u.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
             u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2  m = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(p);
    p = m * p * 2.02;
    a *= 0.5;
  }
  return v;
}

/* Worley: (F1, F2, random id of the nearest feature point) */
vec3 worley(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  float id = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = hash22(i + g);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; id = o.x; }
      else if (d < d2) { d2 = d; }
    }
  }
  return vec3(sqrt(d1), sqrt(d2), id);
}

/* ----------------------------------------------------------------- digits */
float digitBit(int d, vec2 c) {
  if (c.x < 0.0 || c.x > 2.0 || c.y < 0.0 || c.y > 4.0) return 0.0;
  int x = int(floor(c.x));
  int y = int(floor(c.y));

  float row;
  if (d == 0) {
    row = (y == 0 || y == 4) ? 7.0 : 5.0;
  } else if (d == 1) {
    if      (y == 0) row = 2.0;
    else if (y == 1) row = 6.0;
    else if (y == 4) row = 7.0;
    else             row = 2.0;
  } else if (d == 2) {
    if      (y == 1) row = 1.0;
    else if (y == 3) row = 4.0;
    else             row = 7.0;
  } else {
    if (y == 1 || y == 3) row = 1.0;
    else                  row = 7.0;
  }

  float bit = float(2 - x);
  float div = 1.0;
  if (bit >= 1.0) div = 2.0;
  if (bit >= 2.0) div = 4.0;

  return mod(floor(row / div), 2.0);
}

float digit(vec2 p, int d) {
  if (p.x < 0.0 || p.x >= 3.0 || p.y < 0.0 || p.y >= 5.0) return 0.0;
  return digitBit(d, floor(p));
}

float labelMask(vec2 local, vec2 tileIdx) {
  vec2 origin = vec2(-3.5, -2.5);
  vec2 q = local - origin;
  if (q.x < 0.0 || q.x >= 7.0 || q.y < 0.0 || q.y >= 5.0) return 0.0;
  int d0 = int(floor(tileIdx.x + 0.5));
  int d1 = int(floor(tileIdx.y + 0.5));
  if (q.x < 3.0) {
    return digit(vec2(q.x, q.y), d0);
  } else if (q.x >= 4.0) {
    return digit(vec2(q.x - 4.0, q.y), d1);
  }
  return 0.0;
}

/* ------------------------------------------------------- lattice / corners */
/* user lattice (painted map) */
float terrainAt(vec2 g) {
  vec2 c = clamp(floor(g + 0.5), 0.0, 4.0);
  return floor(texture2D(u_lat, (c + 0.5) / 5.0).r * 255.0 + 0.5);
}

/* the reference image's lattice: one bit per corner cell, row y = bit mask over x */
float refBit(vec2 g) {
  float x = floor(g.x + 0.5);
  float y = floor(g.y + 0.5);
  float code = 4.0;
  if      (y < 0.5) code = 4.0;
  else if (y < 1.5) code = 29.0;
  else if (y < 2.5) code = 14.0;
  else if (y < 3.5) code = 8.0;
  float dv = 1.0;
  if (x > 0.5) dv = 2.0;
  if (x > 1.5) dv = 4.0;
  if (x > 2.5) dv = 8.0;
  if (x > 3.5) dv = 16.0;
  return mod(floor(code / dv), 2.0);
}

float refTerrain(vec2 g) {
  return refBit(g) > 0.5 ? u_fg : u_bg;
}

/* corner order: (s00 = top, s10 = right, s01 = left, s11 = bottom) */
vec4 cornersMap(vec2 t) {
  return vec4(terrainAt(t),
              terrainAt(t + vec2(1.0, 0.0)),
              terrainAt(t + vec2(0.0, 1.0)),
              terrainAt(t + vec2(1.0, 1.0)));
}

vec4 cornersAtlas(vec2 t) {
  return vec4(refTerrain(t),
              refTerrain(t + vec2(1.0, 0.0)),
              refTerrain(t + vec2(0.0, 1.0)),
              refTerrain(t + vec2(1.0, 1.0)));
}

/* ------------------------------------------------------ material heights  */
float grassHeight(vec2 p) {
  float h = fbm(p * 1.1) * 0.55;
  h += vnoise(p * vec2(5.0, 3.0) + 3.1) * 0.27;
  h += vnoise(p * 10.0 + 8.4) * 0.18;
  return h;
}

float dirtHeight(vec2 p) {
  vec3 w = worley(p * 1.8 + 5.0);
  float peb = 1.0 - smoothstep(0.0, 0.62, w.x);
  peb *= 0.75 + 0.25 * w.z;
  return fbm(p * 0.9 + 11.0) * 0.45 + peb * 0.35 + vnoise(p * 9.0 + 2.2) * 0.2 + 0.08;
}

float sandHeight(vec2 p) {
  float w   = fbm(p * 0.7 + 21.0);
  float rip = 0.5 + 0.5 * sin((p.x * 0.8 + p.y * 0.55) * 2.6 + w * 7.0);
  return rip * 0.45 + w * 0.35 + vnoise(p * 12.0 + 5.0) * 0.12 + 0.05;
}

float rockHeight(vec2 p) {
  vec3 w = worley(p * 1.2 + 31.0);
  float plate = smoothstep(0.0, 0.16, w.y - w.x);
  float ridge = 1.0 - abs(2.0 * fbm(p * 0.6 + 7.0) - 1.0);
  return plate * 0.38 + ridge * 0.32 + vnoise(p * 8.0 + 1.3) * 0.15 + 0.1;
}

float snowHeight(vec2 p) {
  return fbm(p * 0.55 + 51.0) * 0.7 + vnoise(p * 4.0 + 9.0) * 0.12 + 0.1;
}

float waterHeight(vec2 p) {
  return 0.5 + (vnoise(p * 3.0 + 2.0) - 0.5) * 0.05;
}

float matHeight(int k, vec2 p) {
  if (k == 0) return grassHeight(p);
  if (k == 1) return dirtHeight(p);
  if (k == 2) return sandHeight(p);
  if (k == 3) return rockHeight(p);
  if (k == 4) return snowHeight(p);
  return waterHeight(p);
}

/* relief used for lighting: grass and rock stand proud, water sits low */
float elevOf(int k, float h) {
  if (k == 0) return h * 0.8 + 0.18;
  if (k == 1) return h;
  if (k == 2) return h * 0.55 + 0.05;
  if (k == 3) return h * 1.1 + 0.12;
  if (k == 4) return h * 0.7 + 0.25;
  return (h - 0.5) * 2.0 - 0.05;
}

/* ------------------------------------------------------------- albedo ---- */
vec3 albedoOf(int k, vec3 base, vec2 p, float zone, float wF) {
  float fx = u_edgeFx;
  vec3 c;

  if (k == 0) {
    float hA    = grassHeight(p);
    float patch = fbm(p * 0.35 + 90.0);
    float sat   = max(max(base.r, base.g), base.b) - min(min(base.r, base.g), base.b);
    float tintK = smoothstep(0.05, 0.28, sat);
    c = base * vec3(0.96, 1.02, 0.92);
    c = mix(c, c * vec3(1.22, 1.10, 0.62), smoothstep(0.45, 0.75, patch) * 0.55 * tintK);
    c *= mix(0.62, 1.28, hA);
    c = mix(c, c * vec3(1.18, 1.06, 0.68), 0.55 * fx * zone * tintK);
  } else if (k == 1) {
    vec3  w  = worley(p * 1.8 + 5.0);
    float hB = dirtHeight(p);
    c = base * vec3(1.05, 0.99, 0.92);
    c *= mix(0.74, 1.22, fbm(p * 0.8 + 40.0));
    c *= 0.91 + 0.16 * w.z;
    c *= mix(0.70, 1.20, hB);
    c *= 1.0 - 0.46 * fx * zone;
  } else if (k == 2) {
    float h = sandHeight(p);
    c = base * mix(0.82, 1.12, h) * mix(0.94, 1.06, fbm(p * 0.6 + 60.0));
    c *= 1.0 - 0.16 * fx * zone;
  } else if (k == 3) {
    vec3  w     = worley(p * 1.2 + 31.0);
    float plate = smoothstep(0.0, 0.16, w.y - w.x);
    float h     = rockHeight(p);
    c = base * mix(0.62, 1.20, h) * mix(0.55, 1.0, plate) * (0.88 + 0.24 * w.z);
  } else if (k == 4) {
    float h = snowHeight(p);
    c = mix(base * vec3(0.80, 0.88, 1.0), base, smoothstep(0.15, 0.6, h));
    c += vec3(step(0.985, hash21(floor(p * 28.0))) * 0.10);
  } else {
    vec3 deep    = base * vec3(0.55, 0.72, 0.90);
    vec3 shallow = mix(base, vec3(0.62, 0.82, 0.80), 0.45);
    c = mix(shallow, deep, smoothstep(0.55, 1.0, wF));
    c *= 0.94 + 0.12 * vnoise(p * 3.0 + 7.0);
    float shore = 1.0 - smoothstep(0.52, 0.82, wF);
    float fn    = smoothstep(0.28, 0.62, vnoise(p * 3.2 + 17.0) * 0.6 + fbm(p * 1.6 + 5.0) * 0.5);
    c = mix(c, vec3(0.93, 0.97, 0.97), 0.7 * fx * shore * fn);
  }

  /* land that touches water is damp and darker */
  if (k != 5) c *= 1.0 - 0.38 * fx * smoothstep(0.05, 0.5, wF);
  return c;
}

/* -------------------------------------------------------------- surface --- */
/* Blended surface height for up to eight terrain slots.
   wt   : per-slot weight after height blending (sums to 1)
   zone : 1 on a boundary, 0 deep inside a terrain
   wF   : smooth coverage of water-kind slots, used for shore effects        */
float surfaceAt(vec2 P, vec2 uv, vec4 ids, vec2 q,
                out float wt[8], out float zone, out float wF) {
  vec2 p = P * u_noiseScale;

  /* low frequency warp, damped to zero on tile borders so tiles stay seamless */
  vec2 pin = smoothstep(0.0, 0.26, uv) * smoothstep(0.0, 0.26, 1.0 - uv);
  vec2 uvw = clamp(uv + q * (u_wobble * pin.x * pin.y), 0.0, 1.0);

  float wd = u_blendW;
  float sx = smoothstep(0.5 - wd, 0.5 + wd, uvw.x);
  float sy = smoothstep(0.5 - wd, 0.5 + wd, uvw.y);
  vec4 cw = vec4((1.0 - sx) * (1.0 - sy), sx * (1.0 - sy),
                 (1.0 - sx) * sy,         sx * sy);

  float fld[8];
  float hk[8];
  float a[8];

  float maxF = 0.0;
  float wsum = 0.0;
  for (int k = 0; k < 8; k++) {
    float fk = float(k);
    float f = 0.0;
    if (ids.x == fk) f += cw.x;
    if (ids.y == fk) f += cw.y;
    if (ids.z == fk) f += cw.z;
    if (ids.w == fk) f += cw.w;
    fld[k] = f;
    maxF = max(maxF, f);
    if (int(u_kind[k] + 0.5) == 5) wsum += f;
  }
  zone = clamp(2.0 * (1.0 - maxF), 0.0, 1.0);
  wF   = wsum;

  float aMax = -10.0;
  for (int k = 0; k < 8; k++) {
    if (fld[k] > 0.001) {
      float h = matHeight(int(u_kind[k] + 0.5), p);
      hk[k] = h;
      /* a per-slot noise term keeps boundaries ragged even between two slots of the same kind */
      a[k]  = h + 0.35 * (vnoise(p * 2.5 + float(k) * 13.7) - 0.5) + fld[k];
      aMax  = max(aMax, a[k]);
    } else {
      hk[k] = 0.0;
      a[k]  = -10.0;
    }
  }

  /* height blend: the taller material wins inside the transition band */
  float m   = aMax - (0.02 + u_hDepth * zone);
  float sum = 0.0;
  for (int k = 0; k < 8; k++) {
    float w = max(a[k] - m, 0.0);
    wt[k] = w;
    sum += w;
  }

  float H = 0.0;
  for (int k = 0; k < 8; k++) {
    wt[k] = wt[k] / sum;
    if (wt[k] > 0.0) H += wt[k] * elevOf(int(u_kind[k] + 0.5), hk[k]);
  }
  return H;
}

vec3 shadeTerrain(vec2 P, vec2 uv, vec4 ids) {
  vec2 p = P * u_noiseScale;
  vec2 q = vec2(fbm(p * 0.45 + 3.7), fbm(p * 0.45 + 17.3)) - 0.47;

  float wt[8];
  float wx[8];
  float wy[8];
  float zone;
  float zx;
  float zy;
  float wF;
  float wFx;
  float wFy;

  float epsP = 0.05;
  float eps  = epsP / u_noiseScale;
  float H0 = surfaceAt(P, uv, ids, q, wt, zone, wF);
  float Hx = surfaceAt(P + vec2(eps, 0.0), uv + vec2(eps, 0.0), ids, q, wx, zx, wFx);
  float Hy = surfaceAt(P + vec2(0.0, eps), uv + vec2(0.0, eps), ids, q, wy, zy, wFy);

  vec2 grad = vec2(H0 - Hx, H0 - Hy) / epsP;
  vec3 n    = normalize(vec3(grad * (0.55 * u_bump), 1.0));

  vec3  albedo = vec3(0.0);
  float sw = 0.0;
  float waterW = 0.0;
  for (int k = 0; k < 8; k++) {
    if (wt[k] > 0.002) {
      int kd = int(u_kind[k] + 0.5);
      albedo += wt[k] * albedoOf(kd, u_col[k], p, zone, wF);
      sw += wt[k];
      if (kd == 5) waterW += wt[k];
    }
  }
  albedo /= max(sw, 0.001);

  vec3  L  = normalize(vec3(-0.48, -0.58, 0.72));
  float diff = max(dot(n, L), 0.0);
  vec3  Hv = normalize(L + vec3(0.0, 0.0, 1.0));
  float nh = max(dot(n, Hv), 0.0);
  float spec = (1.0 - waterW) * 0.04 * pow(nh, 28.0) + waterW * 0.5 * pow(nh, 70.0);

  return albedo * (0.42 + 0.88 * diff) + vec3(spec);
}

/* ------------------------------------------------------------------ main -- */
void main() {
  vec2 px   = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  vec3 outC = u_bgCol;
  float outA = 1.0 - u_export;

  /* ---------------------------------------------------------------- map */
  if (u_part == 0) {
    vec2 s  = (px - u_map.xy) / u_map.zw;
    vec2 g  = vec2(0.5 * (s.x + s.y), 0.5 * (s.y - s.x));
    float fw = 0.5 / u_map.z + 0.5 / u_map.w;          /* d(g)/d(pixel) */
    vec2 gd = min(g, 4.0 - g);
    float cov = clamp(min(gd.x, gd.y) / fw + 0.5, 0.0, 1.0);

    if (cov > 0.0) {
      vec2 gc      = clamp(g, 0.0, 3.9999);
      vec2 tileIdx = floor(gc);
      vec2 uv      = fract(gc);
      vec4 ids     = cornersMap(tileIdx);
      vec3 col     = shadeTerrain(tileIdx + uv, uv, ids);

      if (u_showCut > 0.5) {
        float w  = 0.016;
        float lu = 1.0 - smoothstep(w, w + fw, abs(uv.x - 0.5));
        float lv = 1.0 - smoothstep(w, w + fw, abs(uv.y - 0.5));
        col = mix(col, vec3(0.97), max(lu, lv) * 0.5);
      }

      if (u_showLabel > 0.5) {
        vec2 cen = u_map.xy + u_map.zw * vec2(tileIdx.x - tileIdx.y, tileIdx.x + tileIdx.y + 1.0);
        vec2 lp  = (px - cen) / (u_map.z * 0.06);
        float sh = labelMask(lp - vec2(0.5, 0.5), tileIdx);
        float lm = labelMask(lp, tileIdx);
        col = mix(col, vec3(0.02), sh * 0.55);
        col = mix(col, vec3(1.0), lm);
      }

      if (u_hover.x > -5.0) {
        vec2 dh = abs(g - u_hover);
        float hd = max(dh.x, dh.y);
        float ring = 1.0 - smoothstep(0.0, fw * 1.4, abs(hd - 0.5));
        float fill = 1.0 - smoothstep(0.5 - fw, 0.5, hd);
        col = mix(col, vec3(1.0), fill * 0.10 + ring * 0.85);
      }

      outC = mix(outC, col, cov);
    }
  }

  /* -------------------------------------------------------------- atlas */
  if (u_part == 1) {
    vec2 gridPos = (px - u_atl.xy) / u_atl.zw + 2.0;
    vec2 aidx    = floor(gridPos);
    float sc     = mix(1.1, 1.0, u_export);
    vec2 local   = (fract(gridPos) * 2.0 - 1.0) * sc;
    float d      = abs(local.x) + abs(local.y);
    float aa     = (2.0 * sc / u_atl.z + 2.0 * sc / u_atl.w) * 0.8;

    if (aidx.x >= 0.0 && aidx.x < 4.0 && aidx.y >= 0.0 && aidx.y < 4.0 && d < 1.0 + aa) {
      vec2 uv = clamp(vec2(0.5 * (local.x + local.y + 1.0),
                           0.5 * (-local.x + local.y + 1.0)), 0.0, 1.0);
      vec4 ids = cornersAtlas(aidx);
      vec3 col = shadeTerrain(aidx + uv, uv, ids);

      if (u_showCut > 0.5) {
        float fwu = 1.1 / u_atl.z + 1.1 / u_atl.w;
        float w  = 0.016;
        float lu = 1.0 - smoothstep(w, w + fwu, abs(uv.x - 0.5));
        float lv = 1.0 - smoothstep(w, w + fwu, abs(uv.y - 0.5));
        col = mix(col, vec3(0.97), max(lu, lv) * 0.5);
      }

      if (u_showLabel > 0.5) {
        vec2 cc = u_atl.xy + (aidx + 0.5 - 2.0) * u_atl.zw;
        vec2 lp = (px - cc) / (u_atl.z * 0.04);
        float sh = labelMask(lp - vec2(0.5, 0.5), aidx);
        float lm = labelMask(lp, aidx);
        col = mix(col, vec3(0.02), sh * 0.55);
        col = mix(col, vec3(1.0), lm);
      }

      float alpha = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, d);
      if (u_export > 0.5) { outC = col; outA = alpha; }
      else                { outC = mix(outC, col, alpha); }
    }
  }

  /* -------------------------------------------------------------- arrow */
  if (u_arrow > 0.5) {
    vec2 ap = (px - vec2(u_res.x * 0.5, u_res.y * 0.5)) / u_res.y;
    float shaft = step(abs(ap.y), 0.010) * step(-0.040, ap.x) * step(ap.x, 0.012);
    float head  = step(0.0, ap.x) * step(ap.x, 0.045) * step(abs(ap.y), (0.045 - ap.x) * 0.9);
    outC = mix(outC, vec3(0.62, 0.69, 0.80), max(shaft, head));
  }

  gl_FragColor = vec4(outC, outA);
}
`;
