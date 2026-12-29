package top.deardeer.worthit;

final class GestureInset {
    private GestureInset() {}

    static int extraDp(int mode, int navigation, int mandatory, int gestures, float density) {
        int overlap = Math.max(mandatory, gestures) - navigation;
        boolean gestural = mode == 2 || (mode < 0 && overlap > 0);
        // Quickstep may keep a taller touch region after a density change.
        return gestural ? Math.max(48, (int) Math.ceil(overlap / density)) : 0;
    }
}
