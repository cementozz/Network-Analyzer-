# Android tablet application

The installable application is **dist/guc-coverage.apk**, package `edu.guc.coverage`. It targets Android 15 APIs and runs on Android 8.0/API 26 or newer. It is designed for your SIM-enabled Lenovo Tab M10 Plus third generation; actual modem fields depend on the tablet firmware and Android permissions. No tablet was connected during development.

Open [the laptop preview](demo/index.html) in a browser to try the Android interface with synthetic readings. Select the first green hex for example cell history. Request a retake and start the simulated walk to watch the tile fill again.

Open **Campus map** for a north-up map of GUC’s New Cairo campus. Buildings, paths, parking, and sports areas come from a bundled OpenStreetMap extract. The selectable 15-meter hexes use the same geographic grid as the recorder. Drag to pan, pinch or use the mouse wheel to zoom up to 6×, and select **Fit campus** to return to the full view. When the map has keyboard focus, use the arrow keys to pan, `+` or `−` to zoom, or `0` to fit the campus. Hover to preview a tile. Click or tap to keep its details open. A saved tile shows the operator, signal, cell ID, reading time, and change history when available.

Map data © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright). The boundary is a map feature and does not designate permitted survey locations. Records outside the outline remain available in exports.

## Quick test at home

Install the APK and open **Live Test**. Turn on Android Location, leave airplane mode off, and grant Precise Location and Phone permissions when prompted. With your SIM registered, tap **Read modem for 20 seconds**. The tile displays a current or cached LTE/GSM reading as Android makes one available. Keep the app on screen for the full test.

After recording, open **Samples** and select the **Off-campus test** entry. The test uses a generic label, records no GPS coordinates and stays outside campus metrics, map, and SDR comparisons. Mobile data can stay off. The cellular modem can still send normal registration and signaling traffic.

## Record a walking route

1. In a permitted public campus area, open **Campus map**. Turn on Android Location, grant Precise Location and Phone permissions, and keep airplane mode off. Start outdoors to give the GPS receiver a clear view of the sky.
2. Name the route and survey, then tap **Start walk**. Keep the app visible. The recorder checks location roughly every three seconds and reads the modem only for an eligible tile that still needs data. It saves one fresh serving LTE or GSM measurement per 15-meter hex tile per named survey. Reuse the survey name on later walks to fill gaps. Use a new name for a separate measurement run.
3. Review surveyed tiles and tiles that need a revisit in **Campus map**. The estimated GPS uncertainty radius must fit within a tile. A serving cell reading must be fresh and its timestamp within five seconds of the GPS fix. Repeated modem timestamps do not fill several tiles in the same walk. A temporary lack of usable readings produces a tile status with a retry delay. Outlined hexes show where there are no readings for the selected survey.
4. Tap **Stop & save walk**, then **Export walk** and save the JSON in Downloads. Copy it over USB and import it using `sampling app/run.py --import-phone` in the project Python environment. The laptop refreshes the offline dashboard and `result/walk_readings.csv`. Earlier walks with continuous GPS samples still display their recorded paths.

A completed tile gets a passive recheck at most once a minute in a walk unless a possible change needs confirmation. The app logs an added or missing cell after the same difference appears with two distinct modem timestamps. “Not seen” describes what the tablet observed. Select a tile to review its history or use **Retake tile** to mark it gray until a fresh serving reading is saved. Previous readings are preserved. Export the full survey to transfer history across multiple walks.

The route map uses an offline coordinate grid. GPS can take time to lock and may drop out indoors. Tile changes are appended to a local recovery file and finalized when the walk stops, when the app leaves the foreground, or after an hour. The app can recover saved tile changes after a restart. Walking surveys stay separate from fixed-point validation captures.

## Install and record

1. Copy `dist/guc-coverage.apk` to the tablet over USB. Open it on the tablet and approve installation using Android's normal installer. Alternatively, enable USB debugging yourself and run the included `install.ps1` script after connecting/unlocking the tablet and approving its debugging prompt.
2. Open **GUC Coverage**. Choose **Record a point**, grant precise location and phone-state access, and enable the Android Location switch.
3. Use a SIM that can register with a mobile network. Leave the tablet in a known operating state. For a quiet idle reference, turn mobile data, Wi-Fi and Bluetooth off yourself; the cellular modem can still send normal signaling. The app does not change these settings.
4. Enter the same fixed point ID as the Pluto recorder, name, building/floor, route, optional coordinates, operating state and notes. Choose **15 seconds and 3 repeats** as an initial field setting.
5. Keep the app visible. Each repetition becomes a separate JSON and CSV file. Press Stop to save a partial sample; leaving the foreground also stops recording and saves the partial sample.
6. Check cache age/freshness and the repeat-completeness table. If Android does not expose current measurements, the results say so. Repeated cached values do not become new independent measurements merely because the app reads them again.
7. Export **JSON** for combining with the laptop survey, or **ZIP** for all per-capture JSON/CSV files. Save through the document picker and copy the export over USB.
8. Import the combined laptop `survey.json` to view the coverage map, SDR broadcast results and validation comparisons on the tablet.

The main app does not need an internet connection. Its map plots your entered coordinates on an offline grid. It does not download map tiles. If no coordinates are available, measurements remain visible in the tables. The GNSS button reads only a previously cached GPS-provider fix and reports its age/accuracy; it does not request network location.

## What live validation records

- LTE: PCI, EARFCN, MCC/MNC, network cell identity, TAC, RSRP and RSRQ when available.
- GSM: ARFCN, BSIC, MCC/MNC, cell identity, LAC and RSSI when available.
- Registration/connection status, capture times, original boot-relative cell timestamps, cache ages, freshness, operating state, fixed-point details, device model/Android version and notes.

`getAllCellInfo()` is read periodically without calling `requestCellInfoUpdate()`, `requestNetworkScan()` or any modem-control API. The cache may not update or may omit neighbors. Permissions and firmware determine availability. Fields that are unavailable or outside accepted ranges are null, never invented values. On Android 8, the older numeric MNC API cannot preserve leading-zero width reliably; use a newer OS for exact PLMN digit comparisons.

Freshness means the modem timestamp is no more than five seconds old. The app preserves repeated reads and marks whether their original timestamp is new. Independent-repeat evidence requires at least one fresh, previously unseen cell timestamp. The history is compared across local runs in the same boot when Android exposes a boot count. This is evidence of updated measurements, not statistical independence of the radio channel.

The modem, OS and other applications can still transmit. You explicitly accepted this for live validation. This app has **no internet permission** and contains no code to initiate calls, SMS, data transfers, active network scans, cell-measurement refresh requests or radio configuration. It cannot impose receive-only modem operation. Airplane mode with other radios off prevents live cellular validation; offline import/view/export remains available. No RF-silence guarantee is made for the device.

The tablet cannot export raw modem I/Q or decode MIB/SIB1 through the standard Android API. Use the separate Pluto recorder and MATLAB decoder for those tasks. GSM phone readings are reference measurements, not SDR FCCH confirmation. PDCCH occupancy and network-load estimates are not implemented.

## File formats and location

Each local capture is saved under:

```text
/sdcard/Android/data/edu.guc.coverage/files/result/
  android_<time>_<random>.json
  android_<time>_<random>.csv
```

Android may restrict browsing this private app directory; use the Export buttons. Uninstalling the app can delete these files, so export before uninstalling. JSON uses `guc-observatory/1` and is compatible with `sampling app/run.py --import-phone`. ZIP contains combined `survey.json` plus the saved files. Importing desktop results does not transfer raw I/Q to the tablet.

The application requests only coarse location, precise location and phone state. It has no network, microphone, contacts, SMS, call, broad-storage or background-location permission. Android's document picker grants access only to files you select. No subscriber identifier is requested. The embedded WebView blocks network loads and external navigation; imported JSON is treated as data.

## Build from source

This project uses the official Android build tools directly, without Gradle/Maven/runtime UI dependencies. Install JDK 17+ and Android SDK platform 35/build tools 35.0.0, or use the included `setup_sdk.py` to obtain checksum-verified archives from Google's official SDK repository. SDK downloads stay in the project's hidden `.tools` folder. Review the SDK licenses included in those archives for any use/distribution obligations.

```powershell
python '.\android app\setup_sdk.py'
powershell -NoProfile -ExecutionPolicy Bypass -File '.\android app\build.ps1' -JavaHome 'C:\path\jdk'
powershell -NoProfile -ExecutionPolicy Bypass -File '.\android app\install.ps1' -Launch
```

Pass `-SdkRoot` to build with an existing SDK. The build signs the APK with `.keys/local-test.jks`, a local development key with the conventional test password `android`; it is not a release/distribution credential. Preserve that key to install future builds as updates. `build.ps1` verifies the signature and prints APK permissions. The source is plain Java plus bundled HTML/CSS/JavaScript assets.

Run pure dashboard logic tests with Node.js:

```powershell
node '.\android app\tests\dashboard.test.cjs'
```

The APK is compiled and signature-verified. Native lifecycle, file-picker flows, UI layout and live Lenovo modem behavior still need testing on the connected tablet. Browser visual preview was unavailable in this development session.
