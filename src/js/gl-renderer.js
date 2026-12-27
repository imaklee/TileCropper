// WebGL 1.0 renderer wrapper, uniform assembly, layout and preview drawing (mirrors section 10 of the prototype).
import { VERT, FRAG } from './shaders.js';
import { DEF_TRANS, DEF_TEX } from './config.js';

export function hexRGB(h) {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function createRenderer(cv, opts) {
  const gl = cv.getContext('webgl', opts) || cv.getContext('experimental-webgl', opts);
  if (!gl) return null;
  function compileShader(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      console.error(log);
      throw new Error(log);
    }
    return s;
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, compileShader(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compileShader(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, 'a_pos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const U = {};
  ['res', 'part', 'arrow', 'map', 'atl', 'lat', 'col', 'kind', 'fg', 'bg', 'noiseScale', 'bump', 'blendW', 'wobble',
   'hDepth', 'edgeFx', 'showCut', 'showLabel', 'hover', 'bgCol', 'export'].forEach(function (n) {
    U[n] = gl.getUniformLocation(prog, 'u_' + n);
  });

  const latTex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, latTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  return {
    canvas: cv,
    setLattice: function (lat) {
      const d = new Uint8Array(25 * 4);
      let i;
      for (i = 0; i < 25; i++) { d[i * 4] = lat[i]; d[i * 4 + 3] = 255; }
      gl.bindTexture(gl.TEXTURE_2D, latTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 5, 5, 0, gl.RGBA, gl.UNSIGNED_BYTE, d);
    },
    read: function () {
      const px = new Uint8Array(cv.width * cv.height * 4);
      gl.readPixels(0, 0, cv.width, cv.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px; // Bottom-up row order, straight alpha
    },
    draw: function (p) {
      gl.viewport(0, 0, cv.width, cv.height);
      if (p.scissor) { gl.enable(gl.SCISSOR_TEST); gl.scissor(p.scissor[0], p.scissor[1], p.scissor[2], p.scissor[3]); }
      else gl.disable(gl.SCISSOR_TEST);
      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, latTex);
      gl.uniform1i(U.lat, 0);
      gl.uniform2f(U.res, cv.width, cv.height);
      gl.uniform1i(U.part, p.part);
      gl.uniform1f(U.arrow, p.arrow);
      gl.uniform4fv(U.map, p.map);
      gl.uniform4fv(U.atl, p.atl);
      gl.uniform3fv(U.col, p.cols);
      gl.uniform1fv(U.kind, p.kinds);
      gl.uniform1f(U.fg, p.fg); gl.uniform1f(U.bg, p.bg);
      gl.uniform1f(U.noiseScale, p.noiseScale); gl.uniform1f(U.bump, p.bump);
      gl.uniform1f(U.blendW, p.blendW); gl.uniform1f(U.wobble, p.wobble);
      gl.uniform1f(U.hDepth, p.hDepth); gl.uniform1f(U.edgeFx, p.edgeFx);
      gl.uniform1f(U.showCut, p.showCut); gl.uniform1f(U.showLabel, p.showLabel);
      gl.uniform2f(U.hover, p.hover[0], p.hover[1]);
      // Preview canvas background #15161A; exports (exp=1) keep the prototype's transparent-area RGB
      // constant so exported pixels match the prototype byte for byte
      if (p.exp > 0.5) gl.uniform3f(U.bgCol, 16 / 255, 21 / 255, 28 / 255);
      else gl.uniform3f(U.bgCol, 21 / 255, 22 / 255, 26 / 255);
      gl.uniform1f(U.export, p.exp);
      gl.clearColor(0, 0, 0, p.exp > 0.5 ? 0 : 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  };
}

export function slotUniforms(C) {
  const cols = new Float32Array(24), kinds = new Float32Array(8);
  for (let i = 0; i < 8; i++) {
    const s = C.slots[i];
    const c = s ? hexRGB(s.color) : [0.5, 0.5, 0.5];
    cols[i * 3] = c[0]; cols[i * 3 + 1] = c[1]; cols[i * 3 + 2] = c[2];
    kinds[i] = s ? s.kind : 0;
  }
  return { cols: cols, kinds: kinds };
}

export function styleUniforms(st) {
  st = st || Object.assign({}, DEF_TRANS, DEF_TEX);
  const real = !!st.real;
  return {
    noiseScale: st.noiseScale, bump: st.bump,
    blendW: real ? st.blendW : 0.004, wobble: real ? st.wobble : 0,
    hDepth: real ? st.hDepth : 0, edgeFx: real ? st.edgeFx : 0
  };
}

export function layout(W, H, mode, zoom) {
  let hw, aw, out;
  if (mode === 0) {
    // Preview content (map + arrow + 16-mask matrix) spans about 78-80% of the viewport width and is
    // vertically centered; the arrow sits at the horizontal center (u_arrow is centered on 0.5W with
    // half width about 0.045H), leaving a gap between the map and the atlas on either side
    const gapL = 0.04 * H + 6, gapR = 0.045 * H + 6;
    const wm = Math.max(40, 0.40 * W - gapL);   // Map diamond total width = 8*hw
    const wa = Math.max(40, 0.40 * W - gapR);   // Atlas total width = 8.8*aw
    hw = Math.min(wm / 8, 0.23 * H);
    aw = Math.min(wa / 8.8, 0.21 * H);
    const mapCx = 0.10 * W + 4 * hw;
    const atlCx = 0.90 * W - 4.4 * aw;
    out = { map: [mapCx, 0.5 * H - 2 * hw, hw, hw / 2], atl: [atlCx, 0.5 * H, 2.2 * aw, 1.1 * aw] };
  } else if (mode === 2) {
    hw = Math.min(0.10 * W, 0.23 * H);
    out = { map: [0.5 * W, 0.5 * H - 2 * hw, hw, hw / 2], atl: [0, 0, 1, 1] };
  } else {
    aw = Math.min(0.0909 * W, 0.21 * H);
    out = { map: [0, 0, 1, 1], atl: [0.5 * W, 0.5 * H, 2.2 * aw, 1.1 * aw] };
  }
  if (zoom && zoom !== 1) {
    // Preview zoom: scale the map and atlas layout around the viewport center (zoom=1 is the base layout)
    const cx = W / 2, cy = H / 2;
    const zr = function (a) { return [cx + (a[0] - cx) * zoom, cy + (a[1] - cy) * zoom, a[2] * zoom, a[3] * zoom]; };
    out = { map: zr(out.map), atl: zr(out.atl) };
  }
  return out;
}

/** Preview draw: state = { mode, hover, compiled } (equivalent to the prototype renderPreview). */
export function renderPreview(canvas, R, state) {
  if (!R) return;
  const rect = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = Math.max(1, Math.round(rect.width * dpr)), H = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const C = state.compiled, L = layout(W, H, state.mode, state.pzoom || 1), su = slotUniforms(C), half = Math.floor(W / 2);
  R.setLattice(C.map ? C.map.lat : new Uint8Array(25));

  function pass(part, data, extra) {
    const st = styleUniforms(data && data.style);
    const p = Object.assign({
      part: data ? part : -1, arrow: 0, map: L.map, atl: L.atl, cols: su.cols, kinds: su.kinds,
      fg: C.atlas ? C.atlas.fg : 0, bg: C.atlas ? C.atlas.bg : 0,
      showCut: data && data.cut ? 1 : 0, showLabel: data && data.label ? 1 : 0,
      hover: (part === 0 && state.hover) ? state.hover : [-10, -10], exp: 0, scissor: null
    }, st, extra);
    R.draw(p);
  }
  if (state.mode === 0) {
    pass(0, C.map, { arrow: 1, scissor: [0, 0, half, H] });
    pass(1, C.atlas, { arrow: 1, scissor: [half, 0, W - half, H] });
  } else if (state.mode === 1) pass(1, C.atlas, {});
  else pass(0, C.map, {});
}
