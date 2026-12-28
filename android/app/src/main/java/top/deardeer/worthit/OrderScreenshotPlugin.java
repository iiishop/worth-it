package top.deardeer.worthit;

import android.app.Activity;
import android.content.Intent;
import android.provider.MediaStore;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.annotation.ActivityCallback;
import java.io.File;
import java.io.FileInputStream;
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
    private PaddleOcr engine;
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
        schedule(call, false);
    }

    @PluginMethod
    public void imageLabels(PluginCall call) {
        schedule(call, true);
    }

    private void schedule(PluginCall call, boolean labelsOnly) {
        Recognition job = new Recognition(call, labelsOnly);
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

        final boolean labelsOnly;

        Recognition(PluginCall call, boolean labelsOnly) {
            this.labelsOnly = labelsOnly;
            this.call = call;
            id = call.getString("requestId", UUID.randomUUID().toString());
        }

        void cancel() {
            cancelled = true;
            // The engine owns an in-flight bitmap until its task finishes.
            if (worker.remove(this)) {
                jobs.remove(id, this);
                call.reject("Cancelled", "OCR_CANCELLED");
            }
        }

        void check() {
            if (cancelled) throw new java.util.concurrent.CancellationException();
        }

        private void label(ScreenshotImage image, JSArray labels) throws Exception {
            if (labeler == null) labeler = ImageLabeling.getClient(
                new ImageLabelerOptions.Builder().setConfidenceThreshold(0.15f).build());
            for (ImageLabel label : Tasks.await(labeler.process(InputImage.fromBitmap(image.bitmap, 0)))) {
                labels.put(new JSObject().put("label", label.getText())
                    .put("confidence", (double) label.getConfidence()));
            }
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
                if (labelsOnly) {
                    code = "OCR_LABELS";
                    label(image, labels);
                    check();
                    call.resolve(new JSObject().put("imageLabels", labels));
                    return;
                }
                code = "OCR_ENGINE";
                boolean includeLabels = call.getBoolean("includeLabels", false);
                boolean complete = false;
                int height = image.height;
                int[] votes = {0};
                try {
                    if (engine == null) engine = new PaddleOcr(getContext().getAssets());
                    image.visit((part, strip) -> {
                        check();
                        votes[0] += engine.scan(part, strip, height, lines, this::check);
                    });
                    complete = true;
                } catch (Exception | LinkageError failure) {
                    check();
                    if (!includeLabels || failure instanceof java.io.IOException) throw failure;
                    if (engine != null) engine.close();
                    engine = null;
                }
                check();
                // Partial strips cannot establish that an image is safe or text-free.
                JSArray recognized = complete ? lines : new JSArray();
                if (includeLabels && (recognized.length() == 0 || call.getBoolean("requireLabels", false))) {
                    code = "OCR_LABELS";
                    label(image, labels);
                }
                check();
                if (!complete && labels.length() == 0) {
                    call.reject("Recognition failed", "OCR_ENGINE");
                    return;
                }
                JSObject diagnostics = new JSObject().put("stage", "recognition")
                    .put("code", !complete ? "OCR_ENGINE" : recognized.length() == 0 ? "NO_TEXT" : "OK")
                    .put("elapsedMs", android.os.SystemClock.elapsedRealtime() - started);
                call.resolve(new JSObject().put("lines", recognized).put("imageLabels", labels)
                    .put("ocrComplete", complete)
                    .put("rotation", complete && Math.abs(votes[0]) * 2 > recognized.length() ? Integer.signum(votes[0]) * 90 : 0)
                    .put("imageWidth", image.width).put("imageHeight", height).put("diagnostics", diagnostics));
            } catch (Exception | LinkageError failure) {
                if (failure instanceof java.io.IOException && image != null && engine != null) code = "OCR_DECODE";
                if (!cancelled && code.equals("OCR_ENGINE") && engine != null) {
                    engine.close();
                    engine = null;
                } else if (code.equals("OCR_LABELS") && labeler != null) {
                    labeler.close();
                    labeler = null;
                }
                call.reject("Recognition failed", cancelled ? "OCR_CANCELLED" : code);
            } finally {
                if (image != null) image.bitmap.recycle();
                jobs.remove(id, this);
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
