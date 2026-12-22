// CrazyFotos Studio · «Estilo Libre»
// A cinematic colour grade that adapts to each photo: it measures light, contrast and colour
// cast, evens out the light, and then grades (deep teal shadows, warm natural skin, soft
// highlights). It only changes light and colour: shapes, faces and texture are never touched.
//
// 1. measure()  → stats of the original photo (exposure, contrast, cast, white background).
// 2. light map  → edge-aware (guided filter), so shadows open without halos around the subject.
// 3. colour LUT → tone curve and colour in OKLab. Out-of-range colours lose saturation instead of
//    clipping, and a sub-level dither avoids banding in skies and walls.
// 4. skin map   → no teal around faces and hands: dark eyes, brows and lashes keep their colour.
// Pure functions over RGBA pixels; app.js calls CrazyLook.render().

(() => {
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const step = (lo, hi, v) => { const t = clamp((v - lo) / (hi - lo), 0, 1); return t * t * (3 - 2 * t); };
  const decode = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const encode = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

  function toLab(r, g, b) { // linear sRGB → OKLab
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    ];
  }
  function fromLab(L, A, B) {
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    ];
  }
  const fits = (c) => c.every(v => v >= -0.0005 && v <= 1.0005);

  // small: { data (RGBA), w, h } of the original photo, about 256 px.
  function measure(small) {
    const { data, w, h } = small;
    const lum = [];
    const castA = [];
    const castB = [];
    const greenA = [];
    const greenB = [];
    let key = 0, weight = 0, white = 0, border = 0;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        const [L, A, B] = toLab(decode(data[i] / 255), decode(data[i + 1] / 255), decode(data[i + 2] / 255));
        lum.push(L);
        const dx = x / w - 0.5, dy = y / h - 0.5;
        const k = 0.35 + Math.exp(-(dx * dx + dy * dy) * 7); // the subject is usually near the centre
        key += L * k;
        weight += k;
        if (L > 0.35 && L < 0.95 && Math.hypot(A, B) < 0.05) { castA.push(A); castB.push(B); }
        // Pale yellow-green over bright areas: fluorescent light, not foliage (more vivid).
        else if (L > 0.6 && L < 0.97 && A < -0.015 && B > 0 && Math.hypot(A, B) < 0.11) { greenA.push(A); greenB.push(B); }
        if (x < w * 0.08 || x > w * 0.92 || y < h * 0.08) {
          border++;
          if (L > 0.9 && Math.hypot(A, B) < 0.03) white++;
        }
      }
    }
    lum.sort((a, b) => a - b);
    const at = (p) => lum[Math.floor(p * (lum.length - 1))];
    const median = (list) => (list.sort((a, b) => a - b), list[list.length >> 1] || 0);
    // Without enough near-neutral areas there is no trustworthy reference, so colour stays as it is.
    const trust = step(0.08, 0.3, castA.length / lum.length);
    const tinted = step(0.2, 0.45, greenA.length / lum.length);
    const mix = (list, green) => median(list) * trust * (1 - tinted) + median(green) * tinted;
    return {
      key: key / weight,
      low: at(0.005), p5: at(0.05), p95: at(0.95), high: at(0.995),
      castA: mix(castA, greenA), castB: mix(castB, greenB),
      whiteBg: step(0.3, 0.6, white / Math.max(1, border))
    };
  }

  // Decides how much of each correction this photo needs.
  function plan(m) {
    let ev = 0;
    // Dark photos open up, but only as far as their own highlights allow, so a night or sunset
    // mood stays dark on purpose.
    if (m.key < 0.53) ev = Math.min((0.53 - m.key) * (3.2 + 6 * (1 - step(0.58, 0.8, m.p95))), 1.7, Math.max(0, 3 * Math.log2(0.92 / m.p95)));
    else if (m.key > 0.72) ev = Math.max(-0.4, (0.72 - m.key) * 2.5) * (1 - m.whiteBg);
    const range = m.p95 - m.p5;
    // Green/magenta casts are always faults; warm or cool light is often the mood, so it is kept in part.
    const cast = [m.castA * 0.7, m.castB * (m.castB > 0 ? 0.35 : 0.5)];
    const ref = fromLab(0.7, cast[0], cast[1]);
    const grey = 0.2126 * ref[0] + 0.7152 * ref[1] + 0.0722 * ref[2];
    return {
      ev,
      open: 0.35 + 0.55 * step(0.25, 0.6, range),    // shadows: more when light is hard
      hold: 0.4 * (1 - m.whiteBg),                   // highlights: never greys a white backdrop
      wb: ref.map(v => clamp(grey / v, 0.8, 1.25)),
      black: Math.min(0.1, m.low * 0.5),
      white: clamp(m.high + 0.03, 0.86, 1),
      punch: 0.16 + 0.26 * (1 - step(0.35, 0.75, range)),
      warmLight: 0.011 - 0.007 * m.whiteBg
    };
  }

  const LUT_N = 33;
  const bump = (h, centre, half) => {
    const d = Math.abs(((h - centre + 540) % 360) - 180);
    return d >= half ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * d / half);
  };

  // teal: 1 = full split toning in the shadows, 0 = none (near skin).
  function gradeColour(r, g, b, p, teal) {
    r = decode(r); g = decode(g); b = decode(b);
    const keep = step(0.8, 1, Math.max(r, g, b)); // blown whites stay white
    let [L, A, B] = toLab(
      r * (p.wb[0] + (1 - p.wb[0]) * keep), g * (p.wb[1] + (1 - p.wb[1]) * keep), b * (p.wb[2] + (1 - p.wb[2]) * keep)
    );

    // Tone: black and white points, soft S curve, slightly raised film-like black.
    let x = clamp((L - p.black) / (p.white - p.black), 0, 1);
    x += (x * x * (3 - 2 * x) - x) * p.punch;
    x = x * 0.985 + 0.13 * (1 - x) ** 5;

    let C = Math.hypot(A, B);
    let h = Math.atan2(B, A) * 180 / Math.PI;
    if (h < 0) h += 360;
    const coloured = step(0.015, 0.06, C);
    const skin = bump(h, 55, 45) * coloured;
    const green = bump(h, 130, 45) * coloured;
    const blue = bump(h, 245, 55) * coloured;

    C *= 1 + 0.16 * (1 - step(0.02, 0.17, C)) * coloured;  // muted colours gain a little, vivid ones do not
    C *= 1 - 0.2 * green - 0.05 * blue;
    if (C > 0.2) C = 0.2 + (C - 0.2) * 0.7;
    h += -9 * green - 20 * blue + (58 - h) * 0.12 * skin;  // greens to olive, blues to teal, even skin
    x -= 0.015 * green * x;
    A = C * Math.cos(h * Math.PI / 180);
    B = C * Math.sin(h * Math.PI / 180);

    // Split toning: teal shadows (much less on skin and wood), warm upper tones, clean whites.
    const shade = (1 - step(0.2, 0.62, x)) * (1 - 0.8 * skin) * 0.022 * teal;
    const glow = step(0.5, 0.82, x) * (1 - step(0.9, 0.985, x)) * (1 - 0.7 * blue) * p.warmLight;
    A += -0.88 * shade + 0.4 * glow;
    B += -0.47 * shade + 0.92 * glow;

    let out = fromLab(x, A, B);
    if (!fits(out)) {
      let lo = 0, hi = 1;
      for (let n = 0; n < 9; n++) {
        const mid = (lo + hi) / 2;
        if (fits(fromLab(x, A * mid, B * mid))) lo = mid; else hi = mid;
      }
      out = fromLab(x, A * lo, B * lo);
    }
    return out.map(v => encode(clamp(v, 0, 1)) * 255);
  }

  function buildLut(p) {
    const lut = new Float32Array(LUT_N ** 3 * 6); // graded colour, and what to add to it near skin
    const top = LUT_N - 1;
    let o = 0;
    for (let b = 0; b <= top; b++) for (let g = 0; g <= top; g++) for (let r = 0; r <= top; r++) {
      const c = gradeColour(r / top, g / top, b / top, p, 1);
      const s = gradeColour(r / top, g / top, b / top, p, 0);
      for (let n = 0; n < 3; n++) { lut[o + n] = c[n]; lut[o + 3 + n] = s[n] - c[n]; }
      o += 6;
    }
    return lut;
  }

  function boxMean(src, w, h, r) {
    const tmp = new Float32Array(src.length);
    const out = new Float32Array(src.length);
    for (let y = 0; y < h; y++) {
      let sum = 0, n = 0;
      for (let x = 0; x < Math.min(r, w); x++) { sum += src[y * w + x]; n++; }
      for (let x = 0; x < w; x++) {
        if (x + r < w) { sum += src[y * w + x + r]; n++; }
        if (x - r - 1 >= 0) { sum -= src[y * w + x - r - 1]; n--; }
        tmp[y * w + x] = sum / n;
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0, n = 0;
      for (let y = 0; y < Math.min(r, h); y++) { sum += tmp[y * w + x]; n++; }
      for (let y = 0; y < h; y++) {
        if (y + r < h) { sum += tmp[(y + r) * w + x]; n++; }
        if (y - r - 1 >= 0) { sum -= tmp[(y - r - 1) * w + x]; n--; }
        out[y * w + x] = sum / n;
      }
    }
    return out;
  }

  // Guided filter coefficients: local light = a · luminance + b, following the edges of the photo.
  function lightMap({ data, w, h }) {
    const Y = new Float32Array(w * h);
    for (let i = 0; i < Y.length; i++) Y[i] = (0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) / 255;
    const r = Math.max(2, Math.round(Math.max(w, h) / 18));
    const mean = boxMean(Y, w, h, r);
    const sq = boxMean(Y.map(v => v * v), w, h, r);
    const a = new Float32Array(Y.length);
    const b = new Float32Array(Y.length);
    for (let i = 0; i < Y.length; i++) {
      const variance = Math.max(0, sq[i] - mean[i] * mean[i]);
      a[i] = variance / (variance + 0.006);
      b[i] = mean[i] * (1 - a[i]);
    }
    return { a: boxMean(a, w, h, r), b: boxMean(b, w, h, r), w, h };
  }

  // How much of the surroundings of each point is skin (0–1), softly blurred.
  function skinMap({ data, w, h }) {
    const skin = new Float32Array(w * h);
    for (let i = 0; i < skin.length; i++) {
      const [L, A, B] = toLab(decode(data[i * 4] / 255), decode(data[i * 4 + 1] / 255), decode(data[i * 4 + 2] / 255));
      let hue = Math.atan2(B, A) * 180 / Math.PI;
      if (hue < 0) hue += 360;
      skin[i] = step(0, 0.5, bump(hue, 52, 45)) * step(0.025, 0.055, Math.hypot(A, B)) * step(0.22, 0.4, L);
    }
    const r = Math.max(2, Math.round(Math.max(w, h) / 28));
    const near = boxMean(skin, w, h, r).map(v => step(0.2, 0.5, v));
    return { data: boxMean(near, w, h, Math.max(1, r >> 1)), w, h };
  }

  // Brightness factor for each local light level (0–1023).
  function lightCurve(p) {
    const t = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const v = i / 1023;
      const dark = step(0.01, 0.12, v) * (1 - step(0.28, 0.65, v)); // pure black is left alone: only noise there
      const bright = step(0.6, 0.95, v);
      t[i] = 2 ** ((p.ev + p.open * dark - p.hold * bright) / 2.2);
    }
    return t;
  }

  // Grades RGBA pixels in place. original: small copy of the untouched photo (decides the
  // correction); current: small copy of the pixels being graded (with the sliders applied).
  function apply(d, w, h, original, current = original) {
    const p = plan(measure(original));
    const lut = buildLut(p);
    const map = lightMap(current);
    const curve = lightCurve(p);
    const skin = skinMap(current); // same size as map
    const N = LUT_N, NN = N * N * 6, top = N - 1;
    const scale = top / 255;
    const rowA = new Float32Array(map.w + 1);
    const rowB = new Float32Array(map.w + 1);
    const rowS = new Float32Array(map.w + 1);

    for (let y = 0, i = 0; y < h; y++) {
      const my = clamp((y + 0.5) * map.h / h - 0.5, 0, map.h - 1);
      const y0 = my | 0, y1 = Math.min(map.h - 1, y0 + 1), fy = my - y0;
      for (let x = 0; x < map.w; x++) {
        rowA[x] = map.a[y0 * map.w + x] * (1 - fy) + map.a[y1 * map.w + x] * fy;
        rowB[x] = map.b[y0 * map.w + x] * (1 - fy) + map.b[y1 * map.w + x] * fy;
        rowS[x] = skin.data[y0 * map.w + x] * (1 - fy) + skin.data[y1 * map.w + x] * fy;
      }
      rowA[map.w] = rowA[map.w - 1];
      rowB[map.w] = rowB[map.w - 1];
      rowS[map.w] = rowS[map.w - 1];

      for (let x = 0; x < w; x++, i += 4) {
        let r = d[i], g = d[i + 1], b = d[i + 2];
        let mx = (x + 0.5) * map.w / w - 0.5;
        if (mx < 0) mx = 0; else if (mx > map.w - 1) mx = map.w - 1;
        const x0 = mx | 0, fx = mx - x0;
        const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        let light = (rowA[x0] + (rowA[x0 + 1] - rowA[x0]) * fx) * lum + rowB[x0] + (rowB[x0 + 1] - rowB[x0]) * fx;
        light = light < 0 ? 0 : light > 1 ? 1 : light;
        const gain = curve[(light * 1023) | 0];
        // Same factor on the three channels, easing to 1 at white: no clipping and no hue shift.
        const max = (r > g ? (r > b ? r : b) : (g > b ? g : b)) / 255;
        const k = gain / (1 + max * (gain - 1)) * scale;
        r *= k; g *= k; b *= k;

        const r0 = r >= top ? top - 1 : r | 0, g0 = g >= top ? top - 1 : g | 0, b0 = b >= top ? top - 1 : b | 0;
        const fr = r - r0, fg = g - g0, fb = b - b0;
        const o = (b0 * N * N + g0 * N + r0) * 6;
        const w00 = (1 - fg) * (1 - fb), w10 = fg * (1 - fb), w01 = (1 - fg) * fb, w11 = fg * fb;
        const o10 = o + N * 6, o01 = o + NN, o11 = o01 + N * 6;
        const near = rowS[x0] + (rowS[x0 + 1] - rowS[x0]) * fx;
        // Fixed pattern of ±½ level, the same in every export of the photo.
        let n = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263);
        n = Math.imul(n ^ (n >>> 13), 1274126177);
        const dither = ((n ^ (n >>> 16)) >>> 0) / 4294967296 - 0.5;
        for (let c = 0; c < 3; c++) {
          let v = dither
            + (lut[o + c] * (1 - fr) + lut[o + 6 + c] * fr) * w00
            + (lut[o10 + c] * (1 - fr) + lut[o10 + 6 + c] * fr) * w10
            + (lut[o01 + c] * (1 - fr) + lut[o01 + 6 + c] * fr) * w01
            + (lut[o11 + c] * (1 - fr) + lut[o11 + 6 + c] * fr) * w11;
          if (near > 0.002) {
            const s = c + 3;
            v += near * (
              (lut[o + s] * (1 - fr) + lut[o + 6 + s] * fr) * w00
              + (lut[o10 + s] * (1 - fr) + lut[o10 + 6 + s] * fr) * w10
              + (lut[o01 + s] * (1 - fr) + lut[o01 + 6 + s] * fr) * w01
              + (lut[o11 + s] * (1 - fr) + lut[o11 + 6 + s] * fr) * w11);
          }
          d[i + c] = v;
        }
      }
    }
  }

  const SMALL_EDGE = 256;
  // Halves step by step, so a 24 MP photo and its preview give the same measurements.
  function smallCopy(source, w, h) {
    const s = Math.min(1, SMALL_EDGE / Math.max(w, h));
    const tw = Math.max(1, Math.round(w * s));
    const th = Math.max(1, Math.round(h * s));
    let from = source, cw = w, ch = h, last = null;
    do {
      const end = cw <= tw * 2 && ch <= th * 2;
      cw = end ? tw : Math.ceil(cw / 2);
      ch = end ? th : Math.ceil(ch / 2);
      const c = document.createElement('canvas');
      c.width = cw;
      c.height = ch;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(from, 0, 0, cw, ch);
      if (last) last.width = last.height = 0;
      from = last = c;
      if (end) return { data: ctx.getImageData(0, 0, cw, ch).data, w: cw, h: ch };
    } while (true);
  }

  // ctx already holds the photo with the sliders applied; source is the untouched photo.
  function render(ctx, source, w, h) {
    const original = smallCopy(source, source.naturalWidth || source.width, source.naturalHeight || source.height);
    const current = smallCopy(ctx.canvas, w, h);
    const pixels = ctx.getImageData(0, 0, w, h);
    apply(pixels.data, w, h, original, current);
    ctx.putImageData(pixels, 0, 0);
  }

  globalThis.CrazyLook = { render, apply, measure, plan };
})();
