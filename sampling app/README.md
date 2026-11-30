# Laptop sampling application

This application prompts for the fixed point, building/floor, route, optional GPS/indoor coordinates, repeat/new location, carrier list, sample rate, duration, gain, antenna/operating-state notes and calibration information on every run. Existing point details are kept fixed; use a new point ID when coordinates change.

## Live Test on the laptop

Double-click **start-live-test.cmd**. Keep the terminal open while using the browser tab. Connect a cellular antenna to Pluto RX and enter the center frequency of a known downlink carrier. The tab reads one carrier per capture. **Repeat readings** takes up to ten snapshots with the same settings and can be stopped after the current snapshot. LTE runs MATLAB after each snapshot, which can take longer than acquisition.

The default LTE setting captures 0.1 s at 30.72 MS/s (about 25 MB on disk). Choose **MIB check** for a smaller 1.92 MS/s recording if the receiver cannot allocate the full buffer. GSM captures 0.2 s at 1.083333 MS/s and checks FCCH timing in Python. Each successful capture keeps its raw I/Q and metadata in **live-tests/** even if decoding fails. Retry a saved LTE capture with the existing analysis command after installing the toolboxes, using `--results "sampling app/live-tests"` with `--analyze` to keep its export separate.

Use the same authorization file as the recorder. For a separately approved bench location, pass `--authorization PATH` to the launcher and set `public_campus_areas_only` to false and `live_test_site` to the exact location named in that clearance. The tab shows the site for confirmation. Existing campus approvals keep their campus-only scope.

Within one LTE snapshot, each decoded PLMN is ranked by its strongest cell. Without a calibration offset the reading uses relative dB. The campus overview uses the median calibrated or fresh modem RSRP per fixed point, then the median across those points for each operator. A purple marker on a walk indicates the first observed fix on a different serving LTE cell of the same PLMN. The two adjacent fixes need fresh readings, at most 20 m GPS uncertainty each, and at most 10 s separation.

## Start recording

Double-click `start-recording.cmd`, or run from the project directory:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File '.\sampling app\launch.ps1'
```

A project virtual environment is prepared on this machine. For a new setup, run `powershell -NoProfile -ExecutionPolicy Bypass -File '.\sampling app\setup.ps1'` once to create `.venv` and install NumPy/timezone data. The launcher prefers this environment.

The default `demo` mode generates synthetic GSM-like FCCH baseband bursts with noise. It never accesses RF hardware. Synthetic LTE mode generates noise only and does not pretend to decode a real LTE cell. Demo records are visibly labeled and excluded from real survey totals.

For real captures, select `pluto`. Close the previous radar application and start from a freshly powered Pluto, with the cellular antenna connected to **RX**. The default capture backend on this laptop uses Analog Devices libiio 0.26 from the earlier Pluto project. It uses the previous URI `ip:192.168.2.1` by default, which can address the Pluto through its USB network interface. The libiio backend powers down the TX oscillator, verifies its state and leaves it powered down.

## Requirements for real hardware

- Python 3.10+ with NumPy and tzdata. Use the included `setup.ps1` or `python -m pip install -r 'sampling app/requirements.txt'` with your actual Python interpreter. On this machine, the usable base interpreter is `C:\Users\Dell\AppData\Local\Programs\Python\Python313\python.exe`; the Windows Store `python` alias does not run in the task environment.
- For raw recording, use **Analog Devices libiio 0.x for Windows** and the Pluto driver. Discovery checks the earlier Pluto project, `PLUTO_LIBIIO_DIR`, and PATH. Use `--iio-library` for a different DLL or directory.
- For the optional MATLAB receiver backend, use `--backend matlab`. It requires MATLAB R2021a+ (R2024b recommended), Communications Toolbox and the **ADALM-Pluto Radio support package**.
- For LTE decoding, use a licensed MATLAB installation with **LTE Toolbox** and Signal Processing Toolbox.
- Keep enough disk space for the raw files and confirm the university/NTRA clearance for this activity.

Use MATLAB Add-Ons to install the LTE decoder dependencies. `which lteCellSearch` should return a path. To use MATLAB for capture, complete its Pluto hardware setup and check `which sdrrx` as well. Both commands currently return empty in this machine's MATLAB installation.

Copy `authorization.example.json` to `authorization.json`, then record the actual approver, reference, expiry and **approved downlink ranges in Hz**. Leave approval false until that clearance exists. The complete sampled passband must fit in a recorded authorized range. A reference entered in a file does not establish or grant legal permission.

No real hardware frequencies are selected automatically. Obtain the applicable downlink carrier frequencies from the lab/supervisor or the tablet's reported EARFCN and verify them against the clearance. Do not enter uplink ranges. For a complete LTE channel up to 20 MHz, start with **30.72 MS/s and 0.2 s per capture** (about 49 MB of raw I/Q). For GSM, **1.083333 MS/s and 0.2 s** are the suggested analysis settings, subject to the approved spectrum. These are receiver settings, not statements that any band is authorized for your use.

Captures use manual gain and are bounded to 16,777,216 complex samples. The MATLAB receiver requires its continuity flag. The libiio receiver reads one complete DMA buffer and leaves continuity unverified because it lacks the MATLAB flag. If the device cannot allocate the requested buffer, shorten the capture, for example to 0.1 s, and keep the sampling rate appropriate for the channel. Adjust gain to avoid clipping. An LTE capture at 1.92 MS/s can support cell/MIB acquisition. SIB1 recovery on a wider channel needs a higher capture rate.

## Results

```text
result/
  locations.json                 fixed-point registry
  survey.json                    combined dashboard/tablet bundle
  survey.csv                     flattened sample/cell summary
  walk_readings.csv               GPS fixes and cell readings (after importing a walk)
  dashboard/index.html           offline interactive dashboard
  <unique sample ID>/
    iq.cf32                      interleaved little-endian float32 I,Q
    result.json                  details, settings, status, hash and analysis
    capture-job.json              hardware job description (real capture)
    capture-job.matlab.log        MATLAB capture diagnostics
    capture-response.json         hardware readbacks (MATLAB capture)
    decode-job.json               offline decode job (after LTE analysis)
    decode-job.matlab.log         LTE decoder diagnostics
    decode-response.json          MATLAB analysis output before PLMN parsing
```

Each repetition at each carrier is a separate sample directory. Repeat numbers continue across later runs at the same fixed point/carrier/technology. UTC timestamps are authoritative; Cairo local timestamps use the IANA zone when available. No receiver timing accuracy is implied by the host's before/after timestamps.

Raw I/Q can contain the multiplexed downlink waveform, including signals this software does not interpret. Keep it local, handle it under the applicable authorization, and decode only the system/broadcast information. No paging, user-specific RNTI search, subscriber identity extraction or user payload decoding is implemented.

## Analyze, import and export

Run these with the same Python interpreter that has NumPy:

```powershell
python '.\sampling app\run.py' --check
python '.\sampling app\run.py' --analyze '.\sampling app\result\SAMPLE_ID'
python '.\sampling app\run.py' --analyze-all
python '.\sampling app\run.py' --import-phone 'C:\path\guc_survey.json'
python '.\sampling app\run.py' --export
```

Use `--matlab 'C:\path\matlab.exe'` if MATLAB is not found automatically. Use `--results 'D:\path\survey'` for a separate survey dataset. Imported tablet bundles are deduplicated. Mixed bundles skip already imported Pluto records. Re-export after changes and open `result/dashboard/index.html` directly; no web server or network connection is required.

To import a walk, export **JSON** on the tablet and copy it from Downloads over USB. Run the import command with that file. The dashboard's **Campus map** view shows the saved survey tiles and their readings. `walk_readings.csv` retains GPS accuracy, time and cell observations. `walk_changes.csv` contains tile history and retake requests.

GSM analysis finds energy candidates on the 200 kHz raster within the captured passband, then tests up to eight strongest candidates for narrowband FCCH tone coherence, burst duration and repeated 10/11 TDMA-frame spacing. Results retain carrier frequencies, each burst and interval as evidence. `fcch_consistent` means FCCH-consistent evidence, not decoded operator/BSIC or a guarantee against interference. This is a search within saved recordings; it is not an automatic scan of every GSM band.

LTE analysis uses up to three cell candidates for each duplex/cyclic-prefix combination, requires MIB CRC success, then tries SIB1 through **common-space SI-RNTI 65535 only**. SIB1 transport CRC and raw bits are saved; a bounded root parser extracts PLMN identities, TAC and network cell identity. Additional SIB1 extension fields remain in the raw payload. Operator identity stays unconfirmed if the CRC or root parsing fails. Exact frequency tuning, clock error, interference and signal strength can prevent decoding; failures are retained in logs.

RSRP is an estimate based on received CRS port-0 resource elements. Without a measured receiver calibration offset, it stays in relative digital grid units and `rsrp_dbm` stays null. RSRQ uses received power in CRS-bearing OFDM symbols. Validate both against the tablet; do not interpret uncalibrated digital power as dBm. A calibration offset must be measured using a known RF level with identical frequency, gain, rate and measurement convention.

The dashboard supports operator/source filters, measured-point maps, weak-point thresholds, repeat completeness, and time/location-matched SDR/tablet comparisons. Indoor coordinates use a separate frame per building/floor. It does not interpolate unmeasured coverage. Serving-cell changes are reported without asserting that Android proved a handover.

Read raw I/Q directly in MATLAB if needed:

```matlab
fid = fopen('iq.cf32','r','ieee-le');
v = fread(fid,[2 Inf],'single=>single'); fclose(fid);
iq = complex(v(1,:).',v(2,:).');
```

## Verification

```powershell
python -m unittest discover -s '.\sampling app\tests' -v
```

The included tests use synthetic data and temporary directories. They do not access hardware. Live Pluto capture and LTE decoding still require validation with the actual receiver and licensed dependencies.
