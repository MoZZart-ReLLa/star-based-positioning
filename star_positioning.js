(() => {
  'use strict';

  const CAMERA_ICON =
    '<svg class="camera-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<path d="M4 7h3l1.5-2h7L17 7h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z" ' +
        'stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>' +
      '<circle cx="12" cy="13" r="4" stroke="currentColor" stroke-width="1.7"/>' +
    '</svg>';

  const MAX_RAW_MOTION_AGE_MS = 1000;
  const MAX_RAW_MOTION_CLOCK_SKEW_MS = 100;
  const MOTION_HISTORY_MS = 5000;
  const MAX_FRAME_SAMPLE_DISTANCE_MS = 50;
  const CAPTURE_TIMEOUT_MS = 1500;
  const READY_CHECK_INTERVAL_MS = 500;

  let activeRequest = 0;
  let stream = null;
  let overlay = null;
  let video = null;
  let returnFocus = null;
  let previousBodyOverflow = null;
  let captures = [];
  let nextCaptureId = 1;
  let rawMotionSample = null;
  let rawMotionSamples = [];
  let pendingCapture = null;
  let motionError = null;
  let motionPermissionState = 'idle';
  let motionListening = false;
  let captureReady = false;
  let readinessTimer = null;
  let motionAttempt = 0;
  let cameraRequestPending = false;
  let readinessMotionState = 'idle';
  let motionPermissionPromise = null;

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

  function motionErrorMessage(error) {
    switch (error && error.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Zugriff auf den Bewegungssensor wurde verweigert. Bitte erlaube „Bewegung und Orientierung“ in den Browser-Einstellungen. Ohne rohe Messwerte wird kein Bild gespeichert.';
      case 'NotSupportedError':
        return 'Dieser Browser stellt keine rohen Beschleunigungswerte bereit. Ohne sie wird kein Bild gespeichert.';
      default:
        return 'Die rohen Beschleunigungswerte sind nicht verfügbar. Bitte versuche es erneut.';
    }
  }

  function stopMotionListener() {
    if (motionListening) {
      window.removeEventListener('devicemotion', onRawDeviceMotion);
      motionListening = false;
    }
  }

  function stopMotionUpdates() {
    stopMotionListener();
    if (readinessTimer !== null) {
      clearInterval(readinessTimer);
      readinessTimer = null;
    }
    rawMotionSample = null;
    rawMotionSamples = [];
    motionError = null;
    motionPermissionState = 'idle';
    readinessMotionState = 'idle';
    captureReady = false;
  }

  function closeCamera() {
    // Ein später eintreffender Stream oder eine späte Sensorfreigabe
    // einer abgebrochenen Anfrage wird verworfen.
    activeRequest += 1;
    motionAttempt += 1;
    cameraRequestPending = false;
    cancelPendingCapture();
    stopStream();
    stopMotionUpdates();
    validatePendingCaptures();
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
    captureReady = false;
    readinessMotionState = 'idle';

    const capture = document.getElementById('camera-capture');
    capture.hidden = false;
    capture.disabled = true;
    const retry = document.getElementById('camera-retake');
    retry.hidden = true;
    retry.textContent = 'Neues Bild';
    const motionRetry = document.getElementById('camera-motion-retry');
    if (motionRetry) motionRetry.hidden = true;
    setStatus('Kamera und Bewegungssensor werden geöffnet …');
  }

  function handleStreamFailure(error, request) {
    if (request !== activeRequest) return;
    cameraRequestPending = false;
    captureReady = false;
    cancelPendingCapture();
    stopStream();
    // Ohne Kamera dürfen weder alte Sensor-Callbacks noch ein Listener
    // weitere Aufnahmen oder eine scheinbar bereite Ansicht erzeugen.
    motionAttempt += 1;
    stopMotionListener();
    rawMotionSample = null;
    rawMotionSamples = [];
    motionError = null;
    motionPermissionState = 'idle';
    readinessMotionState = 'idle';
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
    updateMotionRetryUi();
  }

  function freshRawMotion() {
    if (motionPermissionState !== 'granted' || motionError || !rawMotionSample) return null;
    const age = Date.now() - rawMotionSample.timestamp;
    return age >= 0 && age <= MAX_RAW_MOTION_AGE_MS ? rawMotionSample : null;
  }

  function updateCaptureReadiness() {
    const capture = document.getElementById('camera-capture');
    if (!capture || !overlay) return;
    const videoReady = Boolean(
      stream && video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0
    );
    const ready = videoReady && !motionError && freshRawMotion() !== null;
    const changed = ready !== captureReady;
    const permissionChanged = readinessMotionState !== motionPermissionState;
    if (videoReady) readinessMotionState = motionPermissionState;
    captureReady = ready;
    capture.disabled = !ready || pendingCapture !== null;
    updateMotionRetryUi();
    if (pendingCapture) return;

    if (ready) {
      if (changed) {
        clearError();
        setStatus('Kamera und Bewegungssensor bereit. Richte sie auf den Sternhimmel und löse aus.');
      }
      return;
    }
    if (motionPermissionState === 'pending') {
      setStatus('Warte auf die Berechtigung für Bewegung und Orientierung …');
    } else if ((changed || permissionChanged) && videoReady && !motionError) {
      setStatus('Warte auf aktuelle rohe Beschleunigungswerte …');
    }
  }

  function normalizeHighResTimestamp(timestamp) {
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) {
      return null;
    }
    // Manche Browser liefern Epoch-Millisekunden, andere Zeit seit timeOrigin.
    if (timestamp > 1000000000000) return timestamp;
    if (typeof performance !== 'undefined') {
      if (typeof performance.timeOrigin === 'number') {
        return performance.timeOrigin + timestamp;
      }
      if (typeof performance.now === 'function') {
        return Date.now() - performance.now() + timestamp;
      }
    }
    return null;
  }

  function rawMotionEventTimestamp(event) {
    return normalizeHighResTimestamp(event.timeStamp);
  }

  function onRawDeviceMotion(event) {
    if (motionPermissionState !== 'granted') return;
    const acceleration = event.accelerationIncludingGravity;
    if (!acceleration || !['x', 'y', 'z'].every((axis) =>
      typeof acceleration[axis] === 'number' && Number.isFinite(acceleration[axis])
    )) return;

    const timestamp = rawMotionEventTimestamp(event);
    const now = Date.now();
    if (timestamp === null || timestamp > now + MAX_RAW_MOTION_CLOCK_SKEW_MS ||
        now - timestamp > MAX_RAW_MOTION_AGE_MS) {
      return;
    }

    // Bewusst unveraendert und ohne PositionCalibration.applyCalibration().
    rawMotionSample = {
      x: acceleration.x,
      y: acceleration.y,
      z: acceleration.z,
      timestamp: Math.min(timestamp, now),
    };
    rawMotionSamples.push(rawMotionSample);
    const cutoff = now - MOTION_HISTORY_MS;
    rawMotionSamples = rawMotionSamples.filter((sample) => sample.timestamp >= cutoff);
    if (pendingCapture) tryCompleteCapture(pendingCapture);
    updateCaptureReadiness();
  }

  function motionAttemptIsCurrent(request, attempt) {
    return Boolean(request === activeRequest && attempt === motionAttempt && overlay && video);
  }

  function updateMotionRetryUi() {
    const button = document.getElementById('camera-motion-retry');
    if (!button || !overlay) return;
    const videoReady = Boolean(
      stream && video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0
    );
    const show = Boolean(
      videoReady && !cameraRequestPending && stream &&
      motionPermissionState !== 'granted' && motionPermissionState !== 'pending' &&
      motionPermissionState !== 'unsupported'
    );
    button.hidden = !show;
    button.disabled = !show;
    if (!show) return;
    button.textContent = motionPermissionState === 'denied'
      ? 'Bewegungssensor erneut anfordern'
      : 'Bewegungssensor aktivieren';
  }

  function showMotionFailure(error, request, attempt) {
    if (!motionAttemptIsCurrent(request, attempt)) return;
    motionError = error;
    motionPermissionState = error && error.name === 'NotSupportedError' ? 'unsupported' : 'denied';
    captureReady = false;
    stopMotionListener();
    // Die Kamera bleibt für einen separaten Sensor-Retry aktiv. Es wird
    // bewusst kein zweiter Kamera-Prompt ausgeloest.
    cancelPendingCapture();
    const capture = document.getElementById('camera-capture');
    if (capture) {
      capture.disabled = true;
      capture.hidden = true;
    }
    const retry = document.getElementById('camera-retake');
    if (retry) retry.hidden = true;
    setStatus('Bewegungssensor nicht verfügbar.');
    showError(motionErrorMessage(error));
    updateMotionRetryUi();
  }

  function startMotionUpdates(request, attempt) {
    if (!motionAttemptIsCurrent(request, attempt)) return;
    rawMotionSample = null;
    rawMotionSamples = [];
    motionError = null;
    captureReady = false;
    stopMotionListener();

    if (typeof DeviceMotionEvent === 'undefined') {
      showMotionFailure({ name: 'NotSupportedError' }, request, attempt);
      return;
    }

    if (typeof DeviceMotionEvent.requestPermission !== 'function') {
      motionPermissionState = 'granted';
      window.addEventListener('devicemotion', onRawDeviceMotion);
      motionListening = true;
      updateCaptureReadiness();
      return;
    }

    // Bis zur ausdruecklichen Freigabe weder Listener noch Aufnahme freigeben.
    motionPermissionState = 'pending';
    updateCaptureReadiness();
    let permission = motionPermissionPromise;
    if (!permission) {
      try {
        // Direkter Aufruf aus dem Kamera- oder Sensor-Button (Nutzer-Geste).
        permission = Promise.resolve(DeviceMotionEvent.requestPermission());
        motionPermissionPromise = permission;
      } catch (error) {
        showMotionFailure(error, request, attempt);
        return;
      }
    }

    // Eine laufende native Anfrage wird geteilt, niemals doppelt gestartet.
    // Nur der aktuelle Attempt darf aus ihrem Ergebnis den Listener aktivieren.
    Promise.resolve(permission).then((result) => {
      if (motionPermissionPromise === permission) motionPermissionPromise = null;
      if (!motionAttemptIsCurrent(request, attempt)) return;
      if (result !== 'granted') {
        showMotionFailure({ name: 'NotAllowedError' }, request, attempt);
        return;
      }
      motionPermissionState = 'granted';
      motionError = null;
      window.addEventListener('devicemotion', onRawDeviceMotion);
      motionListening = true;
      updateCaptureReadiness();
    }).catch((error) => {
      if (motionPermissionPromise === permission) motionPermissionPromise = null;
      showMotionFailure(error, request, attempt);
    });
  }

  function retryMotionPermission() {
    // Kein paralleler Kamera- oder Motion-Request: Der Button ist nur für
    // einen settled Live-Stream und eine entschiedene Permission gedacht.
    if (!overlay || !video || !stream || cameraRequestPending ||
        motionPermissionState === 'pending') return;
    const request = activeRequest;
    const attempt = ++motionAttempt;
    clearError();
    motionError = null;
    captureReady = false;
    const capture = document.getElementById('camera-capture');
    if (capture) {
      capture.hidden = false;
      capture.disabled = true;
    }
    const retry = document.getElementById('camera-retake');
    if (retry) retry.hidden = true;
    setStatus('Warte auf die Berechtigung für Bewegung und Orientierung …');
    startMotionUpdates(request, attempt);
  }

  function handleStream(nextStream, request) {
    if (request !== activeRequest || !overlay || !video) {
      stopMediaStream(nextStream);
      return;
    }

    stream = nextStream;
    cameraRequestPending = false;
    const retry = document.getElementById('camera-retake');
    if (retry) retry.hidden = true;
    const currentVideo = video;
    currentVideo.addEventListener('loadeddata', () => {
      if (request !== activeRequest || video !== currentVideo || !currentVideo.videoWidth) return;
      updateCaptureReadiness();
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

  function requestCamera(request) {
    if (request !== activeRequest || !overlay || !video) return;
    cameraRequestPending = true;

    if (!window.isSecureContext || !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function') {
      handleStreamFailure({ name: 'NotSupportedError' }, request);
      return;
    }

    // Direkter Aufruf im Klick-Handler: Die Kamera-Geste bleibt erhalten.
    // Falls iOS die parallele Sensoranfrage verwirft, kann der separate
    // Sensor-Button sie ohne einen weiteren Kamera-Prompt wiederholen.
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

  function startCameraAndMotion() {
    // Auch ein spaeter/queued Retake nach close darf keine UI mehr anfassen.
    // Während ein nativer Request läuft, wird kein zweiter Request gestartet.
    if (!overlay || !video || cameraRequestPending || motionPermissionState === 'pending') return;
    cancelPendingCapture();
    const request = ++activeRequest;
    const attempt = ++motionAttempt;
    // Bei einem überlappenden Retry sofort den alten Stream beenden.
    stopStream();
    cameraRequestPending = false;
    prepareStreamUi();
    startMotionUpdates(request, attempt);
    requestCamera(request);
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

  function copyMotionSample(sample) {
    return Object.assign({}, sample);
  }

  function pendingIsCurrent(pending) {
    return pendingCapture === pending && pending.request === activeRequest;
  }

  function clearPendingWait(pending) {
    if (pending.timeoutId !== null) {
      clearTimeout(pending.timeoutId);
      pending.timeoutId = null;
    }
    if (pending.frameCallbackId !== null && video &&
        typeof video.cancelVideoFrameCallback === 'function') {
      video.cancelVideoFrameCallback(pending.frameCallbackId);
    }
    pending.frameCallbackId = null;
  }

  function cancelPendingCapture() {
    const pending = pendingCapture;
    if (!pending) return;
    pendingCapture = null;
    clearPendingWait(pending);
  }

  function failPendingCapture(pending, message) {
    if (!pendingIsCurrent(pending)) return;
    pendingCapture = null;
    clearPendingWait(pending);
    updateCaptureReadiness();
    showError(message);
    setStatus('Aufnahme nicht gespeichert.');
  }

  function interpolateMotionSamples(samples, frameTimestamp) {
    let before = null;
    let after = null;
    samples.forEach((sample) => {
      if (sample.timestamp <= frameTimestamp &&
          (!before || sample.timestamp > before.timestamp)) before = sample;
      if (sample.timestamp >= frameTimestamp &&
          (!after || sample.timestamp < after.timestamp)) after = sample;
    });
    if (!before || !after) return null;

    const beforeDistance = frameTimestamp - before.timestamp;
    const afterDistance = after.timestamp - frameTimestamp;
    if (beforeDistance < 0 || beforeDistance > MAX_FRAME_SAMPLE_DISTANCE_MS ||
        afterDistance < 0 || afterDistance > MAX_FRAME_SAMPLE_DISTANCE_MS) return null;

    const gap = after.timestamp - before.timestamp;
    const factor = gap === 0 ? 0 : (frameTimestamp - before.timestamp) / gap;
    if (factor < 0 || factor > 1) return null;
    const nearest = frameTimestamp - before.timestamp <= after.timestamp - frameTimestamp
      ? before
      : after;

    return {
      before: before,
      after: after,
      nearest: nearest,
      factor: factor,
      gap: gap,
      value: {
        x: before.x + (after.x - before.x) * factor,
        y: before.y + (after.y - before.y) * factor,
        z: before.z + (after.z - before.z) * factor,
        timestamp: frameTimestamp,
      },
    };
  }

  function interpolationAtFrame(frameTimestamp) {
    return interpolateMotionSamples(rawMotionSamples, frameTimestamp);
  }

  function tryCompleteCapture(pending) {
    if (!pendingIsCurrent(pending) || !pending.frameData) return;
    const frame = pending.frameData;
    const bracket = interpolationAtFrame(frame.timestamp);
    if (!bracket) return;

    const now = Date.now();
    if (now - bracket.before.timestamp > MAX_RAW_MOTION_AGE_MS ||
        now - bracket.after.timestamp > MAX_RAW_MOTION_AGE_MS) {
      failPendingCapture(pending, 'Die rohen Messwerte sind während der Aufnahme zu alt geworden. Das Bild wurde nicht gespeichert.');
      return;
    }

    captures.push({
      id: nextCaptureId++,
      skyCheck: 'pending',
      skyCheckInfo: null,
      dataUrl: frame.dataUrl,
      mimeType: 'image/jpeg',
      width: frame.width,
      height: frame.height,
      timestamp: frame.timestamp,
      frame: {
        presentationTime: frame.presentationTime,
        mediaTime: frame.mediaTime,
        timestamp: frame.timestamp,
        timeSource: 'requestVideoFrameCallback',
      },
      rawAcceleration: copyMotionSample(bracket.nearest),
      rawMotionBracket: {
        before: copyMotionSample(bracket.before),
        after: copyMotionSample(bracket.after),
      },
      interpolatedAcceleration: copyMotionSample(bracket.value),
      interpolationFactor: bracket.factor,
      interpolationGapMs: bracket.gap,
    });

    pendingCapture = null;
    clearPendingWait(pending);
    updateCaptureCounter();
    const capture = document.getElementById('camera-capture');
    capture.hidden = false;
    showCaptureFeedback(capture);
    const retry = document.getElementById('camera-retake');
    retry.hidden = true;
    setStatus('Bild aufgenommen. Die Kamera bleibt für das nächste Bild aktiv.');
    updateCaptureReadiness();
  }

  function onCaptureFrame(pending, now, metadata) {
    if (!pendingIsCurrent(pending)) return;
    pending.frameCallbackId = null;
    const presentationTime = metadata && Number.isFinite(metadata.presentationTime)
      ? metadata.presentationTime
      : now;
    const frameTimestamp = normalizeHighResTimestamp(presentationTime);
    if (frameTimestamp === null) {
      failPendingCapture(pending, 'Der Video-Frame besitzt keinen auswertbaren Zeitstempel. Das Bild wurde nicht gespeichert.');
      return;
    }

    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas ist nicht verfügbar');
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      pending.frameData = {
        dataUrl: canvas.toDataURL('image/jpeg', 0.95),
        width: canvas.width,
        height: canvas.height,
        timestamp: frameTimestamp,
        presentationTime: presentationTime,
        mediaTime: metadata && Number.isFinite(metadata.mediaTime) ? metadata.mediaTime : null,
      };
      tryCompleteCapture(pending);
    } catch (error) {
      failPendingCapture(pending, 'Das Bild konnte nicht aufgenommen werden. Bitte versuche es erneut.');
    }
  }

  function captureImage() {
    clearError();
    if (pendingCapture) return;
    if (!stream || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      showError('Das Kamerabild ist noch nicht bereit. Bitte warte einen Moment und versuche es erneut.');
      return;
    }
    if (!freshRawMotion()) {
      const message = motionPermissionState === 'pending'
        ? 'Die Berechtigung für Bewegung und Orientierung ist noch nicht entschieden. Das Bild wurde nicht gespeichert.'
        : 'Es liegt kein aktueller roher Beschleunigungsmesswert vor. Das Bild wurde nicht gespeichert.';
      showError(message);
      updateCaptureReadiness();
      return;
    }
    if (typeof video.requestVideoFrameCallback !== 'function') {
      showError('Dieser Browser liefert keine Frame-Zeitstempel. Ohne sie wird nicht interpoliert und kein Bild gespeichert.');
      return;
    }

    const pending = {
      request: activeRequest,
      timeoutId: null,
      frameCallbackId: null,
      frameData: null,
    };
    pendingCapture = pending;
    const capture = document.getElementById('camera-capture');
    capture.disabled = true;
    setStatus('Frame und Bewegungssamples werden synchronisiert …');
    pending.timeoutId = setTimeout(() => {
      failPendingCapture(pending, 'Die Synchronisation von Frame und Bewegungssamples hat zu lange gedauert. Das Bild wurde nicht gespeichert.');
    }, CAPTURE_TIMEOUT_MS);

    try {
      pending.frameCallbackId = video.requestVideoFrameCallback((now, metadata) => {
        onCaptureFrame(pending, now, metadata);
      });
    } catch (error) {
      failPendingCapture(pending, 'Der Video-Frame konnte nicht angefordert werden. Bitte versuche es erneut.');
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
        '<button type="button" class="camera-action" id="camera-motion-retry" hidden>Bewegungssensor aktivieren</button>' +
        '<button type="button" class="camera-action camera-shutter" id="camera-capture" aria-label="Bild aufnehmen" disabled>' +
          '<span class="camera-shutter-core" aria-hidden="true"></span>' +
        '</button>' +
        '<button type="button" class="camera-action" id="camera-retake" hidden>Neues Bild</button>' +
      '</div>';

    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    video = modal.querySelector('#camera-video');
    const currentOverlay = overlay;
    const currentVideo = video;
    const isCurrentModal = () => overlay === currentOverlay && video === currentVideo;

    modal.querySelector('#camera-close').addEventListener('click', () => {
      if (isCurrentModal()) closeCamera();
    });
    modal.querySelector('#camera-capture').addEventListener('click', () => {
      if (isCurrentModal()) captureImage();
    });
    modal.querySelector('#camera-motion-retry').addEventListener('click', () => {
      if (isCurrentModal()) retryMotionPermission();
    });
    modal.querySelector('#camera-retake').addEventListener('click', () => {
      if (isCurrentModal()) startCameraAndMotion();
    });
    overlay.addEventListener('click', (event) => {
      if (isCurrentModal() && event.target === currentOverlay) closeCamera();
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
    readinessTimer = setInterval(updateCaptureReadiness, READY_CHECK_INTERVAL_MS);
    startCameraAndMotion();
    const closeButton = document.getElementById('camera-close');
    if (closeButton) closeButton.focus();
  }

  function createCameraButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'camera-open';
    button.className = 'camera-btn';
    button.setAttribute('aria-label', 'Kamera öffnen');
    button.title = 'Kamera öffnen';
    button.innerHTML = CAMERA_ICON;
    button.addEventListener('click', openCamera);
    return button;
  }

  function copyCapture(capture) {
    return Object.assign({}, capture, {
      skyCheckInfo: capture.skyCheckInfo ? Object.assign({}, capture.skyCheckInfo) : null,
      frame: Object.assign({}, capture.frame),
      rawAcceleration: copyMotionSample(capture.rawAcceleration),
      rawMotionBracket: {
        before: copyMotionSample(capture.rawMotionBracket.before),
        after: copyMotionSample(capture.rawMotionBracket.after),
      },
      interpolatedAcceleration: copyMotionSample(capture.interpolatedAcceleration),
    });
  }

  function deleteCaptures(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return 0;
    const requested = new Set(ids
      .filter((id) => id !== null && id !== undefined)
      .map((id) => String(id)));
    const previousLength = captures.length;
    captures = captures.filter((capture) => !requested.has(String(capture.id)));
    const deleted = previousLength - captures.length;
    if (deleted > 0) updateCaptureCounter();
    return deleted;
  }

  function dispatchCapturesChanged() {
    document.dispatchEvent(new CustomEvent('position-captures-changed'));
  }

  function clearSkyMarking(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return false;
    const requested = new Set(ids
      .filter((id) => id !== null && id !== undefined)
      .map((id) => String(id)));
    let changed = false;
    captures.forEach((capture) => {
      if (!requested.has(String(capture.id))) return;
      if (capture.skyCheck !== 'no-sky' && capture.skyCheck !== 'uncertain') return;
      capture.skyCheck = 'sky';
      capture.skyCheckInfo = {
        status: 'sky',
        reason: 'manually-cleared',
        checkedAt: Date.now(),
      };
      changed = true;
    });
    if (changed) dispatchCapturesChanged();
    return changed;
  }

  function validatePendingCaptures() {
    const pending = captures.filter((capture) => capture.skyCheck === 'pending');
    if (pending.length === 0) return;
    pending.forEach((capture) => {
      capture.skyCheck = 'checking';
    });
    const checker = window.PositionSkyCheck;
    if (!checker || typeof checker.checkDataUrl !== 'function') {
      pending.forEach((capture) => {
        capture.skyCheck = 'no-sky';
        capture.skyCheckInfo = {
          status: 'no-sky',
          reason: 'checker-unavailable',
          checkedAt: Date.now(),
        };
      });
      dispatchCapturesChanged();
      return;
    }

    Promise.all(pending.map((capture) => (
      Promise.resolve(checker.checkDataUrl(capture.dataUrl)).then((info) => {
        const status = info && (info.status === 'sky' || info.status === 'uncertain')
          ? info.status
          : 'no-sky';
        capture.skyCheck = status;
        capture.skyCheckInfo = info || {
          status: capture.skyCheck,
          reason: 'empty-result',
          checkedAt: Date.now(),
        };
      }).catch((error) => {
        capture.skyCheck = 'no-sky';
        capture.skyCheckInfo = {
          status: 'no-sky',
          reason: 'check-failed',
          error: String((error && error.message) || error),
          checkedAt: Date.now(),
        };
      })
    ))).then(dispatchCapturesChanged);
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
      return copyCapture(captures[captures.length - 1]);
    },
    getCaptures: function () {
      return captures.map(copyCapture);
    },
    deleteCaptures: deleteCaptures,
    clearSkyMarking: clearSkyMarking,
    interpolateMotionSamples: interpolateMotionSamples,
  };
})();
