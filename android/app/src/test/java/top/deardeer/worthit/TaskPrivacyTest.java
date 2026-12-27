package top.deardeer.worthit;

import static org.junit.Assert.*;
import org.junit.Test;

public class TaskPrivacyTest {
    @Test public void pickerFocusDoesNotStartOrFinishALock() {
        TaskPrivacy p = new TaskPrivacy(true);
        p.resume();
        p.top(true);
        p.focus(true);
        assertTrue(p.canChangeCapture());
        p.focus(false);
        assertEquals(0, p.transition());
        assertFalse(p.returning(0));
        assertFalse(p.canChangeCapture());
        p.focus(true);
        assertTrue(p.canChangeCapture());
        assertFalse(p.returning(0));
    }

    @Test public void liveTileNeverClearsSecureUntilCurrentFrameIsMasked() {
        TaskPrivacy p = new TaskPrivacy(true);
        p.resume();
        p.focus(true);
        p.top(true);
        p.top(false);
        p.cover();
        long first = p.transition();
        assertFalse(p.canChangeCapture());
        assertFalse(p.finish(first));
        p.top(true);
        assertTrue(p.returning(first));
        assertFalse(p.canChangeCapture());
        p.top(false);
        p.cover();
        p.top(true);
        assertFalse(p.finish(first));
        assertFalse(p.canChangeCapture());
        assertTrue(p.finish(p.transition()));
        assertTrue(p.canChangeCapture());
    }

    @Test public void legacyPauseAndResumeWhileCovered() {
        TaskPrivacy p = new TaskPrivacy(false);
        p.focus(true);
        p.resume();
        assertTrue(p.canChangeCapture());
        p.pause();
        p.cover();
        assertFalse(p.finish(p.transition()));
        p.resume();
        assertFalse(p.canChangeCapture());
        assertTrue(p.finish(p.transition()));
        assertTrue(p.canChangeCapture());
    }
}
