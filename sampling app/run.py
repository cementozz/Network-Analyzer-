"""Interactive recorder and analysis/export command line."""
import argparse
import json
from pathlib import Path
import sys

from observatory import ROOT, Store, finite_number, matlab_executable
from pluto_iio import DEFAULT_URI, ReceiverLibrary, find_library


def prompt(text, default=None):
    suffix = f' [{default}]' if default is not None else ''
    answer = input(text + suffix + ': ').strip()
    return answer if answer else default


def number(text, default, minimum, maximum):
    while True:
        try:
            return finite_number(prompt(text, default), minimum, maximum, text)
        except (ValueError, TypeError) as exc:
            print(exc)


def optional_number(text, minimum, maximum):
    while True:
        answer = prompt(text + ' (blank if unavailable)', '')
        if not answer:
            return None
        try:
            return finite_number(answer, minimum, maximum, text)
        except ValueError as exc:
            print(exc)


def wizard(store, args):
    print('\nGUC Mobile Coverage Observatory | Pluto recorder')
    print('Raw I/Q comes from Pluto, not the tablet modem. No transmitter is created.')
    mode = 'demo' if args.demo else prompt('Mode: demo or pluto', 'demo').lower()
    if mode not in ('demo', 'pluto'):
        raise ValueError('Choose demo or pluto.')
    synthetic = mode == 'demo'
    if synthetic:
        print('SYNTHETIC TEST: creates local baseband test data, not campus measurements.')
    else:
        print('Public campus areas and authorized downlink frequencies only. Confirm lab clearance in authorization.json.')
        if prompt('Is this measurement point a permitted public campus area? yes/no', 'no').lower() != 'yes':
            raise ValueError('Hardware recording requires a permitted public campus measurement point.')
    locations = store.locations()
    for i, loc in enumerate(locations, 1):
        print(f"  {i}. {loc['id']} | {loc['name']} | {loc.get('building', '')}, floor {loc.get('floor', '')}")
    answer = prompt('Repeat an existing fixed point: enter its number; N for new', 'N')
    if answer.upper() != 'N':
        index = int(answer)
        if not 1 <= index <= len(locations):
            raise ValueError('Unknown location number.')
        location = locations[index - 1]
    else:
        location = {'id': prompt('Fixed point ID (example P01)'), 'name': prompt('Location name'),
                    'route': prompt('Route', ''), 'building': prompt('Building', ''),
                    'floor': prompt('Floor', ''), 'public_area': True,
                    'latitude': optional_number('Latitude', -90, 90),
                    'longitude': optional_number('Longitude', -180, 180),
                    'map_x': optional_number('Indoor map X (same units at all points)', -100000, 100000),
                    'map_y': optional_number('Indoor map Y', -100000, 100000)}
    technology = prompt('Technology: LTE or GSM', 'GSM' if synthetic else 'LTE').upper()
    answer = prompt('Carrier center frequencies in MHz, separated by commas', '947.4' if synthetic else None)
    if not answer:
        raise ValueError('Supply approved downlink frequencies; none are automatically selected for hardware.')
    frequencies = [float(x.strip()) * 1e6 for x in answer.split(',')]
    rate = number('Sample rate in MS/s', 1.083333 if technology == 'GSM' else 30.72, .5208, 61.44) * 1e6
    duration = number('Seconds per continuous capture', .2, .081, 30)
    repeats = int(number('Repeated captures per carrier (project requires >=3)', 3, 1, 100))
    if repeats < 3:
        print('This run has fewer than three repeats; dashboard will show incomplete survey points.')
    gain = number('Manual RX gain in dB', 30, -1, 73)
    native_library = find_library(args.iio_library)
    backend = args.backend or ('libiio' if native_library else 'matlab')
    if synthetic:
        radio = 'none'
    elif backend == 'libiio':
        radio = prompt('Pluto libiio URI', DEFAULT_URI)
    else:
        radio = prompt('MATLAB Pluto radio ID', 'usb:0')
    if not synthetic:
        print('Capture backend:', backend)
    calibration = optional_number('Calibrated amplitude-to-dBm offset; leave empty unless measured', -300, 300)
    notes = prompt('Notes: antenna, orientation, weather, phone operating state, etc.', '')
    for frequency in frequencies:
        for repeat in range(repeats):
            print(f'Capturing {frequency / 1e6:.4f} MHz, repeat {repeat + 1}/{repeats} ...', flush=True)
            directory = store.capture(location, technology, frequency, rate, duration, gain, synthetic,
                                      notes, radio, calibration, args.matlab, backend=backend, iio_library=native_library)
            print('Saved:', directory)
            if technology == 'GSM':
                result = store.analyze(directory)
                print('GSM:', result['gsm']['status'])
    print('Run finished. Raw recordings and metadata:', store.root)
    print('Dashboard:', store.root / 'dashboard' / 'index.html')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--results', type=Path, default=ROOT / 'result')
    parser.add_argument('--matlab', help='Full MATLAB executable path')
    parser.add_argument('--backend', choices=['libiio', 'matlab'], help='Pluto capture backend. Defaults to libiio when available.')
    parser.add_argument('--iio-library', type=Path, help='Path to the Analog Devices libiio 0.x DLL or its directory')
    parser.add_argument('--demo', action='store_true', help='Use synthetic baseband; still prompt for survey details')
    parser.add_argument('--analyze', type=Path, help='Analyze a sample directory containing result.json and iq.cf32')
    parser.add_argument('--analyze-all', action='store_true')
    parser.add_argument('--import-phone', type=Path, help='Import an Android JSON bundle exported over USB')
    parser.add_argument('--export', action='store_true', help='Rebuild CSV, JSON and offline dashboard')
    parser.add_argument('--check', action='store_true', help='Show prerequisites without accessing RF hardware')
    parser.add_argument('--live', action='store_true', help='Open the local Pluto Live Test tab')
    parser.add_argument('--authorization', type=Path, default=ROOT / 'authorization.json', help='Clearance file for Live Test')
    args = parser.parse_args(argv)
    if args.live:
        from live_test import serve
        return serve(args)
    store = Store(args.results)
    try:
        if args.check:
            print('Python:', sys.version.split()[0])
            print('MATLAB:', matlab_executable(args.matlab) or 'NOT FOUND')
            print('Authorization configured:', (ROOT / 'authorization.json').exists())
            library = find_library(args.iio_library)
            if library:
                try:
                    print(f'Analog Devices libiio {ReceiverLibrary(library).version()}: {library}')
                except (OSError, RuntimeError) as exc:
                    print('Analog Devices libiio could not load:', exc)
            else:
                print('Analog Devices libiio: not found; use --iio-library or the MATLAB capture backend.')
            print('MATLAB capture needs Communications Toolbox and Pluto support. LTE decoding needs LTE Toolbox and Signal Processing Toolbox.')
            print('Hardware and licenses are not tested by --check; no RF access occurs.')
        elif args.import_phone:
            print('Imported', store.import_phone(args.import_phone), 'Android samples.')
        elif args.analyze:
            print(json.dumps(store.analyze(args.analyze, args.matlab), indent=2))
        elif args.analyze_all:
            failures = 0
            for record in store.records():
                if record['source'] == 'android-telephony' or record.get('synthetic'):
                    continue
                try:
                    result = store.analyze(store.root / record['sample_id'], args.matlab)
                    print(record['sample_id'], result['decoding_status'])
                except Exception as exc:
                    failures += 1
                    print(record['sample_id'], str(exc), file=sys.stderr)
            return 1 if failures else 0
        elif args.export:
            print('Exported', len(store.export()['samples']), 'samples to', store.root)
        else:
            wizard(store, args)
        return 0
    except (ValueError, RuntimeError, OSError, KeyError) as exc:
        print('Stopped:', exc, file=sys.stderr)
        return 1
    except (EOFError, KeyboardInterrupt):
        print('\nCancelled. Completed recordings are preserved.')
        return 130


if __name__ == '__main__':
    sys.exit(main())
