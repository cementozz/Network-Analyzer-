# GUC Mobile Coverage Observatory

For a live bench test, connect Pluto over USB and open [start-live-test.cmd](<sampling app/start-live-test.cmd>). The laptop opens directly to **Live Test**. Enter a known LTE or GSM downlink carrier in MHz, confirm the test location, and select **Capture & decode**. The [receiver guide](<sampling app/README.md>) covers setup and decoder requirements.

On the tablet, **Live Test** runs a 20-second modem reading. **Campus map** is the separate survey workflow.

The project includes two applications.

- [Sampling app](<sampling app/README.md>) records **ADALM-Pluto raw I/Q**, tracks repeats at each location, and saves one set of results per capture. It also includes offline LTE/GSM analysis and dashboard export.
- [Android app](<android app/README.md>) logs LTE/GSM modem measurements on the SIM-enabled Lenovo Tab M10 Plus, saves per-capture JSON and CSV, and displays results in an offline dashboard.

The installable APK is [android app/dist/guc-coverage.apk](<android app/dist/guc-coverage.apk>). Copy it to the tablet over USB and open it to install, or use the included ADB installation script when you connect the tablet. The package is signed with a local test key, not published to an app store.

Start the laptop recorder by double-clicking `sampling app/start-recording.cmd`. It defaults to **synthetic demo mode** and asks for recording details each time. Choose `pluto` for field captures within the applicable authorization. The recorder finds the libiio 0.26 runtime from your earlier Pluto project and offers the same device URI, `ip:192.168.2.1`.

Important distinctions:

- The tablet **does not provide raw I/Q** or direct MIB/SIB1 decoding. Pluto supplies the recordings for MATLAB analysis.
- You explicitly accepted normal modem signaling for live tablet validation. The app does not request calls, messages, downloads, active network scans, or measurement refreshes. It cannot enforce radio silence while Android's modem is on.
- The app has **no internet permission**. Its only permissions are precise/coarse location and phone state, required for Android cell measurements. It does not collect subscriber/device identifiers such as IMSI, IMEI, SIM serial numbers or phone numbers.
- Egyptian legal authorization cannot be certified by code or the assignment. Confirm applicable university/NTRA clearance for the SDR equipment, downlink bands and recording activity. The hardware recorder requires a local authorization record; this is not a permit.
- MATLAB's code checker passed. **LTE Toolbox is missing from this MATLAB R2024b installation.** Install it to run the LTE decoder. The existing Analog Devices libiio runtime can handle raw capture independently of MATLAB. Physical verification awaits the tablet and SDR.

See [SOURCES.md](SOURCES.md) for technical and Egyptian regulatory sources and [VERIFICATION.md](VERIFICATION.md) for the checks actually performed. The optional PDCCH occupancy/network-load bonus is not implemented; CFI alone is never presented as load.
