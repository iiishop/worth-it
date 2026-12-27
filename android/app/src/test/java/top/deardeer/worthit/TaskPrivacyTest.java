package top.deardeer.worthit;

import static org.junit.Assert.*;
import org.junit.Test;

public class TaskPrivacyTest {
    @Test public void topLossLeaveHintAndPauseShareOneCover() {
        TaskPrivacy p = new TaskPrivacy(true);
        p.resume();
        p.top(true);
        p.top(false);
        p.cover();
        long first = p.transition();
        p.cover(); // onUserLeaveHint
        p.pause();
        p.cover();
        assertEquals(1, first);
        assertEquals(first, p.transition());
    }

    @Test public void delayedLockAndFrameCommitCannotOutliveReturnOrReentry() {
        TaskPrivacy p = new TaskPrivacy(true);
        p.resume();
        p.top(false);
        assertTrue(p.cover());
        long first = p.transition();
        assertTrue(p.takeLock(first));
        assertFalse(p.takeLock(first));
        assertFalse(p.cover());
        p.top(true);
        assertTrue(p.beginReturn(first));
        assertFalse(p.beginReturn(first));
        p.top(false);
        assertTrue(p.cover());
        long second = p.transition();
        assertFalse(p.takeLock(first));
        p.top(true);
        assertTrue(p.beginReturn(second));
        assertFalse(p.takeLock(second));
        assertFalse(p.finish(first));
        assertTrue(p.finish(second));
    }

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
        assertTrue(p.beginReturn(first));
        assertTrue(p.returning(first));
        assertFalse(p.canChangeCapture());
        p.top(false);
        p.cover();
        p.top(true);
        assertFalse(p.finish(first));
        assertFalse(p.canChangeCapture());
        assertTrue(p.beginReturn(p.transition()));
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
        assertTrue(p.beginReturn(p.transition()));
        assertTrue(p.finish(p.transition()));
        assertTrue(p.canChangeCapture());
    }
}
