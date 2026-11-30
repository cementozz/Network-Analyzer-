package edu.guc.coverage;

import java.util.Set;

final class HexGridTest {
    public static void main(String[] args) {
        double eastScale = 111195 * Math.cos(Math.toRadians(30));
        double spacing = Math.sqrt(3) * HexGrid.RADIUS_M;
        expect(HexGrid.at(30, 31, 5), "0:0");
        expect(HexGrid.at(30.00001, 31, 4), "0:0");
        expect(HexGrid.at(30, 31 + spacing/eastScale, 5), "1:0");
        expect(HexGrid.at(30 - 22.5/111195, 31 - spacing/2/eastScale, 2), "0:-1");
        expect(HexGrid.at(30, 31 + spacing/2/eastScale, 1), null);
        expect(HexGrid.at(30, 31, 15), null);
        expect(HexGrid.at(30, 31, Double.NaN), null);
        CellChanges changes = new CellChanges();
        Set<String> old = Set.of("cell-a", "cell-b"), updated = Set.of("cell-a", "cell-c");
        if (changes.confirmed("0:0",old,updated,10) || changes.confirmed("0:0",old,updated,10))
            throw new AssertionError("One repeated modem timestamp cannot confirm a change");
        if (!changes.confirmed("0:0",old,updated,11)) throw new AssertionError("Independent observations should confirm a change");
        changes.confirmed("0:0",old,updated,20);
        changes.confirmed("0:0",old,old,21);
        if (changes.confirmed("0:0",old,updated,22)) throw new AssertionError("Reappearance should reset confirmation");
        System.out.println("Hex grid and distinct modem timestamp checks passed.");
    }

    private static void expect(HexGrid.Tile tile, String id) {
        if (tile == null ? id != null : !tile.id().equals(id)) throw new AssertionError("Unexpected tile for " + id);
    }
}
