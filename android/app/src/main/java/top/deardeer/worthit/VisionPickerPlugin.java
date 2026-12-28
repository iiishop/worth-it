package top.deardeer.worthit;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

// Read the URI granted by the system directly. Some WebViews expose a File
// with valid metadata but no readable backing bytes after the picker returns.
@CapacitorPlugin(name = "VisionPicker")
public final class VisionPickerPlugin extends Plugin {
    private final AtomicBoolean picking = new AtomicBoolean();
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void select(PluginCall call) {
        if (!picking.compareAndSet(false, true)) {
            call.reject("Picker busy", "INPUT_READ");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                Intent intent = Build.VERSION.SDK_INT >= 33
                    ? new Intent(MediaStore.ACTION_PICK_IMAGES)
                    : new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
                startActivityForResult(call, intent.setType("image/*"), "selected");
            } catch (RuntimeException unavailable) {
                picking.set(false);
                call.reject("Picker unavailable", "INPUT_READ");
            }
        });
    }

    @ActivityCallback
    private void selected(PluginCall call, ActivityResult result) {
        Intent data = result.getData();
        Uri uri = data == null ? null : data.getData();
        if (call == null || result.getResultCode() != Activity.RESULT_OK || uri == null) {
            picking.set(false);
            if (call != null) call.resolve(new JSObject());
            return;
        }
        worker.execute(() -> {
            try {
                ScreenshotImage image = ScreenshotImage.read(getContext(), uri);
                try {
                    call.resolve(new JSObject().put("dataUrl", image.dataUrl()));
                } finally {
                    image.bitmap.recycle();
                }
            } catch (ScreenshotImage.TooLarge ignored) {
                call.reject("Picture too large", "INPUT_LIMIT");
            } catch (Exception ignored) {
                call.reject("Cannot read picture", "INPUT_READ");
            } finally {
                picking.set(false);
            }
        });
    }

    @Override protected void handleOnDestroy() {
        worker.shutdown();
    }
}
