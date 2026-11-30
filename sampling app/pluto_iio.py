"""Receive a single Pluto IQ buffer using the Analog Devices libiio 0.x API."""
from contextlib import ExitStack
import ctypes as c
import os
from pathlib import Path

import numpy as np

DEFAULT_URI = 'ip:192.168.2.1'
DRIVER = 'libiio.dll'
P = c.c_void_p
S = c.c_char_p


class ScanFormat(c.Structure):
    _fields_ = [('length', c.c_uint), ('bits', c.c_uint), ('shift', c.c_uint),
                ('signed', c.c_bool), ('fully_defined', c.c_bool), ('big_endian', c.c_bool),
                ('with_scale', c.c_bool), ('scale', c.c_double), ('repeat', c.c_uint)]


def find_library(explicit=None):
    sibling = Path(__file__).resolve().parents[3] / 'pluto adalm' / '_Internal' / 'vendor' / 'libiio-0.26'
    directories = [explicit] if explicit else [os.environ.get('PLUTO_LIBIIO_DIR'),
                   sibling / 'Windows-VS-2019-x64', sibling / 'Windows-VS-2022-x64',
                   *os.get_exec_path()]
    for candidate in directories:
        if not candidate:
            continue
        path = Path(candidate)
        if path.is_dir():
            path /= DRIVER
        if path.is_file():
            return path.resolve()
    return None


class ReceiverLibrary:
    def __init__(self, path):
        # Keep the search directory available while loading the vendor DLL.
        with os.add_dll_directory(str(path.parent)):
            self.dll = c.CDLL(str(path), use_errno=True)
        signatures = {
            'library_get_version': (None, P, P, P),
            'create_context_from_uri': (P, S), 'context_destroy': (None, P),
            'context_set_timeout': (c.c_int, P, c.c_uint), 'context_get_description': (S, P),
            'context_find_device': (P, P, S), 'device_find_channel': (P, P, S, c.c_bool),
            'channel_attr_write': (c.c_ssize_t, P, S, S),
            'channel_attr_read': (c.c_ssize_t, P, S, P, c.c_size_t),
            'channel_enable': (None, P), 'channel_get_data_format': (c.POINTER(ScanFormat), P),
            'device_set_kernel_buffers_count': (c.c_int, P, c.c_uint),
            'device_create_buffer': (P, P, c.c_size_t, c.c_bool), 'buffer_destroy': (None, P),
            'buffer_refill': (c.c_ssize_t, P), 'buffer_step': (c.c_ssize_t, P),
            'buffer_first': (P, P, P), 'buffer_end': (P, P),
        }
        for name, (result, *arguments) in signatures.items():
            try:
                function = getattr(self.dll, 'iio_' + name)
            except AttributeError as exc:
                raise RuntimeError('This receiver needs the libiio 0.x API (tested with 0.26).') from exc
            function.restype = result
            function.argtypes = arguments
            setattr(self, name, function)

    def version(self):
        major, minor = c.c_uint(), c.c_uint()
        tag = c.create_string_buffer(8)
        self.library_get_version(c.byref(major), c.byref(minor), tag)
        return f'{major.value}.{minor.value}'

    def read(self, channel, name):
        response = c.create_string_buffer(256)
        checked(self.channel_attr_read(channel, name, response, len(response)), name.decode())
        return response.value.decode('ascii').strip()

    def write(self, channel, name, value):
        checked(self.channel_attr_write(channel, name, str(value).encode('ascii')), name.decode())


def checked(result, label):
    if result < 0:
        raise RuntimeError(f'Pluto {label} failed (libiio status {result}). Check the device, firmware and receive settings.')
    return result


def required(pointer, label):
    if not pointer:
        raise RuntimeError(f'Pluto could not open {label} (libiio errno {c.get_errno()}).')
    return pointer


def write_iq(raw_bytes, path):
    values = np.frombuffer(raw_bytes, dtype='<i2')
    # The AD936x stream contains signed 12-bit values inside 16-bit scan elements.
    signed = ((values.astype(np.int32) + 2048) % 4096) - 2048
    (signed.astype('<f4') / np.float32(2048)).astype('<f4', copy=False).tofile(path)


def capture(path, receiver, count, library, check_band, timestamp):
    if os.name != 'nt':
        raise RuntimeError('The native Pluto backend currently uses the Windows libiio DLL.')
    if library is None:
        raise RuntimeError('Analog Devices libiio 0.x was not found. Pass --iio-library with its DLL or select --backend matlab.')
    api = ReceiverLibrary(library)
    uri = receiver['radio_id']
    if not uri.startswith(('ip:', 'usb:')) or not uri[3:]:
        raise ValueError('Enter the Pluto libiio URI, for example ip:192.168.2.1 or a complete usb URI.')
    rate = round(receiver['sample_rate_hz'])
    center = round(receiver['center_frequency_hz'])
    bandwidth = min(rate, 56_000_000)
    check_band(center, max(rate, bandwidth))
    with ExitStack() as resources:
        ctx = required(api.create_context_from_uri(uri.encode('ascii')), f'IIO context at {uri}')
        resources.callback(api.context_destroy, ctx)
        checked(api.context_set_timeout(ctx, 20000), 'I/O timeout setup')
        description = (api.context_get_description(ctx) or b'').decode(errors='replace')
        phy = required(api.context_find_device(ctx, b'ad9361-phy'), 'RF control device')
        rx = required(api.context_find_device(ctx, b'cf-ad9361-lpc'), 'RX DMA device')
        rx_settings = required(api.device_find_channel(phy, b'voltage0', False), 'RX controls')
        rx_lo = required(api.device_find_channel(phy, b'altvoltage0', True), 'RX local oscillator')
        tx_lo = required(api.device_find_channel(phy, b'altvoltage1', True), 'TX oscillator power control')
        api.write(tx_lo, b'powerdown', 1)
        api.write(rx_settings, b'sampling_frequency', rate)
        api.write(rx_settings, b'rf_bandwidth', bandwidth)
        api.write(rx_settings, b'gain_control_mode', 'manual')
        api.write(rx_settings, b'hardwaregain', receiver['gain_db'])
        api.write(rx_lo, b'frequency', center)
        actual_rate = int(api.read(rx_settings, b'sampling_frequency'))
        actual_bw = int(api.read(rx_settings, b'rf_bandwidth'))
        actual_center = int(api.read(rx_lo, b'frequency'))
        actual_gain = float(api.read(rx_settings, b'hardwaregain').split()[0])
        gain_mode = api.read(rx_settings, b'gain_control_mode')
        if api.read(tx_lo, b'powerdown') != '1':
            raise RuntimeError('Pluto did not report TX oscillator powerdown. Capture stopped.')
        if gain_mode != 'manual' or abs(actual_rate-rate) > 100 or abs(actual_center-center) > 100 or abs(actual_gain-receiver['gain_db']) > 1:
            raise RuntimeError('Pluto receiver readbacks do not match the requested settings closely enough.')
        check_band(actual_center, max(actual_rate, actual_bw))

        in_phase = required(api.device_find_channel(rx, b'voltage0', False), 'RX I channel')
        quadrature = required(api.device_find_channel(rx, b'voltage1', False), 'RX Q channel')
        for channel in (in_phase, quadrature):
            scan = api.channel_get_data_format(channel).contents
            if (scan.length, scan.bits, scan.shift, scan.signed, scan.big_endian, scan.repeat) != (16, 12, 0, True, False, 1):
                raise RuntimeError('Unexpected Pluto IQ scan format. This path accepts little-endian 12-bit I/Q in 16-bit fields.')
            api.channel_enable(channel)
        checked(api.device_set_kernel_buffers_count(rx, 2), 'RX buffer count setup')
        started = timestamp()
        buffer = required(api.device_create_buffer(rx, count, False), f'one RX buffer of {count} samples')
        resources.callback(api.buffer_destroy, buffer)
        received = checked(api.buffer_refill(buffer), 'RX buffer refill')
        finished = timestamp()
        first = required(api.buffer_first(buffer, in_phase), 'RX I buffer address')
        q_first = required(api.buffer_first(buffer, quadrature), 'RX Q buffer address')
        if received != count * 4 or api.buffer_step(buffer) != 4 or q_first-first != 2 or api.buffer_end(buffer)-first < received:
            raise RuntimeError(f'Incomplete or invalid RX buffer ({received} bytes for {count} complex samples). Try a shorter capture.')
        raw_bytes = c.string_at(first, received)
    write_iq(raw_bytes, path)
    return {'sample_rate_hz': actual_rate, 'center_frequency_hz': actual_center, 'rf_bandwidth_hz': actual_bw,
            'gain_db': actual_gain, 'hardware_metadata': {'driver': f'libiio {api.version()}', 'context': description,
                'tx_oscillator_powerdown': True, 'buffer_refills': 1,
                'continuity_note': 'One complete RX DMA buffer. No hardware dropped-sample counter was checked.'}}, started, finished
