package edu.guc.coverage;

final class HexGrid {
    static final String ID = "cairo-hex-15-v1";
    static final double RADIUS_M = 15;
    private static final double SQRT3 = Math.sqrt(3);
    private static final double METERS_PER_DEGREE = 111195;
    private static final double EAST_SCALE = METERS_PER_DEGREE * Math.cos(Math.toRadians(30));

    static Tile at(double latitude, double longitude, double accuracy) {
        if (!Double.isFinite(latitude) || !Double.isFinite(longitude) || !Double.isFinite(accuracy)
                || accuracy <= 0 || accuracy > RADIUS_M * SQRT3 / 2) return null;
        double x = (longitude - 31) * EAST_SCALE;
        double y = (latitude - 30) * METERS_PER_DEGREE;
        double q = (x / SQRT3 - y / 3) / RADIUS_M;
        double r = 2 * y / (3 * RADIUS_M);
        double s = -q - r;
        long qi = Math.round(q), ri = Math.round(r), si = Math.round(s);
        double dq = Math.abs(qi-q), dr = Math.abs(ri-r), ds = Math.abs(si-s);
        if (dq > dr && dq > ds) qi = -ri-si;
        else if (dr > ds) ri = -qi-si;

        double dx = x - SQRT3 * RADIUS_M * (qi + ri / 2.0);
        double dy = y - 1.5 * RADIUS_M * ri;
        double nearestEdge = RADIUS_M * SQRT3 / 2 - Math.max(Math.abs(dx),
            Math.max(Math.abs((dx + SQRT3*dy)/2), Math.abs((dx - SQRT3*dy)/2)));
        return nearestEdge >= accuracy ? new Tile(qi, ri) : null;
    }

    static final class Tile {
        final long q, r;

        Tile(long q, long r) { this.q = q; this.r = r; }

        String id() { return q + ":" + r; }
    }
}
