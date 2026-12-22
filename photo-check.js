// CrazyFotos Studio · Photo check
// Finds the photos worth leaving out of an export: blurry, almost black, blown out, or repeated.
// It runs in the browser on a reduced copy of each photo. The limits are deliberately cautious:
// when in doubt a photo is kept, and the user can always tick a rejected one again.

(() => {
  const EDGE = 1600;          // working size for the sharpness measure
  const TILE = 64;
  const SIG = 32;             // colour signature: SIG × SIG cells
  const HASH = 16;            // difference hash: HASH × HASH bits

  const LIMITS = {
    blur: 0.48,               // 0 = razor sharp, 1 = no detail (measured on the sharpest areas)
    darkP95: 45,              // even the brightest areas are nearly black
    burntP10: 235,            // even the darkest areas are nearly white
    hashBits: 36,             // of 256
    colorMean: 9,             // of 255
    colorPeak: 42
  };

  function draw(src, w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(src, 0, 0, w, h);
    return c;
  }

  // How much of the fine detail survives an extra blur (after Crété et al., 2007), per tile. A sharp
  // tile loses most of it; a blurry one barely changes. Only the sharpest tiles count, so a photo
  // with a soft background and a sharp subject passes. null = too plain to judge.
  function blurriness(luma, w, h) {
    const R = 4;
    const N = 2 * R + 1;
    const scores = [];
    for (let ty = R + 1; ty + TILE + R < h; ty += TILE) {
      for (let tx = R + 1; tx + TILE + R < w; tx += TILE) {
        let dx = 0, lostX = 0, dy = 0, lostY = 0;
        for (let y = ty; y < ty + TILE; y += 2) {
          for (let x = tx; x < tx + TILE; x++) {
            const i = y * w + x;
            const d = Math.abs(luma[i] - luma[i - 1]);
            const b = Math.abs(luma[i + R] - luma[i - 1 - R]) / N;   // same step after a box blur
            dx += d; lostX += Math.max(0, d - b);
          }
        }
        for (let y = ty; y < ty + TILE; y++) {
          for (let x = tx; x < tx + TILE; x += 2) {
            const i = y * w + x;
            const d = Math.abs(luma[i] - luma[i - w]);
            const b = Math.abs(luma[i + R * w] - luma[i - (1 + R) * w]) / N;
            dy += d; lostY += Math.max(0, d - b);
          }
        }
        const samples = TILE * TILE / 2;
        if (Math.max(dx, dy) / samples < 1.2) continue;               // flat wall, sky…
        scores.push(Math.max((dx - lostX) / (dx || 1), (dy - lostY) / (dy || 1)));
      }
    }
    if (scores.length < 6) return null;
    scores.sort((a, b) => a - b);
    return scores[Math.floor(scores.length * 0.1)];
  }

  function analyze(src) {
    const scale = Math.min(1, EDGE / Math.max(src.width, src.height));
    const w = Math.max(1, Math.round(src.width * scale));
    const h = Math.max(1, Math.round(src.height * scale));
    const work = draw(src, w, h);
    const d = work.getContext('2d').getImageData(0, 0, w, h).data;
    const luma = new Float32Array(w * h);
    const histogram = new Uint32Array(256);
    for (let i = 0, p = 0; p < luma.length; i += 4, p++) {
      luma[p] = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      histogram[luma[p] | 0]++;
    }
    const percentile = (q) => {
      let left = luma.length * q;
      for (let v = 0; v < 256; v++) { left -= histogram[v]; if (left <= 0) return v; }
      return 255;
    };

    const small = draw(work, SIG * 4, SIG * 4);                        // two steps: clean averages
    const color = draw(small, SIG, SIG).getContext('2d').getImageData(0, 0, SIG, SIG).data;
    const hd = draw(small, HASH + 1, HASH).getContext('2d').getImageData(0, 0, HASH + 1, HASH).data;
    const hash = new Uint8Array(HASH * HASH);
    const at = (x, y) => { const i = (y * (HASH + 1) + x) * 4; return 0.2126 * hd[i] + 0.7152 * hd[i + 1] + 0.0722 * hd[i + 2]; };
    for (let y = 0; y < HASH; y++) for (let x = 0; x < HASH; x++) hash[y * HASH + x] = at(x, y) > at(x + 1, y) + 1 ? 1 : 0;

    const result = {
      blur: blurriness(luma, w, h), p10: percentile(0.1), p95: percentile(0.95),
      color, hash, aspect: src.width / src.height, pixels: src.width * src.height
    };
    work.width = work.height = 0;
    return result;
  }

  function problem(a) {
    if (a.p95 < LIMITS.darkP95) return { kind: 'dark', label: 'Muy oscura' };
    if (a.p10 > LIMITS.burntP10) return { kind: 'burnt', label: 'Quemada' };
    if (a.blur !== null && a.blur > LIMITS.blur) return { kind: 'blur', label: 'Borrosa' };
    return null;
  }

  // Same shape AND same colours: the same cabinet in another finish is not a repeat.
  function samePhoto(a, b) {
    if (Math.abs(a.aspect / b.aspect - 1) > 0.03) return false;
    let bits = 0;
    for (let i = 0; i < a.hash.length; i++) bits += a.hash[i] ^ b.hash[i];
    if (bits > LIMITS.hashBits) return false;
    let sum = 0;
    const cells = [];
    for (let i = 0; i < a.color.length; i += 4) {
      const diff = (Math.abs(a.color[i] - b.color[i]) + Math.abs(a.color[i + 1] - b.color[i + 1]) + Math.abs(a.color[i + 2] - b.color[i + 2])) / 3;
      sum += diff;
      cells.push(diff);
    }
    if (sum / cells.length > LIMITS.colorMean) return false;
    cells.sort((x, y) => x - y);
    return cells[Math.floor(cells.length * 0.98)] <= LIMITS.colorPeak;
  }

  // photos: [{ name, size, analysis }]. Returns a Map photo → { kind, label, of? } with the ones to
  // leave out. Of each repeated group the largest, then sharpest, good photo stays.
  function review(photos) {
    const flags = new Map();
    const good = [];
    for (const p of photos) {
      const bad = problem(p.analysis);
      if (bad) flags.set(p, bad); else good.push(p);
    }
    good.sort((a, b) => (b.analysis.pixels - a.analysis.pixels) ||
      ((a.analysis.blur ?? 1) - (b.analysis.blur ?? 1)) || (b.size - a.size));
    const kept = [];
    for (const p of good) {
      const twin = kept.find(k => samePhoto(k.analysis, p.analysis));
      if (twin) flags.set(p, { kind: 'repeat', label: 'Repetida', of: twin.name }); else kept.push(p);
    }
    return flags;
  }

  window.CrazyCheck = Object.freeze({ analyze, review, samePhoto, LIMITS });
})();
