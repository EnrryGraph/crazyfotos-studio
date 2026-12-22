const fileInput = document.getElementById('fileInput');
    const dropzone = document.getElementById('dropzone');
    const dropEmpty = document.getElementById('dropEmpty');
    const compareStage = document.getElementById('compareStage');
    const canvasViewport = document.getElementById('canvasViewport');
    const originalCanvas = document.getElementById('originalCanvas');
    const editedCanvas = document.getElementById('editedCanvas');
    const splitHandle = document.getElementById('splitHandle');
    const rawLoader = document.getElementById('rawLoader');
    const rawModeBanner = document.getElementById('rawModeBanner');
    const formatTag = document.getElementById('formatTag');
    const brushCursor = document.getElementById('brushCursor');

    const workCanvas = document.createElement('canvas');
    const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
    const editCtx = editedCanvas.getContext('2d', { willReadFrequently: true });

    let sourceImage = null; // the photo without retouches (rotated or cropped, if it was)
    let uploadedImage = null; // the photo exactly as it was opened, for "Restaurar"
    let currentFileName = 'crazyfotos_revelado';
    let activeProjectId = null;
    let activeTool = 'compare'; // 'compare' | 'heal' | 'redeye' | 'pan' | 'crop'
    let healShape = 'brush'; // 'brush' | 'circle'
    let brushSizePx = 22;

    // Undo keeps only the 256 px tiles a retouch touched (not full copies of the photo),
    // so a 24 MP photo no longer needs ~370 MB of memory for four undo steps.
    const UNDO_TILE = 256;
    const MAX_UNDO_STEPS = 30;
    const MAX_UNDO_BYTES = 160 * 1024 * 1024;
    let undoStack = [];
    let pendingPatch = null;
    let workDirty = false; // true once the full-resolution photo has retouches

    // Editing happens on a screen-sized preview; full resolution is only rendered on export.
    const PREVIEW_MAX_EDGE = 2048;
    let previewScale = 1;
    // Screen-sized copy of workCanvas; only the retouched areas are refreshed.
    const previewSrc = document.createElement('canvas');
    const previewSrcCtx = previewSrc.getContext('2d');

    // Zoom & Pan state
    let zoomLevel = 1;
    let panX = 0;
    let panY = 0;
    let isPanning = false;
    let panStartX = 0;
    let panStartY = 0;

    // Continuous brush stroke state
    let isDrawingStroke = false;
    let lastStrokePt = null;
    let renderScheduled = false;

    // Multi-touch pinch & two-finger pan state
    const activePointers = new Map();
    let isPinching = false;
    let initialPinchDist = 0;
    let initialPinchZoom = 1;
    let lastPinchMidX = 0;
    let lastPinchMidY = 0;
    const isCoarsePointer = () => window.matchMedia('(pointer: coarse)').matches;
    const MAX_RAW_BYTES = 100 * 1024 * 1024;
    const MAX_STANDARD_BYTES = 100 * 1024 * 1024;
    const MAX_PIXELS = 48_000_000;
    const MAX_EXPORT_PIXELS = 48_000_000;
    const standardMimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
    const rawExtensions = new Set([
      'dng', 'cr2', 'cr3', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raw',
      'raf', 'orf', 'rw2', 'pef', 'srw', '3fr', 'tif', 'tiff'
    ]);

    fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) handleUploadedFile(e.target.files[0]);
    });

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });

    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));

    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) handleUploadedFile(e.dataTransfer.files[0]);
    });

    function getExtension(filename) {
      const parts = filename.toLowerCase().split('.');
      return parts.length > 1 ? parts.pop() : '';
    }

    function showLoader(show, title = 'Analizando archivo RAW...', sub = 'Extrayendo imagen en este dispositivo') {
      document.getElementById('rawLoaderTitle').textContent = title;
      document.getElementById('rawLoaderSub').textContent = sub;
      rawLoader.classList.toggle('active', show);
    }

    async function handleUploadedFile(file) {
      fileInput.value = '';
      const ext = getExtension(file.name);
      const isRaw = rawExtensions.has(ext);

      if (!isRaw && !standardMimeTypes.has(file.type)) {
        notify('Formato no compatible. Usa JPG, PNG, WebP o un RAW con vista previa integrada.', 'error');
        return;
      }
      if (isRaw && file.size > MAX_RAW_BYTES) {
        notify('El archivo RAW supera los 100 MB permitidos en el navegador.', 'error');
        return;
      }
      if (!isRaw && file.size > MAX_STANDARD_BYTES) {
        notify('La imagen supera los 100 MB. Usa un archivo más pequeño.', 'error');
        return;
      }

      offerStyleOnLoad = true; // show the style chooser once this photo opens
      currentFileName = file.name.replace(/\.[^/.]+$/, "");
      document.getElementById('fileNameBadge').textContent = file.name;

      if (isRaw) {
        await processRawContainerFile(file, ext.toUpperCase());
      } else {
        loadStandardImageFile(file);
      }
    }

    function loadStandardImageFile(file) {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        initCanvases(img, { isRaw: false });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        notify('No se pudo abrir la imagen. Comprueba que sea un JPG, PNG o WebP válido.', 'error');
      };
      img.src = url;
    }

    async function processRawContainerFile(file, extLabel) {
      showLoader(true, `Leyendo negativo ${extLabel}...`, 'Buscando una vista previa integrada en tu dispositivo');
      try {
        const nativeUrl = URL.createObjectURL(file);
        const nativeImg = await tryLoadImageFromUrl(nativeUrl);
        if (nativeImg && nativeImg.naturalWidth > 160 && nativeImg.naturalHeight > 160) {
          URL.revokeObjectURL(nativeUrl);
          showLoader(false);
          initCanvases(nativeImg, { isRaw: true, badgeText: `Vista previa · ${extLabel}` });
          return;
        }
        URL.revokeObjectURL(nativeUrl);

        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        // The byte scan runs in a Web Worker so the page stays responsive with large RAW files.
        const ranges = await findEmbeddedJpegRanges(buffer);
        const jpegCandidates = ranges.map(([start, end]) => bytes.subarray(start, end));

        if (jpegCandidates.length > 0) {
          jpegCandidates.sort((a, b) => b.length - a.length);
          for (const slice of jpegCandidates) {
            const blob = new Blob([slice], { type: 'image/jpeg' });
            const blobUrl = URL.createObjectURL(blob);
            const candidateImg = await tryLoadImageFromUrl(blobUrl);
            URL.revokeObjectURL(blobUrl);

            if (candidateImg && candidateImg.naturalWidth >= 320 && candidateImg.naturalHeight >= 240) {
              showLoader(false);
              initCanvases(candidateImg, {
                isRaw: true,
                badgeText: `RAW · ${extLabel}`,
                bannerText: `Vista previa ${extLabel} extraída · ${candidateImg.naturalWidth}×${candidateImg.naturalHeight} px`
              });
              return;
            }
          }
        }

        const rawTiffCanvas = tryDecodeUncompressedRgbTiff(buffer);
        if (rawTiffCanvas) {
          showLoader(false);
          initCanvases(rawTiffCanvas, {
            isRaw: true,
            badgeText: `RAW · ${extLabel}`,
            bannerText: `Imagen ${extLabel} decodificada · ${rawTiffCanvas.width}×${rawTiffCanvas.height} px`
          });
          return;
        }

        showLoader(false);
        notify(`No se encontró una vista previa compatible dentro de este archivo .${extLabel.toLowerCase()}.`, 'error');
      } catch (err) {
        showLoader(false);
        notify('Ocurrió un error al leer el archivo RAW.', 'error');
      }
    }

    function findEmbeddedJpegRanges(buffer) {
      return new Promise((resolve) => {
        let worker;
        try {
          worker = new Worker('/raw-worker.js');
        } catch (err) {
          resolve([]);
          return;
        }
        worker.onmessage = (e) => { worker.terminate(); resolve(Array.isArray(e.data) ? e.data : []); };
        worker.onerror = () => { worker.terminate(); resolve([]); };
        worker.postMessage(buffer);
      });
    }

    function tryLoadImageFromUrl(url) {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
      });
    }

    function tryDecodeUncompressedRgbTiff(buffer) {
      if (buffer.byteLength < 16) return null;
      const view = new DataView(buffer);
      const endian = view.getUint16(0, false);
      const little = endian === 0x4949;
      if (!little && endian !== 0x4D4D) return null;
      if (view.getUint16(2, little) !== 42) return null;

      let ifdOffset = view.getUint32(4, little);
      while (ifdOffset > 0 && ifdOffset + 2 < buffer.byteLength) {
        const entryCount = view.getUint16(ifdOffset, little);
        let width = 0, height = 0, compression = 1, photoInterp = 0, samplesPerPixel = 1;
        let stripOffsets = [], stripByteCounts = [], bitsPerSample = [8];

        for (let e = 0; e < entryCount; e++) {
          const base = ifdOffset + 2 + e * 12;
          if (base + 12 > buffer.byteLength) break;
          const tag = view.getUint16(base, little);
          const type = view.getUint16(base + 2, little);
          const count = view.getUint32(base + 4, little);

          const elemSize = type === 3 ? 2 : type === 4 ? 4 : 1;
          const totalBytes = count * elemSize;
          const valOffset = totalBytes <= 4 ? base + 8 : view.getUint32(base + 8, little);
          const vals = [];
          if (valOffset + totalBytes <= buffer.byteLength) {
            for (let k = 0; k < count; k++) {
              if (type === 3) vals.push(view.getUint16(valOffset + k * 2, little));
              else if (type === 4) vals.push(view.getUint32(valOffset + k * 4, little));
              else vals.push(view.getUint8(valOffset + k));
            }
          }

          if (tag === 256) width = vals[0] || 0;
          else if (tag === 257) height = vals[0] || 0;
          else if (tag === 258) bitsPerSample = vals;
          else if (tag === 259) compression = vals[0] || 1;
          else if (tag === 262) photoInterp = vals[0] || 0;
          else if (tag === 273) stripOffsets = vals;
          else if (tag === 277) samplesPerPixel = vals[0] || 1;
          else if (tag === 279) stripByteCounts = vals;
        }

        if (
          compression === 1 && photoInterp === 2 && samplesPerPixel >= 3 &&
          bitsPerSample[0] === 8 && width >= 320 && height >= 240 &&
          width * height <= MAX_PIXELS && stripOffsets.length > 0
        ) {
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          const imgData = ctx.createImageData(width, height);
          const dst = imgData.data;
          const src = new Uint8Array(buffer);

          let dstIdx = 0;
          for (let s = 0; s < stripOffsets.length; s++) {
            const off = stripOffsets[s];
            const byteLen = stripByteCounts[s] || (width * height * samplesPerPixel);
            const end = Math.min(src.length, off + byteLen);
            for (let p = off; p + samplesPerPixel - 1 < end && dstIdx < dst.length; p += samplesPerPixel) {
              dst[dstIdx++] = src[p];
              dst[dstIdx++] = src[p + 1];
              dst[dstIdx++] = src[p + 2];
              dst[dstIdx++] = 255;
            }
          }
          ctx.putImageData(imgData, 0, 0);
          return canvas;
        }

        const nextPtr = ifdOffset + 2 + entryCount * 12;
        if (nextPtr + 4 > buffer.byteLength) break;
        ifdOffset = view.getUint32(nextPtr, little);
      }
      return null;
    }

    function loadSamplePhoto(url, label, isRawSample = false, onLoaded = null) {
      offerStyleOnLoad = false;
      currentFileName = label.replace(/\.[^/.]+$/, "");
      document.getElementById('fileNameBadge').textContent = label;
      const ext = getExtension(label).toUpperCase();
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        initCanvases(img, {
          isRaw: isRawSample,
          badgeText: isRawSample ? `RAW · ${ext}` : '',
          bannerText: isRawSample ? `Muestra ${ext} cargada en estudio` : ''
        });
        document.getElementById('estudio').scrollIntoView({ behavior: 'smooth' });
        if (onLoaded) onLoaded();
      };
      img.onerror = () => notify('La muestra no pudo cargarse. Comprueba tu conexión.', 'error');
      img.src = url;
    }

    function initCanvases(img, options = {}) {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;

      if (w * h > MAX_PIXELS) {
        notify('Esta imagen supera 48 megapíxeles. Para conservar toda la resolución hace falta procesarla en un servidor.', 'error');
        return;
      }

      if (activeTool === 'crop') setActiveTool('compare', document.getElementById('toolCompare'));
      uploadedImage = img;
      activeProjectId = null;
      clearUndo();
      dropEmpty.style.display = 'none';
      compareStage.classList.add('active');

      if (options.isRaw) {
        formatTag.textContent = options.badgeText || 'RAW';
        formatTag.classList.add('visible');
        rawModeBanner.textContent = options.bannerText || `Vista previa RAW · ${w}×${h} px`;
        rawModeBanner.classList.add('visible');
      } else {
        formatTag.classList.remove('visible');
        rawModeBanner.classList.remove('visible');
      }

      setPhoto(img);
      document.getElementById('openStyleChooser').disabled = false;

      if (offerStyleOnLoad) {
        offerStyleOnLoad = false;
        // A newly uploaded photo starts neutral, then the user picks a style.
        setAllSliders(null);
        markPreset(null);
        editedCanvas.style.filter = 'none';
        renderImage();
        requestAnimationFrame(openStyleChooser);
      }
    }

    // Puts a photo on the editor's canvases. work: its retouched copy, when there are retouches.
    // Also used after rotating, cropping, undoing those steps and restoring the upload.
    function setPhoto(img, work = null) {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      sourceImage = img;
      workDirty = Boolean(work);
      resetZoom();

      // workCanvas keeps the full-resolution photo (retouches are applied there);
      // the two visible canvases only hold a screen-sized preview, so every slider move stays fast.
      previewScale = Math.min(1, PREVIEW_MAX_EDGE / Math.max(w, h));
      const pw = Math.max(1, Math.round(w * previewScale));
      const ph = Math.max(1, Math.round(h * previewScale));

      originalCanvas.width = pw;
      originalCanvas.height = ph;
      editedCanvas.width = pw;
      editedCanvas.height = ph;
      workCanvas.width = w;
      workCanvas.height = h;

      const origCtx = originalCanvas.getContext('2d');
      origCtx.imageSmoothingQuality = 'high';
      origCtx.drawImage(img, 0, 0, pw, ph);
      workCtx.drawImage(work || img, 0, 0);
      previewSrc.width = pw;
      previewSrc.height = ph;
      syncPreview();

      updateResolutionLabel();
      renderImage();
      requestAnimationFrame(() => setComparePosition(50));
      if (activeTool === 'crop') window.CrazyCrop?.open(); // the frame starts over on the new shape
    }

    /* Zoom & Pan Controls */
    function applyViewportTransform() {
      canvasViewport.style.transform = `translate(${panX}px, ${panY}px) scale(${zoomLevel})`;
      document.getElementById('zoomReadout').textContent = `${Math.round(zoomLevel * 100)}%`;
      if (activeTool === 'compare' && sourceImage) {
        setComparePosition(Number(splitHandle.getAttribute('aria-valuenow')));
      }
    }

    function changeZoom(delta) {
      if (!sourceImage || activeTool === 'crop') return;
      zoomLevel = Math.min(4, Math.max(0.5, +(zoomLevel + delta).toFixed(2)));
      if (zoomLevel === 1) { panX = 0; panY = 0; }
      applyViewportTransform();
    }

    function resetZoom() {
      zoomLevel = 1;
      panX = 0;
      panY = 0;
      applyViewportTransform();
    }

    compareStage.addEventListener('wheel', (e) => {
      if (!sourceImage) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.2 : -0.2;
      changeZoom(delta);
    }, { passive: false });

    /* Brush Shape & Size Controls */
    function setHealShape(shape, btn) {
      healShape = shape;
      document.querySelectorAll('#healModeGroup .mode-pill').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      updateToolHint();
    }

    function updateBrushSize(val) {
      brushSizePx = parseInt(val, 10);
      document.getElementById('brushSize').value = brushSizePx;
      document.getElementById('brushSizeVal').textContent = `${brushSizePx}px`;
      brushCursor.style.width = `${brushSizePx * 2}px`;
      brushCursor.style.height = `${brushSizePx * 2}px`;
    }

    function updateToolHint() {
      const hint = document.getElementById('toolHint');
      const touchDevice = isCoarsePointer();
      if (activeTool === 'heal') {
        hint.textContent = healShape === 'brush'
          ? (touchDevice ? 'Pincel: desliza 1 dedo para retocar · 2 dedos para zoom/mover' : 'Pincel activo: mantén clic y desliza sobre imperfecciones')
          : (touchDevice ? 'Círculo: toca sobre la mancha · 2 dedos para zoom/mover' : 'Círculo puntual activo: haz clic sobre una espinilla o mancha');
        hint.classList.add('visible');
      } else if (activeTool === 'redeye') {
        hint.textContent = touchDevice
          ? 'Ojos Rojos: toca sobre la pupila roja · 2 dedos para zoom'
          : 'Ojos Rojos activo: haz clic sobre la pupila roja para corregirla';
        hint.classList.add('visible');
      } else if (activeTool === 'pan') {
        hint.textContent = 'Modo Mover: arrastra la foto para desplazarte con zoom';
        hint.classList.add('visible');
      } else {
        hint.classList.remove('visible');
      }
    }
    // Ends a brush stroke that is still being drawn and saves it as an undo step.
    function finishStroke() {
      if (!isDrawingStroke) return;
      isDrawingStroke = false;
      lastStrokePt = null;
      commitUndoStep();
      renderImage();
    }

    /* Tool Switching (Comparar / Retocar manchas / Ojos Rojos / Mover / Recortar) */
    function setActiveTool(tool, btn) {
      finishStroke();
      isSliding = false;
      isPanning = false;
      activeTool = tool;

      document.querySelectorAll('.tool-bar .tool-group:first-child .tool-btn').forEach(b => {
        b.classList.toggle('active', b === btn);
        b.setAttribute('aria-pressed', String(b === btn));
      });

      const isRetouch = tool === 'heal' || tool === 'redeye';
      compareStage.classList.toggle('retouch-mode', isRetouch);
      compareStage.classList.toggle('pan-mode', tool === 'pan');
      const cropping = tool === 'crop';
      compareStage.classList.toggle('crop-mode', cropping);
      document.getElementById('subToolBar').hidden = cropping;
      if (cropping) resetZoom();
      if (cropping) window.CrazyCrop?.open();
      else window.CrazyCrop?.close();

      // The split comparison only makes sense in 'compare'; the other tools work on the edited photo.
      const comparing = tool === 'compare';
      splitHandle.style.display = comparing ? '' : 'none';
      originalCanvas.style.visibility = comparing ? 'visible' : 'hidden';
      if (comparing && sourceImage) {
        requestAnimationFrame(() => setComparePosition(Number(splitHandle.getAttribute('aria-valuenow'))));
      }

      // Brush shape (Pincel / Círculo) only applies to spot healing.
      document.getElementById('healModeGroup').style.display = tool === 'heal' ? '' : 'none';

      if (!isRetouch) brushCursor.style.display = 'none';
      updateToolHint();
    }

    /* Live Reticle Cursor Tracking (desktop hover + active touch feedback) */
    function updateBrushCursorPos(e, forceShow = false) {
      if ((activeTool === 'heal' || activeTool === 'redeye') && sourceImage) {
        if (e.pointerType === 'touch' && !forceShow) {
          brushCursor.style.display = 'none';
          return;
        }
        brushCursor.style.display = 'block';
        brushCursor.style.left = `${e.clientX}px`;
        brushCursor.style.top = `${e.clientY}px`;
        brushCursor.style.borderStyle = (activeTool === 'heal' && healShape === 'brush') ? 'dashed' : 'solid';
      } else {
        brushCursor.style.display = 'none';
      }
    }

    compareStage.addEventListener('pointerleave', () => {
      brushCursor.style.display = 'none';
    });

    function getCanvasCoords(e) {
      // Coordinates in the full-resolution photo (workCanvas), not the on-screen preview.
      const rect = editedCanvas.getBoundingClientRect();
      const scaleX = workCanvas.width / rect.width;
      const scaleY = workCanvas.height / rect.height;
      return {
        x: Math.round((e.clientX - rect.left) * scaleX),
        y: Math.round((e.clientY - rect.top) * scaleY),
        radius: Math.max(2, Math.round(brushSizePx * scaleX))
      };
    }

    function getPinchMetrics() {
      const pts = Array.from(activePointers.values());
      const dx = pts[1].x - pts[0].x;
      const dy = pts[1].y - pts[0].y;
      return {
        dist: Math.hypot(dx, dy),
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2
      };
    }

    /* Pointer & Multi-Touch Interactions (Pinch-to-Zoom, 2-Finger Pan, Brush Stroke, Circle, Split) */
    compareStage.addEventListener('pointerdown', (e) => {
      if (!sourceImage || activeTool === 'crop') return; // crop.js handles its own frame
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { compareStage.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }

      // Two-finger pinch-to-zoom & pan takes priority in any tool mode
      if (activePointers.size === 2) {
        if (isDrawingStroke) {
          isDrawingStroke = false;
          lastStrokePt = null;
          commitUndoStep();
          renderImage();
        }
        isSliding = false;
        isPanning = false;
        isPinching = true;
        brushCursor.style.display = 'none';
        const m = getPinchMetrics();
        initialPinchDist = Math.max(10, m.dist);
        initialPinchZoom = zoomLevel;
        lastPinchMidX = m.midX;
        lastPinchMidY = m.midY;
        return;
      }

      if (activePointers.size > 2) return;

      if (activeTool === 'compare') {
        isSliding = true;
        positionFromPointer(e);
        return;
      }

      if (activeTool === 'pan') {
        isPanning = true;
        panStartX = e.clientX - panX;
        panStartY = e.clientY - panY;
        return;
      }

      const pt = getCanvasCoords(e);
      updateBrushCursorPos(e, true);

      if (activeTool === 'redeye') {
        applyRedEyeFix(pt.x, pt.y, pt.radius);
        commitUndoStep();
        renderImage();
        return;
      }

      if (activeTool === 'heal') {
        if (healShape === 'circle') {
          applyMagicHeal(pt.x, pt.y, pt.radius);
          commitUndoStep();
          renderImage();
        } else {
          isDrawingStroke = true;
          lastStrokePt = pt;
          applyMagicHeal(pt.x, pt.y, pt.radius);
          scheduleRender();
        }
      }
    });

    compareStage.addEventListener('pointermove', (e) => {
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (isPinching && activePointers.size >= 2) {
        const m = getPinchMetrics();
        const ratio = m.dist / initialPinchDist;
        zoomLevel = Math.min(4, Math.max(0.5, +(initialPinchZoom * ratio).toFixed(2)));
        panX += (m.midX - lastPinchMidX);
        panY += (m.midY - lastPinchMidY);
        lastPinchMidX = m.midX;
        lastPinchMidY = m.midY;
        applyViewportTransform();
        return;
      }

      updateBrushCursorPos(e, isDrawingStroke);

      if (isSliding && activeTool === 'compare') {
        positionFromPointer(e);
        return;
      }

      if (isPanning && activeTool === 'pan') {
        panX = e.clientX - panStartX;
        panY = e.clientY - panStartY;
        applyViewportTransform();
        return;
      }

      if (isDrawingStroke && activeTool === 'heal' && healShape === 'brush') {
        const pt = getCanvasCoords(e);
        const dist = Math.hypot(pt.x - lastStrokePt.x, pt.y - lastStrokePt.y);
        const step = Math.max(2, pt.radius * 0.45);
        if (dist >= step) {
          const steps = Math.ceil(dist / step);
          for (let s = 1; s <= steps; s++) {
            const t = s / steps;
            const ix = Math.round(lastStrokePt.x + (pt.x - lastStrokePt.x) * t);
            const iy = Math.round(lastStrokePt.y + (pt.y - lastStrokePt.y) * t);
            applyMagicHeal(ix, iy, pt.radius);
          }
          lastStrokePt = pt;
          scheduleRender();
        }
      }
    });

    function endStageInteraction(e) {
      if (e && e.pointerId !== undefined) {
        activePointers.delete(e.pointerId);
        if (compareStage.hasPointerCapture && compareStage.hasPointerCapture(e.pointerId)) {
          compareStage.releasePointerCapture(e.pointerId);
        }
      } else {
        activePointers.clear();
      }

      if (activePointers.size < 2) {
        isPinching = false;
      }

      if (isDrawingStroke) {
        isDrawingStroke = false;
        lastStrokePt = null;
        commitUndoStep();
        renderImage();
      }

      if (e && e.pointerType === 'touch') {
        brushCursor.style.display = 'none';
      }

      isSliding = false;
      isPanning = false;
    }

    compareStage.addEventListener('pointerup', endStageInteraction);
    compareStage.addEventListener('pointercancel', endStageInteraction);

    function applyMagicHeal(cx, cy, r) {
      const w = workCanvas.width;
      const h = workCanvas.height;
      const outerR = Math.round(r * 1.45);
      const x0 = Math.max(0, cx - outerR);
      const y0 = Math.max(0, cy - outerR);
      const x1 = Math.min(w, cx + outerR);
      const y1 = Math.min(h, cy + outerR);
      const bw = x1 - x0;
      const bh = y1 - y0;
      if (bw <= 0 || bh <= 0) return;

      rememberRegion(x0, y0, x1, y1);
      // Read only the local bounding box for fast, lightweight performance
      const imgData = workCtx.getImageData(x0, y0, bw, bh);
      const data = imgData.data;

      // Average colour of the ring around the spot. Sampling a grid (not every pixel)
      // keeps big brushes on high-resolution photos fast; squared distances avoid sqrt.
      const r2 = r * r;
      const outer2 = outerR * outerR;
      const sampleStep = Math.max(1, Math.floor(r / 24));
      let avgR = 0, avgG = 0, avgB = 0, count = 0;
      for (let y = y0; y < y1; y += sampleStep) {
        const dy2 = (y - cy) * (y - cy);
        for (let x = x0; x < x1; x += sampleStep) {
          const d2 = (x - cx) * (x - cx) + dy2;
          if (d2 >= r2 && d2 <= outer2) {
            const idx = ((y - y0) * bw + (x - x0)) * 4;
            avgR += data[idx];
            avgG += data[idx + 1];
            avgB += data[idx + 2];
            count++;
          }
        }
      }

      if (count === 0) return;
      avgR /= count;
      avgG /= count;
      avgB /= count;

      const yStart = Math.max(y0, cy - r), yEnd = Math.min(y1, cy + r);
      const xStart = Math.max(x0, cx - r), xEnd = Math.min(x1, cx + r);
      for (let y = yStart; y < yEnd; y++) {
        const dy2 = (y - cy) * (y - cy);
        let idx = ((y - y0) * bw + (xStart - x0)) * 4;
        for (let x = xStart; x < xEnd; x++, idx += 4) {
          const d2 = (x - cx) * (x - cx) + dy2;
          if (d2 > r2) continue;
          const falloff = Math.pow(1 - Math.sqrt(d2) / r, 1.55);
          const keep = 1 - falloff;
          const grain = (Math.random() - 0.5) * 5;
          // data is a Uint8ClampedArray: values are clamped to 0–255 on assignment.
          data[idx] = data[idx] * keep + (avgR + grain) * falloff;
          data[idx + 1] = data[idx + 1] * keep + (avgG + grain) * falloff;
          data[idx + 2] = data[idx + 2] * keep + (avgB + grain) * falloff;
        }
      }

      workCtx.putImageData(imgData, x0, y0);
      syncPreview(x0, y0, x1, y1);
    }

    function applyRedEyeFix(cx, cy, r) {
      const w = workCanvas.width;
      const h = workCanvas.height;
      const x0 = Math.max(0, cx - r);
      const y0 = Math.max(0, cy - r);
      const bw = Math.min(w, cx + r) - x0;
      const bh = Math.min(h, cy + r) - y0;
      if (bw <= 0 || bh <= 0) return;

      rememberRegion(x0, y0, x0 + bw, y0 + bh);
      const imgData = workCtx.getImageData(x0, y0, bw, bh);
      const data = imgData.data;

      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          const dist = Math.hypot(x + x0 - cx, y + y0 - cy);
          if (dist <= r) {
            const idx = (y * bw + x) * 4;
            const red = data[idx], green = data[idx + 1], blue = data[idx + 2];
            const redIntensity = red - (green + blue) * 0.5;
            if (redIntensity > 20) {
              const lum = (green * 0.6 + blue * 0.4) * 0.65;
              const blend = Math.min(1, (redIntensity / 90) * (1 - dist / r));
              data[idx] = red * (1 - blend) + lum * blend;
              data[idx + 1] = green * (1 - blend) + lum * blend;
              data[idx + 2] = blue * (1 - blend) + lum * blend;
            }
          }
        }
      }

      workCtx.putImageData(imgData, x0, y0);
      syncPreview(x0, y0, x0 + bw, y0 + bh);
    }

    // Copies a region of the full-resolution photo into the preview copy (whole photo without arguments).
    function syncPreview(x0 = 0, y0 = 0, x1 = workCanvas.width, y1 = workCanvas.height) {
      const s = previewScale;
      const px0 = Math.max(0, Math.floor(x0 * s) - 1);
      const py0 = Math.max(0, Math.floor(y0 * s) - 1);
      const px1 = Math.min(previewSrc.width, Math.ceil(x1 * s) + 1);
      const py1 = Math.min(previewSrc.height, Math.ceil(y1 * s) + 1);
      if (px1 <= px0 || py1 <= py0) return;
      previewSrcCtx.imageSmoothingEnabled = true;
      previewSrcCtx.imageSmoothingQuality = 'high';
      previewSrcCtx.clearRect(px0, py0, px1 - px0, py1 - py0);
      previewSrcCtx.drawImage(workCanvas, px0 / s, py0 / s, (px1 - px0) / s, (py1 - py0) / s, px0, py0, px1 - px0, py1 - py0);
    }

    function scheduleRender() {
      if (renderScheduled) return;
      renderScheduled = true;
      requestAnimationFrame(() => {
        renderScheduled = false;
        renderImage({ quick: true });
      });
    }

    const SLIDER_IDS = ['exposure', 'contrast', 'highlights', 'shadows', 'saturation', 'warmth', 'denoise', 'sharpen'];

    let activeLook = null; // 'libre' while «Estilo Libre» is applied; the sliders fine-tune it

    function readAdjustments() {
      const a = { look: activeLook };
      for (const id of SLIDER_IDS) a[id] = parseInt(document.getElementById(id).value, 10);
      return a;
    }

    function updateValueLabels(a) {
      const signed = v => (v > 0 ? `+${v}` : `${v}`);
      document.getElementById('valExposure').textContent = signed(a.exposure);
      document.getElementById('valContrast').textContent = signed(a.contrast);
      document.getElementById('valWarmth').textContent = signed(a.warmth);
      document.getElementById('valHighlights').textContent = signed(a.highlights);
      document.getElementById('valShadows').textContent = signed(a.shadows);
      document.getElementById('valSaturation').textContent = signed(a.saturation);
      document.getElementById('valDenoise').textContent = `${a.denoise}%`;
      document.getElementById('valSharpen').textContent = `${a.sharpen}%`;
    }

    // Draws the retouched photo (workCanvas) into ctx at w×h with every adjustment applied.
    // pixelScale = output pixels per full-resolution pixel, so noise reduction looks the same
    // on the small preview and on the full-size download.
    function renderAdjusted(ctx, source, w, h, a, pixelScale, withSharpen) {
      const brightnessVal = 100 + a.exposure;
      const contrastVal = 100 + a.contrast + Math.round(a.sharpen * 0.14);
      const sepiaVal = a.warmth > 0 ? a.warmth * 0.45 : 0;
      const blurPx = a.denoise > 0 ? (a.denoise / 100) * 1.15 * pixelScale : 0;

      ctx.clearRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.filter = `brightness(${brightnessVal}%) contrast(${contrastVal}%) saturate(${100 + a.saturation}%) sepia(${sepiaVal}%) blur(${blurPx.toFixed(2)}px)`;
      ctx.drawImage(source, 0, 0, w, h);
      ctx.filter = 'none';

      // Negative warmth = cooler white balance: a soft blue tone over the photo.
      if (a.warmth < 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'soft-light';
        ctx.fillStyle = `rgba(70, 140, 255, ${Math.min(0.6, -a.warmth / 70).toFixed(3)})`;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      if (a.highlights || a.shadows) {
        const pixels = ctx.getImageData(0, 0, w, h);
        const d = pixels.data;
        for (let i = 0; i < d.length; i += 4) {
          const lum = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
          const shadowWeight = (1 - lum) * (1 - lum);
          const highlightWeight = lum * lum;
          const shift = (a.shadows * shadowWeight + a.highlights * highlightWeight) * 0.55;
          d[i] += shift;
          d[i + 1] += shift;
          d[i + 2] += shift;
        }
        ctx.putImageData(pixels, 0, 0);
      }

      if (a.look === 'libre') CrazyLook.render(ctx, source, w, h);

      if (a.sharpen > 0 && withSharpen) {
        applySharpenPass(ctx, w, h, a.sharpen / 100);
      }
    }

    // quick: used while a slider is being dragged. Sharpening (the slowest step) is skipped
    // and applied once the slider has been still for a moment.
    let fullRenderTimer = null;
    function renderImage({ quick = false } = {}) {
      if (!sourceImage) return;
      clearTimeout(fullRenderTimer);
      const a = readAdjustments();
      updateValueLabels(a);
      const deferSharpen = quick && a.sharpen > 0;
      renderAdjusted(editCtx, previewSrc, editedCanvas.width, editedCanvas.height, a, previewScale, !isDrawingStroke && !deferSharpen);
      if (deferSharpen && !isDrawingStroke) fullRenderTimer = setTimeout(() => renderImage(), 160);
      if (activeTool === 'crop') window.CrazyCrop?.refresh();
    }

    // Unsharp mask: out = src·(1 + 4k) − k·(up + down + left + right).
    function applySharpenPass(ctx, w, h, amount) {
      const imgData = ctx.getImageData(0, 0, w, h);
      const src = new Uint8ClampedArray(imgData.data);
      const dst = imgData.data; // clamped to 0–255 on assignment
      const k = amount * 0.65;
      const centerK = 1 + 4 * k;
      const row = w * 4;

      for (let y = 1; y < h - 1; y++) {
        let i = (y * w + 1) * 4;
        for (let x = 1; x < w - 1; x++, i += 4) {
          dst[i] = src[i] * centerK - k * (src[i - 4] + src[i + 4] + src[i - row] + src[i + row]);
          dst[i + 1] = src[i + 1] * centerK - k * (src[i - 3] + src[i + 5] + src[i + 1 - row] + src[i + 1 + row]);
          dst[i + 2] = src[i + 2] * centerK - k * (src[i - 2] + src[i + 6] + src[i + 2 - row] + src[i + 2 + row]);
        }
      }
      ctx.putImageData(imgData, 0, 0);
    }

    function updateResolutionLabel() {
      if (!sourceImage) return;
      const w0 = sourceImage.naturalWidth || sourceImage.width;
      const h0 = sourceImage.naturalHeight || sourceImage.height;
      const factor = parseInt(document.getElementById('upscaleFactor').value, 10);
      const w = w0 * factor;
      const h = h0 * factor;
      const allowed = w * h <= MAX_EXPORT_PIXELS;
      document.getElementById('resolutionLabel').textContent = allowed ? `${w} × ${h} px (${factor}×)` : 'Demasiado grande; baja la escala';
    }

    /* Undo: saves the original pixels of each 256 px tile the first time a retouch touches it. */
    function rememberRegion(x0, y0, x1, y1) {
      if (!pendingPatch) pendingPatch = new Map();
      const W = workCanvas.width;
      const H = workCanvas.height;
      const tx0 = Math.floor(Math.max(0, x0) / UNDO_TILE);
      const ty0 = Math.floor(Math.max(0, y0) / UNDO_TILE);
      const tx1 = Math.floor((Math.min(W, x1) - 1) / UNDO_TILE);
      const ty1 = Math.floor((Math.min(H, y1) - 1) / UNDO_TILE);
      for (let ty = ty0; ty <= ty1; ty++) {
        for (let tx = tx0; tx <= tx1; tx++) {
          const key = `${tx},${ty}`;
          if (pendingPatch.has(key)) continue;
          const x = tx * UNDO_TILE;
          const y = ty * UNDO_TILE;
          const w = Math.min(UNDO_TILE, W - x);
          const h = Math.min(UNDO_TILE, H - y);
          pendingPatch.set(key, { x, y, data: workCtx.getImageData(x, y, w, h) });
        }
      }
    }

    function commitUndoStep() {
      if (!pendingPatch || pendingPatch.size === 0) { pendingPatch = null; return; }
      const tiles = Array.from(pendingPatch.values());
      const bytes = tiles.reduce((sum, t) => sum + t.data.data.length, 0);
      pendingPatch = null;
      workDirty = true;
      pushUndo({ tiles, bytes });
    }

    // step: { tiles } for retouches, or { undo } (a function) for rotating and cropping.
    function pushUndo(step) {
      undoStack.push(step);
      let total = undoStack.reduce((sum, s) => sum + s.bytes, 0);
      while (undoStack.length > 1 && (undoStack.length > MAX_UNDO_STEPS || total > MAX_UNDO_BYTES)) {
        total -= undoStack.shift().bytes;
      }
      updateUndoButton();
    }

    function clearUndo() {
      undoStack = [];
      pendingPatch = null;
      updateUndoButton();
    }

    function updateUndoButton() {
      const btn = document.getElementById('undoBtn');
      if (btn) btn.disabled = undoStack.length === 0;
    }

    function undoRetouch() {
      if (isDrawingStroke) {
        isDrawingStroke = false;
        lastStrokePt = null;
        commitUndoStep();
      }
      const step = undoStack.pop();
      if (!step) return;
      if (step.undo) {
        step.undo();
        updateUndoButton();
        return;
      }
      for (const t of step.tiles) {
        workCtx.putImageData(t.data, t.x, t.y);
        syncPreview(t.x, t.y, t.x + t.data.width, t.y + t.data.height);
      }
      updateUndoButton();
      renderImage();
    }

    document.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return;
      if (e.target instanceof Element && e.target.closest('input[type="text"], textarea, [contenteditable="true"]')) return;
      if (!sourceImage || undoStack.length === 0) return;
      e.preventDefault();
      undoRetouch();
    });

    /* Quick presets: each one sets all eight sliders, so switching presets never leaves leftovers. */
    const PRESETS = {
      natural: { exposure: 4, contrast: 8, highlights: 0, shadows: 0, saturation: 0, warmth: 4, denoise: 10, sharpen: 15 },
      portra:  { exposure: 8, contrast: 14, highlights: 0, shadows: 0, saturation: 0, warmth: 22, denoise: 15, sharpen: 10 },
      mono:    { exposure: 6, contrast: 28, highlights: 0, shadows: 0, saturation: 0, warmth: 0, denoise: 20, sharpen: 25 }
    };

    function markPreset(btn) {
      markBrandStyle(null);
      activeLook = null;
      document.querySelectorAll('.preset-btn').forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    }

    function applyPreset(type, btn) {
      markPreset(btn);
      setAllSliders(PRESETS[type]);
      editedCanvas.style.filter = type === 'mono' ? 'grayscale(100%)' : 'none';
      renderImage();
    }

    function setAllSliders(values) {
      for (const id of SLIDER_IDS) document.getElementById(id).value = values?.[id] ?? 0;
    }

    function resetAdjustments() {
      setAllSliders(null);
      markPreset(null);
      editedCanvas.style.filter = 'none';
      resetZoom();
      if (sourceImage) {
        clearUndo();
        setPhoto(uploadedImage); // also undoes rotating and cropping
      }
    }

    /* Estilos de marca (sección debajo del editor) */
    const BRAND_STYLES = {
      oppein: {
        label: 'Oppein',
        sample: '/brands/oppein-cocina.jpg',
        sampleName: 'oppein_cocina.jpg',
        // Cálido, de hogar y moderno: tonos ámbar, sombras abiertas, color rico.
        sliders: { exposure: 5, contrast: 8, highlights: -14, shadows: 16, saturation: 14, warmth: 32, denoise: 5, sharpen: 15 }
      },
      alhaja: {
        label: 'Alhaja Home',
        sample: '/brands/alhaja-muestras.jpg',
        sampleName: 'alhaja_muestras.jpg',
        // Frío, luminoso y moderno: más luz, blancos limpios, color contenido.
        sliders: { exposure: 12, contrast: 16, highlights: -20, shadows: 20, saturation: -8, warmth: -20, denoise: 5, sharpen: 22 }
      },
      libre: {
        label: 'Estilo Libre',
        sample: 'https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?auto=format&fit=crop&w=1000&q=80',
        sampleName: 'canon_estilo_libre.jpg',
        // Cinematográfico: look.js mide cada foto y ajusta luz, contraste y color.
        sliders: { look: 'libre', sharpen: 8 }
      }
    };

    function markBrandStyle(btn) {
      document.querySelectorAll('.brand-card').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    }

    function applyBrandStyle(key, btn) {
      const style = BRAND_STYLES[key];
      if (!style) return;
      const apply = () => {
        markPreset(null);
        setAllSliders(style.sliders);
        activeLook = style.sliders.look || null;
        editedCanvas.style.filter = 'none';
        markBrandStyle(btn);
        renderImage();
        document.getElementById('estudio').scrollIntoView({ behavior: 'smooth' });
        notify(`${style.label}: estilo aplicado. Puedes afinarlo con los controles.`, 'success');
      };
      if (sourceImage) apply();
      else loadSamplePhoto(style.sample, style.sampleName, false, apply);
    }

    document.querySelectorAll('.brand-card').forEach(btn => {
      btn.addEventListener('click', () => applyBrandStyle(btn.dataset.brandStyle, btn));
    });

    // The «Estilo Libre» card shows its example photo graded by the real engine.
    const lookCardImage = document.getElementById('lookCardImage');
    async function gradeCardImage() {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = lookCardImage.naturalWidth;
        canvas.height = lookCardImage.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(lookCardImage, 0, 0);
        CrazyLook.render(ctx, lookCardImage, canvas.width, canvas.height);
        lookCardImage.replaceWith(canvas);
      } catch (err) { /* the untouched example stays */ }
    }
    if (lookCardImage.complete && lookCardImage.naturalWidth) gradeCardImage();
    else lookCardImage.addEventListener('load', gradeCardImage, { once: true });

    /* Style chooser: after an upload, shows the photo in every style side by side. */
    let offerStyleOnLoad = false;
    const styleChooser = document.getElementById('styleChooser');
    const STYLE_PREVIEW_EDGE = 720;
    const NEUTRAL = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0, warmth: 0, denoise: 0, sharpen: 0 };

    function renderStylePreview(canvas, sliders) {
      const scale = Math.min(1, STYLE_PREVIEW_EDGE / Math.max(previewSrc.width, previewSrc.height));
      const w = Math.max(1, Math.round(previewSrc.width * scale));
      const h = Math.max(1, Math.round(previewSrc.height * scale));
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      renderAdjusted(ctx, previewSrc, w, h, Object.assign({}, NEUTRAL, sliders), w / workCanvas.width, true);
    }

    function openStyleChooser() {
      if (!sourceImage || !styleChooser) return;
      renderStylePreview(document.getElementById('stylePreviewOppein'), BRAND_STYLES.oppein.sliders);
      renderStylePreview(document.getElementById('stylePreviewAlhaja'), BRAND_STYLES.alhaja.sliders);
      renderStylePreview(document.getElementById('stylePreviewLibre'), BRAND_STYLES.libre.sliders);
      styleChooser.classList.toggle('is-landscape', previewSrc.width > previewSrc.height);
      if (!styleChooser.open) styleChooser.showModal();
    }

    function closeStyleChooser() {
      if (styleChooser?.open) styleChooser.close();
    }

    if (styleChooser) {
      styleChooser.querySelectorAll('[data-choose-style]').forEach(btn => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.chooseStyle;
          closeStyleChooser();
          applyBrandStyle(key, document.querySelector(`.brand-card[data-brand-style="${key}"]`));
        });
      });
      document.getElementById('styleChooserSkip').addEventListener('click', () => {
        closeStyleChooser();
        setAllSliders(null);
        markPreset(null);
        editedCanvas.style.filter = 'none';
        renderImage();
        document.getElementById('estudio').scrollIntoView({ behavior: 'smooth' });
      });
      document.getElementById('styleChooserClose').addEventListener('click', closeStyleChooser);
      // Click on the dimmed backdrop closes it.
      styleChooser.addEventListener('click', (e) => { if (e.target === styleChooser) closeStyleChooser(); });
    }
    document.getElementById('openStyleChooser').addEventListener('click', openStyleChooser);

    let exporting = false;
    const readExportOptions = CrazyExport.bindControls(document.getElementById('editorExport'));
    // Renders the open photo at full resolution with every adjustment and returns it as a file blob.
    // Used by "Descargar foto" and by "Guardar en Google Drive" (drive.js).
    async function renderEditorBlob(options, factor = 1) {
      const fullW = workCanvas.width;
      const fullH = workCanvas.height;
      const fullCanvas = document.createElement('canvas');
      fullCanvas.width = fullW;
      fullCanvas.height = fullH;
      renderAdjusted(fullCanvas.getContext('2d', { willReadFrequently: true }), workCanvas, fullW, fullH, readAdjustments(), 1, true);
      const blob = await canvasToFileBlob(fullCanvas, options, factor, editedCanvas.style.filter === 'grayscale(100%)');
      fullCanvas.width = fullCanvas.height = 0; // free memory early
      return blob;
    }

    // Scales a rendered canvas by factor, adds a white background for formats without
    // transparency, and encodes it. options: { format, quality } (see export.js).
    async function canvasToFileBlob(canvas, options, factor = 1, monochrome = false) {
      const out = document.createElement('canvas');
      out.width = canvas.width * factor;
      out.height = canvas.height * factor;
      const ctx = out.getContext('2d');
      if (!CrazyExport.FORMATS[options.format].alpha) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, out.width, out.height);
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (monochrome) ctx.filter = 'grayscale(100%)';
      ctx.drawImage(canvas, 0, 0, out.width, out.height);
      try {
        return await CrazyExport.encodeCanvas(out, options);
      } finally {
        out.width = out.height = 0;
      }
    }

    async function exportPhoto() {
      if (!sourceImage) {
        notify("Primero sube un archivo RAW o fotografía, o haz clic en 'Probar con retrato'.", 'error');
        return;
      }
      if (exporting) return;

      const factor = parseInt(document.getElementById('upscaleFactor').value, 10);
      const fullW = workCanvas.width;
      const fullH = workCanvas.height;
      if (fullW * fullH * factor * factor > MAX_EXPORT_PIXELS) {
        notify('La salida supera 48 megapíxeles. Elige una escala menor.', 'error');
        return;
      }
      const options = readExportOptions();

      exporting = true;
      showLoader(true, 'Preparando tu foto…', `Aplicando los ajustes a ${fullW * factor} × ${fullH * factor} px`);
      // Let the loader paint before the heavy full-resolution render.
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));

      try {
        const blob = await renderEditorBlob(options, factor);
        const link = document.createElement('a');
        link.download = `${currentFileName}_CrazyFotos_${factor}x.${options.ext}`;
        link.href = URL.createObjectURL(blob);
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
        notify(`Foto lista (${CrazyExport.formatBytes(blob.size)}). Revisa tus descargas.`, 'success');
      } catch (err) {
        notify('No se pudo generar el archivo. Prueba con una escala menor o en otro navegador.', 'error');
      } finally {
        showLoader(false);
        exporting = false;
      }
    }

    /* In-page notices (replace the browser's alert() pop-ups). */
    function notify(message, type = 'info') {
      const region = document.getElementById('noticeRegion');
      if (!region) return;
      const item = document.createElement('div');
      item.className = `notice notice-${type}`;
      const text = document.createElement('span');
      text.textContent = message;
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'notice-close';
      close.setAttribute('aria-label', 'Cerrar aviso');
      close.textContent = '×';
      const dismiss = () => {
        item.classList.add('leaving');
        setTimeout(() => item.remove(), 200);
      };
      close.addEventListener('click', dismiss);
      item.append(text, close);
      region.append(item);
      while (region.children.length > 3) region.firstElementChild.remove();
      setTimeout(dismiss, type === 'error' ? 8000 : 4500);
    }

    let isSliding = false;
    function setComparePosition(pos) {
      const photo = editedCanvas.getBoundingClientRect();
      const stage = compareStage.getBoundingClientRect();
      pos = Math.max(0, Math.min(100, pos));
      splitHandle.style.left = `${photo.left - stage.left + photo.width * pos / 100}px`;
      originalCanvas.style.clipPath = `inset(0 ${100 - pos}% 0 0)`;
      splitHandle.setAttribute('aria-valuenow', String(Math.round(pos)));
    }
    function positionFromPointer(e) {
      const rect = editedCanvas.getBoundingClientRect();
      setComparePosition((e.clientX - rect.left) / rect.width * 100);
    }
    splitHandle.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      setComparePosition(Number(splitHandle.getAttribute('aria-valuenow')) + (e.key === 'ArrowRight' ? 5 : -5));
    });
    window.addEventListener('resize', () => {
      if (sourceImage) setComparePosition(Number(splitHandle.getAttribute('aria-valuenow')));
    });
document.querySelector('[data-cf-handler-0]')?.addEventListener('click', function(event) { document.getElementById('fileInput').click() });
document.querySelector('[data-cf-handler-1]').addEventListener('click', function(event) { setActiveTool('compare', this) });
document.querySelector('[data-cf-handler-2]').addEventListener('click', function(event) { setActiveTool('heal', this) });
document.querySelector('[data-cf-handler-3]').addEventListener('click', function(event) { setActiveTool('redeye', this) });
document.querySelector('[data-cf-handler-4]').addEventListener('click', function(event) { setActiveTool('pan', this) });
document.querySelector('[data-cf-handler-5]').addEventListener('click', function(event) { undoRetouch() });
document.querySelector('[data-cf-handler-6]').addEventListener('click', function(event) { setHealShape('brush', this) });
document.querySelector('[data-cf-handler-7]').addEventListener('click', function(event) { setHealShape('circle', this) });
document.querySelector('[data-cf-handler-8]').addEventListener('input', function(event) { updateBrushSize(this.value) });
document.querySelector('[data-cf-handler-9]').addEventListener('click', function(event) { updateBrushSize(10) });
document.querySelector('[data-cf-handler-10]').addEventListener('click', function(event) { updateBrushSize(24) });
document.querySelector('[data-cf-handler-11]').addEventListener('click', function(event) { updateBrushSize(48) });
document.querySelector('[data-cf-handler-12]').addEventListener('click', function(event) { changeZoom(-0.25) });
document.querySelector('[data-cf-handler-13]').addEventListener('click', function(event) { changeZoom(0.25) });
document.querySelector('[data-cf-handler-14]').addEventListener('click', function(event) { resetZoom() });
document.querySelector('[data-cf-handler-15]').addEventListener('click', function(event) { document.getElementById('fileInput').click() });
document.querySelector('[data-cf-handler-16]').addEventListener('click', function(event) { loadSamplePhoto('https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=1000&q=80', 'retrato_estudio_01.jpg', false) });
document.querySelector('[data-cf-handler-17]').addEventListener('click', function(event) { applyPreset('natural', this) });
document.querySelector('[data-cf-handler-18]').addEventListener('click', function(event) { applyPreset('portra', this) });
document.querySelector('[data-cf-handler-19]').addEventListener('click', function(event) { applyPreset('mono', this) });
document.querySelector('[data-cf-handler-20]').addEventListener('input', function(event) { scheduleRender() });
document.querySelector('[data-cf-handler-21]').addEventListener('input', function(event) { scheduleRender() });
document.querySelector('[data-cf-handler-22]').addEventListener('input', function(event) { scheduleRender() });
document.querySelector('[data-cf-handler-23]').addEventListener('input', function(event) { scheduleRender() });
document.querySelector('[data-cf-handler-24]').addEventListener('input', function(event) { scheduleRender() });
document.querySelector('[data-cf-handler-25]').addEventListener('input', function(event) { scheduleRender() });
document.querySelector('[data-cf-handler-26]').addEventListener('input', function(event) { scheduleRender() });
document.querySelector('[data-cf-handler-27]').addEventListener('input', function(event) { scheduleRender() });
document.querySelector('[data-cf-handler-28]').addEventListener('change', function(event) { updateResolutionLabel() });
document.querySelector('[data-cf-handler-29]').addEventListener('click', function(event) { resetAdjustments() });
document.querySelector('[data-cf-handler-30]').addEventListener('click', function(event) { exportPhoto() });
document.querySelector('[data-cf-handler-31]').addEventListener('click', function(event) { document.getElementById('fileInput').click() });
document.querySelector('[data-cf-handler-32]').addEventListener('click', function(event) { loadSamplePhoto('https://images.unsplash.com/photo-1509316785289-025f5b846b35?auto=format&fit=crop&w=1100&q=80', 'monolitos_01.jpg', false) });
document.querySelector('[data-cf-handler-33]').addEventListener('click', function(event) { loadSamplePhoto('https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=1000&q=80', 'retrato_piel_02.jpg', false) });
document.querySelector('[data-cf-handler-34]').addEventListener('click', function(event) { loadSamplePhoto('https://images.unsplash.com/photo-1473580044384-7ba9967e16a0?auto=format&fit=crop&w=1000&q=80', 'sahara_luz_03.jpg', false) });
document.querySelector('[data-cf-handler-35]').addEventListener('click', function(event) { loadSamplePhoto('https://images.unsplash.com/photo-1518709268805-4e9042af9f23?auto=format&fit=crop&w=1000&q=80', 'contraluz_nocturno_04.jpg', false) });
document.querySelector('[data-cf-handler-36]').addEventListener('click', function(event) { loadSamplePhoto('https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?auto=format&fit=crop&w=1000&q=80', 'canon_rojo_05.jpg', false) });

// Projects are stored only in this browser's IndexedDB. No image leaves the device.
const PROJECT_DB = 'CrazyFotosStudio';
const PROJECT_SLIDERS = ['exposure', 'contrast', 'highlights', 'shadows', 'saturation', 'warmth', 'denoise', 'sharpen'];
const projectsList = document.getElementById('projectsList');
const projectsStatus = document.getElementById('projectsStatus');
const saveProjectButton = document.getElementById('saveProject');

function projectMessage(message, error = false) {
  projectsStatus.textContent = message;
  projectsStatus.dataset.error = String(error);
}

function openProjectDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB no está disponible en este navegador.'));
    const request = indexedDB.open(PROJECT_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('projects', { keyPath: 'id' });
      db.createObjectStore('projectInfo', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Cierra otras pestañas de CrazyFotos e inténtalo otra vez.'));
  });
}

async function projectOperation(stores, mode, action) {
  const db = await openProjectDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let result;
      try { result = action(tx, value => { result = value; }); }
      catch (error) { tx.abort(); reject(error); return; }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error('Falló el almacenamiento local.'));
      tx.onabort = () => reject(tx.error || new Error('Se canceló el guardado local.'));
    });
  } finally { db.close(); }
}

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    try { canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('No se pudo preparar la imagen.')), 'image/png'); }
    catch (error) { reject(error); }
  });
}

function projectError(error) {
  if (error?.name === 'QuotaExceededError') return 'El espacio de este navegador está lleno. Borra un proyecto o descarga tu foto antes de continuar.';
  return error?.message || 'No se pudo acceder al almacenamiento del navegador.';
}

async function refreshProjects() {
  const records = await projectOperation(['projectInfo'], 'readonly', (tx, setResult) => {
    tx.objectStore('projectInfo').getAll().onsuccess = event => setResult(event.target.result);
  });
  records.sort((a, b) => b.savedAt - a.savedAt);
  projectsList.replaceChildren();
  if (!records.length) {
    const empty = document.createElement('p');
    empty.className = 'project-empty';
    empty.textContent = 'Todavía no hay proyectos guardados.';
    projectsList.append(empty);
  }
  for (const item of records) {
    const row = document.createElement('div'); row.className = 'project-row';
    const details = document.createElement('div'); details.className = 'project-details';
    const name = document.createElement('strong'); name.textContent = item.name;
    const date = document.createElement('small');
    date.textContent = `${new Date(item.savedAt).toLocaleString('es-DO')} · ${(item.bytes / 1024 / 1024).toFixed(1)} MB`;
    details.append(name, date);
    const actions = document.createElement('div'); actions.className = 'project-actions';
    const open = document.createElement('button'); open.type = 'button'; open.textContent = 'Abrir';
    open.addEventListener('click', () => restoreProject(item.id));
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Borrar';
    remove.setAttribute('aria-label', `Borrar ${item.name}`);
    remove.addEventListener('click', () => deleteProject(item.id, item.name));
    actions.append(open, remove); row.append(details, actions); projectsList.append(row);
  }
  if (navigator.storage?.estimate) {
    const { usage, quota } = await navigator.storage.estimate();
    if (quota) projectMessage(`Espacio usado por este sitio: ${((usage || 0) / 1024 / 1024).toFixed(1)} MB de aproximadamente ${(quota / 1024 / 1024).toFixed(0)} MB.`);
  }
}

async function saveProject() {
  if (!sourceImage) { projectMessage('Abre una foto antes de guardar el proyecto.', true); return; }
  saveProjectButton.disabled = true;
  projectMessage('Guardando el proyecto en este dispositivo…');
  try {
    const original = await canvasBlob(fullResolutionOriginal());
    const retouched = workDirty;
    const work = retouched ? await canvasBlob(workCanvas) : null;
    const id = activeProjectId || (crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`);
    const name = document.getElementById('fileNameBadge').textContent || currentFileName;
    const savedAt = Date.now();
    const record = {
      id, name, fileName: currentFileName, savedAt, original, work,
      sliders: Object.fromEntries(PROJECT_SLIDERS.map(key => [key, Number(document.getElementById(key).value)])),
      look: activeLook,
      monochrome: editedCanvas.style.filter === 'grayscale(100%)',
      rawPreview: formatTag.classList.contains('visible'),
      rawBadge: formatTag.textContent,
      rawBanner: rawModeBanner.textContent
    };
    const info = { id, name, savedAt, bytes: original.size + (work?.size || 0) };
    await projectOperation(['projects', 'projectInfo'], 'readwrite', tx => {
      tx.objectStore('projects').put(record);
      tx.objectStore('projectInfo').put(info);
    });
    activeProjectId = id;
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    await refreshProjects();
    projectMessage(`Proyecto guardado: ${name}. Solo está disponible en este dispositivo.`);
  } catch (error) { projectMessage(projectError(error), true); }
  finally { saveProjectButton.disabled = false; }
}

// The visible "original" canvas is a preview; projects keep the photo at full resolution.
function fullResolutionOriginal() {
  const canvas = document.createElement("canvas");
  canvas.width = workCanvas.width;
  canvas.height = workCanvas.height;
  canvas.getContext("2d").drawImage(sourceImage, 0, 0);
  return canvas;
}

function imageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('No se pudo abrir la imagen guardada.')); };
    img.src = url;
  });
}

async function restoreProject(id) {
  offerStyleOnLoad = false;
  projectMessage('Abriendo el proyecto…');
  try {
    const record = await projectOperation(['projects'], 'readonly', (tx, setResult) => {
      tx.objectStore('projects').get(id).onsuccess = event => setResult(event.target.result);
    });
    if (!record) throw new Error('Este proyecto ya no está disponible.');
    const original = await imageFromBlob(record.original);
    const retouched = record.work ? await imageFromBlob(record.work) : null;
    initCanvases(original, { isRaw: record.rawPreview, badgeText: record.rawBadge, bannerText: record.rawBanner });
    if (retouched) {
      workCtx.clearRect(0, 0, workCanvas.width, workCanvas.height);
      workCtx.drawImage(retouched, 0, 0);
      syncPreview();
      workDirty = true;
    }
    for (const key of PROJECT_SLIDERS) document.getElementById(key).value = record.sliders?.[key] ?? 0;
    markPreset(null);
    activeLook = record.look || null;
    if (activeLook) markBrandStyle(document.querySelector(`.brand-card[data-brand-style="${activeLook}"]`));
    editedCanvas.style.filter = record.monochrome ? 'grayscale(100%)' : 'none';
    currentFileName = record.fileName;
    document.getElementById('fileNameBadge').textContent = record.name;
    activeProjectId = record.id;
    renderImage();
    document.getElementById('estudio').scrollIntoView({ behavior: 'smooth' });
    projectMessage(`Proyecto abierto: ${record.name}.`);
  } catch (error) { projectMessage(projectError(error), true); }
}

async function deleteProject(id, name) {
  if (!confirm(`¿Borrar el proyecto «${name}» de este dispositivo? Esta acción no se puede deshacer.`)) return;
  try {
    await projectOperation(['projects', 'projectInfo'], 'readwrite', tx => {
      tx.objectStore('projects').delete(id);
      tx.objectStore('projectInfo').delete(id);
    });
    if (activeProjectId === id) activeProjectId = null;
    await refreshProjects();
    projectMessage(`Proyecto borrado: ${name}.`);
  } catch (error) { projectMessage(projectError(error), true); }
}

saveProjectButton.addEventListener('click', saveProject);
refreshProjects().catch(error => projectMessage(projectError(error), true));

// Initial tool state: "Comparar" active and the brush reticle sized to match the slider.
updateBrushSize(brushSizePx);
setActiveTool('compare', document.getElementById('toolCompare'));
updateUndoButton();
