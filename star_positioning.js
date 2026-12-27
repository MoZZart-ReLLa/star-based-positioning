(() => {
  'use strict';

  const CAMERA_ICON =
    '<svg class="camera-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<path d="M4 7h3l1.5-2h7L17 7h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z" ' +
        'stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>' +
      '<circle cx="12" cy="13" r="4" stroke="currentColor" stroke-width="1.7"/>' +
    '</svg>';

  let activeRequest = 0;
  let stream = null;
  let overlay = null;
  let video = null;
  let returnFocus = null;
  let previousBodyOverflow = null;
  let captures = [];

  function stopMediaStream(mediaStream) {
    if (!mediaStream) return;
    mediaStream.getTracks().forEach((track) => track.stop());
  }

  function stopStream() {
    stopMediaStream(stream);
    stream = null;
    if (video) video.srcObject = null;
  }

  function setStatus(text) {
    const status = document.getElementById('camera-status');
    if (status) status.textContent = text;
  }

  function clearError() {
    const error = document.getElementById('camera-error');
    if (error) {
      error.textContent = '';
      error.hidden = true;
    }
  }

  function showError(text) {
    const error = document.getElementById('camera-error');
    if (error) {
      error.textContent = text;
      error.hidden = false;
    }
  }

  function errorMessage(error) {
    switch (error && error.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Kamerazugriff wurde verweigert. Bitte erlaube die Kamera in den Browser-Einstellungen.';
      case 'NotFoundError':
      case 'OverconstrainedError':
        return 'Es wurde keine passende Kamera gefunden.';
      case 'NotReadableError':
      case 'AbortError':
        return 'Die Kamera konnte nicht gestartet werden. Möglicherweise verwendet eine andere App sie gerade.';
      case 'NotSupportedError':
        return 'Kamera wird von diesem Browser nicht unterstützt. Öffne die App über HTTPS oder localhost.';
      default:
        return 'Die Kamera konnte nicht geöffnet werden. Bitte versuche es erneut.';
    }
  }

  function closeCamera() {
    // Ein später eintreffender Stream einer abgebrochenen Anfrage wird verworfen.
    activeRequest += 1;
    stopStream();
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
    video = null;
    if (previousBodyOverflow !== null) {
      document.body.style.overflow = previousBodyOverflow;
      previousBodyOverflow = null;
    }
    if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
    returnFocus = null;
  }

  function prepareStreamUi() {
    clearError();
    video.hidden = false;

    const capture = document.getElementById('camera-capture');
    capture.hidden = false;
    capture.disabled = true;
    const retry = document.getElementById('camera-retake');
    retry.hidden = true;
    retry.textContent = 'Neues Bild';
    setStatus('Kamera wird geöffnet …');
  }

  function handleStreamFailure(error, request) {
    if (request !== activeRequest) return;
    stopStream();
    const capture = document.getElementById('camera-capture');
    if (capture) {
      capture.disabled = true;
      capture.hidden = true;
    }
    const retry = document.getElementById('camera-retake');
    if (retry) {
      retry.hidden = false;
      retry.textContent = 'Erneut versuchen';
    }
    setStatus('Kamera nicht verfügbar.');
    showError(errorMessage(error));
  }

  function handleStream(nextStream, request) {
    if (request !== activeRequest || !overlay || !video) {
      stopMediaStream(nextStream);
      return;
    }

    stream = nextStream;
    const currentVideo = video;
    currentVideo.addEventListener('loadeddata', () => {
      if (request !== activeRequest || video !== currentVideo || !currentVideo.videoWidth) return;
      const capture = document.getElementById('camera-capture');
      if (capture) capture.disabled = false;
      setStatus('Kamera bereit. Richte sie auf den Sternhimmel und löse aus.');
    }, { once: true });

    currentVideo.srcObject = stream;
    const playResult = currentVideo.play();
    if (playResult && typeof playResult.catch === 'function') {
      playResult.catch((error) => handleStreamFailure(error, request));
    }

    const track = stream.getVideoTracks()[0];
    if (track) {
      track.addEventListener('ended', () => {
        if (request === activeRequest && stream === nextStream) {
          handleStreamFailure({ name: 'NotReadableError' }, request);
        }
      });
    }
  }

  function requestCamera() {
    const request = ++activeRequest;
    stopStream();
    if (!overlay || !video) return;
    prepareStreamUi();

    if (!window.isSecureContext || !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function') {
      handleStreamFailure({ name: 'NotSupportedError' }, request);
      return;
    }

    // Direkter Aufruf im Klick-Handler: Der Browser fragt eine fehlende
    // Berechtigung automatisch ab. Kein vorausgehendes await auf iOS nötig.
    let pendingStream;
    try {
      pendingStream = navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });
    } catch (error) {
      handleStreamFailure(error, request);
      return;
    }

    pendingStream
      .then((nextStream) => handleStream(nextStream, request))
      .catch((error) => handleStreamFailure(error, request));
  }

  function showCaptureFeedback(button) {
    // Klasse neu setzen, damit auch schnelle Folgeaufnahmen die Animation erneut starten.
    button.classList.remove('is-capturing');
    void button.offsetWidth;
    button.classList.add('is-capturing');
  }

  function captureCounterText() {
    const count = captures.length;
    return count === 1 ? '1 Bild' : String(count) + ' Bilder';
  }

  function updateCaptureCounter() {
    const counter = document.getElementById('camera-counter');
    if (counter) counter.textContent = captureCounterText();
  }

  function captureImage() {
    clearError();
    if (!stream || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      showError('Das Kamerabild ist noch nicht bereit. Bitte warte einen Moment und versuche es erneut.');
      return;
    }

    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas ist nicht verfügbar');
      context.drawImage(video, 0, 0, canvas.width, canvas.height);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
      captures.push({
        dataUrl: dataUrl,
        mimeType: 'image/jpeg',
        width: canvas.width,
        height: canvas.height,
        timestamp: Date.now(),
      });
      updateCaptureCounter();

      // Live-Vorschau und Stream bleiben für direkte Folgeaufnahmen aktiv.
      const capture = document.getElementById('camera-capture');
      capture.hidden = false;
      capture.disabled = false;
      showCaptureFeedback(capture);
      const retry = document.getElementById('camera-retake');
      retry.hidden = true;
      setStatus('Bild aufgenommen. Die Kamera bleibt für das nächste Bild aktiv.');
    } catch (error) {
      showError('Das Bild konnte nicht aufgenommen werden. Bitte versuche es erneut.');
    }
  }

  function buildCameraModal() {
    overlay = document.createElement('div');
    overlay.className = 'modal-overlay camera-overlay';
    overlay.id = 'camera-modal';

    const modal = document.createElement('div');
    modal.className = 'modal camera-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Kamera');
    modal.innerHTML =
      '<div class="modal-header">' +
        '<div class="camera-counter" id="camera-counter" role="status" aria-live="polite" aria-atomic="true">' +
          captureCounterText() +
        '</div>' +
        '<button type="button" class="modal-close" id="camera-close" aria-label="Kamera schließen">&times;</button>' +
      '</div>' +
      '<div class="camera-stage">' +
        '<video id="camera-video" class="camera-video" autoplay muted playsinline aria-label="Live-Kamerabild"></video>' +
      '</div>' +
      '<div class="camera-controls">' +
        '<p class="camera-status" id="camera-status" role="status" aria-live="polite"></p>' +
        '<p class="camera-error" id="camera-error" role="alert" hidden></p>' +
        '<button type="button" class="camera-action camera-shutter" id="camera-capture" aria-label="Bild aufnehmen" disabled>' +
          '<span class="camera-shutter-core" aria-hidden="true"></span>' +
        '</button>' +
        '<button type="button" class="camera-action" id="camera-retake" hidden>Neues Bild</button>' +
      '</div>';

    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    video = modal.querySelector('#camera-video');

    modal.querySelector('#camera-close').addEventListener('click', closeCamera);
    modal.querySelector('#camera-capture').addEventListener('click', captureImage);
    modal.querySelector('#camera-retake').addEventListener('click', requestCamera);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeCamera();
    });
  }

  function openCamera() {
    const focus = document.activeElement;
    closeCamera();
    returnFocus = focus && focus !== document.body
      ? focus
      : document.getElementById('camera-open');
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    buildCameraModal();
    requestCamera();
    const closeButton = document.getElementById('camera-close');
    if (closeButton) closeButton.focus();
  }

  function createCameraButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'camera-open';
    button.className = 'camera-btn';
    button.setAttribute('aria-label', 'Kamera öffnen und Sternhimmel fotografieren');
    button.title = 'Kamera öffnen';
    button.innerHTML = CAMERA_ICON;
    button.addEventListener('click', openCamera);
    return button;
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && overlay) closeCamera();
  });

  window.PositionStarPositioning = {
    createCameraButton: createCameraButton,
    openCamera: openCamera,
    closeCamera: closeCamera,
    getLastCapture: function () {
      if (captures.length === 0) return null;
      return Object.assign({}, captures[captures.length - 1]);
    },
    getCaptures: function () {
      return captures.map(function (capture) {
        return Object.assign({}, capture);
      });
    },
  };
})();
