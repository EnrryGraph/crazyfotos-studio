// CrazyFotos Studio · Carpeta completa
// Pick photos from Google Drive or a folder on the computer, see them as they are, choose the
// Oppein or Alhaja Home style with a live preview, and save the improved copies to a
// "Fotos mejoradas - CrazyFotos" folder (in the user's own Drive, or inside the local folder).
// Everything runs in this browser. Only photos are read (JPG, PNG, WebP and RAW); videos, audio
// and other files are listed as ignored and never opened.
//
// Browsers with the File System Access API (Chrome, Edge) write straight into the folder.
// Others (Brave by default, Firefox, Safari) read the folder and download the results as a ZIP.
// Depends on export.js (formats, quality), photo-check.js (bad and repeated photos) and app.js globals: renderAdjusted, canvasToFileBlob, BRAND_STYLES, NEUTRAL, MAX_PIXELS,
// rawExtensions, findEmbeddedJpegRanges, tryDecodeUncompressedRgbTiff, handleUploadedFile, notify.

(() => {
  const $ = (id) => document.getElementById(id);
  const panel = $('batchPanel');
  if (!panel) return;

  const OUTPUT_FOLDER = 'Fotos mejoradas - CrazyFotos';
  const REPEATS_FOLDER = 'Repetidas';      // both inside OUTPUT_FOLDER
  const DEFECTS_FOLDER = 'Con defectos';
  const STANDARD_EXT = new Set(['jpg', 'jpeg', 'png', 'webp']);
  const PREVIEW_EDGE = 1000;
  const THUMB_EDGE = 280;
  const ZIP_PART_BYTES = 800 * 1024 * 1024;
  const canWriteFolder = () => typeof window.showDirectoryPicker === 'function';

  const pickBtn = $('batchPickFolder');
  const folderInput = $('batchFolderInput');
  const summary = $('batchSummary');
  const body = $('batchBody');
  const grid = $('batchGrid');
  const countLabel = $('batchCount');
  const toggleAllBtn = $('batchToggleAll');
  const previewCanvas = $('batchPreview');
  const previewTag = $('batchPreviewTag');
  const previewName = $('batchPreviewName');
  const holdBtn = $('batchHoldOriginal');
  const runBtn = $('batchRun');
  const editBtn = $('batchEditOne');
  const readExportOptions = CrazyExport.bindControls($('batchExport'));
  const scopeBox = $('batchScope');
  const scopeInfo = $('batchScopeInfo');
  const asideBox = $('batchAside');
  const asideRepeats = $('batchAsideRepeats');
  const asideDefects = $('batchAsideDefects');
  const progress = $('batchProgress');
  const progressFill = $('batchProgressFill');
  const progressText = $('batchProgressText');
  const destLabel = $('batchDest');

  const drive = window.CrazyDrive;
  const driveBtn = $('batchPickDrive');

  let dirHandle = null;   // set when the browser can write into the local folder
  let fromDrive = false;  // the photos come from Google Drive
  let folderName = '';
  let items = [];         // { file | drive, name, ext, isRaw, size, include, status, error, li, srcBlob, srcCanvas, fullW, fullH }
  let selected = null;
  let previewBase = null; // the selected photo, scaled to PREVIEW_EDGE, unstyled
  let busy = false;
  let checking = false;   // looking for bad and repeated photos
  let checkToken = 0;
  let thumbQueue = [];
  let thumbRunning = 0;
  let thumbGeneration = 0;

  const extOf = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');
  const isPhotoExt = (ext) => STANDARD_EXT.has(ext) || rawExtensions.has(ext);
  const styleKey = () => document.querySelector('input[name="batchStyle"]:checked')?.value || 'oppein';
  const styleSliders = () => Object.assign({}, NEUTRAL, BRAND_STYLES[styleKey()].sliders);
  const styleLabel = () => (styleKey() === 'alhaja' ? 'AlhajaHome' : 'Oppein');
  const scope = () => document.querySelector('input[name="batchScope"]:checked')?.value || 'all';
  const byName = (a, b) => a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' });

  /* ── Picking the folder ──────────────────────────────────────────────── */
  pickBtn.addEventListener('click', async () => {
    if (busy) return;
    if (!canWriteFolder()) { folderInput.click(); return; }
    try {
      const handle = await window.showDirectoryPicker({ id: 'crazyfotos-batch', mode: 'readwrite' });
      const files = [];
      for await (const entry of handle.values()) {
        if (entry.kind === 'file') files.push(await entry.getFile());
      }
      dirHandle = handle;
      fromDrive = false;
      loadFolder(handle.name, files);
    } catch (err) {
      if (err?.name !== 'AbortError') summary.textContent = `No se pudo abrir la carpeta: ${err.message}`;
    }
  });

  folderInput.addEventListener('change', () => {
    const all = [...folderInput.files];
    folderInput.value = '';
    if (!all.length) return;
    // Only the photos directly inside the chosen folder, not in its subfolders.
    const top = all.filter(f => (f.webkitRelativePath || f.name).split('/').length <= 2);
    dirHandle = null;
    fromDrive = false;
    loadFolder((all[0].webkitRelativePath || '').split('/')[0] || 'carpeta', top);
  });

  /* ── Google Drive: the main option when it is set up ─────────────────── */
  if (drive?.configured) {
    driveBtn.hidden = false;
    pickBtn.classList.replace('btn-red', 'btn-subtle');
    pickBtn.textContent = 'Elegir carpeta del ordenador';
  }

  driveBtn.addEventListener('click', async () => {
    if (busy) return;
    const prevText = summary.textContent;
    try {
      await drive.connect();                    // Google sign-in (popup) on first use
      const picked = await drive.pickPhotos();
      if (!picked?.length || busy) return;      // picker closed
      summary.textContent = `Leyendo ${picked.length} foto${picked.length === 1 ? '' : 's'} de Google Drive…`;
      const files = await drive.withDetails(picked);
      if (busy) return;
      dirHandle = null;
      fromDrive = true;
      loadFolder('Google Drive', files.map(f => ({ name: f.name, drive: f })));
    } catch (err) {
      summary.textContent = err?.name === 'AbortError' ? prevText : `No se pudieron abrir las fotos de Drive: ${err.message}`;
    }
  });

  // Local photos are already Files; Drive photos are downloaded the first time they are needed.
  function getFile(it) {
    if (it.file) return Promise.resolve(it.file);
    if (!it.filePromise) {
      if (it.size > 100 * 1024 * 1024) return Promise.reject(new Error('supera los 100 MB'));
      it.filePromise = drive.download(it.drive)
        .then(f => (it.file = f))
        .catch(err => { it.filePromise = null; throw err; });
    }
    return it.filePromise;
  }

  // entries: Files (local) or { name, drive } descriptors (Google Drive).
  function loadFolder(name, files) {
    thumbGeneration++;
    thumbQueue = [];
    for (const it of items) if (it.thumbUrl) URL.revokeObjectURL(it.thumbUrl);
    folderName = name;
    const photos = [];
    const ignored = {};
    for (const file of files) {
      if (file.name.startsWith('.') || file.name.toLowerCase() === 'desktop.ini') continue;
      const ext = extOf(file.name);
      if (isPhotoExt(ext)) {
        photos.push({
          file: file.drive ? null : file,
          drive: file.drive || null,
          name: file.name,
          ext,
          isRaw: rawExtensions.has(ext),
          size: file.drive ? file.drive.size : file.size,
          include: true,
          status: 'pending'
        });
      }
      else { const k = (ext || 'sin extensión').toUpperCase(); ignored[k] = (ignored[k] || 0) + 1; }
    }
    items = photos.sort(byName);
    resetScope();

    const types = {};
    for (const it of items) { const k = it.ext === 'jpeg' ? 'JPG' : it.ext.toUpperCase(); types[k] = (types[k] || 0) + 1; }
    const typeText = Object.entries(types).map(([k, n]) => `${n} ${k}`).join(', ');
    const ignoredTotal = Object.values(ignored).reduce((a, b) => a + b, 0);
    summary.textContent = items.length
      ? `«${name}»: ${items.length} foto${items.length === 1 ? '' : 's'} (${typeText})` +
        (ignoredTotal ? ` · ${ignoredTotal} archivo${ignoredTotal === 1 ? '' : 's'} ignorado${ignoredTotal === 1 ? '' : 's'} (${Object.keys(ignored).join(', ')})` : '')
      : `«${name}» no tiene fotos JPG, PNG, WebP ni RAW.` + (ignoredTotal ? ` Se ignoraron ${ignoredTotal} archivos (${Object.keys(ignored).join(', ')}).` : '');

    body.hidden = items.length === 0;
    destLabel.textContent = fromDrive
      ? `Se guardarán en tu Google Drive, en la carpeta «${OUTPUT_FOLDER}» de «Mi unidad». Si repites una foto con el mismo estilo, se reemplaza su copia.`
      : dirHandle
      ? `Se guardarán en «${name} / ${OUTPUT_FOLDER}». Si ya existe una copia con el mismo nombre, se reemplaza.`
      : `Tu navegador no deja guardar dentro de la carpeta, así que al terminar se descargará «${OUTPUT_FOLDER}.zip». Para guardar directo en la carpeta usa Chrome o Edge (en Brave: activa brave://flags/#file-system-access-api).`;
    progress.hidden = true;
    renderGrid();
    if (items.length) select(items[0]);
    for (const it of items) queueThumb(it);
  }

  /* ── Grid ─────────────────────────────────────────────────────────────── */
  function renderGrid() {
    grid.replaceChildren();
    for (const it of items) {
      const li = document.createElement('li');
      li.className = 'batch-item';
      const thumb = document.createElement('button');
      thumb.type = 'button';
      thumb.className = 'batch-thumb';
      thumb.setAttribute('aria-label', `Ver ${it.name} con el estilo`);
      thumb.innerHTML = '<span class="batch-thumb-ph">Cargando…</span>';
      thumb.addEventListener('click', () => select(it));
      const badge = document.createElement('span');
      badge.className = `batch-badge${it.isRaw ? ' is-raw' : ''}`;
      badge.textContent = it.ext === 'jpeg' ? 'JPG' : it.ext.toUpperCase();
      const state = document.createElement('span');
      state.className = 'batch-state';
      state.hidden = true;
      const meta = document.createElement('label');
      meta.className = 'batch-item-meta';
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = it.include;
      check.addEventListener('change', () => { it.include = check.checked; refreshItem(it); updateCount(); });
      const nm = document.createElement('span');
      nm.className = 'batch-item-name';
      nm.textContent = it.name;
      nm.title = it.name;
      meta.append(check, nm);
      const flag = document.createElement('span');
      flag.className = 'batch-flag';
      li.append(thumb, badge, state, flag, meta);
      it.li = li;
      it.thumbEl = thumb;
      it.stateEl = state;
      it.flagEl = flag;
      it.checkEl = check;
      grid.append(li);
      refreshItem(it);
    }
    updateCount();
  }

  const STATE_TEXT = { working: 'Mejorando…', done: 'Guardada ✓', error: 'Error' };
  function refreshItem(it) {
    if (!it.li) return;
    it.li.classList.toggle('is-selected', it === selected);
    it.li.classList.toggle('is-off', !it.include);
    it.checkEl.checked = it.include;
    it.stateEl.hidden = !STATE_TEXT[it.status];
    it.stateEl.className = `batch-state is-${it.status}`;
    it.stateEl.textContent = it.status === 'done' && it.savedIn ? 'Aparte ✓' : STATE_TEXT[it.status] || '';
    it.stateEl.title = it.error || (it.savedIn ? `Guardada en «${it.savedIn}»` : '');
    const flag = scope() === 'filtered' ? it.flag : null;
    it.flagEl.hidden = !flag;
    it.flagEl.textContent = flag?.label || '';
    it.flagEl.title = flag ? flagText(flag) : '';
    it.flagEl.classList.toggle('is-warn', Boolean(flag && !flag.reject));
  }

  function updateCount() {
    const n = items.filter(i => i.include).length;
    countLabel.textContent = `${n} de ${items.length} fotos seleccionadas`;
    runBtn.textContent = n ? `Mejorar ${n} foto${n === 1 ? '' : 's'} con ${styleKey() === 'alhaja' ? 'Alhaja Home' : 'Oppein'}` : 'Elige al menos una foto';
    const aside = asideItems().length;
    if (aside) runBtn.textContent = n ? `${runBtn.textContent} (+${aside} aparte)` : `Guardar ${aside} foto${aside === 1 ? '' : 's'} aparte`;
    if (checking) runBtn.textContent = 'Revisando fotos…';
    runBtn.disabled = busy || checking || n + aside === 0;
    $('batchScopeAll').textContent = `(${items.length})`;
    $('batchScopeFiltered').textContent = scope() === 'filtered' && !checking ? `(${items.filter(i => !i.flag?.reject && !i.unreadable).length})` : '';
    toggleAllBtn.textContent = n === items.length ? 'Quitar todas' : 'Elegir todas';
  }

  toggleAllBtn.addEventListener('click', () => {
    const all = items.every(i => i.include);
    for (const it of items) { it.include = !all; refreshItem(it); }
    updateCount();
  });

  /* ── What to export: every photo, or without the bad and repeated ones ──── */
  const flagText = (flag) => flag.all.join(' · ');

  // Rejected photos that are saved too, but in their own subfolder. One ticked again by hand is
  // exported with the rest.
  function asideFolder(it) {
    if (scope() !== 'filtered' || it.include || it.unreadable || !it.flag?.reject) return null;
    if (it.flag.kind === 'repeat') return asideRepeats.checked ? REPEATS_FOLDER : null;
    return asideDefects.checked ? DEFECTS_FOLDER : null;
  }
  const asideItems = () => (checking ? [] : items.filter(asideFolder));
  for (const box of [asideRepeats, asideDefects]) box.addEventListener('change', () => updateCount());

  function resetScope() {
    checkToken++;
    checking = false;
    scopeInfo.textContent = '';
    asideBox.hidden = true;
    document.querySelector('input[name="batchScope"][value="all"]').checked = true;
  }

  // The choice sets the ticks; after that the user can still change any of them by hand.
  function applyScope() {
    const filtered = scope() === 'filtered';
    asideBox.hidden = !filtered;
    for (const it of items) {
      it.include = !it.unreadable && !(filtered && it.flag?.reject);
      refreshItem(it);
    }
    if (selected) showName(selected);
    updateCount();
  }

  async function checkPhotos() {
    const token = ++checkToken;
    const list = items;
    checking = true;
    updateCount();
    for (let n = 0; n < list.length; n++) {
      const it = list[n];
      if (it.analysis || it.unreadable) continue;
      scopeInfo.textContent = `Revisando ${n + 1} de ${list.length}…`;
      try {
        const src = await decode(it);
        if (token === checkToken) it.analysis = CrazyCheck.analyze(src);
        release(src);
      } catch (err) { /* kept in the export, which will report the reason */ }
      await new Promise(r => setTimeout(r, 0));
      if (token !== checkToken) return;      // another folder, or back to "Todas"
    }
    const checked = list.filter(i => i.analysis);
    const flags = CrazyCheck.review(checked);
    const broken = { reject: true, kind: 'broken', label: 'Archivo dañado', all: ['No se puede abrir: archivo dañado o incompleto'] };
    for (const it of list) it.flag = it.unreadable && !it.isRaw ? broken : flags.get(it) || null;
    checking = false;
    applyScope();

    const count = (kind) => list.filter(i => i.flag?.reject && i.flag.kind === kind).length;
    const parts = [['blur', 'desenfocada'], ['shaken', 'movida'], ['burnt', 'quemada'], ['dark', 'muy oscura'], ['broken', 'dañada'], ['repeat', 'repetida']]
      .map(([kind, word]) => [count(kind), word]).filter(([n]) => n)
      .map(([n, word]) => `${n} ${n === 1 ? word : word.split(' ').map(w => (w === 'muy' ? w : `${w}s`)).join(' ')}`);
    const missed = list.filter(i => !i.analysis && !i.flag).length;
    const doubts = list.filter(i => i.flag && !i.flag.reject).length;
    scopeInfo.textContent = (parts.length
      ? `Fuera: ${parts.join(', ')}.${count('repeat') ? ' De las repetidas se queda la mejor.' : ''} Si quieres recuperar alguna, marca su casilla.`
      : 'No se encontraron fotos malas ni repetidas.') +
      (doubts ? ` ${doubts} con aviso azul: siguen dentro, pero conviene mirarlas.` : '') +
      (missed ? ` ${missed} no se ${missed === 1 ? 'pudo' : 'pudieron'} revisar.` : '');
  }

  for (const radio of document.querySelectorAll('input[name="batchScope"]')) {
    radio.addEventListener('change', () => {
      if (scope() === 'filtered') { checkPhotos(); return; }
      checkToken++;
      checking = false;
      scopeInfo.textContent = '';
      applyScope();
    });
  }

  /* ── Decoding (JPG/PNG/WebP directly; RAW via its embedded JPEG preview) ── */
  async function rawSource(it) {
    if (it.srcBlob || it.srcCanvas) return;
    const buffer = await (await getFile(it)).arrayBuffer();
    const ranges = (await findEmbeddedJpegRanges(buffer)).sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
    for (const [start, end] of ranges) {
      const blob = new Blob([new Uint8Array(buffer, start, end - start)], { type: 'image/jpeg' });
      try {
        const bmp = await createImageBitmap(blob);
        const ok = bmp.width >= 320 && bmp.height >= 240;
        bmp.close();
        if (ok) { it.srcBlob = blob; return; }
      } catch (e) { /* try the next candidate */ }
    }
    const tiff = tryDecodeUncompressedRgbTiff(buffer);
    if (tiff) { it.srcCanvas = tiff; return; }
    throw new Error('no trae una vista previa compatible');
  }

  // Returns a drawable (ImageBitmap or canvas) with EXIF orientation applied.
  async function decode(it) {
    if (it.isRaw) {
      await rawSource(it);
      if (it.srcCanvas) return it.srcCanvas;
      return createImageBitmap(it.srcBlob, { imageOrientation: 'from-image' });
    }
    return createImageBitmap(await getFile(it), { imageOrientation: 'from-image' });
  }

  const release = (d) => { if (d && typeof d.close === 'function') d.close(); };

  function scaledCanvas(src, maxEdge) {
    const s = Math.min(1, maxEdge / Math.max(src.width, src.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * s));
    c.height = Math.max(1, Math.round(src.height * s));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  /* ── Thumbnails (two at a time, so big folders stay responsive) ────────── */
  function queueThumb(it) { thumbQueue.push(it); pumpThumbs(); }
  function pumpThumbs() {
    const gen = thumbGeneration;
    while (thumbRunning < 2 && thumbQueue.length) {
      const it = thumbQueue.shift();
      thumbRunning++;
      makeThumb(it, gen).finally(() => { thumbRunning--; pumpThumbs(); });
    }
  }
  // Drive already has a small preview of each photo: use it instead of downloading the photo.
  function driveThumb(it) {
    return new Promise((resolve) => {
      const link = it.drive?.thumbnailLink;
      if (!link) { resolve(false); return; }
      const img = new Image();
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.onload = () => { it.thumbEl.replaceChildren(img); it.thumbEl.title = it.name; resolve(true); };
      img.onerror = () => resolve(false);
      img.src = link.replace(/=s\d+$/, '') + '=s400';
    });
  }

  async function makeThumb(it, gen) {
    if (it.drive && await driveThumb(it)) return;
    if (gen !== thumbGeneration) return;
    try {
      const src = await decode(it);
      it.fullW = src.width;
      it.fullH = src.height;
      const c = scaledCanvas(src, THUMB_EDGE);
      release(src);
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
      if (gen !== thumbGeneration) return;
      it.thumbUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.alt = '';
      img.src = it.thumbUrl;
      it.thumbEl.replaceChildren(img);
      it.thumbEl.title = `${it.name} · ${it.fullW}×${it.fullH} px${it.isRaw ? ' (vista previa del RAW)' : ''}`;
    } catch (err) {
      if (gen !== thumbGeneration) return;
      it.thumbEl.innerHTML = '<span class="batch-thumb-ph">Sin vista previa</span>';
      it.include = false;
      it.unreadable = true;
      it.status = 'error';
      it.error = err.message || 'formato no compatible con este navegador';
      refreshItem(it);
      updateCount();
    }
  }

  /* ── Live preview of the chosen style ───────────────────────────────── */
  let previewToken = 0;
  function showName(it) {
    previewName.textContent = scope() === 'filtered' && it.flag ? `${it.name} · ${flagText(it.flag)}` : it.name;
    previewName.title = previewName.textContent;
  }
  async function select(it) {
    const prev = selected;
    selected = it;
    if (prev) refreshItem(prev);
    refreshItem(it);
    showName(it);
    const token = ++previewToken;
    try {
      const src = await decode(it);
      if (token !== previewToken) { release(src); return; }
      it.fullW = src.width;
      it.fullH = src.height;
      previewBase = scaledCanvas(src, PREVIEW_EDGE);
      release(src);
      drawPreview(false);
    } catch (err) {
      if (token !== previewToken) return;
      previewBase = null;
      previewCanvas.width = 1;
      previewCanvas.height = 1;
      previewName.textContent = `${it.name}: ${err.message || 'no se pudo abrir'}`;
    }
  }

  function drawPreview(original) {
    if (!previewBase) return;
    const w = previewBase.width;
    const h = previewBase.height;
    previewCanvas.width = w;
    previewCanvas.height = h;
    const ctx = previewCanvas.getContext('2d', { willReadFrequently: true });
    if (original) ctx.drawImage(previewBase, 0, 0);
    else renderAdjusted(ctx, previewBase, w, h, styleSliders(), w / (selected?.fullW || w), true);
    previewTag.textContent = original ? 'Original' : (styleKey() === 'alhaja' ? 'Alhaja Home' : 'Oppein');
  }

  for (const radio of document.querySelectorAll('input[name="batchStyle"]')) {
    radio.addEventListener('change', () => { drawPreview(false); updateCount(); });
  }
  const showOriginal = () => drawPreview(true);
  const showStyled = () => drawPreview(false);
  holdBtn.addEventListener('pointerdown', showOriginal);
  holdBtn.addEventListener('pointerup', showStyled);
  holdBtn.addEventListener('pointerleave', showStyled);
  holdBtn.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); showOriginal(); } });
  holdBtn.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') showStyled(); });

  editBtn.addEventListener('click', async () => {
    if (!selected || busy) return;
    await handleUploadedFile(await getFile(selected));
    document.getElementById('estudio')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  /* ── Improve and save ───────────────────────────────────────────────── */
  // Photos that only differ in their extension (foto.jpg, foto.png) would get the same name and
  // overwrite each other, so all but the first also carry their original extension.
  function outputName(it, options) {
    const baseOf = (i) => i.name.replace(/\.[^.]+$/, '');
    const key = (i) => `${baseOf(i).toLowerCase()}|${i.isRaw}`;
    const first = items.find(i => key(i) === key(it)) === it;
    return `${baseOf(it)}${it.isRaw ? '_RAW' : ''}${first ? '' : `_${it.ext.toUpperCase()}`}_${styleLabel()}.${options.ext}`;
  }

  async function improve(it, options) {
    const src = await decode(it);
    const w = src.width;
    const h = src.height;
    if (w * h > MAX_PIXELS) { release(src); throw new Error('supera 48 megapíxeles'); }
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    renderAdjusted(out.getContext('2d', { willReadFrequently: true }), src, w, h, styleSliders(), 1, true);
    release(src);
    const blob = await canvasToFileBlob(out, options, 1, false);
    out.width = out.height = 0;
    return blob;
  }

  async function ensureWritable() {
    if (!dirHandle) return false;
    const opts = { mode: 'readwrite' };
    if ((await dirHandle.queryPermission(opts)) === 'granted') return true;
    return (await dirHandle.requestPermission(opts)) === 'granted';
  }

  const blockUnload = (e) => { e.preventDefault(); e.returnValue = ''; };

  runBtn.addEventListener('click', async () => {
    const todo = items.filter(i => i.include || asideFolder(i));
    const folders = new Map(todo.map(i => [i, asideFolder(i)]));
    if (busy || checking || !todo.length) return;
    const options = readExportOptions();
    const writeToFolder = dirHandle && await ensureWritable().catch(() => false);
    if (dirHandle && !writeToFolder) {
      notify('Sin permiso para guardar en la carpeta. Vuelve a elegirla y acepta «Guardar cambios».', 'error');
      return;
    }

    busy = true;
    runBtn.disabled = true;
    scopeBox.disabled = true;
    pickBtn.disabled = true;
    editBtn.disabled = true;
    progress.hidden = false;
    window.addEventListener('beforeunload', blockUnload);
    const zip = writeToFolder || fromDrive ? null : new ZipBuilder();
    let zipPart = 1;
    let outDir = null;
    let ok = 0;
    let savedBytes = 0;

    try {
      if (writeToFolder) outDir = await dirHandle.getDirectoryHandle(OUTPUT_FOLDER, { create: true });
      const driveOut = fromDrive ? await drive.ensureOutputFolder(OUTPUT_FOLDER) : null;
      const driveDirs = new Map([[null, driveOut]]);   // subfolders, created when first needed
      for (let n = 0; n < todo.length; n++) {
        const it = todo[n];
        it.status = 'working';
        it.error = null;
        it.savedIn = null;
        const folder = folders.get(it);
        refreshItem(it);
        progressText.textContent = `Mejorando ${n + 1} de ${todo.length}: ${it.name}`;
        progressFill.style.width = `${(n / todo.length) * 100}%`;
        await new Promise(r => setTimeout(r, 0)); // let the progress paint
        try {
          const blob = await improve(it, options);
          const name = outputName(it, options);
          if (driveOut) {
            if (!driveDirs.has(folder)) driveDirs.set(folder, await drive.ensureOutputFolder(folder, driveOut));
            await drive.saveFile(driveDirs.get(folder), name, blob, it.drive.id);
          } else if (outDir) {
            const dir = folder ? await outDir.getDirectoryHandle(folder, { create: true }) : outDir;
            const fh = await dir.getFileHandle(name, { create: true });
            const ws = await fh.createWritable();
            await ws.write(blob);
            await ws.close();
          } else {
            await zip.add(folder ? `${folder}/${name}` : name, blob);
            if (zip.size > ZIP_PART_BYTES && n < todo.length - 1) {
              downloadBlob(zip.finish(), `${OUTPUT_FOLDER} (parte ${zipPart++}).zip`);
            }
          }
          it.status = 'done';
          it.savedIn = folder;
          ok++;
          savedBytes += blob.size;
        } catch (err) {
          it.status = 'error';
          it.error = err.message || 'no se pudo mejorar';
        }
        refreshItem(it);
      }
      progressFill.style.width = '100%';
      if (zip && zip.count) downloadBlob(zip.finish(), zipPart > 1 ? `${OUTPUT_FOLDER} (parte ${zipPart}).zip` : `${OUTPUT_FOLDER}.zip`);
      const failed = todo.length - ok;
      const where = driveOut ? `tu Google Drive («${OUTPUT_FOLDER}»)`
        : outDir ? `«${folderName} / ${OUTPUT_FOLDER}»` : 'el ZIP descargado';
      if (driveOut && ok) {
        const a = document.createElement('a');
        a.href = drive.folderUrl(driveOut);
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = 'Abrir las fotos mejoradas en Google Drive';
        destLabel.replaceChildren(a);
      }
      progressText.textContent = failed
        ? `${ok} de ${todo.length} fotos guardadas en ${where}. Las marcadas con «Error» no se pudieron mejorar (pasa el ratón por encima para ver el motivo).`
        : `Listo: ${ok} foto${ok === 1 ? '' : 's'} guardada${ok === 1 ? '' : 's'} en ${where} (${CrazyExport.formatBytes(savedBytes)} en total).`;
      const apart = [REPEATS_FOLDER, DEFECTS_FOLDER]
        .map(f => [f, todo.filter(i => i.status === 'done' && i.savedIn === f).length]).filter(([, n]) => n)
        .map(([f, n]) => `${n} en la subcarpeta «${f}»`);
      if (apart.length) progressText.textContent += ` De ellas, ${apart.join(' y ')}.`;
      notify(failed ? `${failed} foto(s) no se pudieron mejorar.` : `Fotos guardadas en ${where}.`, failed ? 'error' : 'success');
    } catch (err) {
      progressText.textContent = `No se pudo guardar: ${err.message}`;
      notify('No se pudieron guardar las fotos.', 'error');
    } finally {
      busy = false;
      scopeBox.disabled = false;
      pickBtn.disabled = false;
      editBtn.disabled = false;
      window.removeEventListener('beforeunload', blockUnload);
      updateCount();
    }
  });

  function downloadBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  }

  /* ── Minimal ZIP writer (stored, no compression: photos are already compressed) ── */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  class ZipBuilder {
    constructor() { this.reset(); }
    reset() { this.parts = []; this.central = []; this.offset = 0; this.count = 0; }
    get size() { return this.offset; }
    async add(name, blob) {
      const data = new Uint8Array(await blob.arrayBuffer());
      const nameBytes = new TextEncoder().encode(name);
      const crc = crc32(data);
      const d = new Date();
      const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
      const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // UTF-8 names
      local.setUint16(8, 0, true);      // stored
      local.setUint16(10, time, true);
      local.setUint16(12, date, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, nameBytes.length, true);
      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);
      cen.setUint16(4, 20, true);
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(12, time, true);
      cen.setUint16(14, date, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, data.length, true);
      cen.setUint32(24, data.length, true);
      cen.setUint16(28, nameBytes.length, true);
      cen.setUint32(42, this.offset, true);
      this.parts.push(local, nameBytes, data);
      this.central.push(cen, nameBytes);
      this.offset += 30 + nameBytes.length + data.length;
      this.count++;
    }
    finish() {
      const centralSize = this.central.reduce((s, p) => s + p.byteLength, 0);
      const end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true);
      end.setUint16(8, this.count, true);
      end.setUint16(10, this.count, true);
      end.setUint32(12, centralSize, true);
      end.setUint32(16, this.offset, true);
      const blob = new Blob([...this.parts, ...this.central, end], { type: 'application/zip' });
      this.reset();
      return blob;
    }
  }
})();

// Header button: same action as the main one (Google Drive, or a local folder without it).
document.getElementById('headerPickFolder')?.addEventListener('click', () => {
  document.getElementById('carpeta')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const driveButton = document.getElementById('batchPickDrive');
  (driveButton && !driveButton.hidden ? driveButton : document.getElementById('batchPickFolder'))?.click();
});
