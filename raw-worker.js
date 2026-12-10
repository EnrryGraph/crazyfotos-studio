// CrazyFotos Studio · RAW preview finder.
// Runs off the main thread: scans a RAW file for embedded JPEG previews and
// returns their byte ranges [start, end], so the page never freezes on big files.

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
          results.push([start, foundEnd]);
          i = foundEnd;
          continue;
        }
      }
    }
    i++;
  }
  return results;
}

self.onmessage = (e) => {
  try {
    self.postMessage(extractEmbeddedJpegs(new Uint8Array(e.data)));
  } catch (err) {
    self.postMessage([]);
  }
};
