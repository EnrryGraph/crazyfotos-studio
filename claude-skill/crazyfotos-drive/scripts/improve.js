#!/usr/bin/env node
// CrazyFotos Drive · applies the CrazyFotos Studio brand styles to photos on disk.
// Same pipeline as renderAdjusted() in crazyfotos-studio/app.js:
//   CSS filter chain (brightness → contrast → saturate → sepia → blur)
//   → cool soft-light tint (negative warmth) → highlights/shadows → unsharp mask.
//
// Usage:
//   node improve.js --style oppein|alhaja --in <file|folder> --out <folder> [--format jpg|png]
// Prints one JSON line per photo: {"in":..., "out":..., "ok":true} or {"in":..., "ok":false, "error":...}

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

// Keep in sync with BRAND_STYLES in crazyfotos-studio/app.js.
const STYLES = {
  oppein: { label: 'Oppein', sliders: { exposure: 5, contrast: 8, highlights: -14, shadows: 16, saturation: 14, warmth: 32, denoise: 5, sharpen: 15 } },
  alhaja: { label: 'AlhajaHome', sliders: { exposure: 12, contrast: 16, highlights: -20, shadows: 20, saturation: -8, warmth: -20, denoise: 5, sharpen: 22 } }
};
const PHOTO_EXT = /\.(jpe?g|png|webp|tiff?|heic|heif|avif)$/i;
const RAW_EXT = /\.(arw|srf|sr2|cr2|cr3|nef|nrw|dng|raf|orf|rw2|pef|srw|3fr|raw)$/i;
const isPhoto = (name) => PHOTO_EXT.test(name) || RAW_EXT.test(name);
const extOf = (name) => (path.extname(name).slice(1) || 'sin extensión').toUpperCase();
const MAX_PIXELS = 48_000_000;

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
const toByte = v => { const r = Math.round(v); return r < 0 ? 0 : r > 255 ? 255 : r; };

// Filter Effects color matrices (sRGB), as browsers apply the CSS filter functions.
function saturateMatrix(s) {
  return [
    0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s
  ];
}
function sepiaMatrix(a) {
  const k = 1 - a;
  return [
    0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k,
    0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k,
    0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k
  ];
}

// Gaussian blur (stddev sigma px) on an RGB float buffer, separable.
function gaussianBlur(buf, w, h, sigma) {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = [];
  let sum = 0;
  for (let i = -radius; i <= radius; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); kernel.push(v); sum += v; }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  const tmp = new Float32Array(buf.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let acc = 0;
    for (let k = -radius; k <= radius; k++) { const xx = Math.min(w - 1, Math.max(0, x + k)); acc += buf[(y * w + xx) * 3 + c] * kernel[k + radius]; }
    tmp[(y * w + x) * 3 + c] = acc;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let acc = 0;
    for (let k = -radius; k <= radius; k++) { const yy = Math.min(h - 1, Math.max(0, y + k)); acc += tmp[(yy * w + x) * 3 + c] * kernel[k + radius]; }
    buf[(y * w + x) * 3 + c] = acc;
  }
}

// rgb: Uint8Array RGB (3 channels), modified and returned.
function applyStyle(rgb, w, h, a) {
  const brightness = (100 + a.exposure) / 100;
  const contrast = (100 + a.contrast + Math.round(a.sharpen * 0.14)) / 100;
  const sat = saturateMatrix((100 + a.saturation) / 100);
  const sep = a.warmth > 0 ? sepiaMatrix((a.warmth * 0.45) / 100) : null;
  const blurPx = a.denoise > 0 ? (a.denoise / 100) * 1.15 : 0;
  const n = w * h;

  // 1. Filter chain in float, clamped after each function.
  const f = new Float32Array(n * 3);
  for (let p = 0; p < n; p++) {
    let r = rgb[p * 3] / 255, g = rgb[p * 3 + 1] / 255, b = rgb[p * 3 + 2] / 255;
    r = clamp01(r * brightness); g = clamp01(g * brightness); b = clamp01(b * brightness);
    r = clamp01((r - 0.5) * contrast + 0.5); g = clamp01((g - 0.5) * contrast + 0.5); b = clamp01((b - 0.5) * contrast + 0.5);
    let r2 = sat[0] * r + sat[1] * g + sat[2] * b, g2 = sat[3] * r + sat[4] * g + sat[5] * b, b2 = sat[6] * r + sat[7] * g + sat[8] * b;
    r = clamp01(r2); g = clamp01(g2); b = clamp01(b2);
    if (sep) {
      r2 = sep[0] * r + sep[1] * g + sep[2] * b; g2 = sep[3] * r + sep[4] * g + sep[5] * b; b2 = sep[6] * r + sep[7] * g + sep[8] * b;
      r = clamp01(r2); g = clamp01(g2); b = clamp01(b2);
    }
    f[p * 3] = r * 255; f[p * 3 + 1] = g * 255; f[p * 3 + 2] = b * 255;
  }
  if (blurPx >= 0.05) gaussianBlur(f, w, h, blurPx);
  for (let i = 0; i < f.length; i++) rgb[i] = toByte(f[i]);

  // 2. Cooler white balance: soft-light blue overlay, rgba(70,140,255, alpha).
  if (a.warmth < 0) {
    const alpha = Math.min(0.6, -a.warmth / 70);
    const S = [70 / 255, 140 / 255, 1];
    for (let i = 0; i < rgb.length; i++) {
      const B = rgb[i] / 255, s = S[i % 3];
      let blend;
      if (s <= 0.5) blend = B - (1 - 2 * s) * B * (1 - B);
      else { const D = B <= 0.25 ? ((16 * B - 12) * B + 4) * B : Math.sqrt(B); blend = B + (2 * s - 1) * (D - B); }
      rgb[i] = toByte((alpha * blend + (1 - alpha) * B) * 255);
    }
  }

  // 3. Highlights / shadows.
  if (a.highlights || a.shadows) {
    for (let p = 0; p < n; p++) {
      const i = p * 3;
      const lum = (0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2]) / 255;
      const shift = (a.shadows * (1 - lum) * (1 - lum) + a.highlights * lum * lum) * 0.55;
      rgb[i] = toByte(rgb[i] + shift); rgb[i + 1] = toByte(rgb[i + 1] + shift); rgb[i + 2] = toByte(rgb[i + 2] + shift);
    }
  }

  // 4. Unsharp mask: out = src·(1 + 4k) − k·(up + down + left + right).
  if (a.sharpen > 0) {
    const src = Uint8Array.from(rgb);
    const k = (a.sharpen / 100) * 0.65, ck = 1 + 4 * k, row = w * 3;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) rgb[i + c] = toByte(src[i + c] * ck - k * (src[i + c - 3] + src[i + c + 3] + src[i + c - row] + src[i + c + row]));
    }
  }
  return rgb;
}

// RAW files: use the largest JPEG preview the camera embedded in the file (same idea as
// raw-worker.js in the web app). Returns { buffer, note }.
function largestEmbeddedJpeg(bytes) {
  let best = null;
  const len = bytes.length;
  let i = 0;
  while (i < len - 4) {
    if (bytes[i] === 0xFF && bytes[i + 1] === 0xD8 && bytes[i + 2] === 0xFF && [0xE0, 0xE1, 0xE2, 0xDB, 0xC0, 0xC4, 0xFE].includes(bytes[i + 3])) {
      const start = i;
      let j = i + 4, end = -1;
      while (j < len - 1) {
        if (bytes[j] !== 0xFF) { j++; continue; }
        const m = bytes[j + 1];
        if (m === 0x00 || (m >= 0xD0 && m <= 0xD7)) { j += 2; continue; }
        if (m === 0xD9) { end = j + 2; break; }
        if (m === 0xDA) { j += 2; while (j < len - 1) { if (bytes[j] === 0xFF && bytes[j + 1] === 0xD9) { end = j + 2; break; } j++; } break; }
        if (j + 3 < len) { const seg = (bytes[j + 2] << 8) | bytes[j + 3]; if (seg >= 2 && j + 2 + seg <= len) { j += 2 + seg; continue; } }
        j++;
      }
      if (end > start && end - start > 15000) {
        if (!best || end - start > best[1] - best[0]) best = [start, end];
        i = end;
        continue;
      }
    }
    i++;
  }
  return best ? bytes.subarray(best[0], best[1]) : null;
}

async function improveFile(input, outDir, styleKey, format) {
  const style = STYLES[styleKey];
  if (fs.statSync(input).size === 0) throw new Error('archivo vacío (quizá aún se está descargando de Drive)');
  const isRaw = RAW_EXT.test(input);
  let source = input;
  if (isRaw) {
    source = largestEmbeddedJpeg(fs.readFileSync(input));
    if (!source) throw new Error('el RAW no trae una vista previa JPEG que se pueda usar');
    source = Buffer.from(source);
  }
  const img = sharp(source, { failOn: 'none', limitInputPixels: MAX_PIXELS }).rotate(); // honour EXIF orientation
  const { data, info } = await img.removeAlpha().toColorspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const rgb = applyStyle(new Uint8Array(data.buffer, data.byteOffset, data.length), info.width, info.height, style.sliders);
  const base = path.basename(input).replace(/\.[^.]+$/, '');
  // RAW copies get _RAW so they never overwrite the copy of a JPG with the same name.
  const out = path.join(outDir, `${base}${isRaw ? '_RAW' : ''}_${style.label}.${format}`);
  let pipe = sharp(Buffer.from(rgb.buffer, rgb.byteOffset, rgb.length), { raw: { width: info.width, height: info.height, channels: 3 } }).withIccProfile('srgb');
  pipe = format === 'png' ? pipe.png({ compressionLevel: 8 }) : pipe.jpeg({ quality: 92, chromaSubsampling: '4:4:4' });
  await pipe.toFile(out);
  return { out, width: info.width, height: info.height, raw: isRaw };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i];
  return args;
}

// Lists only the photos in a folder (top level) and counts what is ignored (videos, audio, …).
function listFolder(dir) {
  const photos = {}, raw = {}, ignored = {};
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isFile()) continue;
    const ext = extOf(ent.name);
    const bucket = PHOTO_EXT.test(ent.name) ? photos : RAW_EXT.test(ent.name) ? raw : ignored;
    bucket[ext] = (bucket[ext] || 0) + 1;
  }
  const total = o => Object.values(o).reduce((a, b) => a + b, 0);
  console.log(JSON.stringify({ carpeta: dir, fotos: photos, raw, ignorados: ignored, totalFotos: total(photos) + total(raw), totalIgnorados: total(ignored) }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list && args.in) return listFolder(args.in);
  const styleKey = String(args.style || '').toLowerCase().replace(/[^a-z]/g, '').replace(/home$/, '');
  if (!STYLES[styleKey] || !args.in || !args.out) {
    console.error('Uso: node improve.js --style oppein|alhaja --in <archivo|carpeta> --out <carpeta> [--format jpg|png]\n     node improve.js --list --in <carpeta>');
    process.exit(2);
  }
  const format = args.format === 'png' ? 'png' : 'jpg';
  fs.mkdirSync(args.out, { recursive: true });
  const inputs = fs.statSync(args.in).isDirectory()
    ? fs.readdirSync(args.in).filter(isPhoto).map(f => path.join(args.in, f))
    : [args.in];
  let failed = 0;
  for (const input of inputs) {
    try {
      const r = await improveFile(input, args.out, styleKey, format);
      console.log(JSON.stringify({ in: input, out: r.out, size: `${r.width}x${r.height}`, ok: true, ...(r.raw ? { note: 'RAW: se usó la vista previa integrada' } : {}) }));
    } catch (err) {
      failed++;
      console.log(JSON.stringify({ in: input, ok: false, error: err.message }));
    }
  }
  process.exit(failed ? 1 : 0);
}

module.exports = { applyStyle, STYLES };
if (require.main === module) main();
