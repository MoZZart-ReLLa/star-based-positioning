(() => {
  'use strict';

  // Rein lokale Heuristik ohne externe Dienste oder Modelle:
  // Ein Sternenhimmel ist dunkel und enthaelt mehrere kleine, helle Punkte.
  const ANALYSIS_MAX_SIZE = 96;
  const MIN_STAR_COMPONENTS = 8;
  const MIN_UNCERTAIN_STAR_COMPONENTS = 4;
  const MAX_STAR_COMPONENT_PIXELS = 12;
  const MIN_STAR_PEAK_MARGIN = 20;
  const CHECK_TIMEOUT_MS = 5000;

  function luminanceAt(pixels, offset) {
    return 0.2126 * pixels[offset] + 0.7152 * pixels[offset + 1] + 0.0722 * pixels[offset + 2];
  }

  function medianOf(values) {
    if (values.length === 0) return 0;
    const sorted = Array.from(values).sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 === 0
      ? (sorted[middle - 1] + sorted[middle]) / 2
      : sorted[middle];
  }

  function analyzePixels(pixels, width, height) {
    const count = width * height;
    if (!pixels || pixels.length < count * 4 || count <= 0) {
      throw new Error('Ungültige Bilddaten für die Sternprüfung');
    }

    const luminance = new Float64Array(count);
    let luminanceSum = 0;
    for (let index = 0; index < count; index += 1) {
      const value = luminanceAt(pixels, index * 4);
      luminance[index] = value;
      luminanceSum += value;
    }
    const meanLuminance = luminanceSum / count;
    const medianLuminance = medianOf(luminance);
    const deviations = new Float64Array(count);
    for (let index = 0; index < count; index += 1) {
      deviations[index] = Math.abs(luminance[index] - medianLuminance);
    }
    const mad = medianOf(deviations);
    const threshold = Math.max(70, medianLuminance + Math.max(30, 6 * mad));

    const mask = new Uint8Array(count);
    const visited = new Uint8Array(count);
    let brightCount = 0;
    let darkCount = 0;
    for (let index = 0; index < count; index += 1) {
      if (luminance[index] >= threshold) {
        mask[index] = 1;
        brightCount += 1;
      }
      if (luminance[index] < 80) darkCount += 1;
    }

    let componentCount = 0;
    let starComponents = 0;
    let largeBrightComponents = 0;
    const stack = [];
    for (let start = 0; start < count; start += 1) {
      if (!mask[start] || visited[start]) continue;
      visited[start] = 1;
      stack.length = 0;
      stack.push(start);
      let size = 0;
      let peak = 0;
      while (stack.length > 0) {
        const index = stack.pop();
        const x = index % width;
        const y = Math.floor(index / width);
        size += 1;
        peak = Math.max(peak, luminance[index]);
        if (x > 0 && mask[index - 1] && !visited[index - 1]) {
          visited[index - 1] = 1;
          stack.push(index - 1);
        }
        if (x + 1 < width && mask[index + 1] && !visited[index + 1]) {
          visited[index + 1] = 1;
          stack.push(index + 1);
        }
        if (y > 0 && mask[index - width] && !visited[index - width]) {
          visited[index - width] = 1;
          stack.push(index - width);
        }
        if (y + 1 < height && mask[index + width] && !visited[index + width]) {
          visited[index + width] = 1;
          stack.push(index + width);
        }
      }
      componentCount += 1;
      if (size <= MAX_STAR_COMPONENT_PIXELS && peak >= threshold + MIN_STAR_PEAK_MARGIN) {
        starComponents += 1;
      } else if (size > MAX_STAR_COMPONENT_PIXELS) {
        largeBrightComponents += 1;
      }
    }

    const brightPixelRatio = brightCount / count;
    const darkPixelRatio = darkCount / count;
    const darkSky = medianLuminance <= 110 && darkPixelRatio >= 0.35;
    let status = 'no-sky';
    if (darkSky && starComponents >= MIN_STAR_COMPONENTS) {
      // Groessere helle Flaechen (z. B. der Mond) werten ein Sternenbild nicht
      // als ungueltig, machen die Einordnung aber unsicher.
      status = largeBrightComponents > 0 ? 'uncertain' : 'sky';
    } else if (darkSky && starComponents >= MIN_UNCERTAIN_STAR_COMPONENTS) {
      status = 'uncertain';
    }

    return {
      status: status,
      starComponents: starComponents,
      componentCount: componentCount,
      largeBrightComponents: largeBrightComponents,
      medianLuminance: medianLuminance,
      meanLuminance: meanLuminance,
      threshold: threshold,
      brightPixelRatio: brightPixelRatio,
      darkPixelRatio: darkPixelRatio,
      width: width,
      height: height,
    };
  }

  function analyzeImageData(imageData) {
    if (!imageData || typeof imageData.width !== 'number' || typeof imageData.height !== 'number') {
      throw new Error('Ungültige ImageData für die Sternprüfung');
    }
    return analyzePixels(imageData.data, imageData.width, imageData.height);
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Bild konnte nicht für die Sternprüfung geladen werden'));
      image.src = src;
    });
  }

  async function checkDataUrl(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl) {
      throw new Error('Kein Bild für die Sternprüfung vorhanden');
    }
    let timeoutId = null;
    const timeout = new Promise((resolve, reject) => {
      timeoutId = setTimeout(() => reject(new Error('Zeitüberschreitung bei der Sternprüfung')), CHECK_TIMEOUT_MS);
    });
    let image;
    try {
      image = await Promise.race([loadImage(dataUrl), timeout]);
    } finally {
      clearTimeout(timeoutId);
    }
    const sourceWidth = image.naturalWidth || image.width;
    const sourceHeight = image.naturalHeight || image.height;
    if (!sourceWidth || !sourceHeight) throw new Error('Bild hat keine auswertbare Größe');
    const scale = Math.min(1, ANALYSIS_MAX_SIZE / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas für die Sternprüfung ist nicht verfügbar');
    context.drawImage(image, 0, 0, width, height);
    const info = analyzeImageData(context.getImageData(0, 0, width, height));
    info.checkedAt = Date.now();
    info.sourceWidth = sourceWidth;
    info.sourceHeight = sourceHeight;
    return info;
  }

  window.PositionSkyCheck = {
    ANALYSIS_MAX_SIZE: ANALYSIS_MAX_SIZE,
    MIN_STAR_COMPONENTS: MIN_STAR_COMPONENTS,
    analyzePixels: analyzePixels,
    analyzeImageData: analyzeImageData,
    checkDataUrl: checkDataUrl,
  };
})();
