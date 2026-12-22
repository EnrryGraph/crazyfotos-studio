// CrazyFotos Studio · Rotar y recortar
// Works on the full-resolution photo (original and retouched copy alike), so the comparison,
// the styles and the download all follow. A 90° turn or a straight crop copies pixels as they
// are; only «Enderezar» resamples. Every step can be undone with "Deshacer".
// Uses app.js globals: sourceImage, workCanvas, workDirty, setPhoto, pushUndo, editedCanvas…

(() => {
  const $ = (id) => document.getElementById(id);
  const bar = $('cropBar');
  const layer = $('cropLayer');
  const photo = $('cropCanvas');
  const box = $('cropBox');
  const sizeLabel = $('cropSize');
  const angleInput = $('cropAngle');
  const MIN = 0.06;                          // smallest crop side, as a fraction of the photo

  let ratio = 'free';                        // 'free' | 'original' | 'w:h'
  let rect = { x: 0, y: 0, w: 1, h: 1 };     // fractions of the photo
  let angle = 0;
  let drag = null;

  const isOpen = () => activeTool === 'crop' && Boolean(sourceImage);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function newCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  /* ── Rotate 90° ───────────────────────────────────────────────────── */
  function turned(src, w, h, dir) {
    const c = newCanvas(h, w);
    const ctx = c.getContext('2d');
    ctx.translate(dir > 0 ? h : 0, dir > 0 ? 0 : w);
    ctx.rotate(dir * Math.PI / 2);
    ctx.drawImage(src, 0, 0);
    return c;
  }
  function turn(dir) {
    const { width: w, height: h } = workCanvas;
    setPhoto(turned(sourceImage, w, h, dir), workDirty ? turned(workCanvas, w, h, dir) : null);
  }
  function rotate(dir) {
    if (!sourceImage) { notify('Primero sube una foto para poder rotarla.', 'error'); return; }
    finishStroke();
    pushUndo({ undo: () => turn(-dir), bytes: 0 });
    turn(dir);
  }
  $('rotateLeft').addEventListener('click', () => rotate(-1));
  $('rotateRight').addEventListener('click', () => rotate(1));

  /* ── Crop geometry ────────────────────────────────────────────────── */
  // Zoom that keeps a tilted photo covering the whole frame, so no empty corners appear.
  function coverScale() {
    if (!angle) return 1;
    const t = Math.abs(angle) * Math.PI / 180;
    const { width: w, height: h } = workCanvas;
    return (Math.cos(t) + Math.max(w / h, h / w) * Math.sin(t)) * 1.002;
  }
  // Width/height the crop must have in pixels, or null when free.
  function pixelRatio() {
    if (ratio === 'free') return null;
    if (ratio === 'original') return workCanvas.width / workCanvas.height;
    const [a, b] = ratio.split(':').map(Number);
    return a / b;
  }
  // The same ratio measured in fractions of the photo.
  function fractionRatio() {
    const r = pixelRatio();
    return r && r * workCanvas.height / workCanvas.width;
  }
  // Exact pixel rectangle inside the photo.
  function pixelRect() {
    const { width: W, height: H } = workCanvas;
    const r = pixelRatio();
    let w = clamp(Math.round(rect.w * W), 1, W);
    let h = clamp(Math.round(r ? w / r : rect.h * H), 1, H);
    if (r) w = clamp(Math.round(h * r), 1, W);
    return { x: clamp(Math.round(rect.x * W), 0, W - w), y: clamp(Math.round(rect.y * H), 0, H - h), w, h };
  }
  function outputSize() {
    const p = pixelRect();
    const s = coverScale();
    return { w: Math.max(1, Math.round(p.w / s)), h: Math.max(1, Math.round(p.h / s)) };
  }
  // Largest centred rectangle of the chosen format.
  function fitRect() {
    const r = fractionRatio();
    if (!r) { rect = { x: 0, y: 0, w: 1, h: 1 }; return; }
    const w = Math.min(1, r);
    const h = Math.min(1, 1 / r);
    rect = { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
  }

  /* ── Drawing ──────────────────────────────────────────────────────── */
  function drawPhoto() {
    photo.width = editedCanvas.width;
    photo.height = editedCanvas.height;
    photo.getContext('2d').drawImage(editedCanvas, 0, 0);
    photo.style.filter = editedCanvas.style.filter;
  }
  function paint() {
    if (!isOpen()) return;
    layer.style.left = `${editedCanvas.offsetLeft}px`;
    layer.style.top = `${editedCanvas.offsetTop}px`;
    layer.style.width = `${editedCanvas.offsetWidth}px`;
    layer.style.height = `${editedCanvas.offsetHeight}px`;
    photo.style.transform = angle ? `rotate(${angle}deg) scale(${coverScale()})` : 'none';
    box.style.left = `${rect.x * 100}%`;
    box.style.top = `${rect.y * 100}%`;
    box.style.width = `${rect.w * 100}%`;
    box.style.height = `${rect.h * 100}%`;
    box.classList.toggle('is-free', ratio === 'free');
    const out = outputSize();
    sizeLabel.textContent = `${out.w} × ${out.h} px`;
    $('cropAngleVal').textContent = `${angle > 0 ? '+' : ''}${String(angle).replace('.', ',')}°`;
  }
  function markRatio() {
    for (const b of bar.querySelectorAll('[data-crop-ratio]')) {
      const on = b.dataset.cropRatio === ratio;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }

  // Starts over on the current photo; the chosen format is kept.
  function open() {
    angle = 0;
    angleInput.value = 0;
    drag = null;
    bar.hidden = false;
    layer.hidden = false;
    markRatio();
    fitRect();
    drawPhoto();
    paint();
  }
  function close() {
    drag = null;
    bar.hidden = true;
    layer.hidden = true;
    photo.width = photo.height = 0;
  }

  /* ── Moving and resizing the frame ────────────────────────────────── */
  box.addEventListener('pointerdown', (e) => {
    if (drag || e.button) return;
    e.preventDefault();
    e.stopPropagation();
    box.focus({ preventScroll: true });
    box.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, side: e.target.dataset.cropHandle || 'move', x: e.clientX, y: e.clientY, from: { ...rect } };
  });
  box.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const size = layer.getBoundingClientRect();
    resize(drag.from, drag.side, (e.clientX - drag.x) / size.width, (e.clientY - drag.y) / size.height);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    box.addEventListener(type, (e) => { if (drag?.id === e.pointerId) drag = null; });
  }

  function resize(from, side, dx, dy) {
    if (side === 'move') {
      rect = { ...from, x: clamp(from.x + dx, 0, 1 - from.w), y: clamp(from.y + dy, 0, 1 - from.h) };
      paint();
      return;
    }
    const left = side.includes('w'), top = side.includes('n');
    const right = side.includes('e'), bottom = side.includes('s');
    // The opposite corner stays where it is; roomW/roomH is the space from it to the edge.
    const ax = left ? from.x + from.w : from.x;
    const ay = top ? from.y + from.h : from.y;
    const roomW = left ? ax : 1 - ax;
    const roomH = top ? ay : 1 - ay;
    let w = left ? from.w - dx : right ? from.w + dx : from.w;
    let h = top ? from.h - dy : bottom ? from.h + dy : from.h;
    const r = fractionRatio();
    if (r) {
      w = Math.max(w, h * r);
      w = clamp(w, Math.max(MIN, MIN * r), Math.min(roomW, roomH * r));
      h = w / r;
    } else {
      w = clamp(w, MIN, roomW);
      h = clamp(h, MIN, roomH);
    }
    rect = { x: left ? ax - w : ax, y: top ? ay - h : ay, w, h };
    paint();
  }

  // Arrows move the frame, Shift + arrows change its size.
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); apply(); return; }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault();
    const r = fractionRatio();
    if (e.shiftKey && r) resize(rect, 'se', (d[0] + d[1]) * 0.01, (d[0] + d[1]) * 0.01 / r);
    else resize(rect, e.shiftKey ? 'se' : 'move', d[0] * 0.01, d[1] * 0.01);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen() && !document.querySelector('dialog[open]')) leave();
  });

  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-crop-ratio]');
    if (!b) return;
    ratio = b.dataset.cropRatio;
    markRatio();
    if (ratio !== 'free') fitRect();
    paint();
  });
  angleInput.addEventListener('input', () => { angle = Number(angleInput.value); paint(); });

  /* ── Apply ────────────────────────────────────────────────────────── */
  function cut(src, p, out) {
    const { width: W, height: H } = workCanvas;
    const c = newCanvas(out.w, out.h);
    const ctx = c.getContext('2d');
    if (!angle) {
      ctx.drawImage(src, p.x, p.y, p.w, p.h, 0, 0, p.w, p.h);
      return c;
    }
    const s = coverScale();
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(out.w / p.w, out.h / p.h);
    ctx.translate(-p.x, -p.y);
    ctx.translate(W / 2, H / 2);
    ctx.rotate(angle * Math.PI / 180);
    ctx.scale(s, s);
    ctx.translate(-W / 2, -H / 2);
    ctx.drawImage(src, 0, 0);
    return c;
  }
  const leave = () => setActiveTool('compare', $('toolCompare'));

  function apply() {
    if (!isOpen()) return;
    const { width: W, height: H } = workCanvas;
    const p = pixelRect();
    if (!angle && p.w === W && p.h === H) { leave(); return; }
    const out = outputSize();
    const source = sourceImage;
    let work = null;
    if (workDirty) {
      work = newCanvas(W, H);
      work.getContext('2d').drawImage(workCanvas, 0, 0);
    }
    pushUndo({ undo: () => setPhoto(source, work), bytes: W * H * 4 * (work ? 2 : 1) });
    const newSource = cut(source, p, out);
    const newWork = work ? cut(work, p, out) : null;
    leave();
    setPhoto(newSource, newWork);
    notify(`Foto recortada a ${out.w} × ${out.h} px. Puedes volver atrás con «Deshacer».`, 'success');
  }
  $('cropApply').addEventListener('click', apply);
  $('cropCancel').addEventListener('click', leave);
  $('toolCrop').addEventListener('click', () => {
    if (!sourceImage) { notify('Primero sube una foto para poder recortarla.', 'error'); return; }
    if (!isOpen()) setActiveTool('crop', $('toolCrop'));
  });
  new ResizeObserver(paint).observe(editedCanvas);

  window.CrazyCrop = { open, close, refresh: () => { if (isOpen()) { drawPhoto(); paint(); } } };
})();
