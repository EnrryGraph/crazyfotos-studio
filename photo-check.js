// CrazyFotos Studio · Photo check
// Finds defects and repeated photos before an export. It runs in the browser on a reduced copy.
// Two levels: "reject" (a clear defect: left out of the filtered export) and "warn" (worth a look:
// stays in). When in doubt a photo is kept, and the user can always tick a rejected one again.
//
// Limits were set by measuring real camera photos (including sharp subjects on soft backgrounds)
// and copies of them blurred, shaken, over-exposed and made noisy in known amounts.

(() => {
  const EDGE = 1600;          // working size
  const DIRS = 8;             // edge directions, 22.5° apart
  const MIN_EDGES = 150;      // edges needed to judge one direction
  const SIG = 96;             // colour signature: SIG × SIG cells
  const SHIFT = 9;            // a burst may move this many cells between shots

  const LIMITS = {
    softEdge: 3.85,           // px a strong edge takes to go from dark to light; sharp photos: 2–3.5
    softSure: 5.5,                        // above this, fine detail is only noise
    detailSharp: 2, detailSoft: 1.7,      // see fineDetail(); sharp photos: over 2.2
    burntReject: 0.30, burntWarn: 0.12,   // share of the photo that is pure white
    darkReject: 45, darkWarn: 80,         // brightness of its lightest areas (95th percentile)
    flat: 45,                             // difference between its light and dark areas
    noiseWarn: 9,
    smallEdge: 1000,
    sameMean: 10, editedMean: 14, editedShape: 0.97, samePeak: 56, sameShape: 0.95, sameTint: 14,
    alikeMean: 19, alikeShape: 0.82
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

  const quantile = (sorted, q) => sorted[Math.floor(sorted.length * q)];

  /* ── Focus and movement ───────────────────────────────────────────────── */
  // Width in pixels of every strong edge, grouped by the direction it faces. Texture is not used:
  // noise looks like texture.
  function edgeWidths(l, w, h) {
    const REACH = 14, MIN_CONTRAST = 36;
    const all = Array.from({ length: DIRS }, () => []);
    const at = (x, y) => {
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
      return (l[i] * (1 - fx) + l[i + 1] * fx) * (1 - fy) + (l[i + w] * (1 - fx) + l[i + w + 1] * fx) * fy;
    };
    for (let y = REACH + 2; y < h - REACH - 3; y += 2) {
      for (let x = REACH + 2; x < w - REACH - 3; x++) {
        const i = y * w + x;
        const gx = (2 * (l[i + 1] - l[i - 1]) + l[i + 1 - w] - l[i - 1 - w] + l[i + 1 + w] - l[i - 1 + w]) / 8;
        const gy = (2 * (l[i + w] - l[i - w]) + l[i + w - 1] - l[i - w - 1] + l[i + w + 1] - l[i - w + 1]) / 8;
        const m = Math.hypot(gx, gy);
        if (m < 2.5) continue;
        const ux = gx / m, uy = gy / m;
        const here = at(x, y);
        let hi = at(x + ux, y + uy), lo = at(x - ux, y - uy);
        const slope = (hi - lo) / 2;
        if (slope < 2.5) continue;
        // Only the steepest point of each edge.
        if ((here - at(x - 2 * ux, y - 2 * uy)) / 2 > slope || (at(x + 2 * ux, y + 2 * uy) - here) / 2 >= slope) continue;
        for (let k = 2; k <= REACH; k++) { const v = at(x + k * ux, y + k * uy); if (v <= hi + 0.4) break; hi = v; }
        for (let k = 2; k <= REACH; k++) { const v = at(x - k * ux, y - k * uy); if (v >= lo - 0.4) break; lo = v; }
        if (hi - lo < MIN_CONTRAST) continue;
        let angle = Math.atan2(uy, ux);
        if (angle < 0) angle += Math.PI;
        const dir = Math.round(angle / Math.PI * DIRS) % DIRS;
        all[dir].push((hi - lo) / slope);
      }
    }
    for (const g of all) g.sort((a, b) => a - b);
    return all;
  }

  // Second-best direction: one odd edge cannot make a blurry photo pass.
  function softness(groups) {
    const best = groups.filter(g => g.length >= MIN_EDGES).map(g => quantile(g, 0.05)).sort((a, b) => a - b);
    return best.length >= 3 ? best[1] : null;
  }

  // A shaken photo is sharp across the movement and soft along it, so its edge widths follow a
  // wave as the direction turns. Returns the size of that wave and how well it fits (0–1).
  function wave(groups, q) {
    const pts = [];
    groups.forEach((g, k) => { if (g.length >= MIN_EDGES) pts.push([2 * Math.PI * k / DIRS, Math.log(quantile(g, q))]); });
    if (pts.length < 5) return { size: 0, fit: 0 };
    const mean = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    let c = 0, s = 0;
    for (const [t, v] of pts) { c += (v - mean) * Math.cos(t); s += (v - mean) * Math.sin(t); }
    c *= 2 / pts.length; s *= 2 / pts.length;
    let left = 0, total = 0;
    for (const [t, v] of pts) { left += (v - mean - c * Math.cos(t) - s * Math.sin(t)) ** 2; total += (v - mean) ** 2; }
    return { size: Math.hypot(c, s), fit: total ? 1 - left / total : 0 };
  }

  // Fine detail against overall contrast in the 32 px blocks that have the most. It finds a small or
  // low-contrast area in focus (wood grain, fabric) that has no strong edges: macro photos, for
  // example. null = no block has detail above the noise.
  function fineDetail(l, w, h) {
    const T = 32;
    const blocks = [];
    for (let ty = 2; ty + T + 4 < h; ty += T) {
      for (let tx = 4; tx + T + 4 < w; tx += T) {
        let fine = 0, coarse = 0;
        for (let y = ty; y < ty + T; y++) for (let x = tx; x < tx + T; x++) {
          const i = y * w + x;
          const f = 4 * l[i] - l[i - 1] - l[i + 1] - l[i - w] - l[i + w];
          const gx = (l[i + 2] - l[i - 2]) / 4, gy = (l[i + 2 * w] - l[i - 2 * w]) / 4;
          fine += f * f;
          coarse += gx * gx + gy * gy;
        }
        blocks.push([fine / (T * T), coarse / (T * T)]);
      }
    }
    if (blocks.length < 60) return null;
    const noise = quantile(blocks.map(b => b[0]).sort((a, b) => a - b), 0.3);
    const scores = blocks.filter(b => b[0] > 6 && b[0] > noise * 3)
      .map(b => Math.sqrt((b[0] - noise) / (b[1] + 0.2))).sort((a, b) => b - a);
    return scores.length > 12 ? scores[12] : null;
  }

  /* ── Noise: measured at full size on the smoothest of several samples ───── */
  function noiseLevel(src) {
    const S = 128;
    const levels = [];
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (src.width < S * 5 || src.height < S * 5) return 0;
    for (let gy = 0; gy < 5; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        ctx.drawImage(src, Math.round((src.width - S) * (gx + 0.5) / 5), Math.round((src.height - S) * (gy + 0.5) / 5), S, S, 0, 0, S, S);
        const d = ctx.getImageData(0, 0, S, S).data;
        const g = new Float32Array(S * S);
        let mean = 0;
        for (let i = 0; i < g.length; i++) { g[i] = 0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]; mean += g[i]; }
        mean /= g.length;
        if (mean < 12 || mean > 243) continue;       // noise is cut off in black and white areas
        let sum = 0;
        for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) {
          const i = y * S + x;
          sum += Math.abs(g[i - S - 1] + g[i - S + 1] + g[i + S - 1] + g[i + S + 1] - 2 * (g[i - 1] + g[i + 1] + g[i - S] + g[i + S]) + 4 * g[i]);
        }
        levels.push(sum * Math.sqrt(Math.PI / 2) / (6 * (S - 2) * (S - 2)));
      }
    }
    if (levels.length < 4) return 0;
    levels.sort((a, b) => a - b);
    return quantile(levels, 0.2);
  }

  /* ── Everything that is measured on one photo ───────────────────────────── */
  function analyze(src) {
    const scale = Math.min(1, EDGE / Math.max(src.width, src.height));
    const w = Math.max(1, Math.round(src.width * scale));
    const h = Math.max(1, Math.round(src.height * scale));
    const work = draw(src, w, h);
    const d = work.getContext('2d').getImageData(0, 0, w, h).data;
    const luma = new Float32Array(w * h);
    const histogram = new Uint32Array(256);
    let white = 0, clipped = 0, borderWhite = 0, border = 0;
    for (let i = 0, p = 0; p < luma.length; i += 4, p++) {
      luma[p] = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      histogram[luma[p] | 0]++;
      const isWhite = d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250;
      if (isWhite) white++; else if (d[i] > 250 || d[i + 1] > 250 || d[i + 2] > 250) clipped++;
      const x = p % w, y = (p / w) | 0;
      if (x < 4 || y < 4 || x >= w - 4 || y >= h - 4) { border++; if (isWhite) borderWhite++; }
    }
    const percentile = (q) => {
      let left = luma.length * q;
      for (let v = 0; v < 256; v++) { left -= histogram[v]; if (left <= 0) return v; }
      return 255;
    };

    // A cut-off file decodes with its last rows in one flat mid grey.
    let greyRows = 0;
    for (let y = h - 1; y >= 0; y--) {
      let flat = true;
      for (let x = 0; x < w && flat; x += 3) { const i = (y * w + x) * 4; flat = Math.abs(d[i] - 128) < 3 && Math.abs(d[i + 1] - 128) < 3 && Math.abs(d[i + 2] - 128) < 3; }
      if (!flat) break;
      greyRows++;
    }

    const edges = edgeWidths(luma, w, h);
    // Reduced in two steps and enlarged again: a smooth signature that tolerates tiny differences.
    const color = draw(draw(draw(work, SIG * 2, SIG * 2), SIG / 2, SIG / 2), SIG, SIG).getContext('2d').getImageData(0, 0, SIG, SIG).data;
    const result = {
      soft: softness(edges), detail: fineDetail(luma, w, h),
      wave: wave(edges, 0.05), wideWave: wave(edges, 0.25),
      white: white / luma.length, clipped: clipped / Math.max(1, luma.length - white), borderWhite: borderWhite / border,
      p5: percentile(0.05), p10: percentile(0.1), p95: percentile(0.95),
      greyRows: greyRows / h, noise: noiseLevel(src),
      color, aspect: src.width / src.height, pixels: src.width * src.height, longEdge: Math.max(src.width, src.height)
    };
    work.width = work.height = 0;
    return result;
  }

  // Every defect found, the serious ones first: [{ level, kind, label }].
  function defects(a) {
    const out = [];
    const add = (level, kind, label) => out.push({ level, kind, label });
    const percent = Math.round(a.white * 100);
    // Product photos on a pure white background are not burnt, as long as the product is not.
    const studio = a.borderWhite > 0.85 && a.white < 0.97 && a.clipped < 0.12;
    const contrast = a.p95 - a.p5;

    if (a.greyRows > 0.03) add('reject', 'broken', 'Archivo dañado');

    if (a.p95 < LIMITS.darkReject) add('reject', 'dark', 'Muy oscura');
    else if (a.p95 < LIMITS.darkWarn) add('warn', 'dark', 'Algo oscura');

    const burnt = !studio && (a.white > LIMITS.burntReject || a.p10 > 235);
    if (burnt) add('reject', 'burnt', percent ? `Quemada (${percent}%)` : 'Quemada');
    else if (!studio && a.white > LIMITS.burntWarn) add('warn', 'burnt', `Zonas quemadas (${percent}%)`);
    else if (!studio && a.white + a.clipped > LIMITS.burntReject) add('warn', 'burnt', 'Demasiado clara');

    const shaken = (a.wave.size >= 0.28 && a.wave.fit >= 0.75 && a.wideWave.size >= 0.25) ||
      (a.wave.size >= 0.2 && a.wave.fit >= 0.8 && a.wideWave.size >= 0.4 && a.wideWave.fit >= 0.8);
    const inFocusSpot = a.detail !== null && a.detail >= LIMITS.detailSharp;
    const outOfFocus = a.soft === null
      ? contrast > 90 && !studio && !inFocusSpot
      : a.soft > LIMITS.softSure || (a.soft > LIMITS.softEdge && !inFocusSpot);
    if (burnt) { /* its white areas distort the focus measure */ }
    else if (shaken) add('reject', 'shaken', 'Movida');
    else if (outOfFocus) add('reject', 'blur', 'Desenfocada');
    else if (a.detail !== null && a.detail < LIMITS.detailSoft) add('warn', 'soft', 'Algo desenfocada');

    if (contrast < LIMITS.flat && a.p95 >= LIMITS.darkWarn && a.p10 <= 235) add('warn', 'flat', 'Sin contraste');
    if (a.noise > LIMITS.noiseWarn) add('warn', 'noise', 'Mucho ruido');
    if (a.longEdge < LIMITS.smallEdge) add('warn', 'small', 'Poca resolución');
    return out.sort((x, y) => (x.level === 'reject' ? 0 : 1) - (y.level === 'reject' ? 0 : 1));
  }

  /* ── Repeated photos ──────────────────────────────────────────────────── */
  // Compares two photos cell by cell with b moved by (sx, sy). step skips cells for a quick look.
  // b is first brought to the brightness of a: the same photo made lighter is still a repeat.
  // tint = how far the colours are, leaving brightness aside.
  function compareAt(a, b, sx, sy, step) {
    const cells = [];
    let ma = 0, mb = 0;
    for (let y = Math.max(0, sy); y < Math.min(SIG, SIG + sy); y += step) {
      for (let x = Math.max(0, sx); x < Math.min(SIG, SIG + sx); x += step) {
        const i = (y * SIG + x) * 4, j = ((y - sy) * SIG + x - sx) * 4;
        cells.push(i, j);
        ma += 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
        mb += 0.2126 * b[j] + 0.7152 * b[j + 1] + 0.0722 * b[j + 2];
      }
    }
    const n = cells.length / 2;
    const gain = Math.min(1.4, Math.max(0.7, ma / (mb || 1)));
    ma /= n;
    mb = mb * gain / n;
    const diffs = new Float32Array(n), tints = new Float32Array(n);
    let sum = 0, aa = 0, bb = 0, ab = 0;
    for (let k = 0; k < n; k++) {
      const i = cells[2 * k], j = cells[2 * k + 1];
      const r = b[j] * gain, g = b[j + 1] * gain, l = b[j + 2] * gain;
      diffs[k] = (Math.abs(a[i] - r) + Math.abs(a[i + 1] - g) + Math.abs(a[i + 2] - l)) / 3;
      tints[k] = (Math.abs(a[i] - a[i + 1] - r + g) + Math.abs(a[i + 2] - a[i + 1] - l + g)) / 2;
      sum += diffs[k];
      const u = 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2] - ma;
      const v = 0.2126 * r + 0.7152 * g + 0.0722 * l - mb;
      aa += u * u; bb += v * v; ab += u * v;
    }
    diffs.sort();
    tints.sort();
    return { mean: sum / n, peak: quantile(diffs, 0.98), tint: quantile(tints, 0.9), shape: ab / Math.sqrt(Math.max(1e-6, aa * bb)), sx, sy };
  }

  // Finds the shift that matches best, because the camera moves a little in a burst.
  function compare(a, b) {
    let best = compareAt(a, b, 0, 0, 4);
    if (best.mean > 50) return best;                 // nothing alike
    for (let sy = -SHIFT; sy <= SHIFT; sy += 3) {
      for (let sx = -SHIFT; sx <= SHIFT; sx += 3) {
        const c = compareAt(a, b, sx, sy, 4);
        if (c.mean < best.mean) best = c;
      }
    }
    if (best.mean > 25) return best;
    const { sx: bx, sy: by } = best;
    best = compareAt(a, b, bx, by, 1);
    for (let sy = by - 2; sy <= by + 2; sy++) {
      for (let sx = bx - 2; sx <= bx + 2; sx++) {
        const c = compareAt(a, b, sx, sy, 1);
        if (c.mean < best.mean) best = c;
      }
    }
    return best;
  }

  // "same": same shape AND same colours, so a cabinet in another finish is not a repeat.
  // "alike": the same scene with something changed, such as a gesture. Otherwise null.
  function likeness(a, b) {
    if (Math.abs(a.aspect / b.aspect - 1) > 0.03) return null;
    const c = compare(a.color, b.color);
    // Identical shape with more difference in tone: the same photo, edited.
    const match = (c.mean <= LIMITS.sameMean && c.shape >= LIMITS.sameShape) || (c.mean <= LIMITS.editedMean && c.shape >= LIMITS.editedShape);
    if (match && c.peak <= LIMITS.samePeak && c.tint <= LIMITS.sameTint) return 'same';
    return c.mean <= LIMITS.alikeMean && c.shape >= LIMITS.alikeShape ? 'alike' : null;
  }

  // photos: [{ name, size, analysis }]. Returns a Map photo → { reject, kind, label, all } for
  // every photo with something to report. Of each repeated group the best photo stays: without
  // warnings first, then the largest, then the sharpest.
  function review(photos) {
    const flags = new Map();
    const good = [];
    for (const p of photos) {
      const found = defects(p.analysis);
      if (found.length) flags.set(p, { reject: found[0].level === 'reject', kind: found[0].kind, label: found[0].label, all: found.map(f => f.label) });
      if (!flags.get(p)?.reject) good.push(p);
    }
    good.sort((a, b) => (flags.has(a) - flags.has(b)) || (b.analysis.pixels - a.analysis.pixels) ||
      ((a.analysis.soft ?? 9) - (b.analysis.soft ?? 9)) || (b.size - a.size));
    const kept = [];
    for (const p of good) {
      const others = flags.get(p)?.all || [];
      let twin = null, alike = null;
      for (const k of kept) {
        const how = likeness(k.analysis, p.analysis);
        if (how === 'same') { twin = k; break; }
        if (how === 'alike' && !alike) alike = k;
      }
      if (twin) { flags.set(p, { reject: true, kind: 'repeat', label: 'Repetida', all: [`Repetida de «${twin.name}»`, ...others] }); continue; }
      kept.push(p);
      if (alike) flags.set(p, { reject: false, kind: flags.get(p)?.kind || 'alike', label: flags.get(p)?.label || 'Parecida', all: [...others, `Parecida a «${alike.name}»`] });
    }
    return flags;
  }

  window.CrazyCheck = Object.freeze({ analyze, review, defects, compare, likeness, LIMITS });
})();
