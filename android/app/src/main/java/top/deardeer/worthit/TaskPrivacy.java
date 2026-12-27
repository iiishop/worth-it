package top.deardeer.worthit;

/** Activity lifecycle and window focus are independent while a picker is open. */
final class TaskPrivacy {
    private boolean resumed;
    private boolean topResumed;
    private boolean focused;
    private boolean covered;
    private long transition;

    TaskPrivacy(boolean supportsTopResumed) {
        topResumed = !supportsTopResumed;
    }

    void resume() { resumed = true; }
    void pause() { resumed = false; }
    void focus(boolean value) { focused = value; }
    void top(boolean value) { topResumed = value; }

    void cover() {
        covered = true;
        transition++;
    }

    long transition() { return transition; }

    boolean returning(long id) {
        return resumed && topResumed && covered && id == transition;
    }

    boolean finish(long id) {
        if (!returning(id)) return false;
        covered = false;
        return true;
    }

    boolean canChangeCapture() {
        return resumed && topResumed && focused && !covered;
    }
}
