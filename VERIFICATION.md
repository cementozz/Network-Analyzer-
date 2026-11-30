# Verification status

- Android source compiled with JDK 21 against official Android SDK 35 and build tools 35.0.0; DEX produced with minimum API 26.
- APK signature verification passed (v2 and v3).
- APK manifest permission inspection showed only ACCESS_COARSE_LOCATION, ACCESS_FINE_LOCATION and READ_PHONE_STATE. INTERNET is absent.
- Fifteen Python tests passed, including GPS walk import and CSV export with missing GPS fixes preserved, persisted sample/repeat behavior, raw file integrity, authorization/passband checks, GSM carrier evidence and SIB1 PLMN parsing.
- Dashboard JavaScript parsed with Node.js and passed pure logic/DOM-double checks for initial render, unavailable values, EARFCN conversion, CRC-gated operator labels, stale measurement exclusion, escaping imported text, demo map rendering and synthetic-data isolation.
- MATLAB R2024b started outside the execution sandbox. `checkcode` reported no issues in all six MATLAB scripts. `which sdrrx` and `which lteCellSearch` returned empty. LTE decoding and the optional MATLAB capture backend need their respective packages.
- The launcher loaded Analog Devices libiio 0.26 from the previous Pluto project and queried its version without opening a radio context. Synthetic 12-bit I/Q values verified the signed sample conversion to interleaved float32.
- The 1.5.0 laptop demo rendered in Edge at desktop and tablet widths. Browser checks covered all four synthetic operator examples, cursor-centered zoom, Fit campus and the retake history flow. JavaScript tests also covered drag, pinch, animated viewport changes, reduced motion and keeping the selected tile through survey updates.
- Dashboard logic checks cover legacy routes with GPS gaps, merging hex tiles across walks, and completing a tile marked for revisit. Standalone Java checks cover the hex boundary and GPS accuracy rules. Walks and device tests stay out of the fixed-point totals. There was no connected tablet for a live GPS or cell-reading check.

Real Pluto acquisition, LTE MIB/SIB1/RSRP/RSRQ results, live Android modem data, permissions, installation, the file picker and the app lifecycle still need hardware testing. No connected tablet or SDR was operated.

No claim is made that code review or these tests certify Egyptian regulatory compliance. Applicable real-world equipment/activity authorization remains a separate requirement. PDCCH occupancy/network-load bonus analysis is not implemented.

Version 1.6 adds an HTTP-level GSM fixture test through the Live Test receiver workflow. The dashboard checks also exercise shared PLMNs, relative-power ranking, stale observations and GPS gaps. The Android 1.6 APK passed v2/v3 signature verification. The fixture replaces the physical receiver.
