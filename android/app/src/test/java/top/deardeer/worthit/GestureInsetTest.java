package top.deardeer.worthit;

import org.junit.Test;
import static org.junit.Assert.assertEquals;

public class GestureInsetTest {
    @Test public void gestureReserveDoesNotDependOnViewportWidth() {
        for (float density : new float[] {1f, 1.75f, 2f, 2.625f, 3f}) {
            int nav = Math.round(24 * density);
            assertEquals(48, GestureInset.extraDp(2, nav, nav, nav, density));
            assertEquals(0, GestureInset.extraDp(0, nav, nav + 20, nav, density));
        }
    }

    @Test public void usesLargerOverlapRoundedUpAndFallsBackWithoutSettings() {
        assertEquals(51, GestureInset.extraDp(2, 48, 149, 64, 2));
        assertEquals(52, GestureInset.extraDp(-1, 48, 64, 151, 2));
        assertEquals(0, GestureInset.extraDp(-1, 96, 96, 96, 2));
    }
}
