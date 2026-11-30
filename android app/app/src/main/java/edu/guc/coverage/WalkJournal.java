package edu.guc.coverage;

import java.io.*;
import java.nio.charset.StandardCharsets;
import org.json.*;

/** Append each changed tile once. A partial final line can be discarded after a crash. */
final class WalkJournal implements AutoCloseable {
    static final String EXTENSION = ".walk.ndjson";
    final File file;
    private final FileOutputStream stream;

    WalkJournal(File root, JSONObject header) throws IOException, JSONException {
        file = new File(root, header.getString("sample_id") + EXTENSION);
        stream = new FileOutputStream(file);
        try { append(header); }
        catch (IOException error) { stream.close(); throw error; }
    }

    void append(JSONObject line) throws IOException {
        stream.write((line.toString() + "\n").getBytes(StandardCharsets.UTF_8));
        stream.getFD().sync();
    }

    static void apply(JSONObject walk, JSONObject event) throws JSONException {
        JSONObject tile = event.getJSONObject("tile");
        JSONObject observation = event.optJSONObject("observation");
        walk.getJSONObject("walk_tiles").put(tile.getString("id"), tile);
        if (observation != null) walk.getJSONArray("phone_observations").put(observation);
        JSONObject change = event.optJSONObject("change");
        if (change != null) {
            JSONArray history = walk.optJSONArray("tile_history");
            if (history == null) { history = new JSONArray(); walk.put("tile_history", history); }
            history.put(change);
        }
        walk.put("capture_end_utc", event.getString("utc"));
    }

    static JSONObject recover(File file) throws IOException, JSONException {
        try (BufferedReader input = new BufferedReader(new InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8))) {
            String first = input.readLine();
            if (first == null) throw new IOException("Missing walk journal header");
            JSONObject walk = new JSONObject(first);
            for (String line = input.readLine(); line != null; line = input.readLine()) {
                try { apply(walk, new JSONObject(line)); }
                catch (JSONException error) {
                    if (input.readLine() != null) throw error;
                    break;
                }
            }
            walk.put("capture_status", "partial");
            return walk;
        }
    }

    @Override public void close() throws IOException { stream.close(); }
}
