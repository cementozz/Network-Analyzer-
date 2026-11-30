import json
from pathlib import Path
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import live_test
from observatory import generate_demo_iq, utc_now, write_json


class LiveTest(unittest.TestCase):
    def test_browser_capture_uses_isolated_store_and_real_gsm_analysis(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            args = SimpleNamespace(results=root/'survey', authorization=root/'auth.json',
                                   backend='libiio', iio_library=None, matlab=None)
            write_json(args.authorization, dict(approved=True, public_campus_areas_only=False,
                live_test_site='Bench A', approved_by='test', reference='local-fixture',
                valid_until='2099-01-01', downlink_bands_hz=[[946e6,949e6]]))
            def fixture(path, receiver, count, library, check_band, stamp):
                check_band(receiver['center_frequency_hz'], receiver['sample_rate_hz'])
                generate_demo_iq(path, receiver['sample_rate_hz'], count, 'GSM')
                return {}, utc_now(), utc_now()
            with patch.object(live_test, 'ROOT', root), patch('pluto_iio.capture', side_effect=fixture), live_test.make_server(args) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                origin = f'http://127.0.0.1:{server.server_port}'
                def post(site, origin_header=origin):
                    data = json.dumps(dict(site=site, confirmed=True, mhz=947.4, technology='GSM')).encode()
                    return urlopen(Request(origin+'/api/read', data=data, headers={'Content-Type':'application/json','Origin':origin_header}))
                try:
                    with urlopen(origin+'/') as page:
                        self.assertIn(b'sdr-form',page.read())
                    with urlopen(origin+'/data.js') as config:
                        self.assertIn(b'Bench A',config.read())
                    with self.assertRaises(HTTPError) as denied:
                        post('somewhere else')
                    self.assertEqual(denied.exception.code,400)
                    with self.assertRaises(HTTPError) as denied:
                        post('Bench A','http://example.invalid')
                    self.assertEqual(denied.exception.code,403)
                    with post('Bench A') as response:
                        result=json.load(response)
                    self.assertEqual(result['decoding_status'],'fcch_consistent')
                    saved=json.loads((root/'live-tests'/result['sample_id']/'result.json').read_text())
                    self.assertEqual(saved['survey_scope'],'device_test')
                    self.assertFalse(args.results.exists())
                finally:
                    server.shutdown()
                    thread.join()
