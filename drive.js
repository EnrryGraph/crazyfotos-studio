// CrazyFotos Studio · Google Drive connection
// Lets the "Mejora todas las fotos de una carpeta" section (batch.js) open a folder straight
// from the user's Google Drive: Google's own picker (or a pasted folder link) chooses it, the
// photos are read from Drive, improved in this browser, and the copies are uploaded to a
// "Fotos mejoradas - CrazyFotos" subfolder of that same Drive folder. The originals are never
// modified, and no CrazyFotos server is involved: photos go only between Drive and the browser.
// The access token lives in memory only and is never stored.

(() => {
  // ── Configuration (public values; safe in the browser) ─────────────────────
  // From Google Cloud Console, project "crazyfotos-studio" (see GOOGLE_DRIVE.md).
  // While any is empty, the Drive button stays hidden and only local folders are offered.
  const GOOGLE_CLIENT_ID = '727099575011-r08380i8902gsuktj6q623vrs2kn0l1g.apps.googleusercontent.com';   // OAuth client ID, e.g. 1234-abc.apps.googleusercontent.com
  const GOOGLE_API_KEY = 'AIzaSyAuwY691oRGKYyrmS_nkLc3tdjmID5RHeE';     // API key restricted to this site and the Picker API
  const GOOGLE_APP_ID = '727099575011';      // Cloud project number (digits only)

  // Full Drive access is needed to list a folder the user points to (also by link) and to
  // create the subfolder inside it. Google shows the user exactly this before they accept.
  const SCOPE = 'https://www.googleapis.com/auth/drive';
  const FOLDER_MIME = 'application/vnd.google-apps.folder';
  const API = 'https://www.googleapis.com/drive/v3';

  const configured = Boolean(GOOGLE_CLIENT_ID && GOOGLE_API_KEY && GOOGLE_APP_ID);

  let accessToken = null;
  let tokenExpiresAt = 0;
  let tokenClient = null;

  /* ── Google libraries (loaded only when Drive is used) ──────────────────── */
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error('No se pudo cargar Google. Revisa tu conexión.'));
      document.head.append(s);
    });
  }

  let librariesPromise = null;
  function loadGoogleLibraries() {
    if (!librariesPromise) {
      librariesPromise = Promise.all([
        loadScript('https://accounts.google.com/gsi/client'),
        loadScript('https://apis.google.com/js/api.js').then(() => new Promise(resolve => window.gapi.load('picker', resolve)))
      ]).catch(err => { librariesPromise = null; throw err; });
    }
    return librariesPromise;
  }

  /* ── Sign-in ──────────────────────────────────────────────────────────── */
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
      tokenClient.error_callback = (err) => reject(Object.assign(new Error(
        err?.type === 'popup_closed' ? 'Se cerró la ventana de Google.' : 'No se dio acceso a Google Drive.'
      ), { name: 'AbortError' }));
      tokenClient.requestAccessToken({ prompt });
    });
  }

  // Must be called from a click: the Google sign-in window is a popup.
  async function connect() {
    await loadGoogleLibraries();
    if (accessToken && Date.now() < tokenExpiresAt) return accessToken;
    return requestToken(accessToken ? '' : 'consent');
  }

  async function driveFetch(url, options = {}) {
    if (!accessToken || Date.now() >= tokenExpiresAt) await requestToken('');
    const res = await fetch(url, { ...options, headers: { ...(options.headers || {}), Authorization: `Bearer ${accessToken}` } });
    if (res.status === 401) { accessToken = null; throw new Error('La sesión de Google caducó. Vuelve a elegir la carpeta.'); }
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json())?.error?.message || ''; } catch (e) { /* not JSON */ }
      if (res.status === 404) throw new Error('No se encontró la carpeta o no tienes acceso a ella con esta cuenta de Google.');
      throw new Error(detail || `Google Drive respondió ${res.status}`);
    }
    return res;
  }

  /* ── Choosing the folder ───────────────────────────────────────────────── */
  function pickFolder() {
    return new Promise((resolve) => {
      const P = window.google.picker;
      const view = new P.DocsView(P.ViewId.FOLDERS)
        .setSelectFolderEnabled(true)
        .setIncludeFolders(true)
        .setMimeTypes(FOLDER_MIME);
      new P.PickerBuilder()
        .setAppId(GOOGLE_APP_ID)
        .setDeveloperKey(GOOGLE_API_KEY)
        .setOAuthToken(accessToken)
        .setLocale('es')
        .setTitle('Elige la carpeta con tus fotos')
        .addView(view)
        .addView(new P.DocsView(P.ViewId.FOLDERS).setSelectFolderEnabled(true).setEnableDrives(true))
        .setCallback((data) => {
          const action = data[P.Response.ACTION];
          if (action === P.Action.PICKED) {
            const d = data[P.Response.DOCUMENTS][0];
            resolve({ id: d[P.Document.ID], name: d[P.Document.NAME] });
          } else if (action === P.Action.CANCEL) resolve(null);
        })
        .build()
        .setVisible(true);
    });
  }

  // Accepts a folder link (drive.google.com/drive/folders/<id>…, ?id=<id>) or a bare id.
  function folderIdFromLink(text) {
    const s = String(text || '').trim();
    const m = s.match(/\/folders\/([\w-]{10,})/) || s.match(/[?&]id=([\w-]{10,})/) || s.match(/^([\w-]{20,})$/);
    return m ? m[1] : null;
  }

  async function getFolder(id) {
    const f = await (await driveFetch(`${API}/files/${encodeURIComponent(id)}?fields=id,name,mimeType,trashed&supportsAllDrives=true`)).json();
    if (f.mimeType !== FOLDER_MIME) throw new Error('Ese enlace no es de una carpeta de Drive.');
    if (f.trashed) throw new Error('Esa carpeta está en la papelera de Drive.');
    return { id: f.id, name: f.name };
  }

  // Every file directly inside the folder (subfolders are skipped).
  async function listFolder(folderId) {
    const files = [];
    let pageToken = '';
    do {
      const q = `'${folderId}' in parents and trashed = false and mimeType != '${FOLDER_MIME}'`;
      const url = `${API}/files?q=${encodeURIComponent(q)}&pageSize=1000&fields=nextPageToken,files(id,name,mimeType,size,thumbnailLink)` +
        `&supportsAllDrives=true&includeItemsFromAllDrives=true${pageToken ? `&pageToken=${pageToken}` : ''}`;
      const page = await (await driveFetch(url)).json();
      files.push(...(page.files || []));
      pageToken = page.nextPageToken || '';
    } while (pageToken);
    return files.map(f => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: Number(f.size) || 0, thumbnailLink: f.thumbnailLink || '' }));
  }

  async function download(file) {
    const blob = await (await driveFetch(`${API}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`)).blob();
    return new File([blob], file.name, { type: file.mimeType || blob.type || '' });
  }

  const outputFolders = new Map();
  async function ensureSubfolder(parentId, name) {
    const key = `${parentId}/${name}`;
    if (outputFolders.has(key)) return outputFolders.get(key);
    const q = `'${parentId}' in parents and name = '${name.replace(/'/g, "\\'")}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
    const found = await (await driveFetch(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`)).json();
    let id = found.files?.[0]?.id;
    if (!id) {
      id = (await (await driveFetch(`${API}/files?fields=id&supportsAllDrives=true`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] })
      })).json()).id;
    }
    outputFolders.set(key, id);
    return id;
  }

  // Uploads a file, replacing the content of one with the same name in that folder
  // (so running the same folder twice does not create duplicates).
  async function saveFile(parentId, name, blob) {
    const q = `'${parentId}' in parents and name = '${name.replace(/'/g, "\\'")}' and trashed = false`;
    const existing = (await (await driveFetch(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`)).json()).files?.[0];
    if (existing) {
      await driveFetch(`https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=media&supportsAllDrives=true`, {
        method: 'PATCH',
        headers: { 'Content-Type': blob.type || 'application/octet-stream' },
        body: blob
      });
      return existing.id;
    }
    const body = new FormData();
    body.append('metadata', new Blob([JSON.stringify({ name, parents: [parentId] })], { type: 'application/json' }));
    body.append('file', blob, name);
    const res = await driveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id&supportsAllDrives=true', { method: 'POST', body });
    return (await res.json()).id;
  }

  const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}`;

  window.CrazyDrive = Object.freeze({
    configured,
    connect,
    pickFolder,
    folderIdFromLink,
    getFolder,
    listFolder,
    download,
    ensureSubfolder,
    saveFile,
    folderUrl
  });
})();
