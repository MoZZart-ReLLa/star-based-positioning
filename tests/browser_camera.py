#!/usr/bin/env python3
"""Firefox-Test für Kamera-Öffnung, Standbildaufnahme und Berechtigungsfehler.

Firefox verwendet eine Fake-Kamera. Dadurch ist kein physisches Gerät und keine
interaktive Berechtigungsabfrage nötig. Der echte getUserMedia-Ablauf der App
wird dennoch durchlaufen.
"""

import json
import shutil
import subprocess
import sys
import tempfile
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests'))
import browser_smoke as smoke  # noqa: E402


def wait_for_camera(client):
    result = client.execute_async("""
      const done = arguments[arguments.length - 1];
      const deadline = Date.now() + 15000;
      (function check() {
        const video = document.getElementById('camera-video');
        const capture = document.getElementById('camera-capture');
        const error = document.getElementById('camera-error');
        if (error && !error.hidden && capture && capture.hidden) {
          done({ error: error.textContent });
          return;
        }
        if (video && capture && !capture.disabled && video.readyState >= 2 && video.videoWidth > 0) {
          done({
            ready: true,
            width: video.videoWidth,
            height: video.videoHeight,
            status: document.getElementById('camera-status').textContent,
          });
          return;
        }
        if (Date.now() > deadline) {
          done({ error: 'Timeout beim Warten auf die Kamera' });
          return;
        }
        setTimeout(check, 100);
      })();
    """)
    assert result.get('ready'), result
    return result


def wait_for_video(client):
    result = client.execute_async("""
      const done = arguments[arguments.length - 1];
      const deadline = Date.now() + 15000;
      (function check() {
        const video = document.getElementById('camera-video');
        const capture = document.getElementById('camera-capture');
        if (video && video.readyState >= 2 && video.videoWidth > 0) {
          done({
            ready: true,
            captureDisabled: capture.disabled,
            status: document.getElementById('camera-status').textContent,
          });
          return;
        }
        if (Date.now() > deadline) {
          done({ error: 'Timeout beim Warten auf das Video' });
          return;
        }
        setTimeout(check, 100);
      })();
    """)
    assert result.get('ready'), result
    return result


def wait_for_status(client, expected_text):
    client.execute(f'window.__expectedStatusText = {json.dumps(expected_text)};')
    result = client.execute_async("""
      const done = arguments[arguments.length - 1];
      const expected = window.__expectedStatusText;
      const deadline = Date.now() + 5000;
      (function check() {
        const status = document.getElementById('camera-status');
        if (status && status.textContent.includes(expected)) {
          done({ matched: true, text: status.textContent });
          return;
        }
        if (Date.now() > deadline) {
          done({ matched: false, text: status ? status.textContent : '' });
          return;
        }
        setTimeout(check, 100);
      })();
    """)
    assert result.get('matched'), (expected_text, result)
    return result


def wait_for_capture(client, expected_count):
    client.execute(f'window.__expectedCaptureCount = {int(expected_count)};')
    result = client.execute_async("""
      const done = arguments[arguments.length - 1];
      const deadline = Date.now() + 10000;
      (function check() {
        const capture = window.PositionStarPositioning.getLastCapture();
        const frames = window.__capturedFrames || [];
        const video = document.getElementById('camera-video');
        const shutter = document.getElementById('camera-capture');
        const error = document.getElementById('camera-error');
        if (error && !error.hidden) {
          done({ error: error.textContent });
          return;
        }
        if (capture && frames.length >= window.__expectedCaptureCount &&
            capture.dataUrl === frames[frames.length - 1]) {
          done({
            captured: true,
            captureCount: frames.length,
            storedCount: window.PositionStarPositioning.getCaptures().length,
            counterText: document.getElementById('camera-counter').textContent,
            latestMatches: capture.dataUrl === frames[frames.length - 1],
            rawAcceleration: capture.rawAcceleration,
            rawMotionBracket: capture.rawMotionBracket,
            interpolatedAcceleration: capture.interpolatedAcceleration,
            interpolationFactor: capture.interpolationFactor,
            interpolationGapMs: capture.interpolationGapMs,
            frame: capture.frame,
            width: capture.width,
            height: capture.height,
            mimeType: capture.mimeType,
            timestamp: capture.timestamp,
            dataUrlLength: capture.dataUrl.length,
            previewAbsent: !document.getElementById('camera-preview'),
            videoVisible: !video.hidden && video.srcObject !== null,
            shutterReady: !shutter.hidden && !shutter.disabled,
            feedbackClass: shutter.classList.contains('is-capturing'),
            retakeHidden: document.getElementById('camera-retake').hidden,
            status: document.getElementById('camera-status').textContent,
          });
          return;
        }
        if (Date.now() > deadline) {
          done({ error: 'Timeout beim Warten auf das Standbild' });
          return;
        }
        setTimeout(check, 100);
      })();
    """)
    assert result.get('captured'), result
    return result


def wait_for_error(client):
    result = client.execute_async("""
      const done = arguments[arguments.length - 1];
      const deadline = Date.now() + 5000;
      (function check() {
        const error = document.getElementById('camera-error');
        if (error && !error.hidden && error.textContent) {
          done({
            message: error.textContent,
            counterText: document.getElementById('camera-counter').textContent,
            retryVisible: !document.getElementById('camera-retake').hidden,
            captureHidden: document.getElementById('camera-capture').hidden,
          });
          return;
        }
        if (Date.now() > deadline) {
          done({ error: 'Timeout beim Warten auf die Fehlermeldung' });
          return;
        }
        setTimeout(check, 50);
      })();
    """)
    assert result.get('message'), result
    return result


def press_delete(client, duration_ms):
    client.execute(f'window.__deletePressDuration = {int(duration_ms)};')
    return client.execute_async("""
      const done = arguments[arguments.length - 1];
      const button = document.getElementById('gallery-delete');
      const fill = button.querySelector('.gallery-delete-progress');
      const initialClip = getComputedStyle(fill).clipPath;
      const eventInit = {
        bubbles: true, cancelable: true, button: 0,
        pointerId: 73, pointerType: 'touch', isPrimary: true,
      };
      button.dispatchEvent(new PointerEvent('pointerdown', eventInit));
      setTimeout(() => {
        const during = {
          progress: parseFloat(button.style.getPropertyValue('--delete-progress')),
          holding: button.classList.contains('is-holding'),
          fillBackground: getComputedStyle(fill).backgroundColor,
          fillClip: getComputedStyle(fill).clipPath,
          captureCount: window.PositionStarPositioning.getCaptures().length,
        };
        button.dispatchEvent(new PointerEvent('pointerup', eventInit));
        setTimeout(() => done({
          during: during,
          initialClip: initialClip,
          afterClip: getComputedStyle(fill).clipPath,
          afterProgress: parseFloat(button.style.getPropertyValue('--delete-progress')),
          afterHolding: button.classList.contains('is-holding'),
          captureCount: window.PositionStarPositioning.getCaptures().length,
        }), 60);
      }, window.__deletePressDuration);
    """)


def hold_delete(client, duration_ms=1200, sample_ms=700):
    client.execute(f"""
      window.__deleteHoldDuration = {int(duration_ms)};
      window.__deleteSampleAt = {int(sample_ms)};
    """)
    return client.execute_async("""
      const done = arguments[arguments.length - 1];
      const button = document.getElementById('gallery-delete');
      const fill = button.querySelector('.gallery-delete-progress');
      const initialClip = getComputedStyle(fill).clipPath;
      const eventInit = {
        bubbles: true, cancelable: true, button: 0,
        pointerId: 74, pointerType: 'touch', isPrimary: true,
      };
      let sample = null;
      button.dispatchEvent(new PointerEvent('pointerdown', eventInit));
      setTimeout(() => {
        sample = {
          progress: parseFloat(button.style.getPropertyValue('--delete-progress')),
          holding: button.classList.contains('is-holding'),
          fillBackground: getComputedStyle(fill).backgroundColor,
          fillClip: getComputedStyle(fill).clipPath,
          captureCount: window.PositionStarPositioning.getCaptures().length,
        };
      }, window.__deleteSampleAt);
      setTimeout(() => {
        button.dispatchEvent(new PointerEvent('pointerup', eventInit));
        setTimeout(() => done({
          sample: sample,
          initialClip: initialClip,
          finalClip: getComputedStyle(fill).clipPath,
          finalProgress: parseFloat(button.style.getPropertyValue('--delete-progress')),
          finalHolding: button.classList.contains('is-holding'),
          captureCount: window.PositionStarPositioning.getCaptures().length,
        }), 60);
      }, window.__deleteHoldDuration);
    """)


def wait_for_sky_checks(client, expected_count):
    client.execute(f'window.__expectedSkyChecks = {int(expected_count)};')
    result = client.execute_async("""
      const done = arguments[arguments.length - 1];
      const deadline = Date.now() + 10000;
      (function check() {
        const captures = window.PositionStarPositioning.getCaptures();
        const settled = captures.every((capture) =>
          capture.skyCheck === 'sky' ||
          capture.skyCheck === 'uncertain' ||
          capture.skyCheck === 'no-sky'
        );
        if (captures.length >= window.__expectedSkyChecks && settled) {
          done({
            count: captures.length,
            statuses: captures.map((capture) => capture.skyCheck),
            infos: captures.map((capture) => capture.skyCheckInfo),
          });
          return;
        }
        if (Date.now() > deadline) {
          done({
            error: 'Timeout bei der Sternprüfung',
            count: captures.length,
            statuses: captures.map((capture) => capture.skyCheck),
          });
          return;
        }
        setTimeout(check, 50);
      })();
    """)
    assert 'statuses' in result, result
    return result


def assert_capture_consistent(capture):
    bracket = capture['rawMotionBracket']
    before = bracket['before']
    after = bracket['after']
    frame = capture['frame']
    frame_time = frame['timestamp']
    assert before['timestamp'] <= frame_time <= after['timestamp'], capture
    assert capture['timestamp'] == frame_time, capture
    assert frame['timeSource'] == 'requestVideoFrameCallback', capture

    before_distance = frame_time - before['timestamp']
    after_distance = after['timestamp'] - frame_time
    assert 0 <= before_distance <= 50.01, capture
    assert 0 <= after_distance <= 50.01, capture
    gap = after['timestamp'] - before['timestamp']
    assert 0 <= gap <= 100.01, capture
    assert abs(capture['interpolationGapMs'] - gap) < 0.01, capture
    factor = 0 if gap == 0 else (frame_time - before['timestamp']) / gap
    assert abs(capture['interpolationFactor'] - factor) < 1e-8, capture
    nearest = before if frame_time - before['timestamp'] <= after['timestamp'] - frame_time else after

    for axis in ('x', 'y', 'z'):
        expected = before[axis] + (after[axis] - before[axis]) * factor
        assert abs(capture['interpolatedAcceleration'][axis] - expected) < 1e-8, (axis, capture)
        assert abs(capture['rawAcceleration'][axis] - nearest[axis]) < 1e-9, (axis, capture)
    assert capture['interpolatedAcceleration']['timestamp'] == frame_time, capture
    assert capture['rawAcceleration']['timestamp'] == nearest['timestamp'], capture


def run_test():
    if not shutil.which('firefox'):
        raise RuntimeError('Firefox wurde nicht gefunden')

    handler = partial(smoke.QuietHandler, directory=str(ROOT))
    server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    url = f'http://127.0.0.1:{server.server_port}/'
    server_running = True
    process = None
    client = None
    log = tempfile.TemporaryFile(mode='w+t', encoding='utf-8')

    try:
        with tempfile.TemporaryDirectory(prefix='position-camera-firefox-') as profile_name:
            profile = Path(profile_name)
            marionette_port = smoke.free_port()
            (profile / 'user.js').write_text(f"""
              user_pref('marionette.enabled', true);
              user_pref('marionette.port', {marionette_port});
              user_pref('marionette.debugging.clicktostart', false);
              user_pref('browser.shell.checkDefaultBrowser', false);
              user_pref('browser.startup.homepage', 'about:blank');
              user_pref('browser.sessionstore.resume_from_crash', false);
              user_pref('datareporting.policy.dataSubmissionEnabled', false);
              user_pref('media.navigator.streams.fake', true);
              user_pref('media.navigator.permission.disabled', true);
            """, encoding='utf-8')

            process, client = smoke.start_firefox(profile, marionette_port, log)
            client.socket.settimeout(40)
            client.command('WebDriver:NewSession', {'sessionId': '', 'capabilities': None})
            client.command('WebDriver:SetTimeouts', {
                'script': 30000, 'pageLoad': 30000, 'implicit': 0,
            })
            client.command('WebDriver:SetWindowRect', {
                'x': 0, 'y': 0, 'width': 390, 'height': 844,
            })
            client.command('WebDriver:Navigate', {'url': url})

            initial = client.execute("""
              return {
                button: Boolean(document.getElementById('camera-open')),
                icon: Boolean(document.querySelector('#camera-open .camera-icon')),
                labelAbsent: !document.querySelector('.camera-label'),
                galleryButton: Boolean(document.getElementById('gallery-open')),
                galleryModalAbsent: !document.getElementById('gallery-modal'),
                galleryIcon: Boolean(document.querySelector('#gallery-open .gallery-icon')),
                galleryAfterCamera: document.getElementById('camera-open').nextElementSibling === document.getElementById('gallery-open'),
                coordinatesPreserved: Boolean(document.getElementById('coord-lat')),
                calibrationPreserved: Boolean(document.querySelector('.calibration-btn')),
                cameraAfterCalibration: Boolean(
                  document.querySelector('.cards-row .card-calibration') &&
                  document.querySelector('.cards-row .card-media #camera-open')
                ),
              };
            """)
            assert initial['button'] and initial['icon'], initial
            assert initial['labelAbsent'], initial
            assert initial['galleryButton'] and initial['galleryModalAbsent'], initial
            assert initial['galleryIcon'] and initial['galleryAfterCamera'], initial
            assert initial['coordinatesPreserved'] and initial['calibrationPreserved'], initial
            assert initial['cameraAfterCalibration'], initial

            pure = client.execute("""
              const samples = [
                { x: 1.1, y: 2.2, z: 9.3, timestamp: 1000 },
                { x: 3.3, y: 4.4, z: 5.5, timestamp: 1080 },
              ];
              const midpoint = window.PositionStarPositioning.interpolateMotionSamples(samples, 1040);
              const exact = window.PositionStarPositioning.interpolateMotionSamples([samples[0]], 1000);
              const edgeSamples = [
                { x: 1.1, y: 2.2, z: 9.3, timestamp: 960 },
                { x: 3.3, y: 4.4, z: 5.5, timestamp: 1040 },
              ];
              const edge = window.PositionStarPositioning.interpolateMotionSamples(edgeSamples, 1000);
              const beforeTooOld = window.PositionStarPositioning.interpolateMotionSamples([
                { x: 1, y: 1, z: 1, timestamp: 949 },
                { x: 2, y: 2, z: 2, timestamp: 1040 },
              ], 1000);
              const afterTooLate = window.PositionStarPositioning.interpolateMotionSamples([
                { x: 1, y: 1, z: 1, timestamp: 960 },
                { x: 2, y: 2, z: 2, timestamp: 1051 },
              ], 1000);
              const wideSamples = [
                { x: 0, y: 0, z: 0, timestamp: 0 },
                { x: 1, y: 1, z: 1, timestamp: 1000 },
              ];
              const tooWide = window.PositionStarPositioning.interpolateMotionSamples(wideSamples, 500);
              const missing = window.PositionStarPositioning.interpolateMotionSamples(samples, 900);
              return {
                midpoint: midpoint,
                exact: exact,
                edge: edge,
                beforeTooOld: beforeTooOld,
                afterTooLate: afterTooLate,
                tooWide: tooWide,
                missing: missing,
              };
            """)
            midpoint = pure['midpoint']
            assert abs(midpoint['factor'] - 0.5) < 1e-9, midpoint
            assert abs(midpoint['gap'] - 80) < 1e-9, midpoint
            assert abs(midpoint['value']['x'] - 2.2) < 1e-9, midpoint
            assert abs(midpoint['value']['y'] - 3.3) < 1e-9, midpoint
            assert abs(midpoint['value']['z'] - 7.4) < 1e-9, midpoint
            assert midpoint['value']['timestamp'] == 1040, midpoint
            assert midpoint['nearest']['x'] == 1.1, midpoint
            assert pure['exact']['factor'] == 0 and pure['exact']['value']['x'] == 1.1, pure
            assert abs(pure['edge']['factor'] - 0.5) < 1e-9, pure
            assert pure['beforeTooOld'] is None and pure['afterTooLate'] is None, pure
            assert pure['tooWide'] is None and pure['missing'] is None, pure
            print('0. Reine Interpolation: ±40 ms erlaubt, ±51 ms verworfen; Faktor 0,5 bei t=1040.')

            sky_cases = client.execute("""
              function makeCase(background, starCount, moonSize) {
                const canvas = document.createElement('canvas');
                canvas.width = 96;
                canvas.height = 96;
                const context = canvas.getContext('2d');
                context.fillStyle = background;
                context.fillRect(0, 0, 96, 96);
                context.fillStyle = '#ffffff';
                let placed = 0;
                for (let row = 0; row < 8 && placed < starCount; row += 1) {
                  for (let column = 0; column < 8 && placed < starCount; column += 1) {
                    context.fillRect(6 + column * 11, 6 + row * 11, 1, 1);
                    placed += 1;
                  }
                }
                if (moonSize) {
                  context.fillRect(30, 30, moonSize, moonSize);
                }
                return window.PositionSkyCheck.analyzeImageData(context.getImageData(0, 0, 96, 96));
              }
              return {
                starry: makeCase('#050914', 64, 0),
                fewStars: makeCase('#050914', 4, 0),
                darkNoStars: makeCase('#050914', 0, 0),
                daylight: makeCase('#9cc3e5', 64, 0),
                smallMoon: makeCase('#050914', 64, 5),
                largeMoon: makeCase('#050914', 0, 30),
              };
            """)
            assert sky_cases['starry']['status'] == 'sky', sky_cases
            assert sky_cases['starry']['starComponents'] >= 8, sky_cases
            assert sky_cases['starry']['darkPixelRatio'] >= 0.35, sky_cases
            assert sky_cases['fewStars']['status'] == 'uncertain', sky_cases
            assert sky_cases['darkNoStars']['status'] == 'no-sky', sky_cases
            assert sky_cases['daylight']['status'] == 'no-sky', sky_cases
            assert sky_cases['smallMoon']['status'] == 'uncertain', sky_cases
            assert sky_cases['smallMoon']['largeBrightComponents'] >= 1, sky_cases
            assert sky_cases['largeMoon']['status'] == 'no-sky', sky_cases
            print('0b. Stern-Heuristik: klarer Himmel, unsichere Fälle und Nicht-Himmel werden unterschieden.')

            # Zählt die echten Aufrufe und merkt sich den Stream für die
            # Prüfung, dass die Kamera nach Aufnahme und Schließen stoppt.
            client.execute("""
              window.__nativeGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
              window.__cameraRequests = [];
              window.__countingGetUserMedia = function (constraints) {
                window.__cameraRequests.push(constraints);
                return window.__nativeGetUserMedia(constraints).then(function (stream) {
                  window.__lastCameraStream = stream;
                  return stream;
                });
              };
              navigator.mediaDevices.getUserMedia = window.__countingGetUserMedia;

              // Simuliert fortlaufende, unveraenderte Rohwerte des Bewegungssensors.
              window.DeviceMotionEvent = function FakeDeviceMotionEvent() {};
              window.__motionListenerAdds = 0;
              window.__motionListenerRemoves = 0;
              window.__originalAddEventListener = window.addEventListener.bind(window);
              window.__originalRemoveEventListener = window.removeEventListener.bind(window);
              window.addEventListener = function (type, listener, options) {
                if (type === 'devicemotion') window.__motionListenerAdds += 1;
                return window.__originalAddEventListener(type, listener, options);
              };
              window.removeEventListener = function (type, listener, options) {
                if (type === 'devicemotion') window.__motionListenerRemoves += 1;
                return window.__originalRemoveEventListener(type, listener, options);
              };
              window.__rawMotion = { x: 0.1, y: 0.2, z: 9.8 };
              window.__dispatchRawMotion = function (x, y, z, timestamp) {
                const sample = typeof x === 'object' ? x : { x: x, y: y, z: z };
                window.__rawMotion = sample;
                const event = new Event('devicemotion');
                Object.defineProperty(event, 'accelerationIncludingGravity', {
                  value: { x: sample.x, y: sample.y, z: sample.z },
                });
                if (typeof timestamp === 'number') {
                  Object.defineProperty(event, 'timeStamp', { value: timestamp });
                }
                window.dispatchEvent(event);
              };
              window.__motionTimer = setInterval(function () {
                window.__dispatchRawMotion(window.__rawMotion);
              }, 100);

              // Eine gueltige, nicht identische Kalibrierung darf nie auf Rohwerte wirken.
              window.__calibrationCalls = 0;
              const originalApplyCalibration = window.PositionCalibration.applyCalibration;
              window.PositionCalibration.applyCalibration = function (...args) {
                window.__calibrationCalls += 1;
                return originalApplyCalibration.apply(this, args);
              };
              document.cookie = 'gyroCal=' + encodeURIComponent(JSON.stringify({
                matrix: [[2, 0, 0], [0, 3, 0], [0, 0, 4]],
                vector: [10, 20, 30],
                timestamp: Date.now(),
              })) + ';path=/';

              // Kontrollierbare Video-Frames und Motion-Brackets für Interpolationstests.
              window.__frameCallbacks = new Map();
              window.__nextFrameCallbackId = 0;
              HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
                const id = ++window.__nextFrameCallbackId;
                window.__frameCallbacks.set(id, callback);
                return id;
              };
              HTMLVideoElement.prototype.cancelVideoFrameCallback = function (id) {
                window.__frameCallbacks.delete(id);
              };
              window.__emitFrame = function (presentationTime, mediaTime) {
                const callbacks = Array.from(window.__frameCallbacks.values());
                window.__frameCallbacks.clear();
                callbacks.forEach((callback) => callback(presentationTime, {
                  presentationTime: presentationTime,
                  expectedPresentationTime: presentationTime,
                  mediaTime: typeof mediaTime === 'number' ? mediaTime : 0,
                  width: 1920,
                  height: 1080,
                  presentedFrames: 1,
                  processingDuration: 0,
                }));
              };
              window.__captureBracket = function (before, after, waitForAfter) {
                if (window.__motionTimer) {
                  clearInterval(window.__motionTimer);
                  window.__motionTimer = null;
                }
                const base = performance.now() - 100;
                window.__dispatchRawMotion(before.x, before.y, before.z, base + 40);
                if (!waitForAfter) {
                  window.__dispatchRawMotion(after.x, after.y, after.z, base + 80);
                }
                document.getElementById('camera-capture').click();
                window.__emitFrame(base + 60, 12.5);
                if (waitForAfter) {
                  window.__lastBracketPendingStatus = document.getElementById('camera-status').textContent;
                  window.__dispatchRawMotion(after.x, after.y, after.z, base + 80);
                }
                window.__motionTimer = setInterval(function () {
                  window.__dispatchRawMotion(window.__rawMotion);
                }, 100);
                return base;
              };
              document.getElementById('camera-open').click();
            """)
            ready = wait_for_camera(client)
            requests = client.execute('return window.__cameraRequests;')
            assert len(requests) == 1, requests
            assert requests[0]['audio'] is False, requests
            assert requests[0]['video']['facingMode']['ideal'] == 'environment', requests

            layout = client.execute("""
              const overlay = document.getElementById('camera-modal');
              const modal = overlay.querySelector('.camera-modal');
              const stage = overlay.querySelector('.camera-stage');
              const rect = overlay.getBoundingClientRect();
              const stageRect = stage.getBoundingClientRect();
              return {
                left: rect.left,
                top: rect.top,
                width: rect.width,
                height: rect.height,
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
                padding: getComputedStyle(overlay).padding,
                modalRadius: getComputedStyle(modal).borderRadius,
                stageWidth: stageRect.width,
                stageHeight: stageRect.height,
                videoFit: getComputedStyle(document.getElementById('camera-video')).objectFit,
                controlsPosition: getComputedStyle(overlay.querySelector('.camera-controls')).position,
                bodyOverflow: document.body.style.overflow,
              };
            """)
            assert abs(layout['left']) <= 1 and abs(layout['top']) <= 1, layout
            assert abs(layout['width'] - layout['viewportWidth']) <= 1, layout
            assert abs(layout['height'] - layout['viewportHeight']) <= 1, layout
            assert abs(layout['stageWidth'] - layout['viewportWidth']) <= 1, layout
            assert abs(layout['stageHeight'] - layout['viewportHeight']) <= 1, layout
            assert layout['padding'] == '0px' and layout['modalRadius'] == '0px', layout
            assert layout['videoFit'] == 'cover', layout
            assert layout['controlsPosition'] == 'absolute', layout
            assert layout['bodyOverflow'] == 'hidden', layout
            print('1. Kamera öffnet randlos im Vollbild über getUserMedia:', ready)
            print('   Vollbild-Geometrie:', layout)

            shutter = client.execute("""
              const button = document.getElementById('camera-capture');
              const core = button.querySelector('.camera-shutter-core');
              const style = getComputedStyle(button);
              const coreStyle = getComputedStyle(core);
              const rect = button.getBoundingClientRect();
              return {
                titleRemoved: !document.getElementById('camera-title') &&
                  !document.querySelector('.camera-modal .modal-title'),
                dialogLabel: document.querySelector('.camera-modal').getAttribute('aria-label'),
                headerJustify: getComputedStyle(document.querySelector('.camera-modal .modal-header')).justifyContent,
                counterText: document.getElementById('camera-counter').textContent,
                counterLeft: document.getElementById('camera-counter').getBoundingClientRect().left,
                closeLeft: document.getElementById('camera-close').getBoundingClientRect().left,
                text: button.textContent.trim(),
                ariaLabel: button.getAttribute('aria-label'),
                width: rect.width,
                height: rect.height,
                coreWidth: core.getBoundingClientRect().width,
                borderWidth: style.borderTopWidth,
                borderColor: style.borderTopColor,
                borderRadius: style.borderRadius,
                padding: style.padding,
                coreColor: coreStyle.backgroundColor,
                coreRadius: coreStyle.borderRadius,
              };
            """)
            assert shutter['titleRemoved'] and shutter['dialogLabel'] == 'Kamera', shutter
            assert shutter['headerJustify'] == 'space-between', shutter
            assert shutter['counterText'] == '0 Bilder', shutter
            assert shutter['counterLeft'] < shutter['closeLeft'], shutter
            assert shutter['text'] == '' and shutter['ariaLabel'] == 'Bild aufnehmen', shutter
            assert shutter['width'] == 72 and shutter['height'] == 72, shutter
            assert 0 < shutter['coreWidth'] < shutter['width'], shutter
            assert shutter['borderWidth'] == '2px', shutter
            assert shutter['borderColor'] == 'rgb(255, 255, 255)', shutter
            assert shutter['borderRadius'] == '50%' and shutter['coreRadius'] == '50%', shutter
            assert shutter['padding'] == '5px', shutter
            assert shutter['coreColor'] == 'rgb(255, 255, 255)', shutter
            print('   Titel entfernt; weißer Kreis mit dünnem Außenring:', shutter)

            client.execute("""
              window.__capturedFrames = [];
              window.__originalToDataURL = HTMLCanvasElement.prototype.toDataURL;
              HTMLCanvasElement.prototype.toDataURL = function (...args) {
                const result = window.__originalToDataURL.apply(this, args);
                window.__capturedFrames.push(result);
                return result;
              };
            """)
            client.execute("""
              window.__captureBracket(
                { x: 1.1, y: 2.2, z: 9.3 },
                { x: 3.3, y: 4.4, z: 5.5 },
                true
              );
            """)
            captured = wait_for_capture(client, 1)
            assert captured['captureCount'] == 1 and captured['latestMatches'], captured
            assert captured['storedCount'] == 1 and captured['counterText'] == '1 Bild', captured
            assert_capture_consistent(captured)
            assert isinstance(captured['rawAcceleration']['timestamp'], (int, float)), captured
            assert captured['frame']['mediaTime'] == 12.5, captured
            assert captured['width'] > 0 and captured['height'] > 0, captured
            assert captured['mimeType'] == 'image/jpeg', captured
            assert isinstance(captured['timestamp'], (int, float)), captured
            assert captured['dataUrlLength'] > 1000, captured
            assert captured['previewAbsent'] and captured['videoVisible'], captured
            assert captured['shutterReady'] and captured['retakeHidden'], captured
            assert captured['feedbackClass'], captured
            tracks_live = client.execute("""
              return window.__lastCameraStream.getTracks().every((track) => track.readyState === 'live');
            """)
            assert tracks_live, 'Kamera-Stream wurde nach der Aufnahme gestoppt'
            client.execute('window.__firstCameraStream = window.__lastCameraStream;')
            print('2. Erstes JPEG ohne Foto-Anzeige; Live-Vorschau und Auslöser bleiben aktiv:', {
                key: value for key, value in captured.items() if key != 'timestamp'
            })

            feedback = client.execute("""
              const button = document.getElementById('camera-capture');
              window.__captureBracket(
                { x: 4.4, y: 5.5, z: 6.6 },
                { x: 8.8, y: 9.9, z: 11.0 },
                false
              );
              const animation = button.getAnimations().find(
                (item) => item.animationName === 'camera-shutter-feedback'
              );
              if (!animation) return { found: false };
              animation.pause();
              animation.currentTime = 0;
              const darkOpacity = Number(getComputedStyle(button).opacity);
              animation.currentTime = 260;
              const restoredOpacity = Number(getComputedStyle(button).opacity);
              const duration = animation.effect.getTiming().duration;
              animation.cancel();
              return {
                found: true,
                duration: duration,
                darkOpacity: darkOpacity,
                restoredOpacity: restoredOpacity,
              };
            """)
            assert feedback['found'], feedback
            assert feedback['duration'] == 260, feedback
            assert feedback['darkOpacity'] <= 0.3, feedback
            assert feedback['restoredOpacity'] >= 0.95, feedback
            print('   Auslöser-Feedback: 25 % Deckkraft bei 0 ms, wieder voll deckend bei 260 ms:', feedback)

            second = wait_for_capture(client, 2)
            assert second['captureCount'] == 2 and second['latestMatches'], second
            assert second['storedCount'] == 2 and second['counterText'] == '2 Bilder', second
            assert isinstance(second['rawAcceleration']['timestamp'], (int, float)), second
            assert_capture_consistent(second)
            assert second['previewAbsent'] and second['videoVisible'], second
            assert second['shutterReady'] and second['retakeHidden'], second
            assert second['feedbackClass'], second
            assert client.execute('return window.__cameraRequests.length;') == 1
            same_stream = client.execute(
                'return window.__lastCameraStream === window.__firstCameraStream;'
            )
            assert same_stream, 'Für das zweite Bild wurde ein neuer Kamera-Stream geöffnet'
            stored_matches = client.execute("""
              return window.PositionStarPositioning.getCaptures().map(
                (capture, index) => capture.dataUrl === window.__capturedFrames[index]
              );
            """)
            assert stored_matches == [True, True], stored_matches
            stored_motion = client.execute("""
              return window.PositionStarPositioning.getCaptures().map((capture) => ({
                raw: capture.rawAcceleration,
                imageTimestamp: capture.timestamp,
              }));
            """)
            assert len(stored_motion) == 2, stored_motion
            assert stored_motion[0]['raw'] == captured['rawAcceleration'], stored_motion
            assert stored_motion[1]['raw'] == second['rawAcceleration'], stored_motion
            for item in stored_motion:
                age = abs(item['imageTimestamp'] - item['raw']['timestamp'])
                assert age <= 1000, item

            assert client.execute('return window.__calibrationCalls;') == 0
            copy_guard = client.execute("""
              const all = window.PositionStarPositioning.getCaptures();
              const last = window.PositionStarPositioning.getLastCapture();
              const original = {
                firstX: all[0].rawAcceleration.x,
                bracketX: all[0].rawMotionBracket.before.x,
                lastY: last.rawAcceleration.y,
                interpolatedZ: last.interpolatedAcceleration.z,
                frameTime: last.frame.timestamp,
              };
              all[0].rawAcceleration.x = 999;
              all[0].rawMotionBracket.before.x = 999;
              all[0].dataUrl = 'veraendert';
              last.rawAcceleration.y = 888;
              last.interpolatedAcceleration.z = 888;
              last.frame.timestamp = 0;
              all.length = 0;
              const reread = window.PositionStarPositioning.getCaptures();
              return {
                count: reread.length,
                firstXUnchanged: reread[0].rawAcceleration.x === original.firstX,
                bracketXUnchanged: reread[0].rawMotionBracket.before.x === original.bracketX,
                lastYUnchanged: reread[1].rawAcceleration.y === original.lastY,
                interpolatedZUnchanged: reread[1].interpolatedAcceleration.z === original.interpolatedZ,
                frameTimePreserved: reread[1].frame.timestamp === original.frameTime,
                firstDataUnchanged: reread[0].dataUrl === window.__capturedFrames[0],
              };
            """)
            assert copy_guard['count'] == 2, copy_guard
            assert all(value for key, value in copy_guard.items() if key != 'count'), copy_guard

            client.execute("document.getElementById('camera-close').click();")
            closed = client.execute("""
              return {
                modalRemoved: !document.getElementById('camera-modal'),
                tracksStopped: window.__lastCameraStream.getTracks().every((track) => track.readyState === 'ended'),
                focusReturned: document.activeElement.id === 'camera-open',
                bodyOverflowRestored: document.body.style.overflow === '',
              };
            """)
            assert all(closed.values()), closed
            sky_after_close = wait_for_sky_checks(client, 2)
            assert sky_after_close['count'] == 2, sky_after_close
            assert all(status in ('sky', 'uncertain', 'no-sky') for status in sky_after_close['statuses']), sky_after_close
            assert all(isinstance(info, dict) and isinstance(info.get('starComponents'), (int, float))
                       for info in sky_after_close['infos']), sky_after_close
            print('3. Zweites Bild direkt mit demselben Stream; Schließen stoppt Stream, prüft neue Bilder und stellt Fokus her.')

            # Simuliert eine verweigerte Berechtigung und danach eine erfolgreiche
            # Wiederholung über den im Fehlerfall sichtbaren Button.
            client.execute("""
              navigator.mediaDevices.getUserMedia = function () {
                return Promise.reject(new DOMException('Verweigert', 'NotAllowedError'));
              };
              document.getElementById('camera-open').click();
            """)
            denied = wait_for_error(client)
            assert 'verweigert' in denied['message'], denied
            assert denied['retryVisible'] and denied['captureHidden'], denied
            assert denied['counterText'] == '2 Bilder', denied

            client.execute("""
              navigator.mediaDevices.getUserMedia = window.__countingGetUserMedia;
              document.getElementById('camera-retake').click();
            """)
            wait_for_camera(client)
            client.execute("document.getElementById('camera-close').click();")
            print('4. Verweigerte Kameraberechtigung wird erklärt; erneuter Versuch funktioniert:', denied['message'])

            client.execute("""
              window.__motionPermissionResults = ['denied', 'granted'];
              window.__motionRetryCameraCount = window.__cameraRequests.length;
              window.DeviceMotionEvent.requestPermission = function () {
                return Promise.resolve(window.__motionPermissionResults.shift());
              };
              document.getElementById('camera-open').click();
            """)
            motion_denied = wait_for_error(client)
            assert 'Bewegungssensor' in motion_denied['message'], motion_denied
            assert 'Ohne rohe Messwerte wird kein Bild gespeichert' in motion_denied['message'], motion_denied
            assert not motion_denied['retryVisible'] and motion_denied['captureHidden'], motion_denied
            assert motion_denied['counterText'] == '2 Bilder', motion_denied
            wait_for_video(client)
            motion_retry_visible = client.execute("""
              window.__motionRetryStream = window.__lastCameraStream;
              const button = document.getElementById('camera-motion-retry');
              return {
                visible: !button.hidden && !button.disabled,
                cameraRequests: window.__cameraRequests.length,
                expectedCameraRequests: window.__motionRetryCameraCount + 1,
                streamLive: window.__motionRetryStream.getTracks().every((track) => track.readyState === 'live'),
              };
            """)
            assert motion_retry_visible['visible'], motion_retry_visible
            assert motion_retry_visible['cameraRequests'] == motion_retry_visible['expectedCameraRequests'], motion_retry_visible
            assert motion_retry_visible['streamLive'], motion_retry_visible

            # Der Sensor-Retry darf keinen zweiten Kamera-Request auslösen.
            client.execute("document.getElementById('camera-motion-retry').click();")
            wait_for_camera(client)
            motion_retried = client.execute("""
              return {
                cameraRequests: window.__cameraRequests.length,
                expectedCameraRequests: window.__motionRetryCameraCount + 1,
                sameStream: window.__lastCameraStream === window.__motionRetryStream,
                streamLive: window.__motionRetryStream.getTracks().every((track) => track.readyState === 'live'),
              };
            """)
            assert motion_retried['cameraRequests'] == motion_retried['expectedCameraRequests'], motion_retried
            assert motion_retried['sameStream'] and motion_retried['streamLive'], motion_retried
            client.execute("document.getElementById('camera-close').click();")
            print('5. Motion-Denied bleibt mit Live-Kamera behandelbar; Sensor-Retry ohne neuen Kamera-Request.')

            # Pending sperrt Listener und Aufnahme, aber nicht den direkten
            # Kamera-Request aus der ursprünglichen Nutzer-Geste.
            client.execute("""
              if (window.__motionTimer) {
                clearInterval(window.__motionTimer);
                window.__motionTimer = null;
              }
              window.__resolveMotionPermission = null;
              window.__pendingCameraRequestCount = window.__cameraRequests.length;
              window.__pendingListenerAdds = window.__motionListenerAdds;
              window.__pendingPermissionCalls = 0;
              window.DeviceMotionEvent.requestPermission = function () {
                window.__pendingPermissionCalls += 1;
                return new Promise((resolve) => {
                  window.__resolveMotionPermission = resolve;
                });
              };
              document.getElementById('camera-open').click();
            """)
            pending_status = wait_for_status(client, 'Berechtigung für Bewegung und Orientierung')
            assert 'Warte auf die Berechtigung' in pending_status['text'], pending_status
            wait_for_video(client)
            pending_guard = client.execute("""
              const button = document.getElementById('camera-capture');
              const motionButton = document.getElementById('camera-motion-retry');
              const motionButtonInitiallyHidden = motionButton.hidden && motionButton.disabled;
              // Auch ein künstlich aktivierter Button darf kein zweites
              // natives Permission-Request auslösen.
              motionButton.hidden = false;
              motionButton.disabled = false;
              motionButton.click();
              window.__dispatchRawMotion(9.1, 9.2, 9.3);
              return {
                count: window.PositionStarPositioning.getCaptures().length,
                disabled: button.disabled,
                motionButtonInitiallyHidden: motionButtonInitiallyHidden,
                permissionCalls: window.__pendingPermissionCalls,
                cameraRequests: window.__cameraRequests.length,
                expectedCameraRequests: window.__pendingCameraRequestCount + 1,
                listenerAdds: window.__motionListenerAdds,
                expectedListenerAdds: window.__pendingListenerAdds,
              };
            """)
            assert pending_guard['count'] == 2, pending_guard
            assert pending_guard['disabled'], pending_guard
            assert pending_guard['motionButtonInitiallyHidden'], pending_guard
            assert pending_guard['permissionCalls'] == 1, pending_guard
            assert pending_guard['cameraRequests'] == pending_guard['expectedCameraRequests'], pending_guard
            assert pending_guard['listenerAdds'] == pending_guard['expectedListenerAdds'], pending_guard
            client.execute('window.__resolveMotionPermission("granted");')
            granted_status = wait_for_status(client, 'Warte auf aktuelle rohe Beschleunigungswerte')
            assert 'Warte auf aktuelle rohe Beschleunigungswerte' in granted_status['text'], granted_status
            client.execute("""
              window.__motionTimer = setInterval(function () {
                window.__dispatchRawMotion(window.__rawMotion);
              }, 100);
            """)
            wait_for_camera(client)
            granted_listener = client.execute("""
              return {
                listenerAdds: window.__motionListenerAdds,
                expectedListenerAdds: window.__pendingListenerAdds + 1,
                cameraRequests: window.__cameraRequests.length,
                expectedCameraRequests: window.__pendingCameraRequestCount + 1,
              };
            """)
            assert granted_listener['listenerAdds'] == granted_listener['expectedListenerAdds'], granted_listener
            assert granted_listener['cameraRequests'] == granted_listener['expectedCameraRequests'], granted_listener
            client.execute("document.getElementById('camera-close').click();")
            print('6. Pending sperrt Listener/Aufnahme; Kamera-Geste und Grant-Reihenfolge bleiben korrekt.')

            # Eine späte Freigabe nach close darf weder Listener noch UI reaktivieren.
            client.execute("""
              window.__resolveLateMotion = null;
              window.__lateCameraRequestCount = window.__cameraRequests.length;
              window.__lateListenerAdds = window.__motionListenerAdds;
              window.DeviceMotionEvent.requestPermission = function () {
                return new Promise((resolve) => {
                  window.__resolveLateMotion = resolve;
                });
              };
              document.getElementById('camera-open').click();
            """)
            wait_for_status(client, 'Berechtigung für Bewegung und Orientierung')
            wait_for_video(client)
            client.execute("""
              window.__lateStream = window.__lastCameraStream;
              document.getElementById('camera-close').click();
              window.__resolveLateMotion('granted');
            """)
            late = client.execute_async("""
              const done = arguments[arguments.length - 1];
              setTimeout(() => done({
                modalRemoved: !document.getElementById('camera-modal'),
                tracksStopped: window.__lateStream.getTracks().every((track) => track.readyState === 'ended'),
                cameraRequests: window.__cameraRequests.length,
                expectedCameraRequests: window.__lateCameraRequestCount + 1,
                listenerAdds: window.__motionListenerAdds,
                expectedListenerAdds: window.__lateListenerAdds,
                captureCount: window.PositionStarPositioning.getCaptures().length,
              }), 150);
            """)
            assert late['modalRemoved'] and late['tracksStopped'], late
            assert late['cameraRequests'] == late['expectedCameraRequests'], late
            assert late['listenerAdds'] == late['expectedListenerAdds'], late
            assert late['captureCount'] == 2, late
            print('7. Späte Permission-Auflösung nach close startet weder Listener noch UI.')

            # Auch getUserMedia wird deferred aufgelöst: erst nach close, dann out of order.
            client.execute("""
              delete window.DeviceMotionEvent.requestPermission;
              window.__deferredCameraRequests = [];
              navigator.mediaDevices.getUserMedia = function (constraints) {
                return new Promise((resolve) => {
                  window.__deferredCameraRequests.push({ constraints: constraints, resolve: resolve });
                });
              };
              window.__resolveDeferredCamera = function (index) {
                const request = window.__deferredCameraRequests[index];
                return window.__nativeGetUserMedia(request.constraints).then((stream) => {
                  request.resolve(stream);
                  return stream;
                });
              };
              window.PositionStarPositioning.openCamera();
              window.PositionStarPositioning.closeCamera();
            """)
            late_camera = client.execute_async("""
              const done = arguments[arguments.length - 1];
              window.__resolveDeferredCamera(0).then((stream) => {
                window.__lateCameraStream = stream;
                setTimeout(() => done({
                  modalRemoved: !document.getElementById('camera-modal'),
                  tracksStopped: stream.getTracks().every((track) => track.readyState === 'ended'),
                }), 150);
              });
            """)
            assert late_camera['modalRemoved'] and late_camera['tracksStopped'], late_camera

            client.execute("""
              window.__deferredCameraRequests = [];
              window.PositionStarPositioning.openCamera();
              window.PositionStarPositioning.openCamera();
            """)
            client.execute("""
              window.__resolveDeferredCamera(1).then((stream) => {
                window.__streamB = stream;
              });
            """)
            wait_for_camera(client)
            client.execute("""
              window.__resolveDeferredCamera(0).then((stream) => {
                window.__streamA = stream;
              });
            """)
            out_of_order = client.execute_async("""
              const done = arguments[arguments.length - 1];
              setTimeout(() => done({
                currentIsB: document.getElementById('camera-video').srcObject === window.__streamB,
                aStopped: window.__streamA.getTracks().every((track) => track.readyState === 'ended'),
                bLive: window.__streamB.getTracks().every((track) => track.readyState === 'live'),
                captureCount: window.PositionStarPositioning.getCaptures().length,
              }), 150);
            """)
            assert out_of_order['currentIsB'] and out_of_order['aStopped'], out_of_order
            assert out_of_order['bLive'] and out_of_order['captureCount'] == 2, out_of_order
            client.execute("""
              document.getElementById('camera-close').click();
              navigator.mediaDevices.getUserMedia = window.__countingGetUserMedia;
            """)
            print('8. Deferred getUserMedia nach close und out of order wird korrekt verworfen.')

            # Alte und zukünftige Event-Zeitstempel werden verworfen.
            client.execute("""
              delete window.DeviceMotionEvent.requestPermission;
              document.getElementById('camera-open').click();
            """)
            wait_for_camera(client)
            client.execute('clearInterval(window.__motionTimer);')
            stale = client.execute_async("""
              const done = arguments[arguments.length - 1];
              const deadline = Date.now() + 3000;
              (function check() {
                const button = document.getElementById('camera-capture');
                if (button.disabled) {
                  done({ disabled: true });
                  return;
                }
                if (Date.now() > deadline) {
                  done({ disabled: false });
                  return;
                }
                setTimeout(check, 100);
              })();
            """)
            assert stale['disabled'], stale
            client.execute('window.__dispatchRawMotion(7.7, 8.8, 9.9);')
            wait_for_camera(client)
            old_event = client.execute("""
              window.__dispatchRawMotion(8.1, 8.2, 8.3, performance.now() - 2000);
              return { disabled: document.getElementById('camera-capture').disabled };
            """)
            assert not old_event['disabled'], old_event

            client.execute('window.__dispatchRawMotion(7.4, 7.5, 7.6);')
            future_event = client.execute("""
              window.__dispatchRawMotion(8.4, 8.5, 8.6, performance.now() + 5000);
              return { disabled: document.getElementById('camera-capture').disabled };
            """)
            assert not future_event['disabled'], future_event
            client.execute("""
              window.__captureBracket(
                { x: 7.4, y: 7.5, z: 7.6 },
                { x: 7.4, y: 7.5, z: 7.6 },
                false
              );
            """)
            third = wait_for_capture(client, 3)
            assert third['captureCount'] == 3 and third['storedCount'] == 3, third
            assert third['counterText'] == '3 Bilder', third
            assert_capture_consistent(third)
            print('9. Alte/zukünftige Events überschreiben ein frisches Referenzsample nicht.')

            # Auch eine zu lange JPEG-Kodierung darf kein Capture mit altem Sample speichern.
            encoding_guard = client.execute("""
              HTMLCanvasElement.prototype.toDataURL = function (...args) {
                const start = Date.now();
                while (Date.now() - start < 1100) {}
                return window.__originalToDataURL.apply(this, args);
              };
              window.__captureBracket(
                { x: 6.1, y: 6.2, z: 6.3 },
                { x: 6.4, y: 6.5, z: 6.6 },
                false
              );
              const result = {
                count: window.PositionStarPositioning.getCaptures().length,
                counter: document.getElementById('camera-counter').textContent,
                error: document.getElementById('camera-error').textContent,
              };
              HTMLCanvasElement.prototype.toDataURL = window.__originalToDataURL;
              return result;
            """)
            assert encoding_guard['count'] == 3, encoding_guard
            assert encoding_guard['counter'] == '3 Bilder', encoding_guard
            assert 'zu alt geworden' in encoding_guard['error'], encoding_guard
            client.execute("document.getElementById('camera-close').click();")
            client.execute('clearInterval(window.__motionTimer);')
            assert client.execute('return window.__calibrationCalls;') == 0
            print('10. Zu lange JPEG-Kodierung verwirft das Capture statt alte Rohdaten zu speichern.')

            client.execute("""
              window.__motionTimer = setInterval(function () {
                window.__dispatchRawMotion(window.__rawMotion);
              }, 100);
              HTMLVideoElement.prototype.requestVideoFrameCallback = undefined;
              document.getElementById('camera-open').click();
            """)
            wait_for_camera(client)
            missing_frame_api = client.execute("""
              const before = window.PositionStarPositioning.getCaptures().length;
              document.getElementById('camera-capture').click();
              return {
                before: before,
                after: window.PositionStarPositioning.getCaptures().length,
                error: document.getElementById('camera-error').textContent,
              };
            """)
            assert missing_frame_api['before'] == missing_frame_api['after'] == 3, missing_frame_api
            assert 'keine Frame-Zeitstempel' in missing_frame_api['error'], missing_frame_api
            client.execute("document.getElementById('camera-close').click();")
            client.execute('clearInterval(window.__motionTimer);')
            print('11. Fehlende Frame-Zeit-API verhindert eine scheinbar präzise Interpolation.')

            # Ein retainter Retake-Button darf nach close keine Null-UI mehr anfassen.
            client.execute("document.getElementById('camera-open').click();")
            wait_for_video(client)
            detached = client.execute("""
              window.__detachedRetake = document.getElementById('camera-retake');
              window.__detachedMotionRetry = document.getElementById('camera-motion-retry');
              window.__detachedStream = window.__lastCameraStream;
              document.getElementById('camera-close').click();
              let error = null;
              try {
                window.__detachedRetake.click();
                window.__detachedMotionRetry.click();
              } catch (caught) {
                error = String(caught);
              }
              return {
                error: error,
                modalRemoved: !document.getElementById('camera-modal'),
                tracksStopped: window.__detachedStream.getTracks().every((track) => track.readyState === 'ended'),
              };
            """)
            assert detached['error'] is None, detached
            assert detached['modalRemoved'] and detached['tracksStopped'], detached

            # Ein überlappender Neustart stoppt den alten Stream sofort,
            # auch wenn die neue Motion-Berechtigung noch pending ist.
            client.execute("document.getElementById('camera-open').click();")
            wait_for_video(client)
            reopen_guard = client.execute("""
              const requestCount = window.__cameraRequests.length;
              const permissionCount = window.__motionListenerAdds;
              const currentStream = window.__lastCameraStream;
              window.__detachedRetake.click();
              window.__detachedMotionRetry.click();
              return {
                requestsUnchanged: window.__cameraRequests.length === requestCount,
                listenersUnchanged: window.__motionListenerAdds === permissionCount,
                streamUnchanged: window.__lastCameraStream === currentStream,
              };
            """)
            assert all(reopen_guard.values()), reopen_guard
            overlap = client.execute("""
              window.__overlapOldStream = window.__lastCameraStream;
              window.__overlapRequestCount = window.__cameraRequests.length;
              window.__overlapListenerAdds = window.__motionListenerAdds;
              window.__resolveOverlapMotion = null;
              window.DeviceMotionEvent.requestPermission = function () {
                return new Promise((resolve) => {
                  window.__resolveOverlapMotion = resolve;
                });
              };
              document.getElementById('camera-retake').click();
              return {
                oldTracksStopped: window.__overlapOldStream.getTracks().every((track) => track.readyState === 'ended'),
                cameraRequests: window.__cameraRequests.length,
                expectedCameraRequests: window.__overlapRequestCount + 1,
                modalPresent: Boolean(document.getElementById('camera-modal')),
              };
            """)
            assert overlap['oldTracksStopped'], overlap
            assert overlap['cameraRequests'] == overlap['expectedCameraRequests'], overlap
            assert overlap['modalPresent'], overlap
            client.execute("""
              document.getElementById('camera-close').click();
              window.__resolveOverlapMotion('granted');
            """)
            overlap_late = client.execute_async("""
              const done = arguments[arguments.length - 1];
              setTimeout(() => done({
                modalRemoved: !document.getElementById('camera-modal'),
                listenerAdds: window.__motionListenerAdds,
                expectedListenerAdds: window.__overlapListenerAdds,
              }), 150);
            """)
            assert overlap_late['modalRemoved'], overlap_late
            assert overlap_late['listenerAdds'] == overlap_late['expectedListenerAdds'], overlap_late
            print('12. Verwaister Retake und überlappender Neustart sind racesicher.')

            # Auch ein Kamera-Fehler nach erteilter Motion-Freigabe räumt den Listener auf.
            client.execute("""
              window.__failureListenerAdds = window.__motionListenerAdds;
              window.__failureListenerRemoves = window.__motionListenerRemoves;
              window.__rejectFailureCamera = null;
              window.DeviceMotionEvent.requestPermission = function () {
                return Promise.resolve('granted');
              };
              navigator.mediaDevices.getUserMedia = function () {
                return new Promise((resolve, reject) => {
                  window.__rejectFailureCamera = reject;
                });
              };
              document.getElementById('camera-open').click();
            """)
            grant_before_failure = client.execute_async("""
              const done = arguments[arguments.length - 1];
              const deadline = Date.now() + 5000;
              (function check() {
                if (window.__motionListenerAdds > window.__failureListenerAdds) {
                  const result = {
                    listenerAdded: true,
                    adds: window.__motionListenerAdds,
                    expectedAdds: window.__failureListenerAdds + 1,
                  };
                  window.__rejectFailureCamera(new DOMException('Verweigert', 'NotAllowedError'));
                  done(result);
                  return;
                }
                if (Date.now() > deadline) {
                  done({ listenerAdded: false });
                  return;
                }
                setTimeout(check, 20);
              })();
            """)
            assert grant_before_failure['listenerAdded'], grant_before_failure
            assert grant_before_failure['adds'] == grant_before_failure['expectedAdds'], grant_before_failure
            camera_failure = wait_for_error(client)
            assert 'Kamera' in camera_failure['message'], camera_failure
            listener_cleanup = client.execute_async("""
              const done = arguments[arguments.length - 1];
              setTimeout(() => done({
                activeBefore: window.__failureListenerAdds - window.__failureListenerRemoves,
                activeAfter: window.__motionListenerAdds - window.__motionListenerRemoves,
                captureCount: window.PositionStarPositioning.getCaptures().length,
              }), 150);
            """)
            assert listener_cleanup['activeAfter'] == listener_cleanup['activeBefore'], listener_cleanup
            assert listener_cleanup['captureCount'] == 3, listener_cleanup
            client.execute("document.getElementById('camera-close').click();")
            print('13. Kamera-Fehler nach Motion-Grant entfernt den Sensor-Listener.')

            # Motion-Denied während eines noch pending Kamera-Requests darf
            # weder einen zweiten Kamera- noch einen zweiten Motion-Request auslösen.
            client.execute("""
              window.__pendingCameraCalls = 0;
              window.__pendingNativeMotionCalls = 0;
              window.__resolvePendingCamera = null;
              window.DeviceMotionEvent.requestPermission = function () {
                window.__pendingNativeMotionCalls += 1;
                return Promise.resolve('denied');
              };
              navigator.mediaDevices.getUserMedia = function (constraints) {
                window.__pendingCameraCalls += 1;
                return new Promise((resolve, reject) => {
                  window.__resolvePendingCamera = function () {
                    window.__nativeGetUserMedia(constraints).then((stream) => {
                      window.__lastCameraStream = stream;
                      resolve(stream);
                    }, reject);
                  };
                });
              };
              document.getElementById('camera-open').click();
            """)
            pending_denial = wait_for_error(client)
            assert 'Bewegungssensor' in pending_denial['message'], pending_denial
            pending_requests = client.execute("""
              const retake = document.getElementById('camera-retake');
              const motionRetry = document.getElementById('camera-motion-retry');
              const initiallyHidden = retake.hidden && motionRetry.hidden;
              retake.hidden = false;
              retake.click();
              motionRetry.hidden = false;
              motionRetry.disabled = false;
              motionRetry.click();
              return {
                initiallyHidden: initiallyHidden,
                cameraCalls: window.__pendingCameraCalls,
                motionCalls: window.__pendingNativeMotionCalls,
              };
            """)
            assert pending_requests['initiallyHidden'], pending_requests
            assert pending_requests['cameraCalls'] == 1, pending_requests
            assert pending_requests['motionCalls'] == 1, pending_requests
            client.execute('window.__resolvePendingCamera();')
            wait_for_video(client)
            settled_retry = client.execute("""
              const motionRetry = document.getElementById('camera-motion-retry');
              return {
                motionRetryVisible: !motionRetry.hidden && !motionRetry.disabled,
                retakeHidden: document.getElementById('camera-retake').hidden,
                cameraCalls: window.__pendingCameraCalls,
                motionCalls: window.__pendingNativeMotionCalls,
              };
            """)
            assert settled_retry['motionRetryVisible'] and settled_retry['retakeHidden'], settled_retry
            assert settled_retry['cameraCalls'] == 1 and settled_retry['motionCalls'] == 1, settled_retry
            client.execute("document.getElementById('camera-close').click();")
            print('14. Pending Kamera-Request blockiert doppelte Retake-/Motion-Requests.')

            # Kamera-Fehler während einer pending Motion-Anfrage: Der Retake
            # teilt dieselbe native Motion-Anfrage statt eine zweite zu starten.
            client.execute("""
              window.__sharedMotionCalls = 0;
              window.__sharedCameraCalls = 0;
              window.__sharedListenerAdds = window.__motionListenerAdds;
              window.__resolveSharedMotion = null;
              window.DeviceMotionEvent.requestPermission = function () {
                window.__sharedMotionCalls += 1;
                return new Promise((resolve) => {
                  window.__resolveSharedMotion = resolve;
                });
              };
              navigator.mediaDevices.getUserMedia = function (constraints) {
                window.__sharedCameraCalls += 1;
                if (window.__sharedCameraCalls === 1) {
                  return Promise.reject(new DOMException('Verweigert', 'NotAllowedError'));
                }
                return window.__nativeGetUserMedia(constraints).then((stream) => {
                  window.__lastCameraStream = stream;
                  return stream;
                });
              };
              document.getElementById('camera-open').click();
            """)
            shared_failure = wait_for_error(client)
            assert 'Kamera' in shared_failure['message'], shared_failure
            client.execute("document.getElementById('camera-retake').click();")
            wait_for_video(client)
            shared_pending = client.execute("""
              return {
                motionCalls: window.__sharedMotionCalls,
                cameraCalls: window.__sharedCameraCalls,
                listenerAdds: window.__motionListenerAdds,
                expectedListenerAdds: window.__sharedListenerAdds,
              };
            """)
            assert shared_pending['motionCalls'] == 1, shared_pending
            assert shared_pending['cameraCalls'] == 2, shared_pending
            assert shared_pending['listenerAdds'] == shared_pending['expectedListenerAdds'], shared_pending
            client.execute("""
              window.__resolveSharedMotion('granted');
              window.__motionTimer = setInterval(function () {
                window.__dispatchRawMotion(window.__rawMotion);
              }, 100);
            """)
            wait_for_camera(client)
            shared_granted = client.execute("""
              return {
                motionCalls: window.__sharedMotionCalls,
                listenerAdds: window.__motionListenerAdds,
                expectedListenerAdds: window.__sharedListenerAdds + 1,
              };
            """)
            assert shared_granted['motionCalls'] == 1, shared_granted
            assert shared_granted['listenerAdds'] == shared_granted['expectedListenerAdds'], shared_granted
            client.execute("document.getElementById('camera-close').click();")
            client.execute('clearInterval(window.__motionTimer);')
            print('15. Kamera-Fehler bei pending Motion teilt die native Anfrage ohne Duplikat.')

            # Galerie mit den drei zuvor aufgenommenen Bildern: Einzel- und
            # Gesamtauswahl sind Toggles, Löschen verändert denselben Bestand.
            sky_before_gallery = wait_for_sky_checks(client, 3)
            assert sky_before_gallery['count'] == 3, sky_before_gallery
            client.execute("""
              document.getElementById('gallery-open').focus();
              document.getElementById('gallery-open').click();
            """)
            gallery_initial = client.execute("""
              const captures = window.PositionStarPositioning.getCaptures();
              const items = Array.from(document.querySelectorAll('.gallery-item'));
              window.__gallerySampleDataUrl = captures[0].dataUrl;
              return {
                modalPresent: Boolean(document.getElementById('gallery-modal')),
                itemCount: items.length,
                ids: items.map((item) => item.dataset.captureId),
                expectedIds: captures.map((capture) => String(capture.id)),
                statuses: captures.map((capture) => capture.skyCheck),
                warningCount: document.querySelectorAll('.gallery-warning').length,
                sampleDataUrl: captures[0].dataUrl,
                imagesMatch: items.every((item, index) =>
                  item.querySelector('img').getAttribute('src') === captures[index].dataUrl
                ),
                countText: document.getElementById('gallery-count').textContent,
                selectAllText: document.getElementById('gallery-select-all').textContent,
                deleteDisabled: document.getElementById('gallery-delete').disabled,
                deleteHintAbsent: !document.getElementById('gallery-delete-hint'),
                emptyHidden: document.getElementById('gallery-empty').hidden,
                bodyOverflow: document.body.style.overflow,
              };
            """)
            assert gallery_initial['modalPresent'] and gallery_initial['itemCount'] == 3, gallery_initial
            assert gallery_initial['deleteHintAbsent'], gallery_initial
            assert gallery_initial['ids'] == gallery_initial['expectedIds'], gallery_initial
            assert gallery_initial['imagesMatch'], gallery_initial
            assert gallery_initial['countText'] == '3 Bilder', gallery_initial
            assert gallery_initial['selectAllText'] == 'Alle', gallery_initial
            assert gallery_initial['deleteDisabled'] and gallery_initial['emptyHidden'], gallery_initial
            assert gallery_initial['bodyOverflow'] == 'hidden', gallery_initial
            assert all(status in ('sky', 'uncertain', 'no-sky') for status in gallery_initial['statuses']), gallery_initial
            expected_warnings = sum(1 for status in gallery_initial['statuses'] if status in ('no-sky', 'uncertain'))
            assert gallery_initial['warningCount'] == expected_warnings, gallery_initial
            gallery_ids = gallery_initial['ids']

            client.execute("""
              window.__staleGalleryItem = document.querySelector('.gallery-item');
              window.PositionGallery.closeGallery();
              document.getElementById('gallery-open').focus();
              document.getElementById('gallery-open').click();
              window.__staleGalleryItem.click();
            """)
            stale_reopen = client.execute("""
              return {
                selectedIds: window.PositionGallery.getSelectedIds(),
                deleteDisabled: document.getElementById('gallery-delete').disabled,
                itemCount: document.querySelectorAll('.gallery-item').length,
                modalPresent: Boolean(document.getElementById('gallery-modal')),
              };
            """)
            assert stale_reopen['selectedIds'] == [] and stale_reopen['deleteDisabled'], stale_reopen
            assert stale_reopen['itemCount'] == 3 and stale_reopen['modalPresent'], stale_reopen

            client.execute("document.querySelector('.gallery-item').click();")
            single_selection = client.execute("""
              const item = document.querySelector('.gallery-item');
              return {
                selectedIds: window.PositionGallery.getSelectedIds(),
                ariaSelected: item.getAttribute('aria-selected'),
                selectedClass: item.classList.contains('is-selected'),
                deleteDisabled: document.getElementById('gallery-delete').disabled,
                selectAllText: document.getElementById('gallery-select-all').textContent,
              };
            """)
            assert single_selection['selectedIds'] == [gallery_ids[0]], single_selection
            assert single_selection['ariaSelected'] == 'true' and single_selection['selectedClass'], single_selection
            assert not single_selection['deleteDisabled'], single_selection
            assert single_selection['selectAllText'] == 'Alle', single_selection

            client.execute("document.querySelector('.gallery-item').click();")
            single_cleared = client.execute("""
              return {
                selectedIds: window.PositionGallery.getSelectedIds(),
                ariaSelected: document.querySelector('.gallery-item').getAttribute('aria-selected'),
                deleteDisabled: document.getElementById('gallery-delete').disabled,
              };
            """)
            assert single_cleared['selectedIds'] == [], single_cleared
            assert single_cleared['ariaSelected'] == 'false' and single_cleared['deleteDisabled'], single_cleared

            client.execute("document.getElementById('gallery-select-all').click();")
            all_selected = client.execute("""
              return {
                selectedIds: window.PositionGallery.getSelectedIds(),
                text: document.getElementById('gallery-select-all').textContent,
                pressed: document.getElementById('gallery-select-all').getAttribute('aria-pressed'),
                allMarked: Array.from(document.querySelectorAll('.gallery-item')).every(
                  (item) => item.getAttribute('aria-selected') === 'true'
                ),
              };
            """)
            assert all_selected['selectedIds'] == gallery_ids, all_selected
            assert all_selected['text'] == 'Alle' and all_selected['pressed'] == 'true', all_selected
            assert all_selected['allMarked'], all_selected

            client.execute("document.getElementById('gallery-select-all').click();")
            all_cleared = client.execute("""
              return {
                selectedIds: window.PositionGallery.getSelectedIds(),
                text: document.getElementById('gallery-select-all').textContent,
                deleteDisabled: document.getElementById('gallery-delete').disabled,
                noneMarked: Array.from(document.querySelectorAll('.gallery-item')).every(
                  (item) => item.getAttribute('aria-selected') === 'false'
                ),
              };
            """)
            assert all_cleared['selectedIds'] == [], all_cleared
            assert all_cleared['text'] == 'Alle' and all_cleared['deleteDisabled'], all_cleared
            assert all_cleared['noneMarked'], all_cleared

            client.execute("document.querySelector('.gallery-item').click();")
            partial_before = client.execute('return window.PositionGallery.getSelectedIds();')
            assert partial_before == [gallery_ids[0]], partial_before
            client.execute("document.getElementById('gallery-select-all').click();")
            partial_after = client.execute("""
              return {
                selectedIds: window.PositionGallery.getSelectedIds(),
                deleteDisabled: document.getElementById('gallery-delete').disabled,
                allUnmarked: Array.from(document.querySelectorAll('.gallery-item')).every(
                  (item) => item.getAttribute('aria-selected') === 'false'
                ),
                selectAllPressed: document.getElementById('gallery-select-all').getAttribute('aria-pressed'),
              };
            """)
            assert partial_after['selectedIds'] == [], partial_after
            assert partial_after['deleteDisabled'] and partial_after['allUnmarked'], partial_after
            assert partial_after['selectAllPressed'] == 'false', partial_after

            client.execute("""
              const items = document.querySelectorAll('.gallery-item');
              items[0].click();
              items[1].click();
              window.__staleAfterDeleteItem = items[0];
            """)
            short_press = press_delete(client, 300)
            assert short_press['during']['captureCount'] == 3, short_press
            assert 0 < short_press['during']['progress'] < 100, short_press
            assert short_press['during']['holding'], short_press
            assert short_press['during']['fillBackground'] == 'rgb(220, 38, 38)', short_press
            assert short_press['during']['fillClip'] != short_press['initialClip'], short_press
            assert short_press['captureCount'] == 3, short_press
            assert short_press['afterClip'] == short_press['initialClip'], short_press
            assert short_press['afterProgress'] == 0 and not short_press['afterHolding'], short_press

            partial_hold = hold_delete(client)
            assert partial_hold['sample']['captureCount'] == 3, partial_hold
            assert partial_hold['sample']['holding'], partial_hold
            assert partial_hold['sample']['progress'] > short_press['during']['progress'], partial_hold
            assert partial_hold['sample']['fillBackground'] == 'rgb(220, 38, 38)', partial_hold
            assert partial_hold['sample']['fillClip'] != partial_hold['initialClip'], partial_hold
            assert partial_hold['captureCount'] == 1, partial_hold
            assert partial_hold['finalClip'] == partial_hold['initialClip'], partial_hold
            assert partial_hold['finalProgress'] == 0 and not partial_hold['finalHolding'], partial_hold

            after_partial_delete = client.execute("""
              const captures = window.PositionStarPositioning.getCaptures();
              const items = document.querySelectorAll('.gallery-item');
              return {
                remainingIds: captures.map((capture) => String(capture.id)),
                itemCount: items.length,
                countText: document.getElementById('gallery-count').textContent,
                selectedIds: window.PositionGallery.getSelectedIds(),
                deleteDisabled: document.getElementById('gallery-delete').disabled,
              };
            """)
            assert after_partial_delete['remainingIds'] == [gallery_ids[2]], after_partial_delete
            assert after_partial_delete['itemCount'] == 1, after_partial_delete
            assert after_partial_delete['countText'] == '1 Bild', after_partial_delete
            assert after_partial_delete['selectedIds'] == [] and after_partial_delete['deleteDisabled'], after_partial_delete

            client.execute("window.__staleAfterDeleteItem.click();")
            stale_rerender = client.execute("""
              return {
                selectedIds: window.PositionGallery.getSelectedIds(),
                deleteDisabled: document.getElementById('gallery-delete').disabled,
                remainingMarked: document.querySelector('.gallery-item').getAttribute('aria-selected'),
              };
            """)
            assert stale_rerender['selectedIds'] == [] and stale_rerender['deleteDisabled'], stale_rerender
            assert stale_rerender['remainingMarked'] == 'false', stale_rerender

            client.execute("document.getElementById('gallery-select-all').click();")
            client.execute("document.getElementById('gallery-select-all').click();")
            client.execute("document.getElementById('gallery-select-all').click();")
            final_hold = hold_delete(client)
            assert final_hold['sample']['captureCount'] == 1, final_hold
            assert final_hold['sample']['holding'], final_hold
            assert final_hold['captureCount'] == 0, final_hold
            assert final_hold['finalClip'] == final_hold['initialClip'], final_hold
            assert final_hold['finalProgress'] == 0 and not final_hold['finalHolding'], final_hold
            gallery_empty = client.execute("""
              return {
                captureCount: window.PositionStarPositioning.getCaptures().length,
                itemCount: document.querySelectorAll('.gallery-item').length,
                countText: document.getElementById('gallery-count').textContent,
                emptyVisible: !document.getElementById('gallery-empty').hidden,
                gridHidden: document.getElementById('gallery-grid').hidden,
                selectAllDisabled: document.getElementById('gallery-select-all').disabled,
                deleteDisabled: document.getElementById('gallery-delete').disabled,
                selectAllText: document.getElementById('gallery-select-all').textContent,
              };
            """)
            assert gallery_empty['captureCount'] == 0 and gallery_empty['itemCount'] == 0, gallery_empty
            assert gallery_empty['countText'] == '0 Bilder', gallery_empty
            assert gallery_empty['emptyVisible'] and gallery_empty['gridHidden'], gallery_empty
            assert gallery_empty['selectAllDisabled'] and gallery_empty['deleteDisabled'], gallery_empty
            assert gallery_empty['selectAllText'] == 'Alle', gallery_empty

            client.execute("document.getElementById('gallery-close').click();")
            gallery_closed = client.execute("""
              return {
                modalRemoved: !document.getElementById('gallery-modal'),
                focusReturned: document.activeElement.id === 'gallery-open',
                bodyOverflowRestored: document.body.style.overflow === '',
              };
            """)
            assert all(gallery_closed.values()), gallery_closed
            print('16. Galerie: Toggles und Hold-to-Delete mit rotem Fortschritt nach 1 s funktionieren.')

            synthetic_gallery = client.execute("""
              const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
              window.__originalGetCaptures = window.PositionStarPositioning.getCaptures;
              window.__syntheticCaptures = [
                { id: 'synthetic-no-sky', dataUrl: pixel, skyCheck: 'no-sky' },
                { id: 'synthetic-uncertain', dataUrl: pixel, skyCheck: 'uncertain' },
                { id: 'synthetic-sky', dataUrl: pixel, skyCheck: 'sky' },
              ];
              window.PositionStarPositioning.getCaptures = function () {
                return window.__syntheticCaptures;
              };
              document.getElementById('gallery-open').click();
              const red = document.querySelector('.gallery-warning:not(.gallery-warning-uncertain)');
              const yellow = document.querySelector('.gallery-warning-uncertain');
              const redStyle = red ? getComputedStyle(red) : null;
              const yellowStyle = yellow ? getComputedStyle(yellow) : null;
              const items = Array.from(document.querySelectorAll('.gallery-item'));
              return {
                modalPresent: Boolean(document.getElementById('gallery-modal')),
                itemCount: items.length,
                warningCount: document.querySelectorAll('.gallery-warning').length,
                redCount: document.querySelectorAll('.gallery-warning:not(.gallery-warning-uncertain)').length,
                yellowCount: document.querySelectorAll('.gallery-warning-uncertain').length,
                redColor: redStyle ? redStyle.borderBottomColor : null,
                yellowColor: yellowStyle ? yellowStyle.borderBottomColor : null,
                warningTop: redStyle ? redStyle.top : null,
                warningRight: redStyle ? redStyle.right : null,
                redAria: red ? red.getAttribute('aria-label') : null,
                yellowAria: yellow ? yellow.getAttribute('aria-label') : null,
                noSkyItemAria: items.length ? items[0].getAttribute('aria-label') : null,
                uncertainItemAria: items.length > 1 ? items[1].getAttribute('aria-label') : null,
                skyItemAria: items.length > 2 ? items[2].getAttribute('aria-label') : null,
              };
            """)
            assert synthetic_gallery['modalPresent'] and synthetic_gallery['itemCount'] == 3, synthetic_gallery
            assert synthetic_gallery['warningCount'] == 2, synthetic_gallery
            assert synthetic_gallery['redCount'] == 1 and synthetic_gallery['yellowCount'] == 1, synthetic_gallery
            assert synthetic_gallery['redColor'] == 'rgb(220, 38, 38)', synthetic_gallery
            assert synthetic_gallery['yellowColor'] == 'rgb(234, 179, 8)', synthetic_gallery
            assert synthetic_gallery['warningTop'] == '6px' and synthetic_gallery['warningRight'] == '6px', synthetic_gallery
            assert synthetic_gallery['redAria'] == 'Kein Sternenhimmel erkannt', synthetic_gallery
            assert synthetic_gallery['yellowAria'] == 'Sternenhimmel nicht eindeutig erkannt', synthetic_gallery
            assert 'kein Sternenhimmel erkannt' in synthetic_gallery['noSkyItemAria'], synthetic_gallery
            assert 'nicht eindeutig erkannt' in synthetic_gallery['uncertainItemAria'], synthetic_gallery
            assert 'Sternenhimmel' not in synthetic_gallery['skyItemAria'], synthetic_gallery
            client.execute("""
              window.PositionGallery.closeGallery();
              window.PositionStarPositioning.getCaptures = window.__originalGetCaptures;
              delete window.__originalGetCaptures;
              delete window.__syntheticCaptures;
            """)
            print('17. Galerie zeigt rote und gelbe Warn Dreiecke nur für no-sky und unsichere Bilder oben rechts.')

            filter_test = client.execute("""
              const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
              window.__originalGetCaptures = window.PositionStarPositioning.getCaptures;
              window.__originalClearSkyMarking = window.PositionStarPositioning.clearSkyMarking;
              window.__syntheticCaptures = [
                { id: 'synthetic-no-sky', dataUrl: pixel, skyCheck: 'no-sky' },
                { id: 'synthetic-uncertain', dataUrl: pixel, skyCheck: 'uncertain' },
                { id: 'synthetic-sky', dataUrl: pixel, skyCheck: 'sky' },
              ];
              window.PositionStarPositioning.getCaptures = function () {
                return window.__syntheticCaptures.map((capture) => Object.assign({}, capture));
              };
              window.PositionStarPositioning.clearSkyMarking = function (ids) {
                const requested = new Set(ids.map(String));
                window.__syntheticCaptures.forEach((capture) => {
                  if (requested.has(String(capture.id))) capture.skyCheck = 'sky';
                });
                document.dispatchEvent(new CustomEvent('position-captures-changed'));
                return true;
              };
              document.getElementById('gallery-open').click();
              const filter = document.getElementById('gallery-filter-marked');
              return {
                itemCount: document.querySelectorAll('.gallery-item').length,
                warningCount: document.querySelectorAll('.gallery-warning').length,
                filterText: filter.textContent,
                filterPressed: filter.getAttribute('aria-pressed'),
                unmarkDisabled: document.getElementById('gallery-unmark').disabled,
                unmarkText: document.getElementById('gallery-unmark').textContent,
                countText: document.getElementById('gallery-count').textContent,
              };
            """)
            assert filter_test['itemCount'] == 3 and filter_test['warningCount'] == 2, filter_test
            assert filter_test['filterText'] == 'Nur markierte' and filter_test['filterPressed'] == 'false', filter_test
            assert filter_test['unmarkDisabled'] and filter_test['unmarkText'] == 'Markierung entfernen', filter_test
            assert filter_test['countText'] == '3 Bilder', filter_test

            client.execute("document.getElementById('gallery-filter-marked').click();")
            marked_view = client.execute("""
              const filter = document.getElementById('gallery-filter-marked');
              return {
                itemCount: document.querySelectorAll('.gallery-item').length,
                warningCount: document.querySelectorAll('.gallery-warning').length,
                filterText: filter.textContent,
                filterPressed: filter.getAttribute('aria-pressed'),
                countText: document.getElementById('gallery-count').textContent,
                emptyHidden: document.getElementById('gallery-empty').hidden,
              };
            """)
            assert marked_view['itemCount'] == 2 and marked_view['warningCount'] == 2, marked_view
            assert marked_view['filterText'] == 'Alle Bilder' and marked_view['filterPressed'] == 'true', marked_view
            assert marked_view['countText'] == '2 markierte Bilder' and marked_view['emptyHidden'], marked_view

            client.execute("document.getElementById('gallery-select-all').click();")
            marked_selected = client.execute("""
              return {
                selectedIds: window.PositionGallery.getSelectedIds(),
                unmarkDisabled: document.getElementById('gallery-unmark').disabled,
                unmarkText: document.getElementById('gallery-unmark').textContent,
              };
            """)
            assert marked_selected['selectedIds'] == ['synthetic-no-sky', 'synthetic-uncertain'], marked_selected
            assert not marked_selected['unmarkDisabled'], marked_selected
            assert marked_selected['unmarkText'] == 'Markierung entfernen (2)', marked_selected

            client.execute("document.getElementById('gallery-unmark').click();")
            unmarked_view = client.execute("""
              const filter = document.getElementById('gallery-filter-marked');
              return {
                statuses: window.__syntheticCaptures.map((capture) => capture.skyCheck),
                selectedIds: window.PositionGallery.getSelectedIds(),
                itemCount: document.querySelectorAll('.gallery-item').length,
                warningCount: document.querySelectorAll('.gallery-warning').length,
                emptyVisible: !document.getElementById('gallery-empty').hidden,
                emptyText: document.getElementById('gallery-empty').textContent,
                countText: document.getElementById('gallery-count').textContent,
                filterText: filter.textContent,
                unmarkDisabled: document.getElementById('gallery-unmark').disabled,
                selectAllDisabled: document.getElementById('gallery-select-all').disabled,
              };
            """)
            assert unmarked_view['statuses'] == ['sky', 'sky', 'sky'], unmarked_view
            assert unmarked_view['selectedIds'] == [], unmarked_view
            assert unmarked_view['itemCount'] == 0 and unmarked_view['warningCount'] == 0, unmarked_view
            assert unmarked_view['emptyVisible'] and unmarked_view['emptyText'] == 'Keine markierten Bilder vorhanden.', unmarked_view
            assert unmarked_view['countText'] == '0 markierte Bilder', unmarked_view
            assert unmarked_view['filterText'] == 'Alle Bilder', unmarked_view
            assert unmarked_view['unmarkDisabled'] and unmarked_view['selectAllDisabled'], unmarked_view

            client.execute("document.getElementById('gallery-filter-marked').click();")
            all_again = client.execute("""
              return {
                itemCount: document.querySelectorAll('.gallery-item').length,
                warningCount: document.querySelectorAll('.gallery-warning').length,
                countText: document.getElementById('gallery-count').textContent,
                filterText: document.getElementById('gallery-filter-marked').textContent,
              };
            """)
            assert all_again['itemCount'] == 3 and all_again['warningCount'] == 0, all_again
            assert all_again['countText'] == '3 Bilder' and all_again['filterText'] == 'Nur markierte', all_again
            client.execute("""
              window.PositionGallery.closeGallery();
              window.PositionStarPositioning.getCaptures = window.__originalGetCaptures;
              window.PositionStarPositioning.clearSkyMarking = window.__originalClearSkyMarking;
              delete window.__originalGetCaptures;
              delete window.__originalClearSkyMarking;
              delete window.__syntheticCaptures;
            """)
            print('18. Galerie-Filter zeigt nur Markierte und Markierung lässt sich entfernen.')

            layout = client.execute("""
              document.getElementById('gallery-open').click();
              const toolbar = document.querySelector('.gallery-toolbar');
              const toolbarStyle = getComputedStyle(toolbar);
              const ids = ['gallery-select-all', 'gallery-delete', 'gallery-filter-marked', 'gallery-unmark'];
              const buttons = ids.map((id) => document.getElementById(id));
              const rects = buttons.map((button) => button.getBoundingClientRect());
              const filterStyle = getComputedStyle(document.getElementById('gallery-filter-marked'));
              const unmarkStyle = getComputedStyle(document.getElementById('gallery-unmark'));
              const selectStyle = getComputedStyle(document.getElementById('gallery-select-all'));
              const deleteStyle = getComputedStyle(document.getElementById('gallery-delete'));
              const countRect = document.getElementById('gallery-count').getBoundingClientRect();
              const filterIcon = document.querySelector('#gallery-filter-marked svg');
              const unmarkIcon = document.querySelector('#gallery-unmark svg');
              return {
                display: toolbarStyle.display,
                flexWrap: toolbarStyle.flexWrap,
                overflowX: toolbarStyle.overflowX,
                childIds: Array.from(toolbar.children).map((child) => child.id || child.className),
                tops: rects.map((rect) => rect.top),
                lefts: rects.map((rect) => rect.left),
                filterSize: [filterStyle.width, filterStyle.height, filterStyle.borderRadius],
                unmarkSize: [unmarkStyle.width, unmarkStyle.height, unmarkStyle.borderRadius],
                selectSize: [selectStyle.width, selectStyle.height],
                deleteSize: [deleteStyle.width, deleteStyle.height],
                countToSelect: rects[0].left - countRect.right,
                filterPath: filterIcon && filterIcon.querySelector('path') ? {
                  fill: filterIcon.querySelector('path').getAttribute('fill'),
                  stroke: getComputedStyle(filterIcon.querySelector('path')).stroke,
                } : null,
                unmarkPathCount: unmarkIcon ? unmarkIcon.querySelectorAll('path').length : 0,
                unmarkCircleCount: unmarkIcon ? unmarkIcon.querySelectorAll('circle').length : 0,
              };
            """)
            assert layout['display'] == 'flex' and layout['flexWrap'] == 'nowrap', layout
            assert layout['overflowX'] != 'auto', layout
            assert layout['childIds'][1:] == ['gallery-select-all', 'gallery-delete', 'gallery-filter-marked', 'gallery-unmark'], layout
            assert max(layout['tops']) - min(layout['tops']) <= 1, layout
            assert all(layout['lefts'][i] <= layout['lefts'][i + 1] for i in range(len(layout['lefts']) - 1)), layout
            assert layout['filterSize'] == ['36px', '36px', '50%'], layout
            assert layout['unmarkSize'] == ['36px', '36px', '50%'], layout
            assert layout['selectSize'] == layout['deleteSize'] == ['72px', '34px'], layout
            assert 0 <= layout['countToSelect'] <= 10, layout
            assert layout['filterPath']['fill'] == 'none', layout
            assert layout['filterPath']['stroke'] == 'rgb(17, 24, 39)', layout
            assert layout['unmarkPathCount'] == 2 and layout['unmarkCircleCount'] == 1, layout
            client.execute('window.PositionGallery.closeGallery();')
            print('19. Galerie-Toolbar hat alle vier Knöpfe in einer Zeile mit runden Dreieck-Icons rechts.')

            print('BROWSER CAMERA TEST: OK')
    except Exception:
        log.seek(0)
        print('\n--- Firefox-Protokoll ---\n' + log.read()[-12000:])
        raise
    finally:
        if client:
            try:
                client.command('Marionette:Quit', {'flags': ['eForceQuit']})
            except Exception:
                pass
            client.close()
        if process and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
        if server_running:
            server.shutdown()
            server.server_close()
            server_thread.join(timeout=5)
        log.close()


if __name__ == '__main__':
    run_test()
