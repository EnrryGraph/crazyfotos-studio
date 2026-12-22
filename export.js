// CrazyFotos Studio · Export formats and quality
// Shared by "Descargar foto" (app.js) and the batch section (batch.js). Compression is optional:
// unless the user turns it on, every format is written at the best quality it allows.
// PNG, TIFF and BMP never lose quality, so the compression control is disabled for them.

(() => {
  const FORMATS = {
    jpg:  { mime: 'image/jpeg', ext: 'jpg',  lossy: true },
    jpeg: { mime: 'image/jpeg', ext: 'jpeg', lossy: true },
    png:  { mime: 'image/png',  ext: 'png',  lossy: false },
    webp: { mime: 'image/webp', ext: 'webp', lossy: true, alpha: true },
    tiff: { mime: 'image/tiff', ext: 'tif',  lossy: false, encode: encodeTiff },
    bmp:  { mime: 'image/bmp',  ext: 'bmp',  lossy: false, encode: encodeBmp }
  };
  FORMATS.png.alpha = true;

  // Safari cannot write WebP: it silently returns a PNG instead.
  const canWriteWebp = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    return c.toDataURL('image/webp').startsWith('data:image/webp');
  })();

  // Calls visit(rgba, firstRow, rowCount) in bands, so big photos need no second full copy.
  function eachBand(canvas, visit) {
    const ctx = canvas.getContext('2d');
    const { width: w, height: h } = canvas;
    for (let y = 0; y < h; y += 256) {
      const rows = Math.min(256, h - y);
      visit(ctx.getImageData(0, y, w, rows).data, y, rows);
    }
  }

  // Baseline TIFF: 8-bit RGB, uncompressed, one strip.
  function encodeTiff(canvas) {
    const { width: w, height: h } = canvas;
    const pixels = new Uint8Array(w * h * 3);
    let o = 0;
    eachBand(canvas, (d) => {
      for (let i = 0; i < d.length; i += 4) { pixels[o++] = d[i]; pixels[o++] = d[i + 1]; pixels[o++] = d[i + 2]; }
    });
    const SHORT = 3, LONG = 4, RATIONAL = 5;
    const tags = 13;
    const extra = 8 + 2 + tags * 12 + 4;   // bits per sample (3 shorts) + padding, then the resolution
    const dataStart = extra + 8 + 8;
    const v = new DataView(new ArrayBuffer(dataStart));
    v.setUint16(0, 0x4949, true); v.setUint16(2, 42, true); v.setUint32(4, 8, true);
    v.setUint16(8, tags, true);
    let p = 10;
    const tag = (id, type, count, value) => {
      v.setUint16(p, id, true); v.setUint16(p + 2, type, true); v.setUint32(p + 4, count, true);
      if (type === SHORT && count === 1) v.setUint16(p + 8, value, true); else v.setUint32(p + 8, value, true);
      p += 12;
    };
    tag(256, LONG, 1, w); tag(257, LONG, 1, h); tag(258, SHORT, 3, extra); tag(259, SHORT, 1, 1);
    tag(262, SHORT, 1, 2); tag(273, LONG, 1, dataStart); tag(277, SHORT, 1, 3); tag(278, LONG, 1, h);
    tag(279, LONG, 1, pixels.length); tag(282, RATIONAL, 1, extra + 8); tag(283, RATIONAL, 1, extra + 8);
    tag(284, SHORT, 1, 1); tag(296, SHORT, 1, 2);
    for (let i = 0; i < 3; i++) v.setUint16(extra + i * 2, 8, true);
    v.setUint32(extra + 8, 300, true); v.setUint32(extra + 12, 1, true);
    return new Blob([v, pixels], { type: 'image/tiff' });
  }

  // 24-bit BMP: rows bottom-up, blue-green-red, padded to 4 bytes.
  function encodeBmp(canvas) {
    const { width: w, height: h } = canvas;
    const stride = (w * 3 + 3) & ~3;
    const pixels = new Uint8Array(stride * h);
    eachBand(canvas, (d, y0, rows) => {
      let i = 0;
      for (let y = 0; y < rows; y++) {
        let o = (h - 1 - y0 - y) * stride;
        for (let x = 0; x < w; x++, i += 4) { pixels[o++] = d[i + 2]; pixels[o++] = d[i + 1]; pixels[o++] = d[i]; }
      }
    });
    const v = new DataView(new ArrayBuffer(54));
    v.setUint16(0, 0x4D42, true); v.setUint32(2, 54 + pixels.length, true); v.setUint32(10, 54, true);
    v.setUint32(14, 40, true); v.setInt32(18, w, true); v.setInt32(22, h, true);
    v.setUint16(26, 1, true); v.setUint16(28, 24, true); v.setUint32(34, pixels.length, true);
    v.setInt32(38, 11811, true); v.setInt32(42, 11811, true);
    return new Blob([v, pixels], { type: 'image/bmp' });
  }

  // options: { format: key of FORMATS, quality: 0–1 }. quality only matters for lossy formats.
  async function encodeCanvas(canvas, { format, quality }) {
    const f = FORMATS[format];
    if (f.encode) return f.encode(canvas);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, f.mime, f.lossy ? quality : undefined));
    if (!blob || blob.type !== f.mime) throw new Error(`este navegador no pudo crear el archivo ${format.toUpperCase()}`);
    return blob;
  }

  // Wires one block of controls ([data-export-options]) and returns a function that reads them.
  function bindControls(root) {
    const select = root.querySelector('[data-export-format]');
    const compress = root.querySelector('[data-export-compress]');
    const compressRow = compress.closest('label');
    const levelRow = root.querySelector('[data-export-level]');
    const level = levelRow.querySelector('input');
    const levelValue = levelRow.querySelector('output');
    const hint = root.querySelector('[data-export-hint]');
    if (!canWriteWebp) select.querySelector('option[value="webp"]')?.remove();

    const refresh = () => {
      const f = FORMATS[select.value];
      const name = select.value.toUpperCase();
      compress.disabled = !f.lossy;
      compressRow.classList.toggle('is-disabled', !f.lossy);
      const on = f.lossy && compress.checked;
      levelRow.hidden = !on;
      levelValue.textContent = `${level.value}%`;
      if (!f.lossy) hint.textContent = `${name} guarda la foto sin perder calidad${select.value === 'png' ? '' : ' y pesa bastante'}. Para comprimir, elige JPG${canWriteWebp ? ' o WebP' : ''}.`;
      else if (on) hint.textContent = 'Cuanto más bajo, menos pesa y más detalle se pierde. El tamaño en píxeles no cambia.';
      else hint.textContent = `Calidad máxima de ${name}, al 100%. Conserva todos los píxeles; el archivo pesa más.`;
    };
    select.addEventListener('change', refresh);
    compress.addEventListener('change', refresh);
    level.addEventListener('input', refresh);
    refresh();

    return () => {
      const f = FORMATS[select.value];
      return { format: select.value, ext: f.ext, quality: f.lossy && compress.checked ? Number(level.value) / 100 : 1 };
    };
  }

  function formatBytes(bytes) {
    const mb = bytes / (1024 * 1024);
    if (mb >= 1024) return `${(mb / 1024).toFixed(1).replace('.', ',')} GB`;
    return mb >= 1 ? `${mb.toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  window.CrazyExport = Object.freeze({ FORMATS, encodeCanvas, bindControls, formatBytes });
})();
