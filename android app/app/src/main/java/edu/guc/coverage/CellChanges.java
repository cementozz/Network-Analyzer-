package edu.guc.coverage;

import java.util.*;

final class CellChanges {
    private static final class Pending {
        final Set<String> cells;
        final long stamp;
        Pending(Set<String> cells, long stamp) { this.cells = new TreeSet<>(cells); this.stamp = stamp; }
    }

    private final Map<String, Pending> pending = new HashMap<>();

    boolean confirmed(String tile, Set<String> previous, Set<String> now, long stamp) {
        if (previous.equals(now)) { pending.remove(tile); return false; }
        Pending first = pending.get(tile);
        if (first != null && first.cells.equals(now)) {
            if (stamp <= first.stamp) return false;
            pending.remove(tile);
            return true;
        }
        pending.put(tile, new Pending(now, stamp));
        return false;
    }

    boolean pending(String tile) { return pending.containsKey(tile); }
    void clear(String tile) { pending.remove(tile); }
}
