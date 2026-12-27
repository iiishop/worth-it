package top.deardeer.worthit;

import static org.junit.Assert.*;
import org.junit.Test;

public class OcrTilesTest {
    @Test public void gapsReduceJointSupportWithoutDependingOnImageScale() {
        float dense = PaddleOcr.proposalScore(80, 20, 4, .8f);
        float sparse = PaddleOcr.proposalScore(40, 20, 4, .8f);
        assertEquals(.8f, dense, .001f);
        assertEquals(.4f, sparse, .001f);
        assertEquals(sparse, PaddleOcr.proposalScore(160, 40, 8, .8f), .001f);
    }

    @Test public void overlappingTilesHaveExactlyOneOwnerForEachPixel() {
        for (int h : new int[]{1800, 4097, 5550, 32768}) {
            int[] owners = new int[h];
            for (OcrTiles.Strip s : OcrTiles.strips(1080, h)) {
                assertTrue(s.start() >= 0 && s.end() <= h);
                assertTrue((s.end() - s.start()) * 1080 <= 5_000_000);
                if (s.start() > 0) assertTrue(s.start() < s.from());
                if (s.end() < h) assertTrue(s.end() > s.to());
                for (int y = s.from(); y < s.to(); y++) owners[y]++;
            }
            for (int count : owners) assertEquals(1, count);
        }
    }
}
