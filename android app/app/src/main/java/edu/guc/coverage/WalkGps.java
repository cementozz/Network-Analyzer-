package edu.guc.coverage;

import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Bundle;
import android.os.Looper;
import org.json.JSONException;
import org.json.JSONObject;
import java.time.Instant;

/** Recent positions supplied by Android's GPS provider during an active walk. */
final class WalkGps implements LocationListener, AutoCloseable {
    private final LocationManager manager;
    private Location latest;

    WalkGps(LocationManager manager) {
        this.manager = manager;
        manager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, this, Looper.getMainLooper());
    }

    @Override public void onLocationChanged(Location fix) { latest = new Location(fix); }
    @Override public void onProviderDisabled(String provider) { latest = null; }
    @Override public void onProviderEnabled(String provider) { }
    @Override public void onStatusChanged(String provider, int status, Bundle extras) { }

    void addPosition(JSONObject observation) throws JSONException {
        Location fix = latest;
        if (fix == null) {
            observation.put("gps_status", "waiting_for_fix");
            return;
        }
        long elapsed = fix.getElapsedRealtimeNanos();
        double ageMs = (observation.getLong("elapsed_realtime_ns") - elapsed) / 1e6;
        if (ageMs < 0 || ageMs > 5000) {
            observation.put("gps_status", "stale_fix");
            return;
        }
        double accuracy = fix.hasAccuracy() ? fix.getAccuracy() : Double.NaN;
        if (!Double.isFinite(accuracy) || accuracy <= 0 || accuracy > 35) {
            observation.put("gps_status", "low_accuracy");
            if (Double.isFinite(accuracy)) observation.put("gps_accuracy_m", accuracy);
            return;
        }
        observation.put("gps_status", "located").put("gps", new JSONObject()
            .put("latitude", fix.getLatitude()).put("longitude", fix.getLongitude())
            .put("accuracy_m", accuracy).put("age_ms", ageMs).put("elapsed_realtime_ns", elapsed)
            .put("timestamp_utc", Instant.ofEpochMilli(fix.getTime()).toString()));
    }

    @Override public void close() { manager.removeUpdates(this); latest = null; }
}
