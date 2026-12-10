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

    let sourceImage = null;
    let currentFileName = 'crazyfotos_revelado';
    let activeProjectId = null;
    let activeTool = 'compare'; // 'compare' | 'heal' | 'redeye' | 'pan'
    let healShape = 'brush'; // 'brush' | 'circle'
    let brushSizePx = 22;
    let undoStack = [];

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
        alert('Formato no compatible. Usa JPG, PNG, WebP o un RAW con vista previa integrada.');
        return;
      }
      if (isRaw && file.size > MAX_RAW_BYTES) {
        alert('El archivo RAW supera los 100 MB permitidos en el navegador.');
        return;
      }
      if (!isRaw && file.size > MAX_STANDARD_BYTES) {
        alert('La imagen supera los 100 MB. Usa un archivo más pequeño.');
        return;
      }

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
        alert('No se pudo abrir la imagen. Comprueba que sea un JPG, PNG o WebP válido.');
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
        const jpegCandidates = extractEmbeddedJpegs(bytes);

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
        alert(`No se encontró una vista previa compatible dentro de este archivo .${extLabel.toLowerCase()}.`);
      } catch (err) {
        showLoader(false);
        alert('Ocurrió un error al leer el archivo RAW.');
      }
    }

    function tryLoadImageFromUrl(url) {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
      });
    }

    function extractEmbeddedJpegs(bytes) {
      const results = [];
      const len = bytes.length;
      let i = 0;

      while (i < len - 4) {
        if (bytes[i] === 0xFF && bytes[i + 1] === 0xD8 && bytes[i + 2] === 0xFF) {
          const marker = bytes[i + 3];
          if (marker === 0xE0 || marker === 0xE1 || marker === 0xE2 || marker === 0xDB || marker === 0xC0 || marker === 0xC4 || marker === 0xFE) {
            const start = i;
            let j = i + 4;
            let foundEnd = -1;

            while (j < len - 1) {
              if (bytes[j] !== 0xFF) { j++; continue; }
              const segMarker = bytes[j + 1];
              if (segMarker === 0x00 || (segMarker >= 0xD0 && segMarker <= 0xD7)) { j += 2; continue; }
              if (segMarker === 0xD9) { foundEnd = j + 2; break; }
              if (segMarker === 0xDA) {
                j += 2;
                while (j < len - 1) {
                  if (bytes[j] === 0xFF && bytes[j + 1] === 0xD9) { foundEnd = j + 2; break; }
                  j++;
                }
                break;
              }
              if (j + 3 < len) {
                const segLen = (bytes[j + 2] << 8) | bytes[j + 3];
                if (segLen >= 2 && j + 2 + segLen <= len) { j += 2 + segLen; continue; }
              }
              j++;
            }

            if (foundEnd > start && (foundEnd - start) > 15_000) {
              results.push(bytes.subarray(start, foundEnd));
              i = foundEnd;
              continue;
            }
          }
        }
        i++;
      }
      return results;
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

    function loadSamplePhoto(url, label, isRawSample = false) {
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
      };
      img.onerror = () => alert('La muestra no pudo cargarse. Comprueba tu conexión.');
      img.src = url;
    }

    function initCanvases(img, options = {}) {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;

      if (w * h > MAX_PIXELS) {
        alert('Esta imagen supera 48 megapíxeles. Para conservar toda la resolución hace falta procesarla en un servidor.');
        return;
      }

      sourceImage = img;
      activeProjectId = null;
      undoStack = [];
      dropEmpty.style.display = 'none';
      compareStage.classList.add('active');
      resetZoom();

      if (options.isRaw) {
        formatTag.textContent = options.badgeText || 'RAW';
        formatTag.classList.add('visible');
        rawModeBanner.textContent = options.bannerText || `Vista previa RAW · ${w}×${h} px`;
        rawModeBanner.classList.add('visible');
      } else {
        formatTag.classList.remove('visible');
        rawModeBanner.classList.remove('visible');
      }

      originalCanvas.width = w;
      originalCanvas.height = h;
      editedCanvas.width = w;
      editedCanvas.height = h;
      workCanvas.width = w;
      workCanvas.height = h;

      originalCanvas.getContext('2d').drawImage(img, 0, 0);
      workCtx.drawImage(img, 0, 0);
      saveUndoState();

      updateResolutionLabel();
      renderImage();
      requestAnimationFrame(() => setComparePosition(50));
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
      if (!sourceImage) return;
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
    /* Tool Switching (Comparar / Retocar manchas / Ojos Rojos / Mover) */
    function setActiveTool(tool, btn) {
      if (isDrawingStroke) {
        isDrawingStroke = false;
        lastStrokePt = null;
        saveUndoState();
        renderImage();
      }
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
      const rect = editedCanvas.getBoundingClientRect();
      const scaleX = editedCanvas.width / rect.width;
      const scaleY = editedCanvas.height / rect.height;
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
      if (!sourceImage) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      compareStage.setPointerCapture(e.pointerId);

      // Two-finger pinch-to-zoom & pan takes priority in any tool mode
      if (activePointers.size === 2) {
        if (isDrawingStroke) {
          isDrawingStroke = false;
          lastStrokePt = null;
          saveUndoState();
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
        saveUndoState();
        renderImage();
        return;
      }

      if (activeTool === 'heal') {
        if (healShape === 'circle') {
          applyMagicHeal(pt.x, pt.y, pt.radius);
          saveUndoState();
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
        saveUndoState();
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

      // Read only the local bounding box for fast, lightweight performance
      const imgData = workCtx.getImageData(x0, y0, bw, bh);
      const data = imgData.data;

      let avgR = 0, avgG = 0, avgB = 0, count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const dist = Math.hypot(x - cx, y - cy);
          if (dist >= r && dist <= outerR) {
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

      for (let y = Math.max(y0, cy - r); y < Math.min(y1, cy + r); y++) {
        for (let x = Math.max(x0, cx - r); x < Math.min(x1, cx + r); x++) {
          const dist = Math.hypot(x - cx, y - cy);
          if (dist <= r) {
            const falloff = Math.pow(1 - dist / r, 1.55);
            const idx = ((y - y0) * bw + (x - x0)) * 4;
            const grain = (Math.random() - 0.5) * 5;
            data[idx] = Math.min(255, Math.max(0, data[idx] * (1 - falloff) + (avgR + grain) * falloff));
            data[idx + 1] = Math.min(255, Math.max(0, data[idx + 1] * (1 - falloff) + (avgG + grain) * falloff));
            data[idx + 2] = Math.min(255, Math.max(0, data[idx + 2] * (1 - falloff) + (avgB + grain) * falloff));
          }
        }
      }

      workCtx.putImageData(imgData, x0, y0);
    }

    function applyRedEyeFix(cx, cy, r) {
      const w = workCanvas.width;
      const h = workCanvas.height;
      const x0 = Math.max(0, cx - r);
      const y0 = Math.max(0, cy - r);
      const bw = Math.min(w, cx + r) - x0;
      const bh = Math.min(h, cy + r) - y0;
      if (bw <= 0 || bh <= 0) return;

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
    }
    function scheduleRender() {
      if (renderScheduled) return;
      renderScheduled = true;
      requestAnimationFrame(() => {
        renderScheduled = false;
        renderImage();
      });
    }

    function renderImage() {
      if (!sourceImage) return;

      const exp = parseInt(document.getElementById('exposure').value, 10);
      const con = parseInt(document.getElementById('contrast').value, 10);
      const warm = parseInt(document.getElementById('warmth').value, 10);
      const highlights = parseInt(document.getElementById('highlights').value, 10);
      const shadows = parseInt(document.getElementById('shadows').value, 10);
      const saturation = parseInt(document.getElementById('saturation').value, 10);
      const denoise = parseInt(document.getElementById('denoise').value, 10);
      const sharpen = parseInt(document.getElementById('sharpen').value, 10);

      document.getElementById('valExposure').textContent = exp > 0 ? `+${exp}` : exp;
      document.getElementById('valContrast').textContent = con > 0 ? `+${con}` : con;
      document.getElementById('valWarmth').textContent = warm > 0 ? `+${warm}` : warm;
      document.getElementById('valHighlights').textContent = highlights > 0 ? `+${highlights}` : highlights;
      document.getElementById('valShadows').textContent = shadows > 0 ? `+${shadows}` : shadows;
      document.getElementById('valSaturation').textContent = saturation > 0 ? `+${saturation}` : saturation;
      document.getElementById('valDenoise').textContent = `${denoise}%`;
      document.getElementById('valSharpen').textContent = `${sharpen}%`;

      const brightnessVal = 100 + exp;
      const contrastVal = 100 + con + Math.round(sharpen * 0.14);
      const sepiaVal = warm > 0 ? warm * 0.45 : 0;
      const hueVal = warm < 0 ? warm * 0.4 : 0;
      const blurPx = denoise > 0 ? (denoise / 100) * 1.15 : 0;

      editCtx.clearRect(0, 0, editedCanvas.width, editedCanvas.height);
      editCtx.filter = `brightness(${brightnessVal}%) contrast(${contrastVal}%) saturate(${100 + saturation}%) sepia(${sepiaVal}%) hue-rotate(${hueVal}deg) blur(${blurPx.toFixed(2)}px)`;
      editCtx.drawImage(workCanvas, 0, 0);
      editCtx.filter = 'none';

      if (highlights || shadows) {
        const pixels = editCtx.getImageData(0, 0, editedCanvas.width, editedCanvas.height);
        const d = pixels.data;
        for (let i = 0; i < d.length; i += 4) {
          const lum = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
          const shadowWeight = Math.pow(1 - lum, 2);
          const highlightWeight = Math.pow(lum, 2);
          const shift = (shadows * shadowWeight + highlights * highlightWeight) * 0.55;
          d[i] += shift;
          d[i + 1] += shift;
          d[i + 2] += shift;
        }
        editCtx.putImageData(pixels, 0, 0);
      }

      if (sharpen > 0 && !isDrawingStroke) {
        applySharpenPass(editCtx, editedCanvas.width, editedCanvas.height, sharpen / 100);
      }
    }

    function applySharpenPass(ctx, w, h, amount) {
      const imgData = ctx.getImageData(0, 0, w, h);
      const src = new Uint8ClampedArray(imgData.data);
      const dst = imgData.data;
      const strength = amount * 0.65;

      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = (y * w + x) * 4;
          for (let c = 0; c < 3; c++) {
            const center = src[i + c] * 5;
            const neighbors = src[i - 4 + c] + src[i + 4 + c] + src[i - w * 4 + c] + src[i + w * 4 + c];
            const sharpVal = center - neighbors;
            dst[i + c] = Math.min(255, Math.max(0, src[i + c] * (1 - strength) + sharpVal * strength));
          }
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

    function saveUndoState() {
      if (undoStack.length >= 4) undoStack.shift();
      undoStack.push(workCtx.getImageData(0, 0, workCanvas.width, workCanvas.height));
    }

    function undoRetouch() {
      if (undoStack.length <= 1) return;
      undoStack.pop();
      workCtx.putImageData(undoStack[undoStack.length - 1], 0, 0);
      renderImage();
    }

    function applyPreset(type, btn) {
      document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (type === 'natural') setSliders(4, 8, 4, 10, 15);
      else if (type === 'portra') setSliders(8, 14, 22, 15, 10);
      else if (type === 'mono') {
        setSliders(6, 28, 0, 20, 25);
        editedCanvas.style.filter = 'grayscale(100%)';
        renderImage();
        return;
      }
      editedCanvas.style.filter = 'none';
      renderImage();
    }

    function setSliders(e, c, w, d, s) {
      document.getElementById('exposure').value = e;
      document.getElementById('contrast').value = c;
      document.getElementById('warmth').value = w;
      document.getElementById('denoise').value = d;
      document.getElementById('sharpen').value = s;
    }

    function resetAdjustments() {
      setSliders(0, 0, 0, 0, 0);
      ['highlights', 'shadows', 'saturation'].forEach(id => document.getElementById(id).value = 0);
      editedCanvas.style.filter = 'none';
      resetZoom();
      if (sourceImage) {
        workCtx.drawImage(sourceImage, 0, 0);
        undoStack = [];
        saveUndoState();
        renderImage();
      }
    }

    function exportPhoto() {
      if (!sourceImage) {
        alert("Primero sube un archivo RAW o fotografía, o haz clic en 'Probar con retrato'.");
        return;
      }

      const factor = parseInt(document.getElementById('upscaleFactor').value, 10);
      if (editedCanvas.width * editedCanvas.height * factor * factor > MAX_EXPORT_PIXELS) {
        alert('La salida supera 48 megapíxeles. Elige una escala menor.');
        return;
      }
      const format = document.getElementById('exportFormat').value;
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = editedCanvas.width * factor;
      exportCanvas.height = editedCanvas.height * factor;

      const eCtx = exportCanvas.getContext('2d');
      if (format === 'image/jpeg') {
        eCtx.fillStyle = '#ffffff';
        eCtx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
      }
      eCtx.imageSmoothingEnabled = true;
      eCtx.imageSmoothingQuality = 'high';
      if (editedCanvas.style.filter === 'grayscale(100%)') {
        eCtx.filter = 'grayscale(100%)';
      }
      eCtx.drawImage(editedCanvas, 0, 0, exportCanvas.width, exportCanvas.height);

      exportCanvas.toBlob((blob) => {
        if (!blob) { alert('No se pudo generar el archivo.'); return; }
        const link = document.createElement('a');
        link.download = `${currentFileName}_CrazyFotos_${factor}x.${format === 'image/jpeg' ? 'jpg' : 'png'}`;
        link.href = URL.createObjectURL(blob);
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
      }, format, 0.92);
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
document.querySelector('[data-cf-handler-0]').addEventListener('click', function(event) { document.getElementById('fileInput').click() });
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
    const original = await canvasBlob(originalCanvas);
    const retouched = undoStack.length > 1;
    const work = retouched ? await canvasBlob(workCanvas) : null;
    const id = activeProjectId || (crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`);
    const name = document.getElementById('fileNameBadge').textContent || currentFileName;
    const savedAt = Date.now();
    const record = {
      id, name, fileName: currentFileName, savedAt, original, work,
      sliders: Object.fromEntries(PROJECT_SLIDERS.map(key => [key, Number(document.getElementById(key).value)])),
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
      saveUndoState();
    }
    for (const key of PROJECT_SLIDERS) document.getElementById(key).value = record.sliders?.[key] ?? 0;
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
