package top.deardeer.worthit;

/** Activity lifecycle and window focus are independent while a picker is open. */
final class TaskPrivacy {
    private boolean resumed;
    private boolean topResumed;
    private boolean focused;
    private enum Phase { OPEN, COVERED, LOCK_SENT, RETURNING }
    private Phase phase = Phase.OPEN;
    private long transition;

    TaskPrivacy(boolean supportsTopResumed) {
        topResumed = !supportsTopResumed;
    }

    void resume() { resumed = true; }
    void pause() { resumed = false; }
    void focus(boolean value) { focused = value; }
    void top(boolean value) { topResumed = value; }

    boolean cover() {
        // Only a new departure can invalidate an in-flight reveal.
        if (phase == Phase.COVERED || phase == Phase.LOCK_SENT) return false;
        phase = Phase.COVERED;
        transition++;
        return true;
    }

    boolean takeLock(long id) {
        if (transition != id || phase != Phase.COVERED) return false;
        phase = Phase.LOCK_SENT;
        return true;
    }

    boolean beginReturn(long id) {
        if (!resumed || !topResumed || transition != id ||
            (phase != Phase.COVERED && phase != Phase.LOCK_SENT)) return false;
        phase = Phase.RETURNING;
        return true;
    }

    long transition() { return transition; }

    boolean returning(long id) {
        return resumed && topResumed && phase == Phase.RETURNING && id == transition;
    }

    boolean finish(long id) {
        if (!returning(id)) return false;
        phase = Phase.OPEN;
        return true;
    }

    boolean canChangeCapture() {
        return resumed && topResumed && focused && phase == Phase.OPEN;
    }
}
