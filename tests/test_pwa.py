import json
import re
import struct
import threading
import unittest
from functools import partial
from html.parser import HTMLParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]


class HtmlInspector(HTMLParser):
    def __init__(self):
        super().__init__()
        self.assets = []
        self.meta = {}
        self.in_body = False
        self.body_text = []
        self.body_elements = []
        self.main_attributes = None

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == 'body':
            self.in_body = True
        elif self.in_body:
            self.body_elements.append(tag)
        if tag == 'main' and attributes.get('id') == 'app':
            self.main_attributes = attributes
        if tag == 'meta' and attributes.get('name'):
            self.meta[attributes['name']] = attributes.get('content', '')
        attribute = {'script': 'src', 'img': 'src', 'link': 'href'}.get(tag)
        if attribute and attributes.get(attribute):
            self.assets.append(attributes[attribute])

    def handle_endtag(self, tag):
        if tag == 'body':
            self.in_body = False

    def handle_data(self, data):
        if self.in_body and data.strip():
            self.body_text.append(data.strip())


def app_shell_urls():
    source = (ROOT / 'sw.js').read_text(encoding='utf-8')
    match = re.search(r'const APP_SHELL = \[(.*?)\];', source, re.DOTALL)
    if not match:
        raise AssertionError('APP_SHELL wurde in sw.js nicht gefunden')
    return re.findall(r"['\"](\./[^'\"]*)['\"]", match.group(1))


def local_path(url):
    path = urlsplit(url).path
    if path in ('', './'):
        return ROOT
    if path.startswith('./'):
        return ROOT / path[2:]
    return ROOT / path.lstrip('/')


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


class PwaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.html = (ROOT / 'index.html').read_text(encoding='utf-8')
        cls.inspector = HtmlInspector()
        cls.inspector.feed(cls.html)
        cls.manifest = json.loads((ROOT / 'manifest.webmanifest').read_text(encoding='utf-8'))

        handler = partial(QuietHandler, directory=str(ROOT))
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
        cls.server_thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.server_thread.start()
        cls.base_url = f'http://127.0.0.1:{cls.server.server_port}/'

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.server_thread.join(timeout=5)

    def test_manifest_supports_installed_standalone_app(self):
        self.assertEqual(self.manifest['name'], 'Position')
        self.assertEqual(self.manifest['short_name'], 'Position')
        self.assertEqual(self.manifest['start_url'], './')
        self.assertEqual(self.manifest['scope'], './')
        self.assertEqual(self.manifest['display'], 'standalone')
        self.assertEqual(self.manifest['lang'], 'de')

    def test_manifest_icons_exist_with_declared_dimensions(self):
        icons = self.manifest['icons']
        self.assertGreaterEqual(len(icons), 2)
        for icon in icons:
            with self.subTest(icon=icon['src']):
                path = local_path(icon['src'])
                self.assertTrue(path.is_file(), f'Fehlendes Icon: {path}')
                data = path.read_bytes()[:24]
                self.assertEqual(data[:8], b'\x89PNG\r\n\x1a\n')
                width, height = struct.unpack('>II', data[16:24])
                self.assertEqual(f'{width}x{height}', icon['sizes'])

    def test_iphone_meta_tags_and_viewport_are_present(self):
        self.assertEqual(self.inspector.meta.get('apple-mobile-web-app-capable'), 'yes')
        self.assertEqual(self.inspector.meta.get('apple-mobile-web-app-title'), 'Position')
        self.assertIn('viewport-fit=cover', self.inspector.meta.get('viewport', ''))
        self.assertIn('./icons/apple-touch-icon.png', self.inspector.assets)
        self.assertIn('<title>Position</title>', self.html)

    def test_app_body_is_completely_empty(self):
        self.assertEqual(self.inspector.body_elements, ['main'])
        self.assertEqual(self.inspector.body_text, [])
        self.assertEqual(self.inspector.main_attributes, {
            'id': 'app', 'aria-label': 'Position',
        })
        app = (ROOT / 'app.js').read_text(encoding='utf-8')
        self.assertNotIn('localStorage', app)

    def test_camera_module_is_wired_into_main_screen(self):
        app = (ROOT / 'app.js').read_text(encoding='utf-8')
        camera = (ROOT / 'star_positioning.js').read_text(encoding='utf-8')
        styles = (ROOT / 'styles.css').read_text(encoding='utf-8')
        self.assertIn('StarPositioning.createCameraButton()', app)
        self.assertIn("button.id = 'camera-open'", camera)
        self.assertIn('navigator.mediaDevices.getUserMedia', camera)
        self.assertIn("facingMode: { ideal: 'environment' }", camera)
        self.assertIn('function captureImage()', camera)
        self.assertIn('getLastCapture', camera)
        self.assertIn('getCaptures', camera)
        self.assertIn('rawAcceleration', camera)
        self.assertIn('rawMotionBracket', camera)
        self.assertIn('interpolatedAcceleration', camera)
        self.assertIn('interpolateMotionSamples', camera)
        self.assertIn('MAX_FRAME_SAMPLE_DISTANCE_MS = 50', camera)
        self.assertIn('requestVideoFrameCallback', camera)
        self.assertIn('accelerationIncludingGravity', camera)
        self.assertIn('DeviceMotionEvent.requestPermission', camera)
        self.assertIn('camera-motion-retry', camera)
        self.assertIn('function retryMotionPermission', camera)
        self.assertIn('camera-counter', camera)
        self.assertIn('showCaptureFeedback(capture)', camera)
        self.assertIn('camera-shutter-core', camera)
        self.assertNotIn('camera-title', camera)
        self.assertIn('height: 100dvh', styles)
        self.assertIn('env(safe-area-inset-top)', styles)
        self.assertIn('env(safe-area-inset-bottom)', styles)
        self.assertIn('.camera-counter', styles)
        self.assertIn('object-fit: cover', styles)
        self.assertNotIn('camera-preview', camera)
        self.assertNotIn('.camera-preview', styles)
        self.assertIn('Die Kamera bleibt für das nächste Bild aktiv', camera)
        self.assertIn('border: 2px solid #ffffff', styles)
        self.assertIn('@keyframes camera-shutter-feedback', styles)
        self.assertIn('opacity: 0.25', styles)

    def test_gallery_module_is_wired_into_main_screen(self):
        app = (ROOT / 'app.js').read_text(encoding='utf-8')
        camera = (ROOT / 'star_positioning.js').read_text(encoding='utf-8')
        gallery = (ROOT / 'gallery.js').read_text(encoding='utf-8')
        styles = (ROOT / 'styles.css').read_text(encoding='utf-8')
        html = (ROOT / 'index.html').read_text(encoding='utf-8')
        worker = (ROOT / 'sw.js').read_text(encoding='utf-8')
        self.assertIn('Gallery.createGalleryButton()', app)
        self.assertNotIn('cameraLabel', app)
        self.assertNotIn('Sternhimmel fotografieren', app)
        self.assertNotIn('Kamera und Bewegungssensor bereit', camera)
        self.assertNotIn('Richte sie auf den Sternhimmel', camera)
        self.assertNotIn('.camera-label', styles)
        self.assertIn("button.id = 'gallery-open'", gallery)
        self.assertIn("overlay.id = 'gallery-modal'", gallery)
        self.assertIn('function toggleAll()', gallery)
        self.assertIn('function deleteSelected()', gallery)
        self.assertIn('Alle abwählen', gallery)
        self.assertIn('Alle auswählen', gallery)
        self.assertIn('deleteCaptures', gallery)
        self.assertIn('deleteCaptures', camera)
        self.assertIn("skyCheck: 'pending'", camera)
        self.assertIn('function validatePendingCaptures', camera)
        self.assertIn('gallery-warning', gallery)
        self.assertIn('gallery-warning-uncertain', gallery)
        self.assertIn('Sternenhimmel nicht eindeutig erkannt', gallery)
        self.assertIn("id=\"gallery-filter-marked\"", gallery)
        self.assertIn('gallery-icon-btn', gallery)
        self.assertIn('Nur markierte', gallery)
        self.assertIn("id=\"gallery-unmark\"", gallery)
        self.assertIn('Markierung entfernen', gallery)
        self.assertIn('flex-wrap: nowrap', styles)
        self.assertIn('border-radius: 50%', styles)
        self.assertIn('.visually-hidden', styles)
        self.assertIn('#gallery-select-all,\n#gallery-delete {', styles)
        self.assertIn('width: 72px', styles)
        self.assertIn('>Alle</button>', gallery)
        self.assertIn('>Löschen</span>', gallery)
        self.assertIn('gallery-count-number', gallery)
        self.assertIn('gallery-count-label', gallery)
        self.assertIn('min-width: 2ch', styles)
        self.assertNotIn('overflow-x: auto', styles)
        self.assertIn('<circle cx="12" cy="12"', gallery)
        self.assertIn('function unmarkSelected', gallery)
        self.assertIn('function clearSkyMarking', camera)
        self.assertIn('clearSkyMarking: clearSkyMarking', camera)
        self.assertIn('position-captures-changed', gallery)
        self.assertIn('border-bottom: 19px solid #dc2626', styles)
        self.assertIn('border-bottom-color: #eab308', styles)
        self.assertIn('DELETE_HOLD_MS = 1000', gallery)
        self.assertIn('function startDeleteHold', gallery)
        self.assertIn("addEventListener('pointerdown'", gallery)
        self.assertIn('gallery-delete-progress', gallery)
        self.assertIn('clip-path: inset(0 calc(100% - var(--delete-progress)) 0 0)', styles)
        self.assertNotIn('1,5 Sekunden', gallery)
        self.assertNotIn('gallery-delete-hint', gallery)
        self.assertNotIn('gallery-delete-hint', styles)
        self.assertIn('./gallery.js', html)
        self.assertLess(html.index('./gallery.js'), html.index('./app.js'))
        self.assertIn('./gallery.js', worker)

    def test_sky_check_module_is_local_and_wired(self):
        sky = (ROOT / 'sky_check.js').read_text(encoding='utf-8')
        html = (ROOT / 'index.html').read_text(encoding='utf-8')
        worker = (ROOT / 'sw.js').read_text(encoding='utf-8')
        self.assertIn('window.PositionSkyCheck', sky)
        self.assertIn('function analyzePixels', sky)
        self.assertIn('function checkDataUrl', sky)
        self.assertIn('MIN_STAR_COMPONENTS', sky)
        self.assertIn('./sky_check.js', html)
        self.assertLess(html.index('./sky_check.js'), html.index('./app.js'))
        self.assertIn('./sky_check.js', worker)

    def test_all_html_assets_are_relative_and_exist(self):
        for url in self.inspector.assets:
            with self.subTest(asset=url):
                parsed = urlsplit(url)
                self.assertFalse(parsed.scheme or parsed.netloc, f'Externe Abhängigkeit: {url}')
                self.assertFalse(parsed.path.startswith('/'), f'Absoluter Pfad: {url}')
                self.assertTrue(local_path(url).exists(), f'Fehlende Datei: {url}')

    def test_service_worker_precaches_complete_app_shell(self):
        urls = set(app_shell_urls())
        expected = {
            './', './index.html', './styles.css', './star_positioning.js', './sky_check.js', './gallery.js', './app.js',
            './manifest.webmanifest', './icons/favicon.svg', './icons/icon-192.png',
            './icons/icon-512.png', './icons/apple-touch-icon.png',
        }
        self.assertTrue(expected.issubset(urls))
        for url in urls:
            with self.subTest(asset=url):
                self.assertTrue(local_path(url).exists(), f'Fehlende App-Shell-Datei: {url}')

    def test_app_shell_is_served_successfully(self):
        for url in app_shell_urls():
            with self.subTest(asset=url):
                target = self.base_url + url[2:]
                with urlopen(target, timeout=5) as response:
                    self.assertEqual(response.status, 200)
                    self.assertGreater(len(response.read()), 0)

    def test_runtime_has_no_external_dependencies(self):
        for name in ('index.html', 'styles.css', 'star_positioning.js', 'sky_check.js', 'gallery.js', 'app.js', 'sw.js', 'manifest.webmanifest'):
            source = (ROOT / name).read_text(encoding='utf-8')
            with self.subTest(file=name):
                self.assertIsNone(re.search(r'https?://', source), f'Externe URL in {name}')

    def test_offline_hooks_are_present(self):
        worker = (ROOT / 'sw.js').read_text(encoding='utf-8')
        app = (ROOT / 'app.js').read_text(encoding='utf-8')
        self.assertIn("const CACHE_PREFIX = 'position-'", worker)
        self.assertIn("self.addEventListener('fetch'", worker)
        self.assertIn("request.mode === 'navigate'", worker)
        self.assertIn('cache.match(indexUrl)', worker)
        self.assertIn("navigator.serviceWorker.register('./sw.js')", app)


if __name__ == '__main__':
    unittest.main()
