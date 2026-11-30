package edu.guc.coverage;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.telephony.*;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import java.util.zip.*;

/** Foreground, local-only observer. No transmit, active scan or refresh APIs. */
public class MainActivity extends Activity {
    private static final String SCHEMA = "guc-observatory/1";
    private static final int IMPORT = 11, EXPORT_JSON = 12, EXPORT_ZIP = 13, EXPORT_WALK = 14;
    private WebView web;
    private File results;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean running = false;
    private JSONObject config, current;
    private int repeatTotal, repeatDone, duration;
    private long deadline;
    private WalkGps walkGps;
    private WalkJournal walkJournal;
    private final Map<String, JSONObject> surveyTiles = new HashMap<>();
    private CellChanges cellChanges;
    private final Set<String> savedModemReadings = new HashSet<>();
    private final Map<String, Long> tileRetryAfter = new HashMap<>();
    private String lastWalkStatus;
    private String walkToExport;
    private final Set<String> seenTimestamps = new HashSet<>();
    private final Runnable ticker = new Runnable() {
        public void run() {
            if (!running) return;
            try {
                if (walkGps != null) {
                    scanWalkTile();
                    if (SystemClock.elapsedRealtime() >= deadline) stopInternal(false);
                    else handler.postDelayed(this, 3000);
                    return;
                }
                JSONObject observation = observe();
                current.getJSONArray("phone_observations").put(observation);
                if ("device_test".equals(current.optString("survey_scope"))) javascript("nativeReading", observation);
                if (SystemClock.elapsedRealtime() >= deadline) {
                    finishSample(false);
                    repeatDone++;
                    if (repeatDone >= repeatTotal) { stopInternal(false); return; }
                    beginSample();
                }
                status("Recording " + (repeatDone + 1) + "/" + repeatTotal +
                    " · " + Math.max(0, (deadline-SystemClock.elapsedRealtime()+999)/1000) + " s remaining");
                handler.postDelayed(this, 1000);
            } catch (Exception e) {
                stopInternal(true);
                status("Recording stopped: " + e.getMessage());
            }
        }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        results = new File(getExternalFilesDir(null), "result");
        results.mkdirs();
        recoverWalks();
        web = new WebView(this);
        web.setBackgroundColor(0xfff3f5f2);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(false);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setBlockNetworkLoads(true);
        web.getSettings().setAllowFileAccessFromFileURLs(false);
        web.getSettings().setAllowUniversalAccessFromFileURLs(false);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !"file:///android_asset/index.html".equals(request.getUrl().toString());
            }
            @Override public void onPageFinished(WebView view, String url) { pushSurvey(); pushRadioStatus(); }
        });
        setContentView(web);
        if (Build.VERSION.SDK_INT >= 35) {
            web.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        }
        web.loadUrl("file:///android_asset/index.html");
    }

    @Override protected void onStop() {
        if (running) stopInternal(true);
        super.onStop();
    }

    @Override protected void onResume() { super.onResume(); if (web != null) pushRadioStatus(); }
    @Override protected void onDestroy() { handler.removeCallbacks(ticker); if(web != null) web.destroy(); super.onDestroy(); }

    private void javascript(String function, Object value) {
        String encoded = value instanceof JSONObject || value instanceof JSONArray ? value.toString() : JSONObject.quote(String.valueOf(value));
        web.evaluateJavascript("window." + function + " && window." + function + "(" + encoded + ");", null);
    }
    private void status(String text) { javascript("nativeStatus", text); }
    private String now() { return Instant.now().toString(); }
    private int bootCount() { return Settings.Global.getInt(getContentResolver(),"boot_count",-1); }
    private boolean granted(String name) { return checkSelfPermission(name) == PackageManager.PERMISSION_GRANTED; }

    private JSONObject radioStatus() {
        JSONObject out = new JSONObject();
        try {
            out.put("device", Build.MANUFACTURER + " " + Build.MODEL);
            out.put("android", Build.VERSION.RELEASE);
            out.put("api", Build.VERSION.SDK_INT);
            out.put("telephony", getPackageManager().hasSystemFeature(PackageManager.FEATURE_TELEPHONY));
            out.put("precise_location_permission", granted(Manifest.permission.ACCESS_FINE_LOCATION));
            out.put("phone_permission", granted(Manifest.permission.READ_PHONE_STATE));
            out.put("airplane_mode", Settings.Global.getInt(getContentResolver(), Settings.Global.AIRPLANE_MODE_ON,0) != 0);
            LocationManager lm = (LocationManager)getSystemService(LOCATION_SERVICE);
            out.put("location_enabled", Build.VERSION.SDK_INT >= 28 ? lm.isLocationEnabled() : lm.isProviderEnabled(LocationManager.GPS_PROVIDER));
            out.put("running", running);
            out.put("walking", running && walkGps != null);
            out.put("modem_transmission", "Normal network signaling can occur. This app does not enforce radio silence.");
        } catch(Exception e) { try { out.put("error",e.getMessage()); } catch(Exception ignored) {} }
        return out;
    }
    private void pushRadioStatus() { javascript("nativeRadio",radioStatus()); }

    private JSONArray readSamples() throws Exception {
        JSONArray out = new JSONArray();
        File[] files = results.listFiles((dir,name)->name.endsWith(".json"));
        if(files == null) return out;
        Arrays.sort(files,Comparator.comparing(File::getName));
        for(File file: files) {
            try(InputStream in = new FileInputStream(file)) { out.put(new JSONObject(read(in,20*1024*1024))); }
        }
        return out;
    }

    private File findWalkFile(String sampleId) throws Exception {
        File[] files = results.listFiles((dir, name) -> name.endsWith(".json"));
        if (files != null) for (File file : files) {
            try (InputStream input = new FileInputStream(file)) {
                JSONObject sample = new JSONObject(read(input, 20*1024*1024));
                if (sampleId.equals(sample.optString("sample_id")) && "campus_walk".equals(sample.optString("survey_scope"))) return file;
            }
        }
        throw new IOException("Selected walk could not be found.");
    }

    private JSONObject readWalk(File file) throws Exception {
        try (InputStream input = new FileInputStream(file)) { return new JSONObject(read(input, 20*1024*1024)); }
    }
    private JSONObject survey() throws Exception {
        return new JSONObject().put("schema",SCHEMA).put("exported_utc",now()).put("samples",readSamples());
    }
    private void pushSurvey() { try { javascript("nativeSurvey",survey()); } catch(Exception e) { status("Cannot read results: "+e.getMessage()); } }
    private static String read(InputStream in,int maximum) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] buffer = new byte[8192]; int n;
        while((n=in.read(buffer))!=-1) { if(out.size()+n>maximum) throw new IOException("File too large"); out.write(buffer,0,n); }
        return out.toString(StandardCharsets.UTF_8.name());
    }
    private void save(File path,String text) throws IOException {
        File temporary = new File(path.getPath()+".tmp");
        try(FileOutputStream out = new FileOutputStream(temporary)) { out.write(text.getBytes(StandardCharsets.UTF_8)); out.getFD().sync(); }
        if(!temporary.renameTo(path)) throw new IOException("Cannot finalize "+path.getName());
    }

    private void startDeviceTest() {
        try {
            JSONObject location = new JSONObject().put("id", "DEVICE-TEST").put("name", "Device test");
            JSONObject test = new JSONObject().put("location", location).put("duration_s", 20)
                .put("repeats", 1).put("operating_state", "App foreground");
            startInternal(test.toString(), "device_test");
        } catch (JSONException e) {
            status("Could not prepare the device test: " + e.getMessage());
        }
    }

    private void startWalk(String payload) {
        try {
            JSONObject request = new JSONObject(payload);
            String name = request.optString("name").trim();
            if (name.isEmpty() || name.length() > 100) throw new IllegalArgumentException("Enter a route name up to 100 characters.");
            String survey = request.optString("survey", "Campus pilot").trim();
            if (survey.isEmpty() || survey.length() > 80) throw new IllegalArgumentException("Enter a survey name up to 80 characters.");
            JSONObject location = new JSONObject().put("id", "walk_" + UUID.randomUUID()).put("name", name);
            request.put("location", location).put("duration_s", 3600).put("repeats", 1)
                .put("operating_state", "Walking / app foreground").put("survey_name", survey)
                .put("survey_key", survey.toLowerCase(Locale.ROOT));
            startInternal(request.toString(), "campus_walk");
        } catch (JSONException | IllegalArgumentException e) {
            status(e.getMessage());
        }
    }

    private void startInternal(String payload, String scope) {
        if (running) {
            status("A recording is already running.");
            return;
        }
        try {
            JSONObject state=radioStatus();
            if(!state.optBoolean("telephony")) throw new Exception("No cellular radio is exposed by this device.");
            if(!state.optBoolean("precise_location_permission") || !state.optBoolean("phone_permission")) throw new Exception("Grant precise location and phone-state permissions first.");
            if(state.optBoolean("airplane_mode")) throw new Exception("Cellular modem is off in airplane mode. Live measurements are unavailable.");
            if(!state.optBoolean("location_enabled")) throw new Exception("Turn on Android Location to allow cellular information access.");
            config=new JSONObject(payload);
            boolean deviceTest = "device_test".equals(scope);
            boolean walk = "campus_walk".equals(scope);
            config.put("survey_scope", scope);
            JSONObject loc=config.getJSONObject("location");
            if(loc.optString("id").trim().isEmpty() || loc.optString("name").trim().isEmpty()) throw new Exception("Point ID and location name are required.");
            if(!deviceTest && !config.optBoolean("public_area")) throw new Exception("Confirm this is a permitted public campus measurement point.");
            loc.put("public_area", !deviceTest);
            duration=config.getInt("duration_s"); repeatTotal=config.getInt("repeats");
            if(!walk && (duration<5 || duration>300 || repeatTotal<1 || repeatTotal>20)) throw new Exception("Use 5–300 seconds and 1–20 repeats.");
            JSONArray stored=readSamples();
            for(int i=0;i<stored.length();i++) {
                JSONObject previous = stored.getJSONObject(i);
                if (!previous.optString("survey_scope", "campus").equals(scope)) continue;
                JSONObject old=previous.getJSONObject("location");
                if(old.optString("id").equals(loc.optString("id"))) {
                    for(String key:new String[]{"name","building","floor","latitude","longitude","map_x","map_y"})
                        if(!old.optString(key,"").equals(loc.optString(key,""))) throw new Exception("This fixed point ID has different details. Select the existing point or use a new ID.");
                }
            }
            repeatDone=0; running=true; seenTimestamps.clear();
            // A new run must not turn a previous cached measurement into a fresh repeat.
            for(int i=0;!walk && i<stored.length();i++) {
                JSONObject old=stored.getJSONObject(i);
                if(!old.optString("source").equals("android-telephony") || old.optInt("boot_count",-2)!=bootCount()) continue;
                JSONArray observations=old.optJSONArray("phone_observations"); if(observations==null)continue;
                for(int j=0;j<observations.length();j++) {
                    JSONArray cells=observations.getJSONObject(j).optJSONArray("cells"); if(cells==null)continue;
                    for(int k=0;k<cells.length();k++) { JSONObject c=cells.getJSONObject(k);String type=c.optString("technology").equals("LTE")?"CellInfoLte":"CellInfoGsm";seenTimestamps.add(type+":"+c.optLong("cell_timestamp_ns")); }
                }
            }
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            beginSample(stored);
            if (walk) {
                LocationManager locationManager = (LocationManager)getSystemService(LOCATION_SERVICE);
                if (!locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) throw new Exception("Enable GPS in Android Location and try again outdoors.");
                walkGps = new WalkGps(locationManager);
                prepareWalk(stored);
                javascript("nativeWalkStart", current);
            }
            pushRadioStatus(); handler.post(ticker);
        } catch(Exception e) {
            running = false;
            current = null;
            closeWalkGps();
            closeWalkJournal();
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            status(e.getMessage());
            pushRadioStatus();
        }
    }

    private void beginSample() throws Exception { beginSample(readSamples()); }

    private void beginSample(JSONArray stored) throws Exception {
        JSONObject loc=config.getJSONObject("location"); int repeat=0;
        String scope = config.getString("survey_scope");
        for(int i=0;i<stored.length();i++) {
            JSONObject old=stored.getJSONObject(i);
            if(old.optString("source").equals("android-telephony") && old.optString("survey_scope", "campus").equals(scope)
                && old.getJSONObject("location").optString("id").equals(loc.optString("id"))) repeat=Math.max(repeat,old.optInt("repeat_index"));
        }
        String id="android_"+System.currentTimeMillis()+"_"+UUID.randomUUID().toString().substring(0,8);
        current=new JSONObject().put("schema",SCHEMA).put("sample_id",id).put("source","android-telephony")
            .put("survey_scope",scope)
            .put("synthetic",false).put("technology","LTE/GSM").put("location",new JSONObject(loc.toString()))
            .put("repeat_index",repeat+1).put("created_utc",now()).put("capture_start_utc",now())
            .put("boot_count",bootCount())
            .put("created_local",ZonedDateTime.now(ZoneId.of("Africa/Cairo")).toString()).put("timezone","Africa/Cairo")
            .put("notes",config.optString("notes")).put("phone_operating_state",config.optString("operating_state","unknown"))
            .put("receiver",new JSONObject().put("device",Build.MANUFACTURER+" "+Build.MODEL).put("android",Build.VERSION.RELEASE))
            .put("raw",JSONObject.NULL).put("capture_status","recording").put("decoding_status","android_modem_observations")
            .put("lte_cells",new JSONArray()).put("phone_observations",new JSONArray())
            .put("modem_signaling_accepted",true)
            .put("limitations","Android exposes modem measurements, not raw I/Q or decoded MIB/SIB1. No active refresh or network scan is requested.");
        deadline=SystemClock.elapsedRealtime()+duration*1000L;
    }

    private void prepareWalk(JSONArray stored) throws Exception {
        surveyTiles.clear();
        cellChanges = new CellChanges();
        savedModemReadings.clear();
        tileRetryAfter.clear();
        lastWalkStatus = null;
        String survey = config.getString("survey_key");
        current.put("survey_name", config.getString("survey_name")).put("survey_key", survey)
            .put("grid_id", HexGrid.ID).put("hex_radius_m", HexGrid.RADIUS_M)
            .put("walk_tiles", new JSONObject()).put("tile_history", new JSONArray()).put("capture_end_utc", now());
        long cacheWindowStart = SystemClock.elapsedRealtimeNanos() - 5_000_000_000L;
        int boot = bootCount();
        for (int i = 0; i < stored.length(); i++) {
            JSONObject previous = stored.getJSONObject(i);
            if (!HexGrid.ID.equals(previous.optString("grid_id")) || !survey.equals(previous.optString("survey_key"))) continue;
            mergeTiles(previous, surveyTiles);
            if (boot >= 0 && boot == previous.optInt("boot_count", -1)) {
                JSONArray history = previous.optJSONArray("phone_observations");
                if (history != null && history.length() > 0) {
                    JSONArray cells = history.getJSONObject(history.length()-1).optJSONArray("cells");
                    JSONObject cell = cells == null ? null : cells.optJSONObject(0);
                    if (cell != null && cell.optLong("cell_timestamp_ns") >= cacheWindowStart)
                        savedModemReadings.add(modemKey(cell));
                }
            }
        }
        walkJournal = new WalkJournal(results, current);
    }

    private void mergeTiles(JSONObject route, Map<String, JSONObject> index) throws JSONException {
        JSONObject tiles = route.optJSONObject("walk_tiles");
        if (tiles == null) return;
        Iterator<String> ids = tiles.keys();
        while (ids.hasNext()) {
            String id = ids.next();
            JSONObject tile = new JSONObject(tiles.getJSONObject(id).toString());
            String stamp = tile.optString("updated_utc", route.optString("capture_start_utc"));
            JSONObject previous = index.get(id);
            if (previous == null || compareDates(stamp, previous.optString("updated_utc")) > 0) {
                tile.put("updated_utc", stamp);
                index.put(id, tile);
            }
        }
    }

    private int compareDates(String left, String right) {
        try { return Instant.parse(left).compareTo(Instant.parse(right)); }
        catch (java.time.format.DateTimeParseException ignored) { return left.compareTo(right); }
    }

    private void scanWalkTile() throws Exception {
        JSONObject fix = new JSONObject().put("elapsed_realtime_ns", SystemClock.elapsedRealtimeNanos());
        walkGps.addPosition(fix);
        JSONObject gps = fix.optJSONObject("gps");
        if (gps == null) { walkStatus("Waiting for a usable GPS fix"); return; }
        HexGrid.Tile tile = HexGrid.at(gps.getDouble("latitude"), gps.getDouble("longitude"), gps.getDouble("accuracy_m"));
        if (tile == null) { walkStatus("Waiting for a more accurate fix inside a tile"); return; }
        String id = tile.id();
        JSONObject prior = surveyTiles.get(id);
        boolean complete = prior != null && "complete".equals(prior.optString("status"));
        long elapsed = SystemClock.elapsedRealtime();
        if (elapsed < tileRetryAfter.getOrDefault(id, 0L)) return;
        tileRetryAfter.put(id, elapsed + (complete && !cellChanges.pending(id) ? 60000 : 9000));

        JSONObject reading = observe();
        JSONArray observed = reading.getJSONArray("cells");
        JSONObject cell = selectServing(observed);
        if (!qualifiedForTile(cell, gps.getLong("elapsed_realtime_ns"))) cell = null;
        if (complete) {
            if (cell != null) recheckTile(tile, prior, observed, cell, elapsed);
            return;
        }
        if (cell != null) {
            Set<String> visible = visibleCells(observed);
            reading.put("gps", gps).put("gps_status", "located").put("tile_id", id)
                .put("cells", new JSONArray().put(cell));
            String kind = prior != null && "retake_requested".equals(prior.optString("status")) ? "retake_completed" : "";
            Set<String> baseline = prior == null ? null : cellSet(prior.optJSONArray("visible_cells"));
            recordWalkTile(tile, "complete", baseline == null ? visible : baseline, reading, kind, null, null);
            savedModemReadings.add(modemKey(cell));
            tileRetryAfter.put(id, elapsed + 60000);
            walkStatus("Saved tile " + id);
        } else {
            if (prior == null) recordWalkTile(tile, "needs_revisit", null, null, "", null, null);
            walkStatus("Tile " + id + " needs a fresh serving cell reading");
        }
    }

    private void recheckTile(HexGrid.Tile tile, JSONObject prior, JSONArray observed, JSONObject serving, long elapsed) throws Exception {
        Set<String> visible = visibleCells(observed);
        if (visible.isEmpty()) return;
        String id = tile.id();
        Set<String> baseline = cellSet(prior.optJSONArray("visible_cells"));
        if (baseline == null || baseline.isEmpty()) {
            recordWalkTile(tile, "complete", visible, null, "baseline_established", null, null);
        } else if (cellChanges.confirmed(id, baseline, visible, serving.getLong("cell_timestamp_ns"))) {
            Set<String> added = new TreeSet<>(visible);
            added.removeAll(baseline);
            Set<String> missing = new TreeSet<>(baseline);
            missing.removeAll(visible);
            recordWalkTile(tile, "complete", visible, null, "visible_cells_changed", added, missing);
            tileRetryAfter.put(id, elapsed + 60000);
            walkStatus("Saved visible cell changes in tile " + id);
        } else if (cellChanges.pending(id)) {
            tileRetryAfter.put(id, elapsed + 9000);
            walkStatus("Checking a possible cell change in tile " + id);
        } else {
            walkStatus("No cell changes in tile " + id);
        }
    }

    private JSONObject selectServing(JSONArray cells) throws JSONException {
        JSONObject only = null;
        int count = 0;
        for (int i = 0; i < cells.length(); i++) {
            JSONObject cell = cells.getJSONObject(i);
            if (!cell.optBoolean("registered")) continue;
            if (cell.optInt("connection_status", -1) == CellInfo.CONNECTION_PRIMARY_SERVING) return cell;
            only = cell;
            count++;
        }
        return count == 1 ? only : null;
    }

    private Set<String> visibleCells(JSONArray observed) throws JSONException {
        Set<String> visible = new TreeSet<>();
        for (int i = 0; i < observed.length(); i++) {
            JSONObject cell = observed.getJSONObject(i);
            if (!cell.optBoolean("fresh")) continue;
            String technology = cell.getString("technology");
            String operator = cell.optString("mcc", "?") + "-" + cell.optString("mnc", "?");
            if (!cell.isNull("cell_identity") && !cell.isNull("mcc") && !cell.isNull("mnc")) {
                if ("LTE".equals(technology)) visible.add("LTE " + operator + " ECI " + cell.getInt("cell_identity"));
                else if (!cell.isNull("lac")) visible.add("GSM " + operator + " LAC " + cell.getInt("lac") + " CID " + cell.getInt("cell_identity"));
            }
        }
        return visible;
    }

    private Set<String> cellSet(JSONArray values) throws JSONException {
        if (values == null) return null;
        Set<String> result = new TreeSet<>();
        for (int i = 0; i < values.length(); i++) result.add(values.getString(i));
        return result;
    }

    private boolean qualifiedForTile(JSONObject cell, long fixTime) {
        if (cell == null || !cell.optBoolean("fresh")) return false;
        String powerField = "LTE".equals(cell.optString("technology")) ? "rsrp_dbm" : "rssi_dbm";
        long timestamp = cell.optLong("cell_timestamp_ns");
        return cell.opt(powerField) instanceof Number && timestamp > 0
            && Math.abs(timestamp - fixTime) <= 5_000_000_000L && !savedModemReadings.contains(modemKey(cell));
    }

    private String modemKey(JSONObject cell) {
        return cell.optString("technology") + ":" + cell.optString("cell_identity") + ":"
            + cell.optString("earfcn", cell.optString("arfcn")) + ":" + cell.optLong("cell_timestamp_ns");
    }

    private JSONObject walkEvent(HexGrid.Tile tile, String state, Set<String> visible, JSONObject observation,
            String kind, Set<String> added, Set<String> missing) throws Exception {
        String stamp = now();
        JSONObject saved = new JSONObject().put("id", tile.id()).put("q", tile.q).put("r", tile.r)
            .put("status", state).put("updated_utc", stamp);
        if (visible != null) saved.put("visible_cells", new JSONArray(visible));
        JSONObject event = new JSONObject().put("utc", stamp).put("tile", saved);
        if (observation != null) event.put("observation", observation);
        if (!kind.isEmpty()) {
            JSONObject change = new JSONObject().put("tile_id", tile.id()).put("utc", stamp).put("kind", kind);
            if (added != null) change.put("added", new JSONArray(added));
            if (missing != null) change.put("not_seen", new JSONArray(missing));
            event.put("change", change);
        }
        return event;
    }

    private void recordWalkTile(HexGrid.Tile tile, String state, Set<String> visible, JSONObject observation,
            String kind, Set<String> added, Set<String> missing) throws Exception {
        JSONObject event = walkEvent(tile, state, visible, observation, kind, added, missing);
        walkJournal.append(event);
        WalkJournal.apply(current, event);
        surveyTiles.put(tile.id(), event.getJSONObject("tile"));
        javascript("nativeWalkTile", event);
    }

    private void requestRetake(String walkId, String tileId) {
        try {
            boolean active = walkGps != null && current.getString("sample_id").equals(walkId);
            if (running && !active) throw new IOException("Select the active walk to request a retake during recording.");
            File file = active ? null : findWalkFile(walkId);
            JSONObject route = active ? current : readWalk(file);
            if (!HexGrid.ID.equals(route.optString("grid_id"))) throw new IOException("This walk does not use the hex grid.");
            JSONObject prior;
            if (active) prior = surveyTiles.get(tileId);
            else {
                Map<String, JSONObject> index = new HashMap<>();
                JSONArray records = readSamples();
                for (int i=0; i<records.length(); i++) {
                    JSONObject previous = records.getJSONObject(i);
                    if (HexGrid.ID.equals(previous.optString("grid_id")) && route.getString("survey_key").equals(previous.optString("survey_key")))
                        mergeTiles(previous, index);
                }
                prior = index.get(tileId);
            }
            if (prior == null || !"complete".equals(prior.optString("status"))) throw new IOException("This tile already needs a fresh reading.");
            HexGrid.Tile tile = new HexGrid.Tile(prior.getLong("q"), prior.getLong("r"));
            Set<String> baseline = cellSet(prior.optJSONArray("visible_cells"));
            if (active) {
                recordWalkTile(tile, "retake_requested", baseline, null, "retake_requested", null, null);
                tileRetryAfter.remove(tileId);
                cellChanges.clear(tileId);
            } else {
                JSONObject event = walkEvent(tile, "retake_requested", baseline, null, "retake_requested", null, null);
                String end = route.optString("capture_end_utc");
                WalkJournal.apply(route, event);
                route.put("capture_end_utc", end).put("revision_utc", event.getString("utc"));
                save(file, route.toString());
                pushSurvey();
            }
            status("Tile " + tileId + " is ready for a retake.");
        } catch (Exception error) { status("Retake request: " + error.getMessage()); }
    }


    private void walkStatus(String message) throws JSONException {
        String text = current.getJSONArray("phone_observations").length() + " tiles saved · " + message;
        if (!text.equals(lastWalkStatus)) { lastWalkStatus = text; status(text); }
    }

    private File walkResult(File journal) {
        String name = journal.getName();
        return new File(results, name.substring(0, name.length() - WalkJournal.EXTENSION.length()) + ".json");
    }

    private void recoverWalks() {
        File[] journals = results.listFiles((dir, name) -> name.endsWith(WalkJournal.EXTENSION));
        if (journals == null) return;
        for (File journal : journals) {
            try {
                File result = walkResult(journal);
                JSONObject walk;
                if (result.isFile()) {
                    try (InputStream input = new FileInputStream(result)) { walk = new JSONObject(read(input, 20*1024*1024)); }
                } else {
                    walk = WalkJournal.recover(journal);
                    save(result, walk.toString());
                }
                String csvName = result.getName().replaceFirst("\\.json$", ".csv");
                File csv = new File(results, csvName);
                if (!csv.isFile()) save(csv, sampleCsv(walk));
                if (!journal.delete()) android.util.Log.w("Coverage", "Could not remove a finalized walk journal");
            } catch (Exception failure) {
                android.util.Log.w("Coverage", "Could not recover a walk journal", failure);
            }
        }
    }

    private void closeWalkJournal() {
        if (walkJournal == null) return;
        try { walkJournal.close(); }
        catch (IOException failure) { android.util.Log.w("Coverage", "Could not close walk journal", failure); }
        finally { walkJournal = null; }
    }

    private void closeWalkGps() {
        if (walkGps != null) {
            try { walkGps.close(); }
            finally { walkGps = null; }
        }
    }

    private JSONObject observe() throws Exception {
        JSONObject obs=new JSONObject().put("timestamp_utc",now()).put("elapsed_realtime_ns",SystemClock.elapsedRealtimeNanos());
        JSONArray cells=new JSONArray(); obs.put("cells",cells);
        TelephonyManager manager=(TelephonyManager)getSystemService(TELEPHONY_SERVICE);
        List<CellInfo> info;
        try { info=manager.getAllCellInfo(); }
        catch(SecurityException e) { obs.put("error","Cell information denied; check precise location and Location switch."); return obs; }
        catch(UnsupportedOperationException e) { obs.put("error","Cell measurements are unavailable on this device."); return obs; }
        if(info==null || info.isEmpty()) { obs.put("status","no_cell_information_available"); return obs; }
        for(CellInfo item: info) {
            JSONObject cell=new JSONObject();
            long timestamp=item.getTimeStamp();
            double age=(SystemClock.elapsedRealtimeNanos()-timestamp)/1e6;
            cell.put("registered",item.isRegistered()).put("cell_timestamp_ns",timestamp)
                .put("age_ms",Math.max(0,age)).put("fresh",timestamp>0 && age>=0 && age<=5000)
                .put("new_timestamp_in_session",seenTimestamps.add(item.getClass().getSimpleName()+":"+timestamp))
                .put("measurement_source","Android cached CellInfo; no forced refresh");
            if(item instanceof CellInfoLte) {
                CellInfoLte lte=(CellInfoLte)item;
                CellIdentityLte id=lte.getCellIdentity(); CellSignalStrengthLte ss=lte.getCellSignalStrength();
                cell.put("technology","LTE"); putInt(cell,"pci",id.getPci()); putInt(cell,"earfcn",id.getEarfcn());
                putInt(cell,"cell_identity",id.getCi()); putInt(cell,"tracking_area_code",id.getTac());
                putInt(cell,"rsrp_dbm",ss.getRsrp()); putInt(cell,"rsrq_db",ss.getRsrq());
                cell.put("mcc",mcc(id)).put("mnc",mnc(id));
            } else if(item instanceof CellInfoGsm) {
                CellInfoGsm gsm=(CellInfoGsm)item;
                CellIdentityGsm id=gsm.getCellIdentity();
                cell.put("technology","GSM"); putInt(cell,"arfcn",id.getArfcn()); putInt(cell,"bsic",id.getBsic());
                putInt(cell,"cell_identity",id.getCid()); putInt(cell,"lac",id.getLac());
                putInt(cell,"rssi_dbm",gsm.getCellSignalStrength().getDbm());
                cell.put("mcc",mcc(id)).put("mnc",mnc(id));
            } else { continue; }
            if(Build.VERSION.SDK_INT>=28) cell.put("connection_status",item.getCellConnectionStatus());
            cells.put(cell);
        }
        if(cells.length()==0) obs.put("status","no_LTE_or_GSM_exposed; device may be using another radio technology");
        return obs;
    }
    private void putInt(JSONObject obj,String key,int value) throws JSONException {
        boolean valid=value!=Integer.MAX_VALUE && value!=Integer.MIN_VALUE;
        if(key.equals("pci")) valid &= value>=0 && value<=503;
        else if(key.equals("rsrp_dbm")) valid &= value>=-140 && value<=-43;
        else if(key.equals("rsrq_db")) valid &= value>=-34 && value<=3;
        else if(key.equals("rssi_dbm")) valid &= value>=-113 && value<=-51;
        else if(key.equals("bsic")) valid &= value>=0 && value<=63;
        else if(key.equals("arfcn")) valid &= value>=0 && value<=1023;
        else if(key.equals("cell_identity")) valid &= value>=0 && value<=268435455;
        else valid &= value>=0;
        obj.put(key,valid?value:JSONObject.NULL);
    }
    private Object mcc(CellIdentityLte id) { if(Build.VERSION.SDK_INT>=28) return nullable(id.getMccString()); return id.getMcc()==Integer.MAX_VALUE?JSONObject.NULL:String.format(Locale.US,"%03d",id.getMcc()); }
    private Object mnc(CellIdentityLte id) { if(Build.VERSION.SDK_INT>=28) return nullable(id.getMncString()); return id.getMnc()==Integer.MAX_VALUE?JSONObject.NULL:String.valueOf(id.getMnc()); }
    private Object mcc(CellIdentityGsm id) { if(Build.VERSION.SDK_INT>=28) return nullable(id.getMccString()); return id.getMcc()==Integer.MAX_VALUE?JSONObject.NULL:String.format(Locale.US,"%03d",id.getMcc()); }
    private Object mnc(CellIdentityGsm id) { if(Build.VERSION.SDK_INT>=28) return nullable(id.getMncString()); return id.getMnc()==Integer.MAX_VALUE?JSONObject.NULL:String.valueOf(id.getMnc()); }
    private Object nullable(String text) { return text==null?JSONObject.NULL:text; }

    private void finishSample(boolean partial) throws Exception {
        if(current==null) return;
        current.put("capture_end_utc",now()).put("capture_status",partial?"partial":"complete");
        JSONArray observations=current.getJSONArray("phone_observations");
        LinkedHashMap<String,JSONObject> latest=new LinkedHashMap<>(); int fresh=0,newCount=0;
        for(int i=0;i<observations.length();i++) {
            JSONArray cells=observations.getJSONObject(i).optJSONArray("cells");
            if(cells==null) continue;
            for(int j=0;j<cells.length();j++) {
                JSONObject cell=cells.getJSONObject(j);
                if(cell.optBoolean("fresh")) fresh++;
                if(cell.optBoolean("fresh") && cell.optBoolean("new_timestamp_in_session")) newCount++;
                if(cell.optString("technology").equals("LTE")) latest.put(cell.optString("mcc")+":"+cell.optString("mnc")+":"+cell.optString("earfcn")+":"+cell.optString("pci")+":"+cell.optString("cell_identity"),cell);
            }
        }
        if (!"campus_walk".equals(current.optString("survey_scope"))) current.put("lte_cells",new JSONArray(latest.values()));
        current.put("fresh_observation_count",fresh)
            .put("fresh_new_cell_timestamp_count",newCount).put("has_fresh_measurements",fresh>0)
            .put("independent_repeat_evidence",newCount>0);
        File output=new File(results,current.getString("sample_id")+".json");
        save(output,current.toString(2));
        save(new File(results,current.getString("sample_id")+".csv"),sampleCsv(current));
        current=null; pushSurvey();
    }
    private void stopInternal(boolean partial) {
        handler.removeCallbacks(ticker);
        boolean walk = walkGps != null;
        String message = walk ? (partial ? "Walk stopped. Partial route saved." : "Walk saved. Open Campus map to review the tiles.")
            : (partial ? "Stopped; partial sample saved." : "Recording complete. Results saved on this tablet.");
        File journal = walkJournal == null ? null : walkJournal.file;
        try {
            closeWalkGps();
            closeWalkJournal();
            if (current != null) finishSample(partial);
            if (journal != null && !journal.delete()) android.util.Log.w("Coverage", "Could not remove a finalized walk journal");
        } catch(Exception e) { message = "Save failed: "+e.getMessage(); }
        running=false; getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); pushRadioStatus();
        status(message);
    }

    private static String csv(Object value) { return "\""+(value==null || value==JSONObject.NULL?"":String.valueOf(value)).replace("\"","\"\"")+"\""; }
    private String sampleCsv(JSONObject sample) throws Exception {
        StringBuilder out=new StringBuilder("sample_id,survey_scope,location_id,repeat,utc,technology,registered,pci,earfcn,arfcn,mcc,mnc,cell_identity,tac,lac,rsrp_dbm,rsrq_db,rssi_dbm,age_ms,fresh,new_timestamp,gps_status,gps_utc,latitude,longitude,gps_accuracy_m,survey,grid_id,tile_id\n");
        JSONArray observations=sample.optJSONArray("phone_observations");
        if(observations==null) return out.toString();
        for(int i=0;i<observations.length();i++) {
            JSONObject obs=observations.getJSONObject(i);
            JSONArray cells=obs.optJSONArray("cells");
            JSONObject gps=obs.optJSONObject("gps");
            if (gps == null) gps = new JSONObject();
            if (cells == null || cells.length() == 0) cells = new JSONArray().put(new JSONObject());
            for(int j=0;j<cells.length();j++) {
                JSONObject c=cells.getJSONObject(j);
                Object[] row={sample.opt("sample_id"),sample.optString("survey_scope","campus"),sample.getJSONObject("location").opt("id"),sample.opt("repeat_index"),obs.opt("timestamp_utc"),c.opt("technology"),c.opt("registered"),c.opt("pci"),c.opt("earfcn"),c.opt("arfcn"),c.opt("mcc"),c.opt("mnc"),c.opt("cell_identity"),c.opt("tracking_area_code"),c.opt("lac"),c.opt("rsrp_dbm"),c.opt("rsrq_db"),c.opt("rssi_dbm"),c.opt("age_ms"),c.opt("fresh"),c.opt("new_timestamp_in_session"),obs.opt("gps_status"),gps.opt("timestamp_utc"),gps.opt("latitude"),gps.opt("longitude"),gps.opt("accuracy_m"),sample.opt("survey_name"),sample.opt("grid_id"),obs.opt("tile_id")};
                for(int k=0;k<row.length;k++) { if(k>0) out.append(','); out.append(csv(row[k])); } out.append('\n');
            }
        }
        return out.toString();
    }

    public class Bridge {
        @JavascriptInterface public void permissions() { runOnUiThread(()->requestPermissions(new String[]{Manifest.permission.ACCESS_COARSE_LOCATION,Manifest.permission.ACCESS_FINE_LOCATION,Manifest.permission.READ_PHONE_STATE},20)); }
        @JavascriptInterface public void refresh() { runOnUiThread(()->{pushSurvey();pushRadioStatus();}); }
        @JavascriptInterface public void startRecording(String payload) { runOnUiThread(()->startInternal(payload, "campus")); }
        @JavascriptInterface public void startDeviceTest() { runOnUiThread(MainActivity.this::startDeviceTest); }
        @JavascriptInterface public void startWalk(String payload) { runOnUiThread(()->MainActivity.this.startWalk(payload)); }
        @JavascriptInterface public void stopWalk() { runOnUiThread(()->{ if (walkGps != null) stopInternal(false); }); }
        @JavascriptInterface public void requestRetake(String walkId, String tileId) { runOnUiThread(()->MainActivity.this.requestRetake(walkId,tileId)); }
        @JavascriptInterface public void exportWalk(String id) { runOnUiThread(()->{
            if (running || id.isEmpty()) return;
            walkToExport = id;
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/json")
                .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE,"guc_walk_"+System.currentTimeMillis()+".json");
            startActivityForResult(intent, EXPORT_WALK);
        }); }
        @JavascriptInterface public void stopRecording() { runOnUiThread(()->stopInternal(true)); }
        @JavascriptInterface public void importSurvey() { runOnUiThread(()->{ if(running){status("Stop recording before importing.");return;} Intent i=new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("application/json").addCategory(Intent.CATEGORY_OPENABLE); startActivityForResult(i,IMPORT); }); }
        @JavascriptInterface public void exportSurvey(boolean zip) { runOnUiThread(()->{ Intent i=new Intent(Intent.ACTION_CREATE_DOCUMENT).setType(zip?"application/zip":"application/json").addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE,"guc_survey_"+System.currentTimeMillis()+(zip?".zip":".json"));startActivityForResult(i,zip?EXPORT_ZIP:EXPORT_JSON); }); }
        @JavascriptInterface public void gps() { runOnUiThread(()->{
            try {
                if(!granted(Manifest.permission.ACCESS_FINE_LOCATION)) throw new Exception("Grant precise location first.");
                LocationManager lm=(LocationManager)getSystemService(LOCATION_SERVICE);
                Location l=lm.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                if(l==null) throw new Exception("No cached GNSS position. Enter coordinates manually. No network location request is made.");
                JSONObject out=new JSONObject().put("latitude",l.getLatitude()).put("longitude",l.getLongitude()).put("accuracy_m",l.getAccuracy()).put("age_s",(SystemClock.elapsedRealtimeNanos()-l.getElapsedRealtimeNanos())/1e9);
                javascript("nativeGps",out);
            } catch(Exception e){status(e.getMessage());}
        }); }
    }

    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] grants) { super.onRequestPermissionsResult(code,permissions,grants); pushRadioStatus(); }
    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if(result!=RESULT_OK || data==null) return;
        Uri uri=data.getData();
        try {
            if(request==IMPORT) {
                JSONObject bundle;
                try(InputStream in=getContentResolver().openInputStream(uri)) { bundle=new JSONObject(read(in,20*1024*1024)); }
                JSONArray incoming=bundle.has("samples")?bundle.getJSONArray("samples"):new JSONArray().put(bundle);
                JSONArray existing=readSamples(); Set<String> ids=new HashSet<>();
                for(int i=0;i<existing.length();i++) ids.add(originalId(existing.getJSONObject(i)));
                int count=0;
                // Validate the entire batch before writing any imported files.
                for(int i=0;i<incoming.length();i++) {
                    JSONObject item=incoming.getJSONObject(i);
                    JSONObject location=item.optJSONObject("location");
                    if(!SCHEMA.equals(item.optString("schema")) || location==null || location.optString("id").isEmpty() || item.optString("sample_id").isEmpty()) throw new Exception("Invalid survey schema or sample.");
                }
                for(int i=0;i<incoming.length();i++) {
                    JSONObject item=incoming.getJSONObject(i); String id=originalId(item);
                    if(!ids.add(id)) continue;
                    // Never use untrusted imported IDs as filesystem paths.
                    save(new File(results,"import_"+UUID.randomUUID()+".json"),item.toString(2));count++;
                }
                pushSurvey();status("Imported "+count+" sample(s). Raw I/Q remains on the computer.");
            } else if(request==EXPORT_WALK) {
                JSONObject walk = readWalk(findWalkFile(walkToExport));
                try(OutputStream out=getContentResolver().openOutputStream(uri)) { out.write(walk.toString().getBytes(StandardCharsets.UTF_8)); }
                status("Selected walk exported. Transfer it over USB to the computer.");
            } else if(request==EXPORT_JSON) {
                try(OutputStream out=getContentResolver().openOutputStream(uri)) { out.write(survey().toString(2).getBytes(StandardCharsets.UTF_8)); }
                status("Survey JSON exported. Transfer over USB to the computer.");
            } else if(request==EXPORT_ZIP) {
                try(ZipOutputStream zip=new ZipOutputStream(getContentResolver().openOutputStream(uri))) {
                    zip.putNextEntry(new ZipEntry("survey.json"));zip.write(survey().toString(2).getBytes(StandardCharsets.UTF_8));zip.closeEntry();
                    File[] files=results.listFiles(); if(files!=null) for(File file:files) { if(!file.getName().endsWith(".json")&&!file.getName().endsWith(".csv"))continue;zip.putNextEntry(new ZipEntry("result/"+file.getName()));try(InputStream in=new FileInputStream(file)){byte[] b=new byte[8192];int n;while((n=in.read(b))!=-1)zip.write(b,0,n);}zip.closeEntry(); }
                }
                status("ZIP exported with one JSON/CSV per tablet capture and combined survey JSON.");
            }
        } catch(Exception e){status("File operation failed: "+e.getMessage());}
    }

    private String originalId(JSONObject sample) {
        return sample.optString("original_sample_id",sample.optString("sample_id"));
    }
}
