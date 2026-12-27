#!/usr/bin/env python3
"""Firefox-Test für Kamera-Öffnung, Standbildaufnahme und Berechtigungsfehler.

Firefox verwendet eine Fake-Kamera. Dadurch ist kein physisches Gerät und keine
interaktive Berechtigungsabfrage nötig. Der echte getUserMedia-Ablauf der App
wird dennoch durchlaufen.
"""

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
        if (error && !error.hidden) {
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
                label: document.querySelector('.camera-label').textContent,
                coordinatesPreserved: Boolean(document.getElementById('coord-lat')),
                calibrationPreserved: Boolean(document.querySelector('.calibration-btn')),
                cameraAfterCalibration: Boolean(document.querySelector('.calibration-row + .camera-row')),
              };
            """)
            assert initial['button'] and initial['icon'], initial
            assert initial['label'] == 'Sternhimmel fotografieren', initial
            assert initial['coordinatesPreserved'] and initial['calibrationPreserved'], initial
            assert initial['cameraAfterCalibration'], initial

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
              const originalToDataURL = HTMLCanvasElement.prototype.toDataURL;
              HTMLCanvasElement.prototype.toDataURL = function (...args) {
                const result = originalToDataURL.apply(this, args);
                window.__capturedFrames.push(result);
                return result;
              };
            """)
            client.execute("document.getElementById('camera-capture').click();")
            captured = wait_for_capture(client, 1)
            assert captured['captureCount'] == 1 and captured['latestMatches'], captured
            assert captured['storedCount'] == 1 and captured['counterText'] == '1 Bild', captured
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
              button.click();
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
            print('3. Zweites Bild direkt mit demselben Stream; Schließen stoppt Stream und stellt Fokus her.')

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
            print('4. Verweigerte Berechtigung wird erklärt; erneuter Versuch funktioniert:', denied['message'])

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
