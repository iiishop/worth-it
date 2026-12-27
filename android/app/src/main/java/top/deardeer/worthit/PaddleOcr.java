package top.deardeer.worthit;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.graphics.Matrix;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.*;
import java.nio.FloatBuffer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

final class PaddleOcr {
    private static final int DETECTOR_LIMIT = 960;
    private static final int RECOGNIZER_HEIGHT = 48;
    private static final float PIXEL_THRESHOLD = .3f, REGION_THRESHOLD = .6f, WORD_THRESHOLD = .5f;
    private final OrtEnvironment env = OrtEnvironment.getEnvironment();
    private final OrtSession det, rec;
    private final List<String> keys = new ArrayList<>();

    PaddleOcr(AssetManager assets) throws Exception {
        env.setTelemetry(false);
        keys.add("");
        try (BufferedReader br =
                 new BufferedReader(new InputStreamReader(assets.open("keys.txt"), "UTF-8"))) {
            for (String s; (s = br.readLine()) != null;) keys.add(s);
        }
        keys.add(" ");
        if (keys.size() != 18385)
            throw new IOException();
        try (OrtSession.SessionOptions opts = new OrtSession.SessionOptions()) {
            opts.setCPUArenaAllocator(false);
            opts.setMemoryPatternOptimization(false);
            opts.setIntraOpNumThreads(2);
            opts.setInterOpNumThreads(1);
            det = load(assets, "det.onnx", opts);
            try {
                rec = load(assets, "rec.onnx", opts);
            } catch (Exception failure) {
                det.close();
                throw failure;
            }
        }
    }
    private OrtSession load(AssetManager assets, String name, OrtSession.SessionOptions opts)
        throws Exception {
        try (InputStream in = assets.open(name);
            ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[65536];
            for (int n; (n = in.read(buf)) > 0;) out.write(buf, 0, n);
            return env.createSession(out.toByteArray(), opts);
        }
    }
    void close() {
        try {
            det.close();
        } catch (OrtException ignored) {
        }
        try {
            rec.close();
        } catch (OrtException ignored) {
        }
    }

    // PP-OCR expects BGR planes. The detector uses ImageNet normalization,
    // the recognizer uses [-1,1] with zero padding on the right.
    private float[] infer(Bitmap src, OrtSession net, int w, int h, int stride) throws Exception {
        Bitmap resized = Bitmap.createScaledBitmap(src, w, h, true);
        int[] pixels = new int[w * h];
        resized.getPixels(pixels, 0, w, 0, 0, w, h);
        if (resized != src)
            resized.recycle();
        float[] input = new float[3 * stride * h];
        float[] mean = {.485f, .456f, .406f}, std = {.229f, .224f, .225f};
        for (int c = 0; c < 3; c++) {
            float m = net == rec ? .5f : mean[c], s = net == rec ? .5f : std[c];
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++) {
                    float bgr = ((pixels[y * w + x] >> (8 * c)) & 255) / 255f;
                    input[(c * h + y) * stride + x] = (bgr - m) / s;
                }
        }
        try (OnnxTensor t =
                 OnnxTensor.createTensor(env, FloatBuffer.wrap(input), new long[] {1, 3, h, stride});
            OrtSession.Result result =
                net.run(Collections.singletonMap(net.getInputNames().iterator().next(), t))) {
            FloatBuffer buf = ((OnnxTensor) result.get(0)).getFloatBuffer();
            float[] values = new float[buf.remaining()];
            buf.get(values);
            return values;
        }
    }

    private record Word(String text, float confidence) {}
    // Greedy CTC: collapse repeats before dropping class zero (blank).
    private Word read(Bitmap crop) throws Exception {
        int width = Math.min(
            3200, (int) Math.ceil((double) RECOGNIZER_HEIGHT * crop.getWidth() / crop.getHeight()));
        float[] probs = infer(crop, rec, width, RECOGNIZER_HEIGHT, Math.max(320, width));
        StringBuilder text = new StringBuilder();
        int last = -1, n = 0;
        float sum = 0;
        for (int i = 0; i < probs.length; i += keys.size()) {
            int best = 0;
            for (int j = 1; j < keys.size(); j++)
                if (probs[i + j] > probs[i + best])
                    best = j;
            if (best != 0 && best != last) {
                text.append(keys.get(best));
                sum += probs[i + best];
                n++;
            }
            last = best;
        }
        return new Word(text.toString(), sum / Math.max(n, 1));
    }
    private Word rotated(Bitmap raw, int angle) throws Exception {
        Matrix m = new Matrix();
        m.setRotate(angle);
        Bitmap tmp = Bitmap.createBitmap(raw, 0, 0, raw.getWidth(), raw.getHeight(), m, true);
        try {
            return read(tmp);
        } finally {
            tmp.recycle();
        }
    }
    static float proposalScore(float mass, int width, int height, float recognition) {
        // Detection and recognition share the same pixels. Without assuming
        // independence, subtract both error budgets from full support.
        float support = mass / (width * height);
        return Math.max(0f, support + recognition - 1f);
    }

    // DB probability map -> 8-connected components. Expand the shrunken
    // text regions by area/perimeter before cropping original pixels.
    int scan(Bitmap src, OcrTiles.Strip strip, int full, JSArray lines, Runnable check)
        throws Exception {
        int votes = 0;
        int W = src.getWidth(), H = src.getHeight();
        double scale = Math.min(1, (double) DETECTOR_LIMIT / Math.max(W, H));
        int w = Math.max(1, (int) Math.round(W * scale / 32)) * 32,
            h = Math.max(1, (int) Math.round(H * scale / 32)) * 32;
        float[] map = infer(src, det, w, h, w);
        int[] queue = new int[w * h];
        for (int i = 0; i < map.length; i++) {
            if (map[i] < PIXEL_THRESHOLD)
                continue;
            int start = 0, end = 1, l = w, t = h, r = 0, b = 0;
            queue[0] = i;
            float sum = map[i];
            map[i] = 0;
            while (start < end) {
                int k = queue[start++], x = k % w, y = k / w;
                l = Math.min(l, x);
                r = Math.max(r, x + 1);
                t = Math.min(t, y);
                b = Math.max(b, y + 1);
                for (int yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++)
                    for (int xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
                        int j = yy * w + xx;
                        if (map[j] >= PIXEL_THRESHOLD) {
                            queue[end++] = j;
                            sum += map[j];
                            map[j] = 0;
                        }
                    }
            }
            if (Math.min(r - l, b - t) < 3 || sum / end < REGION_THRESHOLD)
                continue;
            double yScale = (strip.end() - strip.start()) / (double) h;
            double cy = strip.start() + (t + b) * .5 * yScale;
            if (cy < strip.from() || cy >= strip.to())
                continue;
            check.run();
            double pad = 1.5 * (r - l) * (b - t) / (2.0 * (r - l + b - t));
            int x0 = Math.max(0, (int) Math.round((l - pad) * W / w)),
                x1 = Math.min(W, (int) Math.round((r + pad) * W / w));
            int y0 = Math.max(0, (int) Math.round((t - pad) * H / h)),
                y1 = Math.min(H, (int) Math.round((b + pad) * H / h));
            Bitmap crop = Bitmap.createBitmap(src, x0, y0, x1 - x0, y1 - y0);
            int direction = 0;
            Word word;
            try {
                if (crop.getHeight() > 1.5 * crop.getWidth()) {
                    Word a = rotated(crop, -90), d = rotated(crop, 90);
                    word = a.confidence > d.confidence ? a : d;
                    direction = word == a ? -1 : 1;
                } else
                    word = read(crop);
            } finally {
                if (crop != src)
                    crop.recycle();
            }
            check.run();
            // Score the whole unpadded proposal. The component mean alone
            // ignores holes in textures and overstates detector confidence.
            float confidence = proposalScore(sum, r - l, b - t, word.confidence);
            if (word.text.isEmpty() || word.confidence < WORD_THRESHOLD)
                continue;
            if (confidence < WORD_THRESHOLD) {
                // Before dropping a marginal proposal, verify it with less
                // background. Keep even a single glyph if it is repeatable.
                int insetX = (int) (pad * W / w / 2), insetY = (int) (pad * H / h / 2);
                int x = Math.min(x0 + insetX, l * W / w);
                int y = Math.min(y0 + insetY, t * H / h);
                int right = Math.max(x1 - insetX, r * W / w);
                int bottom = Math.max(y1 - insetY, b * H / h);
                Bitmap inner = Bitmap.createBitmap(src, x, y, right - x, bottom - y);
                try {
                    Word second = direction == 0 ? read(inner) : rotated(inner, direction * 90);
                    if (!second.text.equals(word.text) || second.confidence < WORD_THRESHOLD)
                        continue;
                } finally {
                    if (inner != src) inner.recycle();
                }
            }
            JSObject box =
                new JSObject()
                    .put("x", x0 / (double) W)
                    .put("y", (strip.start() + y0 * (double) (strip.end() - strip.start()) / H) / full)
                    .put("width", (x1 - x0) / (double) W)
                    .put("height", (y1 - y0) * (double) (strip.end() - strip.start()) / H / full);
            votes += direction;
            lines.put(new JSObject().put("text", word.text).put("box", box));
        }
        return votes;
    }
}
