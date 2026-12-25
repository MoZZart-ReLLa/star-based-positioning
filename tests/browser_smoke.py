#!/usr/bin/env python3
"""Echter Firefox-Smoke-Test für Speicherung und Offline-Betrieb.

Voraussetzung: Firefox mit Marionette. Es werden keine Python-Zusatzpakete
benötigt. Der Test verwendet ein temporäres Profil und einen temporären Server.
"""

import base64
import json
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NOTE_TEXT = 'Offline-Testnotiz – bleibt erhalten'


class MarionetteError(RuntimeError):
    pass


class MarionetteClient:
    def __init__(self, port, timeout=30):
        self.socket = socket.create_connection(('127.0.0.1', port), timeout=5)
        self.socket.settimeout(timeout)
        self.message_id = 0
        try:
            greeting = self._read_packet()
            if greeting.get('marionetteProtocol') != 3:
                raise MarionetteError(f'Nicht unterstütztes Marionette-Protokoll: {greeting}')
        except Exception:
            self.socket.close()
            raise

    def _read_exact(self, length):
        data = bytearray()
        while len(data) < length:
            chunk = self.socket.recv(length - len(data))
            if not chunk:
                raise MarionetteError('Marionette-Verbindung wurde geschlossen')
            data.extend(chunk)
        return bytes(data)

    def _read_packet(self):
        header = bytearray()
        while not header.endswith(b':'):
            header.extend(self._read_exact(1))
        length = int(header[:-1])
        return json.loads(self._read_exact(length))

    def command(self, name, parameters=None):
        self.message_id += 1
        message = [0, self.message_id, name, parameters or {}]
        payload = json.dumps(message, separators=(',', ':')).encode('utf-8')
        self.socket.sendall(str(len(payload)).encode('ascii') + b':' + payload)

        while True:
            response = self._read_packet()
            if not isinstance(response, list) or len(response) < 4:
                continue
            if response[0] != 1 or response[1] != self.message_id:
                continue
            if response[2]:
                raise MarionetteError(f'{name}: {response[2]}')
            return response[3]

    @staticmethod
    def value(result):
        if isinstance(result, dict) and 'value' in result:
            return result['value']
        return result

    def execute(self, script):
        result = self.command('WebDriver:ExecuteScript', {
            'script': script,
            'args': [],
            'scriptTimeout': 30000,
            'newSandbox': False,
        })
        return self.value(result)

    def execute_async(self, script):
        result = self.command('WebDriver:ExecuteAsyncScript', {
            'script': script,
            'args': [],
            'newSandbox': False,
        })
        return self.value(result)

    def close(self):
        self.socket.close()


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def start_firefox(profile, port, log):
    process = subprocess.Popen(
        [
            'firefox', '--headless', '--new-instance', '--no-remote',
            '--profile', str(profile), '--marionette', 'about:blank',
        ],
        stdout=log,
        stderr=subprocess.STDOUT,
    )
    deadline = time.monotonic() + 30
    last_error = None
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f'Firefox wurde mit Code {process.returncode} beendet')
        try:
            return process, MarionetteClient(port, timeout=5)
        except (OSError, MarionetteError) as error:
            last_error = error
            time.sleep(0.2)
    process.terminate()
    raise RuntimeError(f'Marionette wurde nicht erreichbar: {last_error}')


def wait_for_service_worker(client):
    result = client.execute_async("""
      const done = arguments[arguments.length - 1];
      (async () => {
        const registration = await navigator.serviceWorker.ready;
        if (!navigator.serviceWorker.controller) {
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 5000);
            navigator.serviceWorker.addEventListener('controllerchange', () => {
              clearTimeout(timer);
              resolve();
            }, { once: true });
          });
        }
        done({
          controlled: Boolean(navigator.serviceWorker.controller),
          scope: registration.scope,
          caches: await caches.keys(),
          status: document.querySelector('#pwa-status').textContent,
        });
      })().catch((error) => done({ error: String(error) }));
    """)
    if result.get('error'):
        raise AssertionError(result['error'])
    return result


def run_test():
    if not shutil.which('firefox'):
        raise RuntimeError('Firefox wurde nicht gefunden')

    handler = partial(QuietHandler, directory=str(ROOT))
    server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    url = f'http://127.0.0.1:{server.server_port}/'
    server_running = True

    process = None
    client = None
    log = tempfile.TemporaryFile(mode='w+t', encoding='utf-8')
    try:
        with tempfile.TemporaryDirectory(prefix='offline-pwa-firefox-') as profile_name:
            profile = Path(profile_name)
            marionette_port = free_port()
            (profile / 'user.js').write_text(f"""
              user_pref('marionette.enabled', true);
              user_pref('marionette.port', {marionette_port});
              user_pref('marionette.debugging.clicktostart', false);
              user_pref('browser.shell.checkDefaultBrowser', false);
              user_pref('browser.startup.homepage', 'about:blank');
              user_pref('browser.sessionstore.resume_from_crash', false);
              user_pref('datareporting.policy.dataSubmissionEnabled', false);
            """, encoding='utf-8')

            process, client = start_firefox(profile, marionette_port, log)
            client.socket.settimeout(40)
            client.command('WebDriver:NewSession', {'sessionId': '', 'capabilities': None})
            client.command('WebDriver:SetTimeouts', {
                'script': 30000, 'pageLoad': 30000, 'implicit': 0,
            })
            client.command('WebDriver:SetWindowRect', {
                'x': 0, 'y': 0, 'width': 390, 'height': 844,
            })
            client.command('WebDriver:Navigate', {'url': url})

            worker = wait_for_service_worker(client)
            if not worker['controlled']:
                client.command('WebDriver:Navigate', {'url': url})
                worker = wait_for_service_worker(client)
            assert worker['controlled'], f'Seite wird nicht vom Service Worker kontrolliert: {worker}'
            assert 'offline-notes-v1' in worker['caches'], worker
            print('1. Service Worker aktiv und App-Shell zwischengespeichert:', worker)

            saved = client.execute(f"""
              const input = document.querySelector('#note-input');
              input.value = {json.dumps(NOTE_TEXT)};
              input.dispatchEvent(new Event('input', {{ bubbles: true }}));
              document.querySelector('#note-form').requestSubmit();
              return {{
                stored: JSON.parse(localStorage.getItem('offline-notes.notes.v1')),
                visible: document.querySelector('.note-text')?.textContent,
                count: document.querySelectorAll('.note-item').length,
              }};
            """)
            assert saved['count'] == 1 and saved['visible'] == NOTE_TEXT, saved
            assert saved['stored'][0]['text'] == NOTE_TEXT, saved
            print('2. Notiz über das Formular lokal gespeichert:', saved['count'])

            client.command('WebDriver:Navigate', {'url': url})
            wait_for_service_worker(client)
            restored = client.execute("""
              return {
                count: document.querySelectorAll('.note-item').length,
                text: document.querySelector('.note-text')?.textContent,
              };
            """)
            assert restored == {'count': 1, 'text': NOTE_TEXT}, restored
            print('3. Notiz nach einem Online-Neuladen wiederhergestellt')

            server.shutdown()
            server.server_close()
            server_thread.join(timeout=5)
            server_running = False

            navigation_error = None
            try:
                client.command('WebDriver:Navigate', {'url': url})
            except MarionetteError as error:
                navigation_error = str(error)

            offline = client.execute("""
              return {
                title: document.title,
                count: document.querySelectorAll('.note-item').length,
                text: document.querySelector('.note-text')?.textContent,
                controlled: Boolean(navigator.serviceWorker.controller),
              };
            """)
            assert offline['title'] == 'Offline-Notizen', (navigation_error, offline)
            assert offline['controlled'], (navigation_error, offline)
            assert offline['count'] == 1 and offline['text'] == NOTE_TEXT, offline
            print('4. App und Notiz nach Stoppen des Webservers offline geladen')

            assets = client.execute_async("""
              const done = arguments[arguments.length - 1];
              Promise.all(['./styles.css', './app.js', './manifest.webmanifest'].map(async (url) => {
                const response = await fetch(url);
                return { url, ok: response.ok, status: response.status };
              })).then(done).catch((error) => done({ error: String(error) }));
            """)
            assert isinstance(assets, list) and all(asset['ok'] for asset in assets), assets
            print('5. Zentrale Dateien offline aus dem Cache geladen:', assets)

            screenshot = client.value(client.command('WebDriver:TakeScreenshot', {}))
            if isinstance(screenshot, str) and screenshot:
                screenshot_path = Path(tempfile.gettempdir()) / 'offline-pwa-firefox.png'
                screenshot_path.write_bytes(base64.b64decode(screenshot))
                print('Screenshot:', screenshot_path)

            print('BROWSER SMOKE TEST: OK')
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
