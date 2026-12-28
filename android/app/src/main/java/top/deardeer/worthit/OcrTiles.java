package top.deardeer.worthit;

import java.util.ArrayList;
import java.util.List;

final class OcrTiles {
    record Strip(int start, int end, int from, int to) {}

    // Keep one decoder-sized strip live. Give each seam context on both
    // sides, but return a line only from the strip owning its centre.
    static List<Strip> strips(int width, int height) {
        int limit = Math.min(4096, 5_000_000 / width);
        if (height <= limit) return java.util.Collections.singletonList(new Strip(0, height, 0, height));
        int margin = limit / 12;
        int step = limit - 2 * margin;
        int count = (height + step - 1) / step;
        List<Strip> strips = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            int from = height * i / count, to = height * (i + 1) / count;
            strips.add(new Strip(Math.max(0, from - margin), Math.min(height, to + margin), from, to));
        }
        return strips;
    }
}
