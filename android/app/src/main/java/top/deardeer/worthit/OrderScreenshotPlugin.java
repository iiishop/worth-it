package top.deardeer.worthit;

import android.app.Activity;
import android.content.Intent;
import android.provider.MediaStore;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.annotation.ActivityCallback;
import java.io.File;
import java.io.FileInputStream;
import android.graphics.Rect;
import android.net.Uri;
import androidx.core.content.IntentCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.label.ImageLabel;
import com.google.mlkit.vision.label.ImageLabeler;
import com.google.mlkit.vision.label.ImageLabeling;
import com.google.mlkit.vision.label.defaults.ImageLabelerOptions;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions;
import java.util.ArrayDeque;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(name = "OrderScreenshot")
public class OrderScreenshotPlugin extends Plugin {
    // Serialize bitmap work off both the UI thread and Capacitor's plugin thread.
    private final ThreadPoolExecutor worker = new ThreadPoolExecutor(
        1, 1, 30, TimeUnit.SECONDS, new ArrayBlockingQueue<>(LIMIT)) {
            @Override protected void terminated() {
                if (engine != null) engine.close();
                if (labeler != null) labeler.close();
            }
        };
    private TextRecognizer engine;
    private ImageLabeler labeler;
    private final java.util.concurrent.ConcurrentMap<String, Recognition> jobs =
        new java.util.concurrent.ConcurrentHashMap<>();
    private static final int LIMIT = 4;
    private final ArrayDeque<JSObject> pending = new ArrayDeque<>();

    // Own only our private capture output. Never accept a path or returned
    // URI from JS or the camera app, and never silently open the gallery.
    private File capture;

    @Override
    public void load() {
        // Recover from process death while the external camera was open.
        File[] stale = captureDir().listFiles();
        if (stale != null) for (File file : stale) file.delete();
    }

    private File captureDir() {
        return new File(getContext().getCacheDir(), "worthit-camera");
    }

    @PluginMethod
    public void capturePhoto(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (capture != null) {
                call.reject("Camera busy", "OCR_BUSY");
                return;
            }
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            if (intent.resolveActivity(getContext().getPackageManager()) == null) {
                call.reject("Camera unavailable", "CAMERA_UNAVAILABLE");
                return;
            }
            try {
                File dir = captureDir();
                dir.mkdirs();
                capture = File.createTempFile("photo-", ".jpg", dir);
                Uri output = FileProvider.getUriForFile(getContext(),
                    getContext().getPackageName() + ".fileprovider", capture);
                intent.putExtra(MediaStore.EXTRA_OUTPUT, output);
                intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivityForResult(call, intent, "photoTaken");
            } catch (Exception ignored) {
                if (capture != null) capture.delete();
                capture = null;
                call.reject("Camera unavailable", "CAMERA_UNAVAILABLE");
            }
        });
    }

    @ActivityCallback
    private void photoTaken(PluginCall call, ActivityResult result) {
        File file = capture;
        capture = null;
        if (file == null || call == null || result.getResultCode() != Activity.RESULT_OK) {
            if (file != null) file.delete();
            if (call != null) call.resolve(new JSObject());
            return;
        }
        try {
            worker.execute(() -> {
                try (FileInputStream input = new FileInputStream(file)) {
                    ScreenshotImage image = ScreenshotImage.read(input);
                    try {
                        call.resolve(new JSObject().put("dataUrl", image.dataUrl()));
                    } finally {
                        image.bitmap.recycle();
                    }
                } catch (ScreenshotImage.TooLarge ignored) {
                    call.reject("Photo too large", "INPUT_LIMIT");
                } catch (Exception ignored) {
                    call.reject("Photo unavailable", "OCR_DECODE");
                } finally {
                    file.delete();
                }
            });
        } catch (RejectedExecutionException ignored) {
            file.delete();
            call.reject("Camera busy", "OCR_BUSY");
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (!Intent.ACTION_SEND.equals(intent.getAction()) ||
            (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0 ||
            intent.getType() == null || !intent.getType().startsWith("image/")) return;
        try {
            Uri uri = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            if (uri == null && intent.getClipData() != null && intent.getClipData().getItemCount() == 1) {
                uri = intent.getClipData().getItemAt(0).getUri();
            }
            if (uri == null || !"content".equals(uri.getScheme()) ||
                (intent.getClipData() != null && intent.getClipData().getItemCount() > 1)) {
                enqueue(null, "SHARE_ACCESS");
                return;
            }
            Uri source = uri;
            worker.execute(() -> receive(source));
        } catch (RejectedExecutionException ignored) {
            enqueue(null, "SHARE_BUSY");
        } catch (RuntimeException ignored) {
            enqueue(null, "SHARE_ACCESS");
        }
    }

    private void receive(Uri uri) {
        try {
            ScreenshotImage image = ScreenshotImage.read(getContext(), uri, null);
            try {
                String dataUrl = image.dataUrl();
                enqueue(dataUrl, null);
            } finally {
                image.bitmap.recycle();
            }
        } catch (ScreenshotImage.TooLarge ignored) {
            enqueue(null, "INPUT_LIMIT");
        } catch (java.io.FileNotFoundException | SecurityException ignored) {
            enqueue(null, "SHARE_ACCESS");
        } catch (Exception ignored) {
            enqueue(null, "OCR_DECODE");
        }
    }

    // Deliver read failures through the same cold/warm queue. Never log the URI.
    private void enqueue(String dataUrl, String code) {
        execute(() -> {
            String id = UUID.randomUUID().toString();
            // Retain the FIFO head until its matching acknowledgement. Reserve
            // one additional, payload-free slot to report a burst of overflow.
            if (pending.size() > LIMIT) return;
            JSObject entry = new JSObject().put("id", id);
            if (pending.size() == LIMIT) entry.put("code", "SHARE_BUSY");
            else if (dataUrl == null) entry.put("code", code);
            else entry.put("dataUrl", dataUrl);
            pending.addLast(entry);
            notifyListeners("screenshotAvailable", new JSObject().put("id", id));
        });
    }

    @PluginMethod
    public void peekScreenshot(PluginCall call) {
        call.resolve(pending.isEmpty() ? new JSObject() : pending.getFirst());
    }

    @PluginMethod
    public void acknowledgeScreenshot(PluginCall call) {
        if (!pending.isEmpty() && pending.getFirst().getString("id").equals(call.getString("id"))) {
            pending.removeFirst();
        }
        call.resolve();
    }

    @PluginMethod
    public void recognizeText(PluginCall call) {
        Recognition job = new Recognition(call);
        if (jobs.putIfAbsent(job.id, job) != null) {
            call.reject("Duplicate request", "OCR_BUSY");
            return;
        }
        try {
            worker.execute(job);
        } catch (RejectedExecutionException ignored) {
            jobs.remove(job.id, job);
            call.reject("Recognition busy", "OCR_BUSY");
        }
    }

    @PluginMethod
    public void cancelRecognition(PluginCall call) {
        Recognition job = jobs.get(call.getString("requestId", ""));
        if (job != null) job.cancel();
        call.resolve();
    }

    private final class Recognition implements Runnable {
        final PluginCall call;
        final String id;
        final long started = android.os.SystemClock.elapsedRealtime();
        volatile boolean cancelled;

        Recognition(PluginCall call) {
            this.call = call;
            id = call.getString("requestId", UUID.randomUUID().toString());
        }

        void cancel() {
            cancelled = true;
            // ML Kit owns an in-flight bitmap until its task finishes.
            if (worker.remove(this)) {
                jobs.remove(id, this);
                call.reject("Cancelled", "OCR_CANCELLED");
            }
        }

        void check() {
            if (cancelled) throw new java.util.concurrent.CancellationException();
        }

        @Override public void run() {
            String code = "OCR_DECODE";
            ScreenshotImage image = null;
            try {
                check();
                String uri = call.getString("uri");
                image = ScreenshotImage.read(getContext(),
                    uri == null ? null : Uri.parse(uri), call.getString("dataUrl"));
                check();
                JSArray lines = new JSArray(), labels = new JSArray();
                code = "OCR_ENGINE";
                if (engine == null) engine = TextRecognition.getClient(
                    new ChineseTextRecognizerOptions.Builder().build());
                int height = image.height;
                image.visit((part, strip) -> {
                    check();
                    Text text = Tasks.await(engine.process(InputImage.fromBitmap(part, 0)));
                    append(lines, part, strip, height, text);
                });
                check();
                // Never let a label disguise a failed text recognition task.
                if (call.getBoolean("includeLabels", false) && lines.length() == 0) {
                    code = "OCR_LABELS";
                    if (labeler == null) labeler = ImageLabeling.getClient(
                        new ImageLabelerOptions.Builder().setConfidenceThreshold(0.15f).build());
                    for (ImageLabel label : Tasks.await(labeler.process(InputImage.fromBitmap(image.bitmap, 0)))) {
                        labels.put(new JSObject().put("label", label.getText())
                            .put("confidence", (double) label.getConfidence()));
                    }
                }
                check();
                JSObject diagnostics = new JSObject().put("stage", "recognition")
                    .put("code", lines.length() == 0 ? "NO_TEXT" : "OK")
                    .put("elapsedMs", android.os.SystemClock.elapsedRealtime() - started);
                call.resolve(new JSObject().put("lines", lines).put("imageLabels", labels)
                    .put("imageWidth", image.width).put("imageHeight", height).put("diagnostics", diagnostics));
            } catch (Exception failure) {
                if (failure instanceof java.io.IOException) code = "OCR_DECODE";
                if (failure instanceof java.util.concurrent.ExecutionException) {
                    if (code.equals("OCR_ENGINE") && engine != null) {
                        engine.close();
                        engine = null;
                    } else if (code.equals("OCR_LABELS") && labeler != null) {
                        labeler.close();
                        labeler = null;
                    }
                }
                call.reject("Recognition failed", cancelled ? "OCR_CANCELLED" : code);
            } finally {
                if (image != null) image.bitmap.recycle();
                jobs.remove(id, this);
            }
        }
    }

    private static void append(JSArray lines, android.graphics.Bitmap part,
            OcrTiles.Strip strip, int height, Text text) {
        int width = part.getWidth();
        double scale = (double) (strip.end() - strip.start()) / part.getHeight();
        for (Text.TextBlock block : text.getTextBlocks()) {
            for (Text.Line line : block.getLines()) {
                Rect r = line.getBoundingBox();
                if (r == null || !r.intersect(0, 0, width, part.getHeight())) continue;
                double center = strip.start() + r.exactCenterY() * scale;
                if (center < strip.from() || center >= strip.to()) continue;
                JSObject box = new JSObject()
                    .put("x", (double) r.left / width).put("y", (strip.start() + r.top * scale) / height)
                    .put("width", (double) r.width() / width).put("height", r.height() * scale / height);
                lines.put(new JSObject().put("text", line.getText()).put("box", box));
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (capture != null) capture.delete();
        for (Recognition job : jobs.values()) job.cancel();
        worker.shutdown();
    }
}
