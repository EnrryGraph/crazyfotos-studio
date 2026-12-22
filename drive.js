// CrazyFotos Studio · Google Drive connection
// Lets the main section (batch.js) improve photos straight from the user's Google Drive: they
// mark their photos in Google's own picker, the photos are improved in this browser, and the
// copies are uploaded to a "Fotos mejoradas - CrazyFotos" folder in their own My Drive. The
// originals are never modified, and no CrazyFotos server is involved.
// The access token lives in memory only and is never stored.

(() => {
  // ── Configuration (public values; safe in the browser) ─────────────────────
  // From Google Cloud Console, project "crazyfotos-studio" (see GOOGLE_DRIVE.md).
  // While any is empty, the Drive button stays hidden and only local folders are offered.
  const GOOGLE_CLIENT_ID = '727099575011-r08380i8902gsuktj6q623vrs2kn0l1g.apps.googleusercontent.com';   // OAuth client ID, e.g. 1234-abc.apps.googleusercontent.com
  const GOOGLE_API_KEY = 'AIzaSyAuwY691oRGKYyrmS_nkLc3tdjmID5RHeE';     // API key restricted to this site and the Picker API
  const GOOGLE_APP_ID = '727099575011';      // Cloud project number (digits only)

  // drive.file covers only the files the user picks and the ones this app creates. It is not a
  // sensitive scope, so any Google account can sign in without the "unverified app" warning or
  // the 100-user cap. Do not widen it: listing a whole folder would need a restricted scope.
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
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
        include_granted_scopes: false, // ignore the wider access granted to earlier versions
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
    return requestToken(accessToken ? '' : 'select_account');
  }

  async function driveFetch(url, options = {}) {
    if (!accessToken || Date.now() >= tokenExpiresAt) await requestToken('');
    const res = await fetch(url, { ...options, headers: { ...(options.headers || {}), Authorization: `Bearer ${accessToken}` } });
    if (res.status === 401) { accessToken = null; throw new Error('La sesión de Google caducó. Vuelve a elegir las fotos.'); }
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json())?.error?.message || ''; } catch (e) { /* not JSON */ }
      if (res.status === 404) throw new Error('No se encontró el archivo o no tienes acceso a él con esta cuenta de Google.');
      throw new Error(detail || `Google Drive respondió ${res.status}`);
    }
    return res;
  }

  /* ── Choosing the photos ───────────────────────────────────────────────── */
  // RAW files get different types depending on how they were uploaded; octet-stream covers the
  // ones Drive does not recognise. batch.js ignores anything that is not a photo.
  const PHOTO_MIMES = [
    'image/jpeg', 'image/png', 'image/webp', 'image/tiff', 'application/octet-stream',
    'image/x-sony-arw', 'image/x-sony-sr2', 'image/x-sony-srf', 'image/x-canon-cr2', 'image/x-canon-cr3', 'image/x-canon-crw',
    'image/x-nikon-nef', 'image/x-nikon-nrw', 'image/x-adobe-dng', 'image/x-fuji-raf', 'image/x-olympus-orf',
    'image/x-panasonic-rw2', 'image/x-panasonic-raw', 'image/x-pentax-pef', 'image/x-samsung-srw', 'image/x-dcraw'
  ].join(',');

  // Resolves to the picked photos, or null if the picker was closed.
  function pickPhotos() {
    return new Promise((resolve) => {
      const P = window.google.picker;
      const view = () => new P.DocsView(P.ViewId.DOCS)
        .setIncludeFolders(true)          // folders can be opened, not picked
        .setSelectFolderEnabled(false)
        .setMimeTypes(`${PHOTO_MIMES},${FOLDER_MIME}`)
        .setMode(P.DocsViewMode.GRID);
      new P.PickerBuilder()
        .setAppId(GOOGLE_APP_ID)
        .setDeveloperKey(GOOGLE_API_KEY)
        .setOAuthToken(accessToken)
        .setLocale('es')
        .setTitle('Marca tus fotos')
        .enableFeature(P.Feature.MULTISELECT_ENABLED)
        .enableFeature(P.Feature.SUPPORT_DRIVES)
        .addView(view().setParent('root').setLabel('Mi unidad'))
        .addView(view().setOwnedByMe(false).setLabel('Compartidas conmigo'))
        .addView(view().setEnableDrives(true).setLabel('Unidades compartidas'))
        .setCallback((data) => {
          const action = data[P.Response.ACTION];
          if (action === P.Action.PICKED) {
            resolve(data[P.Response.DOCUMENTS].map(d => ({
              id: d[P.Document.ID],
              name: d[P.Document.NAME],
              mimeType: d[P.Document.MIME_TYPE],
              size: Number(d.sizeBytes) || 0,
              thumbnailLink: ''
            })));
          } else if (action === P.Action.CANCEL) resolve(null);
        })
        .build()
        .setVisible(true);
    });
  }

  // Adds size and thumbnail to the picked photos. A photo whose details fail keeps what the
  // picker said: its own download will report the problem.
  async function withDetails(photos) {
    const out = photos.slice();
    let next = 0;
    const worker = async () => {
      while (next < out.length) {
        const i = next++;
        try {
          const f = await (await driveFetch(`${API}/files/${encodeURIComponent(out[i].id)}?fields=size,thumbnailLink&supportsAllDrives=true`)).json();
          out[i] = { ...out[i], size: Number(f.size) || out[i].size, thumbnailLink: f.thumbnailLink || '' };
        } catch (e) { /* keep the picker's data */ }
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, out.length) }, worker));
    return out;
  }

  async function download(file) {
    const blob = await (await driveFetch(`${API}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`)).blob();
    return new File([blob], file.name, { type: file.mimeType || blob.type || '' });
  }

  const quote = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

  // The app's folder in the user's My Drive. With drive.file, searches only see what this app
  // created, so this can never match another folder that happens to have the same name.
  // With parentId, a subfolder of it.
  async function ensureOutputFolder(name, parentId) {
    const inside = parentId ? ` and ${quote(parentId)} in parents` : '';
    const q = `name = ${quote(name)} and mimeType = '${FOLDER_MIME}' and 'me' in owners and trashed = false${inside}`;
    const found = await (await driveFetch(`${API}/files?q=${encodeURIComponent(q)}&orderBy=createdTime&fields=files(id)`)).json();
    if (found.files?.[0]) return found.files[0].id;
    return (await (await driveFetch(`${API}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parentId ? { parents: [parentId] } : {}) })
    })).json()).id;
  }

  // Uploads an improved copy. Running the same photo again replaces its copy; the copy of a
  // different photo with the same file name is left alone (cameras repeat names).
  async function saveFile(parentId, name, blob, sourceId) {
    const q = `${quote(parentId)} in parents and name = ${quote(name)} and appProperties has { key='source' and value=${quote(sourceId)} } and trashed = false`;
    const existing = (await (await driveFetch(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id)`)).json()).files?.[0];
    if (existing) {
      await driveFetch(`https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=media`, {
        method: 'PATCH',
        headers: { 'Content-Type': blob.type || 'application/octet-stream' },
        body: blob
      });
      return existing.id;
    }
    const body = new FormData();
    body.append('metadata', new Blob([JSON.stringify({ name, parents: [parentId], appProperties: { source: sourceId } })], { type: 'application/json' }));
    body.append('file', blob, name);
    const res = await driveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', body });
    return (await res.json()).id;
  }

  const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}`;

  window.CrazyDrive = Object.freeze({
    configured,
    connect,
    pickPhotos,
    withDetails,
    download,
    ensureOutputFolder,
    saveFile,
    folderUrl
  });
})();
