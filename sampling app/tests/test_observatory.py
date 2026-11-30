import hashlib
import csv
import json
from pathlib import Path
import sys
import tempfile
import unittest
from datetime import date, timedelta
from unittest.mock import patch

import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from observatory import Store, check_authorization, detect_fcch, detect_gsm_carriers, generate_demo_iq, validate_capture, write_json
from sib1 import parse_sib1


POINT={'id':'P01','name':'Test point','latitude':None,'longitude':None,'map_x':0,'map_y':0,'building':'A','floor':'0'}


class SurveyTests(unittest.TestCase):
    def test_updated_walk_import_preserves_sample_identity_and_exports_history(self):
        with tempfile.TemporaryDirectory() as folder:
            incoming = Path(folder)/'walk.json'
            store = Store(Path(folder)/'results')
            walk = {'schema':'guc-observatory/1','sample_id':'original-walk','source':'android-telephony',
                    'survey_scope':'campus_walk','technology':'LTE/GSM','location':{'id':'walk-1','name':'Test route'},
                    'phone_observations':[], 'capture_status':'complete'}
            write_json(incoming, walk)
            self.assertEqual(store.import_phone(incoming), 1)
            original = store.records()[0]['sample_id']
            revision = '2026-11-28T09:00:00Z'
            updated = dict(walk, revision_utc=revision, tile_history=[{'tile_id':'1:0','utc':revision,'kind':'retake_requested'}])
            write_json(incoming, updated)
            self.assertEqual(store.import_phone(incoming), 1)
            self.assertEqual(store.import_phone(incoming), 0)
            self.assertEqual([r['sample_id'] for r in store.records()], [original])
            self.assertIn('retake_requested', (store.root/'walk_changes.csv').read_text(encoding='utf-8-sig'))
            write_json(incoming, walk)
            self.assertEqual(store.import_phone(incoming), 0)

    def test_import_walk_exports_gps_and_unlocated_observations(self):
        with tempfile.TemporaryDirectory() as folder:
            incoming = Path(folder)/'walk.json'
            store = Store(Path(folder)/'results')
            write_json(incoming, {'schema':'guc-observatory/1','sample_id':'walk-window','source':'android-telephony',
                'survey_scope':'campus_walk','survey_name':'Pilot','grid_id':'cairo-hex-15-v1',
                'technology':'LTE/GSM','location':{'id':'walk-1','name':'Test route'},
                'phone_observations':[{'timestamp_utc':'2026-11-28T09:00:00Z','gps_status':'waiting_for_fix','cells':[]},
                    {'timestamp_utc':'2026-11-28T09:00:03Z','gps_status':'located','tile_id':'1:0',
                     'gps':{'latitude':30.0,'longitude':31.4,'accuracy_m':8,'timestamp_utc':'2026-11-28T09:00:02Z'},
                     'cells':[{'technology':'LTE','rsrp_dbm':-95,'fresh':True}]}], 'capture_status':'complete'})
            self.assertEqual(store.import_phone(incoming), 1)
            with (store.root/'walk_readings.csv').open(encoding='utf-8-sig', newline='') as result:
                rows = list(csv.DictReader(result))
            self.assertEqual(len(rows), 2)
            self.assertEqual((rows[0]['gps_status'], rows[0]['latitude']), ('waiting_for_fix', ''))
            self.assertEqual((rows[1]['latitude'], rows[1]['longitude'], rows[1]['rsrp_dbm']), ('30.0', '31.4', '-95'))
            self.assertEqual((rows[1]['survey'], rows[1]['grid_id'], rows[1]['tile_id']), ('Pilot', 'cairo-hex-15-v1', '1:0'))
            self.assertTrue((store.root/'dashboard'/'index.html').is_file())

    def test_recordings_survive_store_restart_and_repeats_increase(self):
        with tempfile.TemporaryDirectory() as folder:
            first=Store(folder).capture(POINT,'GSM',947.4e6,1083333,.2,30,synthetic=True)
            second=Store(folder).capture(POINT,'GSM',947.4e6,1083333,.2,30,synthetic=True)
            records=Store(folder).records()
            self.assertEqual([r['repeat_index'] for r in records],[1,2])
            self.assertNotEqual(first,second)
            for directory,record in zip((first,second),records):
                raw=directory/'iq.cf32'
                self.assertEqual(raw.stat().st_size,record['raw']['samples']*8)
                self.assertEqual(hashlib.sha256(raw.read_bytes()).hexdigest(),record['raw']['sha256'])
                self.assertTrue(record['synthetic'])
            self.assertEqual(len(json.loads((Path(folder)/'survey.json').read_text())['samples']),2)

    def test_tampered_iq_is_not_analyzed(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder); directory=store.capture(POINT,'GSM',947.4e6,1083333,.2,30,synthetic=True)
            with (directory/'iq.cf32').open('ab') as file:file.write(b'bad')
            with self.assertRaisesRegex(ValueError,'SHA-256'):store.analyze(directory)

    def test_authorization_rejects_full_bandwidth_outside_approved_range(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'authorization.json'
            write_json(path,{'approved':True,'public_campus_areas_only':True,'reference':'Test clearance only','approved_by':'Test',
                             'valid_until':(date.today()+timedelta(days=1)).isoformat(),'downlink_bands_hz':[[1805e6,1880e6]]})
            self.assertTrue(check_authorization(path,1840e6,30.72e6))
            with self.assertRaisesRegex(ValueError,'entire sampled'):check_authorization(path,1806e6,30.72e6)

    def test_unconfigured_hardware_never_reaches_matlab(self):
        with tempfile.TemporaryDirectory() as folder,patch('observatory.run_matlab') as matlab:
            with self.assertRaises(ValueError):Store(folder).capture(POINT,'LTE',1840e6,30.72e6,.2,30,authorization=Path(folder)/'missing.json')
            matlab.assert_not_called()
            self.assertEqual(Store(folder).records(),[])

    def test_oversized_discontinuous_capture_is_rejected(self):
        with self.assertRaisesRegex(ValueError,'continuity'):validate_capture('LTE',1840e6,30.72e6,1,30)

    def test_sample_paths_are_not_taken_from_external_ids(self):
        with tempfile.TemporaryDirectory() as folder:
            incoming=Path(folder)/'phone.json'; store=Store(Path(folder)/'results')
            write_json(incoming,{'schema':'guc-observatory/1','sample_id':'../../escape','source':'android-telephony',
                'technology':'LTE/GSM','location':POINT,'receiver':{},'phone_observations':[],'capture_status':'complete'})
            self.assertEqual(store.import_phone(incoming),1)
            self.assertEqual(store.import_phone(incoming),0)
            self.assertEqual(store.import_phone(store.root/'survey.json'),0)
            self.assertEqual(store.records()[0]['original_sample_id'],'../../escape')
            self.assertFalse((Path(folder)/'escape').exists())

    def test_fixed_point_details_cannot_silently_change(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder);store.save_location(POINT)
            with self.assertRaisesRegex(ValueError,'different'):store.save_location(dict(POINT,map_x=5))


class RadioEvidenceTests(unittest.TestCase):
    def test_fcch_requires_tone_and_gsm_burst_timing(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'iq';generate_demo_iq(path,1083333,216667,'GSM')
            result=detect_fcch(np.fromfile(path,dtype='<c8'),1083333)
            self.assertEqual(result['status'],'fcch_consistent')
            self.assertGreaterEqual(len(result['matching_intervals_s']),2)

    def test_continuous_tone_is_not_gsm_confirmation(self):
        rate=1083333;n=np.arange(216667)
        iq=.2*np.exp(2j*np.pi*(1625000/24)*n/rate)
        self.assertEqual(detect_fcch(iq,rate)['status'],'candidate_unconfirmed')

    def test_noise_is_not_gsm_confirmation(self):
        rng=np.random.default_rng(5);iq=rng.normal(size=216667)+1j*rng.normal(size=216667)
        self.assertEqual(detect_fcch(iq,1083333)['status'],'candidate_unconfirmed')

    def test_off_center_gsm_carrier_frequency_is_recovered(self):
        rate=1083333;frequency=947.4e6
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'iq';generate_demo_iq(path,rate,216667,'GSM')
            iq=np.fromfile(path,dtype='<c8')
        # Shift the entire independent fixture one 200 kHz carrier above the tuned center.
        iq=iq*np.exp(2j*np.pi*200000*np.arange(len(iq))/rate)
        evidence=detect_gsm_carriers(iq,rate,frequency)
        confirmed=[x for x in evidence['carriers'] if x['status']=='fcch_consistent']
        self.assertEqual([x['carrier_frequency_hz'] for x in confirmed],[frequency+200000])


class Sib1Tests(unittest.TestCase):
    # A BCCH/SIB1 prefix following TS 36.331 UPER, including inherited MCC and a 3-digit MNC.
    def fixture(self):
        b=lambda v,n:format(v,f'0{n}b')
        digits=lambda s:''.join(b(int(x),4) for x in s)
        return ('01'+'000'+'0'+b(1,3)+'1'+digits('602')+'0'+digits('01')+'1'+
                '0'+'1'+digits('123')+'1'+b(1234,16)+b(0x1234567,28)+'1'+'0'+'0'+'0000000000000000')

    def test_plmn_digits_and_inherited_mcc_are_preserved(self):
        result=parse_sib1(self.fixture())
        self.assertEqual([(p['mcc'],p['mnc']) for p in result['plmns']],[('602','01'),('602','123')])
        self.assertEqual(result['tracking_area_code'],1234)
        self.assertEqual(result['cell_identity'],0x1234567)

    def test_other_bcch_messages_and_truncated_data_are_rejected(self):
        with self.assertRaises(ValueError):parse_sib1('00'+'0'*120)
        with self.assertRaises(ValueError):parse_sib1(self.fixture()[:30])


if __name__=='__main__':unittest.main()
