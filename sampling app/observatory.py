"""Local survey storage and receive-only Pluto orchestration."""
from __future__ import annotations

import csv
from datetime import date, datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import shutil
import subprocess
import uuid
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np

ROOT = Path(__file__).resolve().parent
SCHEMA = 'guc-observatory/1'
MAX_CAPTURE = 16_777_216
EGYPT_OPERATORS = {'602-01': 'Orange Egypt', '602-02': 'Vodafone Egypt',
                   '602-03': 'e& Egypt', '602-04': 'Telecom Egypt / WE'}


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds')


def cairo_now():
    try:
        return datetime.now(ZoneInfo('Africa/Cairo')).isoformat(timespec='milliseconds')
    except ZoneInfoNotFoundError:
        # UTC remains authoritative; do not guess Egypt's daylight-saving offset.
        return utc_now()


def write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(data, indent=2, ensure_ascii=False, allow_nan=False), encoding='utf-8')
    temporary.replace(path)


def load_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def identifier(prefix):
    return datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ_') + prefix + '_' + uuid.uuid4().hex[:8]


def finite_number(value, minimum, maximum, name):
    value = float(value)
    if not math.isfinite(value) or not minimum <= value <= maximum:
        raise ValueError(f'{name} must be between {minimum} and {maximum}.')
    return value


def validate_location(location):
    for key in ('id', 'name'):
        if not str(location.get(key, '')).strip():
            raise ValueError(f'Location {key} is required.')
    for key, lo, hi in [('latitude', -90, 90), ('longitude', -180, 180),
                        ('map_x', -100000, 100000), ('map_y', -100000, 100000)]:
        if location.get(key) is not None:
            location[key] = finite_number(location[key], lo, hi, key)
    if (location.get('latitude') is None) != (location.get('longitude') is None):
        raise ValueError('Enter both latitude and longitude or leave both empty.')
    if (location.get('map_x') is None) != (location.get('map_y') is None):
        raise ValueError('Enter both indoor map coordinates or leave both empty.')
    return location


def validate_capture(technology, frequency, rate, duration, gain):
    if technology not in ('LTE', 'GSM'):
        raise ValueError('Technology must be LTE or GSM.')
    finite_number(frequency, 325e6, 3.8e9, 'Pluto qualified center frequency')
    finite_number(rate, 520800, 61.44e6, 'Sample rate')
    finite_number(duration, .081, 30, 'Duration')
    finite_number(gain, -1, 73, 'Manual gain')
    count = math.ceil(rate * duration)
    if count > MAX_CAPTURE:
        raise ValueError(f'Capture has {count:,} samples. Reduce duration/rate to at most {MAX_CAPTURE:,}; oversized captures are disabled to preserve continuity.')
    if technology == 'LTE' and rate < 1.92e6:
        raise ValueError('LTE cell/MIB acquisition requires at least 1.92 MS/s; use 30.72 MS/s for full-band SIB1 up to 20 MHz.')
    return count


def check_authorization(path, frequency, rate, live_site=None):
    if not Path(path).exists():
        raise ValueError('Hardware capture needs authorization.json. Copy authorization.example.json and record the applicable university/NTRA clearance first.')
    auth = load_json(path)
    campus = auth.get('public_campus_areas_only') is True
    named_site = (auth.get('public_campus_areas_only') is False and live_site
                  and auth.get('live_test_site') == live_site)
    if auth.get('approved') is not True or not (campus or named_site):
        raise ValueError('The applicable clearance and public-area scope have not been recorded.')
    if not str(auth.get('approved_by', '')).strip() or len(str(auth.get('reference', '')).strip()) < 5:
        raise ValueError('An approver and actual clearance reference are required.')
    try:
        expiry = date.fromisoformat(auth['valid_until'])
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError('Authorization requires valid_until as YYYY-MM-DD.') from exc
    try:
        today = datetime.now(ZoneInfo('Africa/Cairo')).date()
    except ZoneInfoNotFoundError as exc:
        raise ValueError('Install the tzdata requirement before hardware capture; authorization expiry must be checked in Africa/Cairo.') from exc
    if expiry < today:
        raise ValueError('The recorded authorization has expired.')
    # Check the entire sampled spectrum, rather than just its center.
    if not any(isinstance(band, list) and len(band) == 2 and
               float(band[0]) <= frequency - rate / 2 and
               float(band[1]) >= frequency + rate / 2
               for band in auth.get('downlink_bands_hz', [])):
        raise ValueError('The entire sampled bandwidth must fit within a downlink range covered by the recorded authorization.')
    return auth


def matlab_executable(explicit=None):
    choices = [explicit, shutil.which('matlab'), r'C:\Program Files\MATLAB\R2024b\bin\matlab.exe']
    return next((str(p) for p in choices if p and Path(p).is_file()), None)


def run_matlab(function, job_path, executable=None):
    executable = matlab_executable(executable)
    if not executable:
        raise RuntimeError('MATLAB was not found. Use --matlab with the full executable path.')
    # Literal MATLAB strings; no shell evaluation, no frequency/code interpolation.
    quote = lambda s: str(s).replace("'", "''")
    command = f"addpath('{quote(ROOT / 'matlab')}'); {function}('{quote(Path(job_path).resolve())}');"
    log = Path(job_path).with_suffix('.matlab.log')
    with log.open('w', encoding='utf-8') as output:
        result = subprocess.run([executable, '-batch', command], stdout=output,
                                stderr=subprocess.STDOUT, cwd=ROOT, shell=False)
    if result.returncode:
        raise RuntimeError(f'MATLAB exited with code {result.returncode}. Read {log}')


class Store:
    def __init__(self, root=None):
        self.root = Path(root or ROOT / 'result').resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def records(self, include_demo=True):
        records = []
        for path in sorted(self.root.glob('*/result.json')):
            item = load_json(path)
            if include_demo or not item.get('synthetic'):
                records.append(item)
        return records

    def locations(self):
        path = self.root / 'locations.json'
        return load_json(path) if path.exists() else []

    def save_location(self, location):
        location = validate_location(dict(location))
        locations = self.locations()
        old = next((x for x in locations if x['id'] == location['id']), None)
        if old and old != location:
            raise ValueError('A location ID already has different coordinates/details. Choose a new ID to preserve fixed-point comparisons.')
        if not old:
            write_json(self.root / 'locations.json', locations + [location])

    def new_record(self, location, technology, frequency, rate, duration, gain,
                   synthetic=False, notes='', radio_id='usb:0', calibration_db=None):
        self.save_location(location)
        count = validate_capture(technology, frequency, rate, duration, gain)
        previous = [x for x in self.records() if x['location']['id'] == location['id'] and
                    x['technology'] == technology and
                    x['receiver'].get('requested_center_frequency_hz', x['receiver'].get('center_frequency_hz')) == frequency and
                    x.get('synthetic') == synthetic]
        sid = identifier('demo' if synthetic else 'pluto')
        record = {'schema': SCHEMA, 'sample_id': sid, 'source': 'synthetic' if synthetic else 'pluto',
                  'synthetic': synthetic, 'technology': technology, 'location': dict(location),
                  'repeat_index': max([int(x.get('repeat_index', 0)) for x in previous], default=0) + 1,
                  'created_utc': utc_now(), 'created_local': cairo_now(), 'timezone': 'Africa/Cairo',
                  'notes': notes, 'receiver': {'device': 'synthetic generator' if synthetic else 'ADALM-Pluto',
                    'radio_id': radio_id, 'center_frequency_hz': frequency, 'sample_rate_hz': rate,
                    'requested_center_frequency_hz': frequency, 'requested_sample_rate_hz': rate,
                    'duration_requested_s': duration, 'gain_mode': 'manual', 'gain_db': gain,
                    'amplitude_to_dbm_offset': calibration_db,
                    'calibration_note': 'Offset applies only to this frequency, gain, rate, antenna and measurement convention.'},
                  'raw': {'file': 'iq.cf32', 'format': 'cf32_le', 'samples_requested': count},
                  'capture_status': 'pending', 'decoding_status': 'not_run', 'lte_cells': [],
                  'gsm': {'status': 'not_run'}, 'phone_observations': []}
        directory = self.root / sid
        directory.mkdir(exist_ok=False)
        write_json(directory / 'result.json', record)
        return directory, record

    def capture(self, location, technology, frequency, rate, duration, gain,
                synthetic=False, notes='', radio_id='usb:0', calibration_db=None,
                matlab=None, authorization=None, backend='matlab', iio_library=None, live_test=False):
        authorization_path = Path(authorization or ROOT / 'authorization.json').resolve()
        site = location['name'] if live_test else None
        auth = None if synthetic else check_authorization(authorization_path, frequency, rate, site)
        if not synthetic and auth.get('public_campus_areas_only') and location.get('public_area') is not True:
            raise ValueError('Hardware recordings are limited to confirmed public campus measurement points.')
        directory, record = self.new_record(location, technology, frequency, rate, duration,
                                           gain, synthetic, notes, radio_id, calibration_db)
        record['capture_start_utc'] = utc_now()
        if live_test:
            record['survey_scope'] = 'device_test'
        record['receiver']['backend'] = 'synthetic' if synthetic else backend
        record['authorization_reference'] = 'synthetic; no RF equipment used' if synthetic else auth['reference']
        write_json(directory / 'result.json', record)
        try:
            if synthetic:
                generate_demo_iq(directory / 'iq.cf32', rate, record['raw']['samples_requested'], technology)
                record['capture_status'] = 'complete'
                record['raw']['continuous'] = True
                record['capture_end_utc'] = utc_now()
            elif backend == 'libiio':
                from pluto_iio import capture, find_library
                settings, start, end = capture(directory / 'iq.cf32', record['receiver'],
                    record['raw']['samples_requested'], find_library(iio_library),
                    lambda center, rate: check_authorization(authorization_path, center, rate, site), utc_now)
                record['receiver'].update(settings)
                record.update(capture_start_utc=start, capture_end_utc=end, capture_status='complete')
                record['raw']['continuous'] = None
            elif backend == 'matlab':
                job = {'record_file': str(directory / 'result.json'), 'raw_file': str(directory / 'iq.cf32'),
                       'response_file': str(directory / 'capture-response.json'),
                       'authorization_file': str(authorization_path)}
                write_json(directory / 'capture-job.json', job)
                run_matlab('capture_pluto', directory / 'capture-job.json', matlab)
                response = load_json(job['response_file'])
                record['receiver'].update(response.pop('receiver'))
                record['raw'].update(response.pop('raw'))
                record.update(response)
                if record['capture_status'] != 'complete':
                    raise RuntimeError('Receiver did not report a complete capture.')
            else:
                raise ValueError(f'Unknown Pluto backend: {backend}')
            raw_path = directory / record['raw']['file']
            size = raw_path.stat().st_size
            if size != record['raw']['samples_requested'] * 8:
                raise RuntimeError(f'Incomplete raw recording: {size} bytes.')
            with raw_path.open('rb') as stream:
                record['raw']['sha256'] = hashlib.file_digest(stream, 'sha256').hexdigest()
            record['raw']['samples'] = size // 8
            record['raw']['bytes'] = size
            iq = np.memmap(raw_path, dtype='<c8', mode='r')
            record['raw']['clip_fraction'] = float(np.mean((np.abs(iq.real) >= .999) | (np.abs(iq.imag) >= .999)))
            record['raw']['mean_power_dbfs'] = float(10 * np.log10(max(float(np.mean(np.abs(iq) ** 2)), 1e-30)))
        except Exception as exc:
            record['capture_status'] = 'failed'
            record['error'] = str(exc)
            record['capture_end_utc'] = utc_now()
            write_json(directory / 'result.json', record)
            self.export()
            raise
        write_json(directory / 'result.json', record)
        self.export()
        return directory

    def analyze(self, directory, matlab=None):
        directory = Path(directory).resolve()
        record = load_json(directory / 'result.json')
        if record['capture_status'] != 'complete':
            raise ValueError('Only complete recordings can be analyzed.')
        raw_path = directory / record['raw']['file']
        with raw_path.open('rb') as stream:
            digest = hashlib.file_digest(stream, 'sha256').hexdigest()
        if digest != record['raw']['sha256']:
            raise ValueError('Raw data SHA-256 mismatch. Analysis stopped.')
        if record['technology'] == 'GSM':
            iq = np.fromfile(raw_path, dtype='<c8')
            record['gsm'] = detect_gsm_carriers(iq, record['receiver']['sample_rate_hz'],
                                               record['receiver']['center_frequency_hz'])
            record['decoding_status'] = record['gsm']['status']
            record['analysis_utc'] = utc_now()
            write_json(directory / 'result.json', record)
        else:
            response_path = directory / 'decode-response.json'
            write_json(directory / 'decode-job.json', {'record_file': str(directory / 'result.json'),
                        'raw_file': str(raw_path), 'response_file': str(response_path)})
            try:
                run_matlab('decode_recording', directory / 'decode-job.json', matlab)
            except Exception as exc:
                record['decoding_status'] = 'decoder_unavailable_or_failed'
                record['decoding_error'] = str(exc)
                write_json(directory / 'result.json', record)
                self.export()
                raise
            record.update(load_json(response_path))
            record.pop('decoding_error', None)
            from sib1 import parse_sib1
            cells = record.get('lte_cells', [])
            if isinstance(cells, dict):
                cells = [cells]
            record['lte_cells'] = cells
            for cell in cells:
                sib = cell.get('sib1', {})
                if sib.get('crc_passed') and sib.get('raw_bits'):
                    try:
                        sib.update(parse_sib1(sib['raw_bits']))
                        sib['plmn_status'] = 'confirmed_from_crc_verified_sib1'
                    except ValueError as exc:
                        sib['plmn_status'] = 'unconfirmed'
                        sib['parse_error'] = str(exc)
            write_json(directory / 'result.json', record)
        self.export()
        return load_json(directory / 'result.json')

    def import_phone(self, path):
        data = load_json(path)
        items = data.get('samples', [data]) if isinstance(data, dict) else data
        if not isinstance(items, list):
            raise ValueError('Expected an Android survey bundle or sample object.')
        imported = 0
        existing = {}
        for path in self.root.glob('*/result.json'):
            previous = load_json(path)
            existing[previous.get('original_sample_id', previous['sample_id'])] = (path, previous)
        for record in items:
            if not isinstance(record, dict) or record.get('schema') != SCHEMA or record.get('source') != 'android-telephony':
                if isinstance(record, dict) and record.get('schema') == SCHEMA and record.get('source') in ('pluto', 'synthetic'):
                    continue  # A tablet export can include previously imported SDR records.
                raise ValueError('Expected guc-observatory/1 Android measurements. No arbitrary JSON is accepted.')
            validate_location(record['location'])
            if not isinstance(record.get('phone_observations'), list):
                raise ValueError('Android sample has no observation list.')
            # IDs from external input are never used as paths.
            original_id = record.get('original_sample_id', record['sample_id'])
            match = existing.get(original_id)
            if match:
                target, previous = match
                revision = record.get('revision_utc')
                if (record.get('survey_scope') != 'campus_walk' or previous.get('survey_scope') != 'campus_walk'
                        or previous.get('source') != 'android-telephony'
                        or not newer_revision(revision, previous.get('revision_utc'))):
                    continue
                record['sample_id'] = previous['sample_id']
            else:
                record['sample_id'] = identifier('android')
                target = self.root / record['sample_id'] / 'result.json'
            record['original_sample_id'] = original_id
            write_json(target, record)
            existing[original_id] = (target, record)
            imported += 1
        self.export()
        return imported

    def export(self):
        records = self.records()
        bundle = {'schema': SCHEMA, 'exported_utc': utc_now(), 'samples': records,
                  'policy': {'broadcast_only': True, 'no_user_traffic_decode': True}}
        write_json(self.root / 'survey.json', bundle)
        columns = ['sample_id', 'source', 'synthetic', 'survey_scope', 'location_id', 'location', 'building', 'floor',
                   'repeat_index', 'utc', 'technology', 'frequency_mhz', 'pci', 'operator',
                   'rsrp_dbm', 'rsrp_relative_db', 'rsrq_db', 'status']
        with (self.root / 'survey.csv').open('w', newline='', encoding='utf-8-sig') as file:
            writer = csv.DictWriter(file, fieldnames=columns)
            writer.writeheader()
            for record in records:
                for cell in record.get('lte_cells', []) or [{}]:
                    loc = record['location']
                    writer.writerow(dict(zip(columns, [record['sample_id'], record['source'], record.get('synthetic', False), record.get('survey_scope', 'campus'),
                        loc['id'], loc['name'], loc.get('building', ''), loc.get('floor', ''), record.get('repeat_index', ''),
                        record.get('capture_start_utc', record.get('created_utc', '')), record['technology'],
                        (record.get('receiver', {}).get('center_frequency_hz') or 0) / 1e6,
                        cell.get('pci'), operator_label(cell), cell.get('rsrp_dbm'), cell.get('rsrp_relative_db'),
                        cell.get('rsrq_db'), record.get('decoding_status', '')])))
        walks = [record for record in records if record.get('survey_scope') == 'campus_walk']
        if walks:
            write_walk_csv(self.root / 'walk_readings.csv', walks)
            write_walk_changes_csv(self.root / 'walk_changes.csv', walks)
        assets = ROOT.parent / 'android app' / 'app' / 'src' / 'main' / 'assets'
        if assets.exists():
            dashboard = self.root / 'dashboard'
            dashboard.mkdir(exist_ok=True)
            for name in ('index.html', 'app.js', 'style.css', 'campus-data.js', 'map-navigation.js', 'live.js'):
                if (assets / name).exists():
                    shutil.copy2(assets / name, dashboard / name)
            # Escape script delimiters even though ordinary imports are JSON, never HTML.
            encoded = json.dumps(bundle, ensure_ascii=True, allow_nan=False).replace('<', '\\u003c')
            (dashboard / 'data.js').write_text('window.INITIAL_SURVEY=' + encoded + ';', encoding='utf-8')
        return bundle


def newer_revision(new, old):
    try:
        revision = datetime.fromisoformat(new)
        if revision.tzinfo is None:
            return False
        return not old or revision > datetime.fromisoformat(old)
    except (TypeError, ValueError):
        return False


def write_walk_changes_csv(path, walks):
    with path.open('w', newline='', encoding='utf-8-sig') as file:
        columns = ('survey', 'route', 'grid_id', 'tile_id', 'utc', 'event', 'added', 'not_seen')
        writer = csv.DictWriter(file, fieldnames=columns)
        writer.writeheader()
        for walk in walks:
            for event in walk.get('tile_history', []):
                writer.writerow({'survey': walk.get('survey_name'), 'route': walk['location']['name'],
                                 'grid_id': walk.get('grid_id'), 'tile_id': event.get('tile_id'),
                                 'utc': event.get('utc'), 'event': event.get('kind'),
                                 'added': ', '.join(event.get('added', [])), 'not_seen': ', '.join(event.get('not_seen', []))})


def write_walk_csv(path, walks):
    cell_fields = ('technology', 'registered', 'connection_status', 'pci', 'earfcn', 'arfcn',
                   'mcc', 'mnc', 'cell_identity', 'rsrp_dbm', 'rsrq_db', 'rssi_dbm',
                   'cell_timestamp_ns', 'age_ms', 'fresh')
    columns = ('sample_id', 'route', 'survey', 'grid_id', 'tile_id', 'utc', 'gps_status', 'gps_utc', 'latitude', 'longitude',
               'gps_accuracy_m', 'gps_age_ms', *cell_fields)
    with path.open('w', newline='', encoding='utf-8-sig') as file:
        writer = csv.DictWriter(file, fieldnames=columns)
        writer.writeheader()
        for walk in walks:
            for observation in walk['phone_observations']:
                gps = observation.get('gps') or {}
                point = {'sample_id': walk['sample_id'], 'route': walk['location']['name'],
                         'survey': walk.get('survey_name'), 'grid_id': walk.get('grid_id'), 'tile_id': observation.get('tile_id'),
                         'utc': observation.get('timestamp_utc'), 'gps_status': observation.get('gps_status'),
                         'gps_utc': gps.get('timestamp_utc'), 'latitude': gps.get('latitude'),
                         'longitude': gps.get('longitude'), 'gps_accuracy_m': gps.get('accuracy_m', observation.get('gps_accuracy_m')),
                         'gps_age_ms': gps.get('age_ms')}
                for cell in observation.get('cells') or [{}]:
                    writer.writerow({**point, **{name: cell.get(name) for name in cell_fields}})


def operator_label(cell):
    if cell.get('mcc') and cell.get('mnc'):
        code = str(cell['mcc']) + '-' + str(cell['mnc'])
        return EGYPT_OPERATORS.get(code, code) + ' (modem-reported ' + code + ')'
    plmns = cell.get('sib1', {}).get('plmns', [])
    if not cell.get('sib1', {}).get('crc_passed') or not plmns:
        return 'Unconfirmed'
    return ', '.join(EGYPT_OPERATORS.get(p['mcc'] + '-' + p['mnc'], p['mcc'] + '-' + p['mnc']) +
                     ' [' + p['mcc'] + '-' + p['mnc'] + ']' for p in plmns)


def generate_demo_iq(path, rate, count, technology):
    """Synthetic baseband only; never passed to RF transmission hardware."""
    rng = np.random.default_rng(2904)
    iq = (.007 * (rng.normal(size=count) + 1j * rng.normal(size=count))).astype('<c8')
    if technology == 'GSM':
        # FCCH tone bursts at the nominal frequency and 10/11-frame timing.
        t = np.arange(count) / rate
        tone = .25 * np.exp(2j * np.pi * (1625000 / 6 / 4) * t)
        start = .003
        index = 0
        while start + .000546 < count / rate:
            selection = (t >= start) & (t < start + .000546)
            iq[selection] += tone[selection]
            start += (11 if index % 5 == 4 else 10) * (60 / 13000)
            index += 1
    # LTE demo is noise, intentionally never labeled as a decoded LTE cell.
    iq.tofile(path)


def detect_fcch(iq, rate, tone_offset_hz=None):
    """FCCH-consistent tone AND GSM timing evidence; no voice or message decoding."""
    iq = np.asarray(iq)
    if rate < 520800 or len(iq) < rate * .081:
        raise ValueError('FCCH requires at least 81 ms at >=520.8 kS/s.')
    # Short coherent integrations reject modulated bursts and wideband energy.
    block = max(32, int(rate * .00010))
    expected = 1625000 / 24 if tone_offset_hz is None else tone_offset_hz
    times = []
    scores = []
    # Search an explicitly documented +/- 3 kHz oscillator tolerance.
    n = np.arange(block)
    carriers = np.exp(-2j * np.pi * np.array([expected + x for x in range(-3000, 3001, 500)])[:, None] * n / rate)
    for begin in range(0, len(iq) - block + 1, block):
        chunk = iq[begin:begin + block]
        power = float(np.mean(np.abs(chunk) ** 2))
        score = float(np.max(np.abs(carriers @ chunk) ** 2) / (block * block * max(power, 1e-30)))
        if score > .82:
            times.append(begin / rate)
            scores.append(score)
    groups = []
    for t, score in zip(times, scores):
        if not groups or t - groups[-1][-1][0] > block / rate * 1.5:
            groups.append([])
        groups[-1].append((t, score))
    bursts = [{'start_s': g[0][0], 'duration_s': g[-1][0] - g[0][0] + block / rate,
               'coherence': float(np.mean([x[1] for x in g]))} for g in groups]
    bursts = [b for b in bursts if .00030 <= b['duration_s'] <= .00075]
    timing_pairs = []
    for left, right in zip(bursts, bursts[1:]):
        delta = right['start_s'] - left['start_s']
        if min(abs(delta - 10 * 60 / 13000), abs(delta - 11 * 60 / 13000)) < .0004:
            timing_pairs.append(delta)
    return {'status': 'fcch_consistent' if len(timing_pairs) >= 2 else 'candidate_unconfirmed',
            'tone_offset_hz': expected, 'frequency_tolerance_hz': 3000,
            'bursts': bursts, 'matching_intervals_s': timing_pairs,
            'evidence_note': 'FCCH tone and 10/11 TDMA-frame spacing are evidence of GSM activity, not a decoded BSIC/operator. False detections remain possible; inspect evidence.'}


def detect_gsm_carriers(iq, rate, center_hz):
    """Find energy candidates on the GSM 200 kHz raster inside the saved passband."""
    nfft = min(4096, 2 ** int(np.floor(np.log2(len(iq)))))
    block_count = min(len(iq) // nfft, 100)
    starts = np.linspace(0, len(iq)-nfft, block_count, dtype=int)
    window = np.hanning(nfft)
    spectrum = np.mean([np.abs(np.fft.fftshift(np.fft.fft(iq[start:start+nfft]*window)))**2
                        for start in starts], axis=0)
    offsets = np.fft.fftshift(np.fft.fftfreq(nfft, 1/rate))
    floor_power = max(float(np.percentile(spectrum, 25)), 1e-30)
    candidates = []
    lower = math.ceil((center_hz-rate*.45+100000)/200000)*200000
    upper = center_hz+rate*.45-100000
    for frequency in np.arange(lower, upper+1, 200000):
        offset = frequency-center_hz
        selection = np.abs(offsets-offset) <= 90000
        if not np.any(selection):
            continue
        energy = 10*np.log10(max(float(np.mean(spectrum[selection])),1e-30)/floor_power)
        if energy >= 3 or abs(offset) < 1:
            candidates.append((float(energy), float(frequency)))
    candidates.sort(reverse=True)
    tested = []
    for energy, frequency in candidates[:8]:
        evidence = detect_fcch(iq, rate, frequency-center_hz+1625000/24)
        evidence.update({'carrier_frequency_hz': frequency, 'channel_energy_above_psd_floor_db': energy})
        tested.append(evidence)
    return {'status': 'fcch_consistent' if any(x['status']=='fcch_consistent' for x in tested) else 'candidate_unconfirmed',
            'carriers': tested, 'candidate_count': len(candidates),
            'search_limit': 'At most eight strongest energy candidates in this recording; not a whole-band survey.',
            'evidence_note': '200 kHz raster energy candidates are tested for FCCH tone/burst/timing evidence. Frequency is the inferred carrier center, not the FCCH tone frequency.'}
