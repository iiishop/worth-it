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
        1, 1, 30, TimeUnit.SECONDS, new ArrayBlockingQueue<>(LIMIT));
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
                call.reject("Camera busy");
                return;
            }
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            if (intent.resolveActivity(getContext().getPackageManager()) == null) {
                call.reject("Camera unavailable");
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
                call.reject("Camera unavailable");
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
                        call.resolve(new JSObject().put("dataUrl", image.cameraJpeg()));
                    } finally {
                        image.bitmap.recycle();
                    }
                } catch (Exception ignored) {
                    call.reject("Photo unavailable");
                } finally {
                    file.delete();
                }
            });
        } catch (RejectedExecutionException ignored) {
            file.delete();
            call.reject("Camera busy");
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
                enqueue(null);
                return;
            }
            Uri source = uri;
            worker.execute(() -> receive(source));
        } catch (RuntimeException ignored) {
            enqueue(null);
        }
    }

    private void receive(Uri uri) {
        try {
            ScreenshotImage image = ScreenshotImage.read(getContext(), uri, null);
            try {
                String dataUrl = image.jpeg();
                enqueue(dataUrl);
            } finally {
                image.bitmap.recycle();
            }
        } catch (Exception ignored) {
            enqueue(null);
        }
    }

    // Deliver read failures through the same cold/warm queue. Never log the URI.
    private void enqueue(String dataUrl) {
        execute(() -> {
            String id = UUID.randomUUID().toString();
            // Retain the FIFO head until its matching acknowledgement. Reserve
            // one additional, payload-free slot to report a burst of overflow.
            if (pending.size() > LIMIT) return;
            pending.addLast(new JSObject().put("id", id).put("dataUrl", pending.size() == LIMIT || dataUrl == null ? "" : dataUrl));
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
        try {
            worker.execute(() -> {
                try {
                    String uri = call.getString("uri");
                    ScreenshotImage image = ScreenshotImage.read(getContext(),
                        uri == null ? null : Uri.parse(uri), call.getString("dataUrl"));
                    try {
                        InputImage input = InputImage.fromBitmap(image.bitmap, 0);
                        JSArray labels = new JSArray();
                        // Return candidates with scores; the order parser filters weak matches.
                        ImageLabelerOptions options = new ImageLabelerOptions.Builder()
                            .setConfidenceThreshold(0.15f).build();
                        try (ImageLabeler labeler = ImageLabeling.getClient(options)) {
                            for (ImageLabel label : Tasks.await(labeler.process(input))) {
                                labels.put(new JSObject().put("label", label.getText())
                                    .put("confidence", (double) label.getConfidence()));
                            }
                        } catch (java.util.concurrent.ExecutionException ignored) {
                            // OCR remains useful even if the independent label model fails.
                        }
                        JSArray lines = new JSArray();
                        boolean ocrComplete = false;
                        try (TextRecognizer engine = TextRecognition.getClient(
                                new ChineseTextRecognizerOptions.Builder().build())) {
                            lines = lines(image, Tasks.await(engine.process(input)));
                            ocrComplete = true;
                        } catch (java.util.concurrent.ExecutionException failure) {
                            if (labels.length() == 0) throw failure;
                        }
                        call.resolve(new JSObject().put("lines", lines).put("imageLabels", labels)
                            .put("ocrComplete", ocrComplete)
                            .put("imageWidth", image.width).put("imageHeight", image.height));
                    } finally {
                        image.bitmap.recycle();
                    }
                } catch (Exception ignored) {
                    call.reject("Screenshot recognition failed");
                }
            });
        } catch (RejectedExecutionException ignored) {
            call.reject("Screenshot recognition busy");
        }
    }

    private static JSArray lines(ScreenshotImage image, Text text) {
        int width = image.bitmap.getWidth(), height = image.bitmap.getHeight();
        JSArray lines = new JSArray();
        for (Text.TextBlock block : text.getTextBlocks()) {
            for (Text.Line line : block.getLines()) {
                Rect r = line.getBoundingBox();
                if (r == null || !r.intersect(0, 0, width, height)) continue;
                JSObject box = new JSObject()
                    .put("x", (double) r.left / width).put("y", (double) r.top / height)
                    .put("width", (double) r.width() / width).put("height", (double) r.height() / height);
                lines.put(new JSObject().put("text", line.getText()).put("box", box));
            }
        }
        return lines;
    }

    @Override
    protected void handleOnDestroy() {
        // Let in-flight ML Kit tasks finish before recycling their bitmap.
        if (capture != null) capture.delete();
        worker.shutdown();
    }
}
