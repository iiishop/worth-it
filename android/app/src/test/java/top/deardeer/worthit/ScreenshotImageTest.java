package top.deardeer.worthit;

import static org.junit.Assert.*;

import java.io.IOException;
import org.junit.Test;

public class ScreenshotImageTest {
    @Test
    public void limitsDecodedAreaAndLongestSideBeforeAllocation() throws IOException {
        assertEquals(1, ScreenshotImage.sampleSize(1080, 2400));
        assertEquals(2, ScreenshotImage.sampleSize(4000, 3000));
        assertEquals(4, ScreenshotImage.sampleSize(100, 12000));
        assertThrows(IOException.class, () -> ScreenshotImage.sampleSize(0, 100));
        assertThrows(IOException.class, () -> ScreenshotImage.sampleSize(8192, 8192));
        assertThrows(IOException.class, () -> ScreenshotImage.sampleSize(Integer.MAX_VALUE, 2));
    }
}
