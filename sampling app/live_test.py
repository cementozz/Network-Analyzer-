"""Local browser interface for one Pluto snapshot at a time."""
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from threading import Lock
from urllib.parse import urlsplit
import webbrowser

from observatory import ROOT, Store, finite_number, load_json, validate_capture
from pluto_iio import DEFAULT_URI, find_library

ASSETS = ROOT.parent / 'android app' / 'app' / 'src' / 'main' / 'assets'
FILES = {'index.html', 'style.css', 'app.js', 'live.js', 'campus-data.js', 'map-navigation.js'}


def site_label(path):
    if not path.is_file():
        return 'a permitted public campus area'
    auth = load_json(path)
    if auth.get('public_campus_areas_only') is True:
        return 'a permitted public campus area'
    return str(auth.get('live_test_site') or '').strip()


def snapshot(params, args):
    site = site_label(args.authorization)
    if not site or params.get('site') != site or params.get('confirmed') is not True:
        raise ValueError('Confirm the test site listed in the clearance file.')
    tech = params.get('technology')
    frequency = finite_number(params.get('mhz'), 325, 3800, 'Carrier in MHz') * 1e6
    rate = {'GSM': 1083333, 'LTE': 30.72e6}.get(tech)
    if tech == 'LTE' and params.get('narrow') is True:
        rate = 1.92e6
    gain = finite_number(params.get('gain', 30), -1, 73, 'RX gain')
    duration = .2 if tech == "GSM" else .1
    validate_capture(tech, frequency, rate, duration, gain)
    library = find_library(args.iio_library)
    backend = args.backend or ('libiio' if library else 'matlab')
    settings = load_json(args.authorization) if args.authorization.exists() else {}
    where = {'id': 'LIVE-' + sha256(site.encode()).hexdigest()[:10], 'name': site,
             'public_area': settings.get('public_campus_areas_only') is True}
    store = Store(ROOT / 'live-tests')
    directory = store.capture(where, tech, frequency, rate, duration, gain,
        radio_id=DEFAULT_URI if backend == 'libiio' else 'usb:0',
        authorization=args.authorization, matlab=args.matlab, backend=backend, iio_library=library,
        live_test=True)
    try:
        record = store.analyze(directory, args.matlab)
    except (ValueError, OSError, RuntimeError) as exc:
        record = load_json(directory / 'result.json')
        record['decoding_error'] = str(exc)
    return {key: record.get(key) for key in ('sample_id', 'technology', 'receiver', 'capture_end_utc',
            'decoding_status', 'decoding_error', 'lte_cells', 'gsm', 'raw')}


def make_server(args):
    busy = Lock()

    class Handler(BaseHTTPRequestHandler):
        def reply(self, status, content, content_type):
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(content)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Content-Security-Policy', "frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(content)

        def as_json(self, status, data):
            self.reply(status, json.dumps(data, allow_nan=False).encode(), 'application/json')

        def do_GET(self):
            if self.headers.get('Host') != address:
                return self.send_error(403)
            name = urlsplit(self.path).path.removeprefix('/') or 'index.html'
            if name == 'data.js':
                try:
                    bundle = args.results / 'survey.json'
                    samples = load_json(bundle).get('samples', []) if bundle.is_file() else []
                    if not samples and args.results.is_dir():
                        samples = Store(args.results).records()
                    config = {'site': site_label(args.authorization), 'has_clearance_file': args.authorization.is_file()}
                    script = 'window.PLUTO_LIVE=' + json.dumps(config) + ';window.INITIAL_SURVEY=' + json.dumps({'samples': samples}) + ';'
                    return self.reply(200, script.encode(), 'text/javascript')
                except (ValueError, OSError) as exc:
                    return self.as_json(500, {'error':str(exc)})
            if name not in FILES:
                return self.send_error(404)
            mime = 'text/javascript' if name.endswith('.js') else mimetypes.guess_type(name)[0]
            self.reply(200, (ASSETS / name).read_bytes(), mime + '; charset=utf-8')

        def do_POST(self):
            if self.path != '/api/read':
                return self.send_error(404)
            if self.headers.get('Host') != address or self.headers.get('Origin') != 'http://' + address:
                return self.send_error(403)
            if self.headers.get_content_type() != 'application/json':
                return self.send_error(415)
            if not busy.acquire(blocking=False):
                return self.as_json(409, {'error':'Another Pluto reading is in progress.'})
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 4096:
                    return self.send_error(400)
                params = json.loads(self.rfile.read(length))
                if not isinstance(params, dict):
                    raise ValueError('Invalid reading request.')
                result = snapshot(params, args)
                self.as_json(200, result)
            except (TypeError, ValueError, RuntimeError, OSError) as exc:
                self.as_json(400, {'error':str(exc)})
            finally:
                busy.release()

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    address = f'127.0.0.1:{server.server_port}'
    return server


def serve(args):
    with make_server(args) as server:
        address = f'127.0.0.1:{server.server_port}'
        url = f'http://{address}/#live'
        print('Pluto Live Test:', url, '\nKeep this window open. Ctrl+C closes the server.', flush=True)
        webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
    return 0
