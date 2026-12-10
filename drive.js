// CrazyFotos Studio · Google Drive
// Pick a Drive folder and photos in it, improve them in this browser, and save the
// improved copies to a "Fotos mejoradas - CrazyFotos" subfolder inside that same folder.
// The originals are never modified. Photos travel only between the user's Drive and
// their browser; no CrazyFotos server is involved.
//
// Uses the narrow "drive.file" permission: the app can only see the folder and photos
// the user picks in Google's own file picker, plus the files it creates.

(() => {
  // ── Configuration (public values; safe in the browser) ─────────────────────
  // Fill these in from Google Cloud Console (see GOOGLE_DRIVE.md). While any is
  // empty the Drive section stays hidden.
  const GOOGLE_CLIENT_ID = '';   // OAuth client ID, e.g. 1234-abc.apps.googleusercontent.com
  const GOOGLE_API_KEY = '';     // API key restricted to this site and the Picker API
  const GOOGLE_APP_ID = '';      // Cloud project number (digits only)

  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const OUTPUT_FOLDER_NAME = 'Fotos mejoradas - CrazyFotos';
  const FOLDER_MIME = 'application/vnd.google-apps.folder';
  const RAW_EXT = /\.(dng|cr2|cr3|nef|nrw|arw|srf|sr2|raw|raf|orf|rw2|pef|srw|3fr)$/i;
  const MAX_DRIVE_BYTES = 100 * 1024 * 1024;

  const panel = document.getElementById('drivePanel');
  if (!panel) return;
  const configured = Boolean(GOOGLE_CLIENT_ID && GOOGLE_API_KEY && GOOGLE_APP_ID);
  // ?drive-preview shows the section without credentials (for layout checks only).
  const previewOnly = !configured && new URLSearchParams(location.search).has('drive-preview');
  if (!configured && !previewOnly) return;
  panel.hidden = false;

  const $ = (id) => document.getElementById(id);
  const connectBtn = $('driveConnect');
  const pickBtn = $('drivePick');
  const processBtn = $('driveProcess');
  const fileList = $('driveFiles');
  const statusEl = $('driveStatus');
  const folderLabel = $('driveFolder');
  const saveToDriveBtn = $('saveToDrive');

  let accessToken = null;
  let tokenExpiresAt = 0;
  let tokenClient = null;
  let pickerReady = false;
  let folder = null;           // { id, name }
  let items = [];              // { id, name, mimeType, row, status }
  let editingItem = null;      // Drive photo currently open in the editor
  let busy = false;

  function setStatus(text, error = false) {
    statusEl.textContent = text;
    statusEl.dataset.error = String(error);
  }

  if (previewOnly) {
    setStatus('Vista previa: falta configurar las credenciales de Google (ver GOOGLE_DRIVE.md).', true);
    connectBtn.disabled = true;
    return;
  }

  /* ── Google libraries (loaded only when this section is used) ─────────── */
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
      document.head.append(s);
    });
  }

  let librariesPromise = null;
  function loadGoogleLibraries() {
    if (!librariesPromise) {
      librariesPromise = Promise.all([
        loadScript('https://accounts.google.com/gsi/client'),
        loadScript('https://apis.google.com/js/api.js').then(() => new Promise(resolve => {
          window.gapi.load('picker', () => { pickerReady = true; resolve(); });
        }))
      ]).catch(err => { librariesPromise = null; throw err; });
    }
    return librariesPromise;
  }

  /* ── Sign-in (OAuth token, kept only in memory) ───────────────────────── */
  function requestToken(prompt) {
    return new Promise((resolve, reject) => {
      tokenClient = tokenClient || window.google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope: SCOPE,
        callback: () => {}
      });
      tokenClient.callback = (resp) => {
        if (resp.error) { reject(new Error(resp.error_description || resp.error)); return; }
        accessToken = resp.access_token;
        tokenExpiresAt = Date.now() + (Number(resp.expires_in) || 3600) * 1000 - 60_000;
        resolve(accessToken);
      };
      tokenClient.error_callback = (err) => reject(new Error(err?.message || 'Se canceló el acceso a Google Drive.'));
      tokenClient.requestAccessToken({ prompt });
    });
  }

  async function ensureToken() {
    if (accessToken && Date.now() < tokenExpiresAt) return accessToken;
    return requestToken(accessToken ? '' : 'consent');
  }

  connectBtn.addEventListener('click', async () => {
    connectBtn.disabled = true;
    setStatus('Conectando con Google Drive…');
    try {
      await loadGoogleLibraries();
      await requestToken('consent');
      connectBtn.textContent = 'Drive conectado ✓';
      pickBtn.disabled = false;
      setStatus('Listo. Elige la carpeta y las fotos que quieres mejorar.');
    } catch (err) {
      connectBtn.disabled = false;
      setStatus(`No se pudo conectar: ${err.message}`, true);
    }
  });

  /* ── Google Picker: first the folder, then the photos inside it ───────── */
  function openPicker(view, { multiselect, title }) {
    return new Promise((resolve) => {
      const builder = new window.google.picker.PickerBuilder()
        .setAppId(GOOGLE_APP_ID)
        .setDeveloperKey(GOOGLE_API_KEY)
        .setOAuthToken(accessToken)
        .setLocale('es')
        .setTitle(title)
        .addView(view)
        .setCallback((data) => {
          const action = data[window.google.picker.Response.ACTION];
          if (action === window.google.picker.Action.PICKED) resolve(data[window.google.picker.Response.DOCUMENTS]);
          else if (action === window.google.picker.Action.CANCEL) resolve(null);
        });
      if (multiselect) builder.enableFeature(window.google.picker.Feature.MULTISELECT_ENABLED);
      builder.build().setVisible(true);
    });
  }

  pickBtn.addEventListener('click', async () => {
    try {
      await ensureToken();
      if (!pickerReady) await loadGoogleLibraries();
      const P = window.google.picker;

      const folderView = new P.DocsView(P.ViewId.FOLDERS)
        .setSelectFolderEnabled(true)
        .setIncludeFolders(true)
        .setMimeTypes(FOLDER_MIME);
      const pickedFolder = await openPicker(folderView, { multiselect: false, title: '1 de 2 · Elige la carpeta con tus fotos' });
      if (!pickedFolder?.length) return;
      folder = { id: pickedFolder[0][P.Document.ID], name: pickedFolder[0][P.Document.NAME] };
      folderLabel.textContent = `Carpeta: ${folder.name} → se guardarán en «${folder.name} / ${OUTPUT_FOLDER_NAME}»`;

      const photosView = new P.DocsView(P.ViewId.DOCS)
        .setParent(folder.id)
        .setIncludeFolders(false)
        .setMimeTypes('image/jpeg,image/png,image/webp,image/tiff,image/x-adobe-dng,image/x-canon-cr2,image/x-canon-cr3,image/x-nikon-nef,image/x-sony-arw,image/x-fuji-raf,image/x-olympus-orf,image/x-panasonic-rw2,application/octet-stream');
      const pickedPhotos = await openPicker(photosView, { multiselect: true, title: '2 de 2 · Selecciona las fotos (puedes elegir varias)' });
      if (!pickedPhotos?.length) return;

      items = pickedPhotos.map(d => ({
        id: d[P.Document.ID],
        name: d[P.Document.NAME],
        mimeType: d[P.Document.MIME_TYPE],
        sizeBytes: Number(d.sizeBytes) || 0,
        status: 'pending'
      }));
      renderList();
      processBtn.disabled = false;
      setStatus(`${items.length} foto(s) listas. Elige el estilo y pulsa «Mejorar y guardar en Drive».`);
    } catch (err) {
      setStatus(`No se pudieron elegir las fotos: ${err.message}`, true);
    }
  });

  /* ── File list ─────────────────────────────────────────────────────────── */
  const STATUS_TEXT = {
    pending: 'Pendiente',
    working: 'Mejorando…',
    uploading: 'Guardando en Drive…',
    done: 'Guardada ✓',
    error: 'Error'
  };

  function renderList() {
    fileList.replaceChildren();
    for (const item of items) {
      const li = document.createElement('li');
      li.className = 'drive-file';
      const name = document.createElement('span');
      name.className = 'drive-file-name';
      name.textContent = item.name;
      const status = document.createElement('span');
      status.className = `drive-file-status is-${item.status}`;
      status.textContent = item.error ? `${STATUS_TEXT.error}: ${item.error}` : STATUS_TEXT[item.status];
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'drive-file-edit';
      edit.textContent = 'Editar a mano';
      edit.setAttribute('aria-label', `Abrir ${item.name} en el editor`);
      edit.disabled = busy;
      edit.addEventListener('click', () => openInEditor(item));
      li.append(name, status, edit);
      fileList.append(li);
    }
  }

  /* ── Drive REST helpers ────────────────────────────────────────────────── */
  async function driveFetch(url, options = {}) {
    const token = await ensureToken();
    const res = await fetch(url, { ...options, headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` } });
    if (res.status === 401) { accessToken = null; throw new Error('La sesión de Google caducó. Vuelve a intentarlo.'); }
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json())?.error?.message || ''; } catch (e) { /* not JSON */ }
      throw new Error(detail || `Google Drive respondió ${res.status}`);
    }
    return res;
  }

  async function downloadFile(item) {
    if (item.sizeBytes > MAX_DRIVE_BYTES) throw new Error('supera los 100 MB');
    const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(item.id)}?alt=media&supportsAllDrives=true`);
    return res.blob();
  }

  let outputFolderId = null;
  let outputFolderFor = null;
  async function ensureOutputFolder() {
    if (outputFolderId && outputFolderFor === folder.id) return outputFolderId;
    const q = `'${folder.id}' in parents and name = '${OUTPUT_FOLDER_NAME.replace(/'/g, "\\'")}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
    const found = await (await driveFetch(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`)).json();
    if (found.files?.length) {
      outputFolderId = found.files[0].id;
    } else {
      const created = await (await driveFetch('https://www.googleapis.com/drive/v3/files?fields=id&supportsAllDrives=true', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: OUTPUT_FOLDER_NAME, mimeType: FOLDER_MIME, parents: [folder.id] })
      })).json();
      outputFolderId = created.id;
    }
    outputFolderFor = folder.id;
    return outputFolderId;
  }

  async function uploadFile(blob, name, parentId) {
    const meta = new Blob([JSON.stringify({ name, parents: [parentId] })], { type: 'application/json' });
    const body = new FormData();
    body.append('metadata', meta);
    body.append('file', blob, name);
    const res = await driveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink&supportsAllDrives=true', {
      method: 'POST',
      body
    });
    return res.json();
  }

  /* ── Decoding: JPG/PNG/WebP directly; RAW through its embedded preview ── */
  async function decodePhoto(blob, name) {
    if (RAW_EXT.test(name)) {
      const buffer = await blob.arrayBuffer();
      const ranges = await findEmbeddedJpegRanges(buffer);
      ranges.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
      for (const [start, end] of ranges) {
        try {
          const bmp = await createImageBitmap(new Blob([buffer.slice(start, end)], { type: 'image/jpeg' }), { imageOrientation: 'from-image' });
          if (bmp.width >= 320 && bmp.height >= 240) return bmp;
          bmp.close();
        } catch (e) { /* try the next candidate */ }
      }
      throw new Error('no tiene vista previa compatible');
    }
    return createImageBitmap(blob, { imageOrientation: 'from-image' });
  }

  function chosenStyle() {
    return document.querySelector('input[name="driveStyle"]:checked')?.value || 'oppein';
  }

  function outputName(original, style, format) {
    const base = original.replace(/\.[^/.]+$/, '');
    const label = style === 'alhaja' ? 'AlhajaHome' : style === 'oppein' ? 'Oppein' : 'Editada';
    return `${base}_${label}.${format === 'image/png' ? 'png' : 'jpg'}`;
  }

  // Renders one photo at full resolution with a brand style (no editor state involved).
  async function improve(bitmap, style, format) {
    const w = bitmap.width;
    const h = bitmap.height;
    if (w * h > MAX_PIXELS) throw new Error('supera 48 megapíxeles');
    const src = document.createElement('canvas');
    src.width = w;
    src.height = h;
    src.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const sliders = Object.assign({}, NEUTRAL, BRAND_STYLES[style]?.sliders || {});
    renderAdjusted(out.getContext('2d', { willReadFrequently: true }), src, w, h, sliders, 1, true);
    src.width = src.height = 0;
    const blob = await canvasToFileBlob(out, format, 1, false);
    out.width = out.height = 0;
    return blob;
  }

  /* ── Batch: improve every picked photo and save it to the subfolder ───── */
  processBtn.addEventListener('click', async () => {
    if (busy || !items.length || !folder) return;
    busy = true;
    processBtn.disabled = true;
    pickBtn.disabled = true;
    const style = chosenStyle();
    const format = $('driveFormat').value;
    let ok = 0;
    try {
      const parentId = await ensureOutputFolder();
      for (const item of items) {
        if (item.status === 'done') { ok++; continue; }
        item.error = null;
        try {
          item.status = 'working'; renderList();
          setStatus(`Mejorando ${item.name}…`);
          const bitmap = await decodePhoto(await downloadFile(item), item.name);
          const blob = await improve(bitmap, style, format);
          item.status = 'uploading'; renderList();
          await uploadFile(blob, outputName(item.name, style, format), parentId);
          item.status = 'done';
          ok++;
        } catch (err) {
          item.status = 'error';
          item.error = err.message;
        }
        renderList();
      }
      const failed = items.length - ok;
      setStatus(failed
        ? `${ok} de ${items.length} fotos guardadas en «${OUTPUT_FOLDER_NAME}». Revisa las que tienen error.`
        : `Listo: ${ok} foto(s) guardadas en «${folder.name} / ${OUTPUT_FOLDER_NAME}».`, failed > 0);
      notify(failed ? `${failed} foto(s) no se pudieron mejorar.` : 'Fotos mejoradas guardadas en tu Google Drive.', failed ? 'error' : 'success');
    } catch (err) {
      setStatus(`No se pudo guardar en Drive: ${err.message}`, true);
    } finally {
      busy = false;
      processBtn.disabled = false;
      pickBtn.disabled = false;
      renderList();
    }
  });

  /* ── Manual editing: open one Drive photo in the editor, then save it back ── */
  async function openInEditor(item) {
    try {
      setStatus(`Abriendo ${item.name} en el editor…`);
      const blob = await downloadFile(item);
      const file = new File([blob], item.name, { type: blob.type || item.mimeType || '' });
      editingItem = item;
      await handleUploadedFile(file);  // same path as a normal upload (style chooser included)
      saveToDriveBtn.hidden = false;
      saveToDriveBtn.textContent = 'Guardar en Google Drive';
      setStatus(`Editando ${item.name}. Cuando termines, pulsa «Guardar en Google Drive» en el panel del editor.`);
    } catch (err) {
      setStatus(`No se pudo abrir ${item.name}: ${err.message}`, true);
    }
  }

  // Opening any other photo (upload, sample, project) ends the Drive editing session.
  document.getElementById('fileInput').addEventListener('change', () => {
    editingItem = null;
    saveToDriveBtn.hidden = true;
  });

  saveToDriveBtn.addEventListener('click', async () => {
    if (!editingItem || !sourceImage || busy) return;
    busy = true;
    saveToDriveBtn.disabled = true;
    const format = document.getElementById('exportFormat').value;
    const factor = parseInt(document.getElementById('upscaleFactor').value, 10);
    showLoader(true, 'Guardando en Google Drive…', `${editingItem.name} → ${OUTPUT_FOLDER_NAME}`);
    try {
      if (workCanvas.width * workCanvas.height * factor * factor > MAX_EXPORT_PIXELS) throw new Error('la salida supera 48 megapíxeles; baja la escala');
      const blob = await renderEditorBlob(format, factor);
      const parentId = await ensureOutputFolder();
      await uploadFile(blob, outputName(editingItem.name, 'manual', format), parentId);
      editingItem.status = 'done';
      editingItem.error = null;
      renderList();
      notify(`Guardada en Drive: ${folder.name} / ${OUTPUT_FOLDER_NAME}.`, 'success');
    } catch (err) {
      notify(`No se pudo guardar en Drive: ${err.message}`, 'error');
    } finally {
      showLoader(false);
      busy = false;
      saveToDriveBtn.disabled = false;
    }
  });
})();
